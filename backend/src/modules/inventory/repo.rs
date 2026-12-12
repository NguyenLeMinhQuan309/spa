use sqlx::{PgConnection, PgPool, Postgres, QueryBuilder};
use uuid::Uuid;

use super::dto::{Material, Movement, MovementQuery, Product, ProductQuery, ProductWithStock, StockLevel, UpdateProduct};
use crate::{error::AppResult, util::escape_like};

pub const COLS: &str = "p.id, p.category_id, p.sku, p.name, p.unit, p.cost_price, p.sale_price, p.is_retail, \
     p.sell_comm_type, p.sell_comm_value, p.is_active";

pub async fn list(pool: &PgPool, tenant_id: Uuid, q: &ProductQuery) -> AppResult<Vec<ProductWithStock>> {
    let pattern = q.q.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(escape_like);
    Ok(sqlx::query_as::<_, ProductWithStock>(sqlf!(
        "SELECT {COLS}, COALESCE(sl.qty, 0)::float8 AS stock FROM products p \
         LEFT JOIN stock_levels sl ON sl.product_id = p.id AND sl.branch_id = $5 \
         WHERE p.tenant_id = $1 AND ($2 OR p.is_active) AND (NOT $3 OR p.is_retail) \
           AND ($4::text IS NULL OR p.name ILIKE '%' || $4 || '%' OR p.sku ILIKE $4 || '%') \
         ORDER BY p.name LIMIT 500"
    ))
    .bind(tenant_id)
    .bind(q.include_inactive)
    .bind(q.retail_only)
    .bind(pattern)
    .bind(q.branch_id)
    .fetch_all(pool)
    .await?)
}

pub async fn get(pool: &PgPool, tenant_id: Uuid, id: Uuid) -> AppResult<Option<Product>> {
    Ok(sqlx::query_as::<_, Product>(sqlf!("SELECT {COLS} FROM products p WHERE p.tenant_id = $1 AND p.id = $2"))
        .bind(tenant_id)
        .bind(id)
        .fetch_optional(pool)
        .await?)
}

pub struct NewProduct {
    pub category_id: Option<Uuid>,
    pub sku: String,
    pub name: String,
    pub unit: Option<String>,
    pub cost_price: i64,
    pub sale_price: i64,
    pub is_retail: bool,
    pub sell_comm_type: String,
    pub sell_comm_value: i64,
}

pub async fn insert(pool: &PgPool, tenant_id: Uuid, p: NewProduct) -> AppResult<Product> {
    Ok(sqlx::query_as::<_, Product>(sqlf!(
        "INSERT INTO products AS p (id, tenant_id, category_id, sku, name, unit, cost_price, sale_price, is_retail, sell_comm_type, sell_comm_value) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING {COLS}"
    ))
    .bind(Uuid::now_v7())
    .bind(tenant_id)
    .bind(p.category_id)
    .bind(p.sku)
    .bind(p.name)
    .bind(p.unit)
    .bind(p.cost_price)
    .bind(p.sale_price)
    .bind(p.is_retail)
    .bind(p.sell_comm_type)
    .bind(p.sell_comm_value)
    .fetch_one(pool)
    .await?)
}

pub async fn update(pool: &PgPool, tenant_id: Uuid, id: Uuid, u: UpdateProduct) -> AppResult<Option<Product>> {
    let mut qb = QueryBuilder::<Postgres>::new("UPDATE products AS p SET ");
    let mut sep = qb.separated(", ");
    sep.push("name = p.name");
    if let Some(v) = u.category_id {
        sep.push("category_id = ").push_bind_unseparated(v);
    }
    if let Some(v) = u.sku {
        sep.push("sku = ").push_bind_unseparated(v);
    }
    if let Some(v) = u.name {
        sep.push("name = ").push_bind_unseparated(v);
    }
    if let Some(v) = u.unit {
        sep.push("unit = ").push_bind_unseparated(v);
    }
    if let Some(v) = u.cost_price {
        sep.push("cost_price = ").push_bind_unseparated(v);
    }
    if let Some(v) = u.sale_price {
        sep.push("sale_price = ").push_bind_unseparated(v);
    }
    if let Some(v) = u.is_retail {
        sep.push("is_retail = ").push_bind_unseparated(v);
    }
    if let Some(v) = u.sell_comm_type {
        sep.push("sell_comm_type = ").push_bind_unseparated(v);
    }
    if let Some(v) = u.sell_comm_value {
        sep.push("sell_comm_value = ").push_bind_unseparated(v);
    }
    if let Some(v) = u.is_active {
        sep.push("is_active = ").push_bind_unseparated(v);
    }
    qb.push(" WHERE p.tenant_id = ")
        .push_bind(tenant_id)
        .push(" AND p.id = ")
        .push_bind(id)
        .push(" RETURNING ")
        .push(COLS);
    Ok(qb.build_query_as::<Product>().fetch_optional(pool).await?)
}

pub async fn category_kind(pool: &PgPool, tenant_id: Uuid, id: Uuid) -> AppResult<Option<String>> {
    Ok(sqlx::query_scalar("SELECT kind FROM categories WHERE tenant_id = $1 AND id = $2")
        .bind(tenant_id)
        .bind(id)
        .fetch_optional(pool)
        .await?)
}

/// How many of `ids` are products of this tenant.
pub async fn count_owned(conn: &mut PgConnection, tenant_id: Uuid, ids: &[Uuid]) -> AppResult<i64> {
    Ok(sqlx::query_scalar("SELECT COUNT(*) FROM products WHERE tenant_id = $1 AND id = ANY($2)")
        .bind(tenant_id)
        .bind(ids)
        .fetch_one(conn)
        .await?)
}

pub async fn materials(pool: &PgPool, service_id: Uuid) -> AppResult<Vec<Material>> {
    Ok(sqlx::query_as::<_, Material>(
        "SELECT m.product_id, p.name AS product_name, p.unit, m.quantity::float8 AS quantity \
         FROM service_materials m JOIN products p ON p.id = m.product_id \
         WHERE m.service_id = $1 ORDER BY p.name",
    )
    .bind(service_id)
    .fetch_all(pool)
    .await?)
}

pub async fn levels(pool: &PgPool, tenant_id: Uuid, branch_id: Uuid) -> AppResult<Vec<StockLevel>> {
    Ok(sqlx::query_as::<_, StockLevel>(
        "SELECT p.id AS product_id, p.sku, p.name, p.unit, p.cost_price, p.sale_price, p.is_retail, \
                COALESCE(sl.qty, 0)::float8 AS qty, round(COALESCE(sl.qty, 0) * p.cost_price)::int8 AS value \
         FROM products p LEFT JOIN stock_levels sl ON sl.product_id = p.id AND sl.branch_id = $2 \
         WHERE p.tenant_id = $1 AND (p.is_active OR COALESCE(sl.qty, 0) <> 0) \
         ORDER BY p.name",
    )
    .bind(tenant_id)
    .bind(branch_id)
    .fetch_all(pool)
    .await?)
}

/// Current stock in thousandths, with the cache row locked for the rest of
/// the transaction.
pub async fn lock_level(conn: &mut PgConnection, branch_id: Uuid, product_id: Uuid) -> AppResult<i64> {
    sqlx::query("INSERT INTO stock_levels (branch_id, product_id, qty) VALUES ($1, $2, 0) ON CONFLICT DO NOTHING")
        .bind(branch_id)
        .bind(product_id)
        .execute(&mut *conn)
        .await?;
    Ok(sqlx::query_scalar(
        "SELECT round(qty * 1000)::int8 FROM stock_levels WHERE branch_id = $1 AND product_id = $2 FOR UPDATE",
    )
    .bind(branch_id)
    .bind(product_id)
    .fetch_one(conn)
    .await?)
}

pub async fn movements(pool: &PgPool, tenant_id: Uuid, q: &MovementQuery) -> AppResult<Vec<Movement>> {
    Ok(sqlx::query_as::<_, Movement>(
        "SELECT m.id, m.product_id, p.name AS product_name, p.unit, m.qty::float8 AS qty, m.reason, \
                m.ref_type, m.ref_id, i.code AS ref_code, m.unit_cost, u.username AS created_by_name, m.created_at \
         FROM stock_movements m \
         JOIN products p ON p.id = m.product_id \
         LEFT JOIN invoices i ON i.id = m.ref_id AND m.ref_type IN ('invoice', 'invoice_void') \
         LEFT JOIN users u ON u.id = m.created_by \
         WHERE p.tenant_id = $1 AND m.branch_id = $2 AND ($3::uuid IS NULL OR m.product_id = $3) \
           AND m.created_at >= $4 AND m.created_at < $5 \
         ORDER BY m.created_at DESC, m.id DESC LIMIT 1000",
    )
    .bind(tenant_id)
    .bind(q.branch_id)
    .bind(q.product_id)
    .bind(q.from)
    .bind(q.to)
    .fetch_all(pool)
    .await?)
}
