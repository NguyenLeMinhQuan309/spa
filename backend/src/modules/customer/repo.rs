use sqlx::{PgPool, Postgres, QueryBuilder};
use uuid::Uuid;

use super::dto::{Customer, UpdateCustomer};
use crate::error::AppResult;

const COLS: &str = "id, code, full_name, phone, birthday, gender, skin_note, source, \
                    points, wallet_balance, photo_consent_at, created_at";

pub struct NewCustomer {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub code: String,
    pub full_name: String,
    pub phone: Option<String>,
    pub birthday: Option<time::Date>,
    pub gender: Option<String>,
    pub skin_note: Option<String>,
    pub source: Option<String>,
    pub photo_consent: bool,
}

pub async fn insert(pool: &PgPool, c: &NewCustomer) -> Result<Customer, sqlx::Error> {
    sqlx::query_as::<_, Customer>(sqlf!(
        "INSERT INTO customers (id, tenant_id, code, full_name, phone, birthday, gender, skin_note, source, photo_consent_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CASE WHEN $10 THEN now() END) RETURNING {COLS}"
    ))
    .bind(c.id)
    .bind(c.tenant_id)
    .bind(&c.code)
    .bind(&c.full_name)
    .bind(&c.phone)
    .bind(c.birthday)
    .bind(&c.gender)
    .bind(&c.skin_note)
    .bind(&c.source)
    .bind(c.photo_consent)
    .fetch_one(pool)
    .await
}

pub async fn get(pool: &PgPool, tenant_id: Uuid, id: Uuid) -> AppResult<Option<Customer>> {
    Ok(sqlx::query_as::<_, Customer>(sqlf!(
        "SELECT {COLS} FROM customers WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL"
    ))
    .bind(tenant_id)
    .bind(id)
    .fetch_optional(pool)
    .await?)
}

/// `like` must already be LIKE-escaped.
pub async fn search(
    pool: &PgPool,
    tenant_id: Uuid,
    q: Option<&str>,
    like: Option<&str>,
    limit: i64,
    offset: i64,
) -> AppResult<Vec<Customer>> {
    Ok(sqlx::query_as::<_, Customer>(sqlf!(
        "SELECT {COLS} FROM customers \
         WHERE tenant_id = $1 AND deleted_at IS NULL \
           AND ($2::text IS NULL \
                OR full_name ILIKE '%' || $3 || '%' \
                OR phone LIKE $3 || '%' \
                OR code = $2) \
         ORDER BY created_at DESC LIMIT $4 OFFSET $5"
    ))
    .bind(tenant_id)
    .bind(q)
    .bind(like)
    .bind(limit)
    .bind(offset)
    .fetch_all(pool)
    .await?)
}

/// Applies only the fields present in `u` (already validated/normalized).
pub async fn update(
    pool: &PgPool,
    tenant_id: Uuid,
    id: Uuid,
    u: UpdateCustomer,
) -> AppResult<Option<Customer>> {
    let mut qb = QueryBuilder::<Postgres>::new("UPDATE customers SET ");
    let mut sep = qb.separated(", ");
    // A no-op assignment keeps the SQL valid when the body is empty.
    sep.push("full_name = full_name");
    if let Some(v) = u.full_name {
        sep.push("full_name = ").push_bind_unseparated(v);
    }
    if let Some(v) = u.phone {
        sep.push("phone = ").push_bind_unseparated(v);
    }
    if let Some(v) = u.birthday {
        sep.push("birthday = ").push_bind_unseparated(v);
    }
    if let Some(v) = u.gender {
        sep.push("gender = ").push_bind_unseparated(v);
    }
    if let Some(v) = u.skin_note {
        sep.push("skin_note = ").push_bind_unseparated(v);
    }
    if let Some(v) = u.source {
        sep.push("source = ").push_bind_unseparated(v);
    }
    match u.photo_consent {
        Some(true) => {
            sep.push("photo_consent_at = COALESCE(photo_consent_at, now())");
        }
        Some(false) => {
            sep.push("photo_consent_at = NULL");
        }
        None => {}
    }
    qb.push(" WHERE tenant_id = ")
        .push_bind(tenant_id)
        .push(" AND id = ")
        .push_bind(id)
        .push(" AND deleted_at IS NULL RETURNING ")
        .push(COLS);
    Ok(qb.build_query_as::<Customer>().fetch_optional(pool).await?)
}

pub async fn soft_delete(pool: &PgPool, tenant_id: Uuid, id: Uuid) -> AppResult<bool> {
    let r = sqlx::query("UPDATE customers SET deleted_at = now() WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL")
        .bind(tenant_id)
        .bind(id)
        .execute(pool)
        .await?;
    Ok(r.rows_affected() == 1)
}
