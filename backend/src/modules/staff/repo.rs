use sqlx::{PgPool, Postgres, QueryBuilder};
use uuid::Uuid;

use super::dto::{CreateStaff, Staff, UpdateStaff};
use crate::error::AppResult;

const COLS: &str = "id, branch_id, user_id, full_name, phone, position, base_salary, is_active, online_booking";

pub async fn list(
    pool: &PgPool,
    tenant_id: Uuid,
    branch_id: Option<Uuid>,
    include_inactive: bool,
) -> AppResult<Vec<Staff>> {
    Ok(sqlx::query_as::<_, Staff>(sqlf!(
        "SELECT {COLS} FROM staff \
         WHERE tenant_id = $1 AND ($2::uuid IS NULL OR branch_id = $2) AND ($3 OR is_active) \
         ORDER BY full_name"
    ))
    .bind(tenant_id)
    .bind(branch_id)
    .bind(include_inactive)
    .fetch_all(pool)
    .await?)
}

pub async fn get(pool: &PgPool, tenant_id: Uuid, id: Uuid) -> AppResult<Option<Staff>> {
    Ok(sqlx::query_as::<_, Staff>(sqlf!(
        "SELECT {COLS} FROM staff WHERE tenant_id = $1 AND id = $2"
    ))
    .bind(tenant_id)
    .bind(id)
    .fetch_optional(pool)
    .await?)
}

/// `s` must already be validated and normalized.
pub async fn insert(pool: &PgPool, tenant_id: Uuid, s: CreateStaff) -> AppResult<Staff> {
    Ok(sqlx::query_as::<_, Staff>(sqlf!(
        "INSERT INTO staff (id, tenant_id, branch_id, user_id, full_name, phone, position, base_salary) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING {COLS}"
    ))
    .bind(Uuid::now_v7())
    .bind(tenant_id)
    .bind(s.branch_id)
    .bind(s.user_id)
    .bind(s.full_name)
    .bind(s.phone)
    .bind(s.position)
    .bind(s.base_salary)
    .fetch_one(pool)
    .await?)
}

pub async fn update(
    pool: &PgPool,
    tenant_id: Uuid,
    id: Uuid,
    u: UpdateStaff,
) -> AppResult<Option<Staff>> {
    let mut qb = QueryBuilder::<Postgres>::new("UPDATE staff SET ");
    let mut sep = qb.separated(", ");
    sep.push("full_name = full_name");
    if let Some(v) = u.branch_id {
        sep.push("branch_id = ").push_bind_unseparated(v);
    }
    if let Some(v) = u.user_id {
        sep.push("user_id = ").push_bind_unseparated(v);
    }
    if let Some(v) = u.full_name {
        sep.push("full_name = ").push_bind_unseparated(v);
    }
    if let Some(v) = u.phone {
        sep.push("phone = ").push_bind_unseparated(v);
    }
    if let Some(v) = u.position {
        sep.push("position = ").push_bind_unseparated(v);
    }
    if let Some(v) = u.base_salary {
        sep.push("base_salary = ").push_bind_unseparated(v);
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
        .push(COLS);
    Ok(qb.build_query_as::<Staff>().fetch_optional(pool).await?)
}
