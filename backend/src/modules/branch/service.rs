use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use uuid::Uuid;

use crate::{
    error::{AppError, AppResult},
    util::{normalize_phone, optional, required},
};

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Branch {
    pub id: Uuid,
    pub name: String,
    pub address: Option<String>,
    pub phone: Option<String>,
    pub timezone: String,
    pub is_active: bool,
}

#[derive(Debug, Deserialize)]
pub struct CreateBranch {
    pub name: String,
    pub address: Option<String>,
    pub phone: Option<String>,
    pub timezone: Option<String>,
}

const COLS: &str = "id, name, address, phone, timezone, is_active";

pub async fn list(pool: &PgPool, tenant_id: Uuid) -> AppResult<Vec<Branch>> {
    Ok(sqlx::query_as::<_, Branch>(sqlf!(
        "SELECT {COLS} FROM branches WHERE tenant_id = $1 ORDER BY name"
    ))
    .bind(tenant_id)
    .fetch_all(pool)
    .await?)
}

pub async fn create(pool: &PgPool, tenant_id: Uuid, b: CreateBranch) -> AppResult<Branch> {
    let timezone = optional(b.timezone).unwrap_or_else(|| "Asia/Ho_Chi_Minh".into());
    // Let Postgres validate the IANA zone name.
    let valid: bool =
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = $1)")
            .bind(&timezone)
            .fetch_one(pool)
            .await?;
    if !valid {
        return Err(AppError::bad("unknown timezone"));
    }
    Ok(sqlx::query_as::<_, Branch>(sqlf!(
        "INSERT INTO branches (id, tenant_id, name, address, phone, timezone) VALUES ($1, $2, $3, $4, $5, $6) RETURNING {COLS}"
    ))
    .bind(Uuid::now_v7())
    .bind(tenant_id)
    .bind(required(&b.name, "name")?)
    .bind(optional(b.address))
    .bind(normalize_phone(b.phone))
    .bind(timezone)
    .fetch_one(pool)
    .await?)
}
