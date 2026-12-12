use std::collections::HashSet;

use sqlx::PgPool;
use uuid::Uuid;

use super::{
    dto::{
        AdjustIn, CreateProduct, DocResult, Material, MaterialIn, Movement, MovementQuery, Product,
        ProductQuery, ProductWithStock, ReceiptIn, StockLevel, UpdateProduct,
    },
    repo::{self, NewProduct},
    to_milli,
};
use crate::{
    auth::CurrentUser,
    error::{AppError, AppResult},
    modules::{
        appointment::repo as appt_repo, catalog::service::check_commission,
        invoice::repo::move_stock,
    },
    util::{optional, required},
};

pub async fn list(pool: &PgPool, tenant_id: Uuid, q: ProductQuery) -> AppResult<Vec<ProductWithStock>> {
    repo::list(pool, tenant_id, &q).await
}

pub async fn get(pool: &PgPool, tenant_id: Uuid, id: Uuid) -> AppResult<Product> {
    repo::get(pool, tenant_id, id).await?.ok_or(AppError::NotFound)
}

pub async fn create(pool: &PgPool, tenant_id: Uuid, p: CreateProduct) -> AppResult<Product> {
    let sell_comm_type = p.sell_comm_type.unwrap_or_else(|| "percent".into());
    check_prices(Some(p.cost_price), Some(p.sale_price))?;
    check_commission(&sell_comm_type, p.sell_comm_value)?;
    if let Some(cat) = p.category_id {
        check_category(pool, tenant_id, cat).await?;
    }
    let sku = optional(p.sku).unwrap_or_else(generate_sku);
    repo::insert(
        pool,
        tenant_id,
        NewProduct {
            category_id: p.category_id,
            sku,
            name: required(&p.name, "name")?,
            unit: optional(p.unit),
            cost_price: p.cost_price,
            sale_price: p.sale_price,
            is_retail: p.is_retail,
            sell_comm_type,
            sell_comm_value: p.sell_comm_value,
        },
    )
    .await
}

pub async fn update(pool: &PgPool, tenant_id: Uuid, id: Uuid, mut u: UpdateProduct) -> AppResult<Product> {
    if let Some(name) = &u.name {
        u.name = Some(required(name, "name")?);
    }
    if let Some(sku) = &u.sku {
        u.sku = Some(required(sku, "sku")?);
    }
    if let Some(unit) = u.unit.take() {
        u.unit = Some(optional(unit));
    }
    check_prices(u.cost_price, u.sale_price)?;
    if let Some(Some(cat)) = u.category_id {
        check_category(pool, tenant_id, cat).await?;
    }
    if u.sell_comm_type.is_some() || u.sell_comm_value.is_some() {
        let cur = get(pool, tenant_id, id).await?;
        let ty = u.sell_comm_type.clone().unwrap_or(cur.sell_comm_type);
        check_commission(&ty, u.sell_comm_value.unwrap_or(cur.sell_comm_value))?;
    }
    repo::update(pool, tenant_id, id, u).await?.ok_or(AppError::NotFound)
}

// ---------- service materials ----------

async fn service_owned(pool: &PgPool, tenant_id: Uuid, service_id: Uuid) -> AppResult<()> {
    let ok: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM services WHERE id = $1 AND tenant_id = $2)")
        .bind(service_id)
        .bind(tenant_id)
        .fetch_one(pool)
        .await?;
    if ok { Ok(()) } else { Err(AppError::NotFound) }
}

pub async fn materials(pool: &PgPool, tenant_id: Uuid, service_id: Uuid) -> AppResult<Vec<Material>> {
    service_owned(pool, tenant_id, service_id).await?;
    repo::materials(pool, service_id).await
}

/// Replaces the whole bill of materials of a service.
pub async fn set_materials(
    pool: &PgPool,
    tenant_id: Uuid,
    service_id: Uuid,
    items: Vec<MaterialIn>,
) -> AppResult<Vec<Material>> {
    service_owned(pool, tenant_id, service_id).await?;
    if items.len() > 50 {
        return Err(AppError::bad("at most 50 materials per service"));
    }
    let ids = unique_ids(items.iter().map(|m| m.product_id))?;
    let mut tx = pool.begin().await?;
    if repo::count_owned(&mut tx, tenant_id, &ids).await? != ids.len() as i64 {
        return Err(AppError::bad("product_id not found"));
    }
    sqlx::query("DELETE FROM service_materials WHERE service_id = $1")
        .bind(service_id)
        .execute(&mut *tx)
        .await?;
    for m in &items {
        let q = to_milli(m.quantity, "quantity", false)?;
        sqlx::query("INSERT INTO service_materials (service_id, product_id, quantity) VALUES ($1, $2, $3::numeric / 1000)")
            .bind(service_id)
            .bind(m.product_id)
            .bind(q)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    repo::materials(pool, service_id).await
}

// ---------- stock ----------

pub async fn levels(pool: &PgPool, tenant_id: Uuid, branch_id: Uuid) -> AppResult<Vec<StockLevel>> {
    let mut conn = pool.acquire().await?;
    if !appt_repo::branch_ok(&mut conn, tenant_id, branch_id).await? {
        return Err(AppError::bad("branch_id not found"));
    }
    repo::levels(pool, tenant_id, branch_id).await
}

pub async fn movements(pool: &PgPool, tenant_id: Uuid, q: MovementQuery) -> AppResult<Vec<Movement>> {
    if q.to <= q.from {
        return Err(AppError::bad("`to` must be after `from`"));
    }
    repo::movements(pool, tenant_id, &q).await
}

/// Goods receipt: stock in, cost price updated, optionally paid from the till.
pub async fn receive(pool: &PgPool, user: &CurrentUser, r: ReceiptIn) -> AppResult<DocResult> {
    if r.items.is_empty() || r.items.len() > 200 {
        return Err(AppError::bad("a receipt needs between 1 and 200 lines"));
    }
    let ids = unique_ids(r.items.iter().map(|i| i.product_id))?;
    let mut tx = pool.begin().await?;
    if !appt_repo::branch_ok(&mut tx, user.tenant_id, r.branch_id).await? {
        return Err(AppError::bad("branch_id not found"));
    }
    if repo::count_owned(&mut tx, user.tenant_id, &ids).await? != ids.len() as i64 {
        return Err(AppError::bad("product_id not found"));
    }
    let doc = Uuid::now_v7();
    let mut total: i64 = 0;
    for it in &r.items {
        let q = to_milli(it.qty, "qty", false)?;
        if it.unit_cost < 0 {
            return Err(AppError::bad("unit_cost must be >= 0"));
        }
        total += (q * it.unit_cost + 500) / 1000;
        move_stock(&mut tx, r.branch_id, it.product_id, q, "purchase", Some("receipt"), Some(doc), Some(it.unit_cost), user.user_id).await?;
        if it.unit_cost > 0 {
            sqlx::query("UPDATE products SET cost_price = $2 WHERE id = $1")
                .bind(it.product_id)
                .bind(it.unit_cost)
                .execute(&mut *tx)
                .await?;
        }
    }
    let note = optional(r.note);
    if r.pay_cash && total > 0 {
        sqlx::query(
            "INSERT INTO cash_entries (id, branch_id, kind, amount, method, category, note, ref_type, ref_id, created_by) \
             VALUES ($1, $2, 'out', $3, 'cash', 'purchase', $4, 'receipt', $5, $6)",
        )
        .bind(Uuid::now_v7())
        .bind(r.branch_id)
        .bind(total)
        .bind(note.clone().unwrap_or_else(|| "Nhập hàng".into()))
        .bind(doc)
        .bind(user.user_id)
        .execute(&mut *tx)
        .await?;
    }
    audit(&mut tx, user, "inventory.receive", doc, serde_json::json!({ "branch_id": r.branch_id, "note": note, "total": total, "lines": r.items.len() })).await?;
    tx.commit().await?;
    Ok(DocResult { id: doc, movements: r.items.len() })
}

/// Stocktake: books the difference between counted and recorded stock.
pub async fn adjust(pool: &PgPool, user: &CurrentUser, a: AdjustIn) -> AppResult<DocResult> {
    if a.items.is_empty() || a.items.len() > 500 {
        return Err(AppError::bad("a stocktake needs between 1 and 500 lines"));
    }
    let ids = unique_ids(a.items.iter().map(|i| i.product_id))?;
    let mut tx = pool.begin().await?;
    if !appt_repo::branch_ok(&mut tx, user.tenant_id, a.branch_id).await? {
        return Err(AppError::bad("branch_id not found"));
    }
    if repo::count_owned(&mut tx, user.tenant_id, &ids).await? != ids.len() as i64 {
        return Err(AppError::bad("product_id not found"));
    }
    let doc = Uuid::now_v7();
    let mut moved = 0;
    for it in &a.items {
        let actual = to_milli(it.actual_qty, "actual_qty", true)?;
        let current = repo::lock_level(&mut tx, a.branch_id, it.product_id).await?;
        let diff = actual - current;
        if diff != 0 {
            move_stock(&mut tx, a.branch_id, it.product_id, diff, "adjust", Some("stocktake"), Some(doc), None, user.user_id).await?;
            moved += 1;
        }
    }
    audit(&mut tx, user, "inventory.adjust", doc, serde_json::json!({ "branch_id": a.branch_id, "note": optional(a.note), "changed": moved })).await?;
    tx.commit().await?;
    Ok(DocResult { id: doc, movements: moved })
}

// ---------- helpers ----------

fn unique_ids(ids: impl Iterator<Item = Uuid>) -> AppResult<Vec<Uuid>> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for id in ids {
        if !seen.insert(id) {
            return Err(AppError::bad("a product appears twice"));
        }
        out.push(id);
    }
    Ok(out)
}

async fn audit(
    conn: &mut sqlx::PgConnection,
    user: &CurrentUser,
    action: &str,
    id: Uuid,
    diff: serde_json::Value,
) -> AppResult<()> {
    sqlx::query("INSERT INTO audit_logs (tenant_id, user_id, action, entity, entity_id, diff) VALUES ($1, $2, $3, 'stock', $4, $5)")
        .bind(user.tenant_id)
        .bind(user.user_id)
        .bind(action)
        .bind(id)
        .bind(diff)
        .execute(conn)
        .await?;
    Ok(())
}

fn check_prices(cost: Option<i64>, sale: Option<i64>) -> AppResult<()> {
    if cost.is_some_and(|v| v < 0) || sale.is_some_and(|v| v < 0) {
        return Err(AppError::bad("prices must be >= 0"));
    }
    Ok(())
}

async fn check_category(pool: &PgPool, tenant_id: Uuid, id: Uuid) -> AppResult<()> {
    match repo::category_kind(pool, tenant_id, id).await?.as_deref() {
        Some("product") => Ok(()),
        Some(_) => Err(AppError::bad("category is not a product category")),
        None => Err(AppError::bad("category_id not found")),
    }
}

fn generate_sku() -> String {
    let mut b = [0u8; 3];
    let _ = getrandom::fill(&mut b);
    format!("SP-{}", hex::encode_upper(b))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn duplicates_rejected() {
        let a = Uuid::now_v7();
        assert!(unique_ids([a, Uuid::now_v7()].into_iter()).is_ok());
        assert!(unique_ids([a, a].into_iter()).is_err());
    }
}
