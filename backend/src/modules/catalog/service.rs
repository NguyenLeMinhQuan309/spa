use sqlx::PgPool;
use uuid::Uuid;

use super::{
    dto::{Category, CreateCategory, CreateService, Service, ServiceQuery, UpdateService},
    repo::{self, NewService},
};
use crate::{
    error::{AppError, AppResult},
    util::required,
};

pub async fn list_categories(
    pool: &PgPool,
    tenant_id: Uuid,
    kind: Option<String>,
) -> AppResult<Vec<Category>> {
    if let Some(k) = &kind {
        check_kind(k)?;
    }
    repo::list_categories(pool, tenant_id, kind.as_deref()).await
}

pub async fn create_category(
    pool: &PgPool,
    tenant_id: Uuid,
    c: CreateCategory,
) -> AppResult<Category> {
    check_kind(&c.kind)?;
    repo::insert_category(pool, tenant_id, &c.kind, &required(&c.name, "name")?).await
}

pub async fn list_services(
    pool: &PgPool,
    tenant_id: Uuid,
    q: ServiceQuery,
) -> AppResult<Vec<Service>> {
    repo::list_services(pool, tenant_id, q.category_id, q.include_inactive).await
}

pub async fn get_service(pool: &PgPool, tenant_id: Uuid, id: Uuid) -> AppResult<Service> {
    repo::get_service(pool, tenant_id, id)
        .await?
        .ok_or(AppError::NotFound)
}

pub async fn create_service(
    pool: &PgPool,
    tenant_id: Uuid,
    s: CreateService,
) -> AppResult<Service> {
    let perform_comm_type = s.perform_comm_type.unwrap_or_else(|| "percent".into());
    let sell_comm_type = s.sell_comm_type.unwrap_or_else(|| "percent".into());
    check_price_duration(Some(s.price), Some(s.duration_min))?;
    check_commission(&perform_comm_type, s.perform_comm_value)?;
    check_commission(&sell_comm_type, s.sell_comm_value)?;
    if let Some(cat) = s.category_id {
        check_service_category(pool, tenant_id, cat).await?;
    }
    repo::insert_service(
        pool,
        tenant_id,
        NewService {
            category_id: s.category_id,
            name: required(&s.name, "name")?,
            price: s.price,
            duration_min: s.duration_min,
            perform_comm_type,
            perform_comm_value: s.perform_comm_value,
            sell_comm_type,
            sell_comm_value: s.sell_comm_value,
        },
    )
    .await
}

pub async fn update_service(
    pool: &PgPool,
    tenant_id: Uuid,
    id: Uuid,
    mut u: UpdateService,
) -> AppResult<Service> {
    if let Some(name) = &u.name {
        u.name = Some(required(name, "name")?);
    }
    check_price_duration(u.price, u.duration_min)?;
    if let Some(Some(cat)) = u.category_id {
        check_service_category(pool, tenant_id, cat).await?;
    }
    // Commission type and value are validated as a pair, using stored values
    // for whichever one the request leaves out.
    if u.perform_comm_type.is_some()
        || u.perform_comm_value.is_some()
        || u.sell_comm_type.is_some()
        || u.sell_comm_value.is_some()
    {
        let cur = get_service(pool, tenant_id, id).await?;
        let ty = u.perform_comm_type.clone().unwrap_or(cur.perform_comm_type);
        check_commission(&ty, u.perform_comm_value.unwrap_or(cur.perform_comm_value))?;
        let ty = u.sell_comm_type.clone().unwrap_or(cur.sell_comm_type);
        check_commission(&ty, u.sell_comm_value.unwrap_or(cur.sell_comm_value))?;
    }
    repo::update_service(pool, tenant_id, id, u)
        .await?
        .ok_or(AppError::NotFound)
}

fn check_kind(kind: &str) -> AppResult<()> {
    match kind {
        "service" | "product" => Ok(()),
        _ => Err(AppError::bad("kind must be 'service' or 'product'")),
    }
}

fn check_price_duration(price: Option<i64>, duration_min: Option<i32>) -> AppResult<()> {
    if price.is_some_and(|p| p < 0) {
        return Err(AppError::bad("price must be >= 0"));
    }
    if duration_min.is_some_and(|d| !(1..=24 * 60).contains(&d)) {
        return Err(AppError::bad("duration_min must be between 1 and 1440"));
    }
    Ok(())
}

/// Percent rates are in 0.01 % units (1500 = 15 %), so at most 10000.
pub fn check_commission(ty: &str, value: i64) -> AppResult<()> {
    match ty {
        "percent" if (0..=10_000).contains(&value) => Ok(()),
        "percent" => Err(AppError::bad(
            "percent commission must be between 0 and 10000 (0.01 % units)",
        )),
        "fixed" if value >= 0 => Ok(()),
        "fixed" => Err(AppError::bad("fixed commission must be >= 0")),
        _ => Err(AppError::bad(
            "commission_type must be 'percent' or 'fixed'",
        )),
    }
}

async fn check_service_category(pool: &PgPool, tenant_id: Uuid, id: Uuid) -> AppResult<()> {
    match repo::category_kind(pool, tenant_id, id).await?.as_deref() {
        Some("service") => Ok(()),
        Some(_) => Err(AppError::bad("category is not a service category")),
        None => Err(AppError::bad("category_id not found")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn commission_rules() {
        assert!(check_commission("percent", 1500).is_ok());
        assert!(check_commission("percent", 10_000).is_ok());
        assert!(check_commission("percent", 10_001).is_err());
        assert!(check_commission("fixed", 50_000).is_ok());
        assert!(check_commission("fixed", -1).is_err());
        assert!(check_commission("other", 0).is_err());
    }

    #[test]
    fn price_duration_rules() {
        assert!(check_price_duration(Some(0), Some(60)).is_ok());
        assert!(check_price_duration(Some(-1), None).is_err());
        assert!(check_price_duration(None, Some(0)).is_err());
        assert!(check_price_duration(None, None).is_ok());
    }
}
