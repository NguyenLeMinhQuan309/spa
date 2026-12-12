use std::collections::HashSet;

use sqlx::PgPool;
use uuid::Uuid;

use super::{
    dto::{CreatePackage, CustomerPackage, ItemIn, Package, UpdatePackage, Wallet},
    repo,
};
use crate::{
    error::{AppError, AppResult},
    modules::catalog::service::check_commission,
    util::required,
};

pub async fn list(pool: &PgPool, tenant_id: Uuid, include_inactive: bool) -> AppResult<Vec<Package>> {
    repo::list(pool, tenant_id, include_inactive, None).await
}

pub async fn get(pool: &PgPool, tenant_id: Uuid, id: Uuid) -> AppResult<Package> {
    repo::list(pool, tenant_id, true, Some(id))
        .await?
        .pop()
        .ok_or(AppError::NotFound)
}

pub async fn create(pool: &PgPool, tenant_id: Uuid, p: CreatePackage) -> AppResult<Package> {
    let name = required(&p.name, "name")?;
    check_fields(Some(p.price), p.validity_days)?;
    let comm_type = p.sell_comm_type.unwrap_or_else(|| "percent".into());
    check_commission(&comm_type, p.sell_comm_value)?;
    let mut tx = pool.begin().await?;
    check_items(&mut tx, tenant_id, &p.items).await?;
    let id = Uuid::now_v7();
    sqlx::query(
        "INSERT INTO packages (id, tenant_id, name, price, validity_days, sell_comm_type, sell_comm_value) \
         VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
        .bind(id)
        .bind(tenant_id)
        .bind(name)
        .bind(p.price)
        .bind(p.validity_days)
        .bind(comm_type)
        .bind(p.sell_comm_value)
        .execute(&mut *tx)
        .await?;
    repo::replace_items(&mut tx, id, &p.items).await?;
    tx.commit().await?;
    get(pool, tenant_id, id).await
}

pub async fn update(pool: &PgPool, tenant_id: Uuid, id: Uuid, u: UpdatePackage) -> AppResult<Package> {
    let name = u.name.as_deref().map(|n| required(n, "name")).transpose()?;
    check_fields(u.price, u.validity_days.flatten())?;
    if u.sell_comm_type.is_some() || u.sell_comm_value.is_some() {
        let cur = get(pool, tenant_id, id).await?;
        check_commission(
            u.sell_comm_type.as_deref().unwrap_or(&cur.sell_comm_type),
            u.sell_comm_value.unwrap_or(cur.sell_comm_value),
        )?;
    }
    let mut tx = pool.begin().await?;
    let n = sqlx::query(
        "UPDATE packages SET name = COALESCE($3, name), price = COALESCE($4, price), \
           validity_days = CASE WHEN $5 THEN $6 ELSE validity_days END, is_active = COALESCE($7, is_active), \
           sell_comm_type = COALESCE($8, sell_comm_type), sell_comm_value = COALESCE($9, sell_comm_value) \
         WHERE id = $1 AND tenant_id = $2",
    )
    .bind(id)
    .bind(tenant_id)
    .bind(name)
    .bind(u.price)
    .bind(u.validity_days.is_some())
    .bind(u.validity_days.flatten())
    .bind(u.is_active)
    .bind(&u.sell_comm_type)
    .bind(u.sell_comm_value)
    .execute(&mut *tx)
    .await?
    .rows_affected();
    if n == 0 {
        return Err(AppError::NotFound);
    }
    if let Some(items) = &u.items {
        check_items(&mut tx, tenant_id, items).await?;
        repo::replace_items(&mut tx, id, items).await?;
    }
    tx.commit().await?;
    get(pool, tenant_id, id).await
}

pub async fn customer_packages(pool: &PgPool, tenant_id: Uuid, customer_id: Uuid, active_only: bool) -> AppResult<Vec<CustomerPackage>> {
    if !repo::customer_exists(pool, tenant_id, customer_id).await? {
        return Err(AppError::NotFound);
    }
    repo::customer_packages(pool, customer_id, active_only).await
}

pub async fn wallet(pool: &PgPool, tenant_id: Uuid, customer_id: Uuid) -> AppResult<Wallet> {
    if !repo::customer_exists(pool, tenant_id, customer_id).await? {
        return Err(AppError::NotFound);
    }
    Ok(Wallet {
        balance: repo::wallet_balance(pool, customer_id).await?,
        transactions: repo::wallet_txs(pool, customer_id).await?,
    })
}

fn check_fields(price: Option<i64>, validity_days: Option<i32>) -> AppResult<()> {
    if price.is_some_and(|p| p < 0) {
        return Err(AppError::bad("price must be >= 0"));
    }
    if validity_days.is_some_and(|d| !(1..=3650).contains(&d)) {
        return Err(AppError::bad("validity_days must be between 1 and 3650"));
    }
    Ok(())
}

async fn check_items(conn: &mut sqlx::PgConnection, tenant_id: Uuid, items: &[ItemIn]) -> AppResult<()> {
    if items.is_empty() || items.len() > 30 {
        return Err(AppError::bad("a package needs between 1 and 30 services"));
    }
    let mut seen = HashSet::new();
    for it in items {
        if !(1..=1000).contains(&it.sessions) {
            return Err(AppError::bad("sessions must be between 1 and 1000"));
        }
        if !seen.insert(it.service_id) {
            return Err(AppError::bad("a service appears twice"));
        }
    }
    let ids: Vec<Uuid> = seen.into_iter().collect();
    if repo::services_owned(conn, tenant_id, &ids).await? != ids.len() as i64 {
        return Err(AppError::bad("service_id not found"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn field_rules() {
        assert!(check_fields(Some(0), Some(365)).is_ok());
        assert!(check_fields(Some(-1), None).is_err());
        assert!(check_fields(None, Some(0)).is_err());
    }
}
