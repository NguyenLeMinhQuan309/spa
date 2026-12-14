use sqlx::{PgPool, Postgres, QueryBuilder};
use uuid::Uuid;

use super::dto::{Category, Service, UpdateService};
use crate::error::AppResult;

const SERVICE_COLS: &str =
    "id, category_id, name, price, duration_min, perform_comm_type, perform_comm_value, sell_comm_type, sell_comm_value, is_active, online_booking";

pub async fn list_categories(
    pool: &PgPool,
    tenant_id: Uuid,
    kind: Option<&str>,
) -> AppResult<Vec<Category>> {
    Ok(sqlx::query_as::<_, Category>(
        "SELECT id, kind, name FROM categories WHERE tenant_id = $1 AND ($2::text IS NULL OR kind = $2) ORDER BY kind, name",
    )
    .bind(tenant_id)
    .bind(kind)
    .fetch_all(pool)
    .await?)
}

pub async fn insert_category(
    pool: &PgPool,
    tenant_id: Uuid,
    kind: &str,
    name: &str,
) -> AppResult<Category> {
    Ok(sqlx::query_as::<_, Category>(
        "INSERT INTO categories (id, tenant_id, kind, name) VALUES ($1, $2, $3, $4) RETURNING id, kind, name",
    )
    .bind(Uuid::now_v7())
    .bind(tenant_id)
    .bind(kind)
    .bind(name)
    .fetch_one(pool)
    .await?)
}

pub async fn category_kind(pool: &PgPool, tenant_id: Uuid, id: Uuid) -> AppResult<Option<String>> {
    Ok(
        sqlx::query_scalar("SELECT kind FROM categories WHERE tenant_id = $1 AND id = $2")
            .bind(tenant_id)
            .bind(id)
            .fetch_optional(pool)
            .await?,
    )
}

pub async fn list_services(
    pool: &PgPool,
    tenant_id: Uuid,
    category_id: Option<Uuid>,
    include_inactive: bool,
) -> AppResult<Vec<Service>> {
    Ok(sqlx::query_as::<_, Service>(sqlf!(
        "SELECT {SERVICE_COLS} FROM services \
         WHERE tenant_id = $1 AND ($2::uuid IS NULL OR category_id = $2) AND ($3 OR is_active) \
         ORDER BY name"
    ))
    .bind(tenant_id)
    .bind(category_id)
    .bind(include_inactive)
    .fetch_all(pool)
    .await?)
}

pub async fn get_service(pool: &PgPool, tenant_id: Uuid, id: Uuid) -> AppResult<Option<Service>> {
    Ok(sqlx::query_as::<_, Service>(sqlf!(
        "SELECT {SERVICE_COLS} FROM services WHERE tenant_id = $1 AND id = $2"
    ))
    .bind(tenant_id)
    .bind(id)
    .fetch_optional(pool)
    .await?)
}

pub struct NewService {
    pub category_id: Option<Uuid>,
    pub name: String,
    pub price: i64,
    pub duration_min: i32,
    pub perform_comm_type: String,
    pub perform_comm_value: i64,
    pub sell_comm_type: String,
    pub sell_comm_value: i64,
}

pub async fn insert_service(pool: &PgPool, tenant_id: Uuid, s: NewService) -> AppResult<Service> {
    Ok(sqlx::query_as::<_, Service>(sqlf!(
        "INSERT INTO services (id, tenant_id, category_id, name, price, duration_min, perform_comm_type, perform_comm_value, sell_comm_type, sell_comm_value) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING {SERVICE_COLS}"
    ))
    .bind(Uuid::now_v7())
    .bind(tenant_id)
    .bind(s.category_id)
    .bind(s.name)
    .bind(s.price)
    .bind(s.duration_min)
    .bind(s.perform_comm_type)
    .bind(s.perform_comm_value)
    .bind(s.sell_comm_type)
    .bind(s.sell_comm_value)
    .fetch_one(pool)
    .await?)
}

pub async fn update_service(
    pool: &PgPool,
    tenant_id: Uuid,
    id: Uuid,
    u: UpdateService,
) -> AppResult<Option<Service>> {
    let mut qb = QueryBuilder::<Postgres>::new("UPDATE services SET ");
    let mut sep = qb.separated(", ");
    sep.push("name = name");
    if let Some(v) = u.category_id {
        sep.push("category_id = ").push_bind_unseparated(v);
    }
    if let Some(v) = u.name {
        sep.push("name = ").push_bind_unseparated(v);
    }
    if let Some(v) = u.price {
        sep.push("price = ").push_bind_unseparated(v);
    }
    if let Some(v) = u.duration_min {
        sep.push("duration_min = ").push_bind_unseparated(v);
    }
    if let Some(v) = u.perform_comm_type {
        sep.push("perform_comm_type = ").push_bind_unseparated(v);
    }
    if let Some(v) = u.perform_comm_value {
        sep.push("perform_comm_value = ").push_bind_unseparated(v);
    }
    if let Some(v) = u.sell_comm_type {
        sep.push("sell_comm_type = ").push_bind_unseparated(v);
    }
    if let Some(v) = u.sell_comm_value {
        sep.push("sell_comm_value = ").push_bind_unseparated(v);
    }
    if let Some(v) = u.online_booking {
        sep.push("online_booking = ").push_bind_unseparated(v);
    }
    if let Some(v) = u.is_active {
        sep.push("is_active = ").push_bind_unseparated(v);
    }
    qb.push(" WHERE tenant_id = ")
        .push_bind(tenant_id)
        .push(" AND id = ")
        .push_bind(id)
        .push(" RETURNING ")
        .push(SERVICE_COLS);
    Ok(qb.build_query_as::<Service>().fetch_optional(pool).await?)
}
