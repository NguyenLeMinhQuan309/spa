use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use uuid::Uuid;

use sqlx::{Postgres, QueryBuilder};

use crate::{
    error::{AppError, AppResult},
    util::{double_option, normalize_phone, optional, required},
};

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Branch {
    pub id: Uuid,
    pub name: String,
    pub address: Option<String>,
    pub phone: Option<String>,
    pub timezone: String,
    pub is_active: bool,
    /// Opening hours, `HH:MM`; online booking offers times inside them.
    pub open_time: String,
    pub close_time: String,
    pub online_booking: bool,
}

#[derive(Debug, Deserialize)]
pub struct CreateBranch {
    pub name: String,
    pub address: Option<String>,
    pub phone: Option<String>,
    pub timezone: Option<String>,
}

const COLS: &str = "id, name, address, phone, timezone, is_active, \
     to_char(open_time, 'HH24:MI') AS open_time, to_char(close_time, 'HH24:MI') AS close_time, online_booking";

/// PATCH body. Absent = unchanged; `null` clears address or phone.
#[derive(Debug, Deserialize)]
pub struct UpdateBranch {
    pub name: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    pub address: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    pub phone: Option<Option<String>>,
    pub open_time: Option<String>,
    pub close_time: Option<String>,
    pub online_booking: Option<bool>,
}

fn hhmm(v: &str) -> AppResult<String> {
    let ok = v.len() == 5
        && v.as_bytes()[2] == b':'
        && v[..2].parse::<u8>().is_ok_and(|h| h < 24)
        && v[3..].parse::<u8>().is_ok_and(|m| m < 60);
    if ok { Ok(v.to_string()) } else { Err(AppError::bad("times must be HH:MM")) }
}

pub async fn update(pool: &PgPool, tenant_id: Uuid, id: Uuid, u: UpdateBranch) -> AppResult<Branch> {
    let mut qb = QueryBuilder::<Postgres>::new("UPDATE branches SET ");
    let mut sep = qb.separated(", ");
    sep.push("id = id");
    if let Some(v) = u.name {
        sep.push("name = ").push_bind_unseparated(required(&v, "name")?);
    }
    if let Some(v) = u.address {
        sep.push("address = ").push_bind_unseparated(optional(v));
    }
    if let Some(v) = u.phone {
        sep.push("phone = ").push_bind_unseparated(normalize_phone(v));
    }
    if let Some(v) = u.open_time {
        sep.push("open_time = ").push_bind_unseparated(hhmm(&v)?).push_unseparated("::time");
    }
    if let Some(v) = u.close_time {
        sep.push("close_time = ").push_bind_unseparated(hhmm(&v)?).push_unseparated("::time");
    }
    if let Some(v) = u.online_booking {
        sep.push("online_booking = ").push_bind_unseparated(v);
    }
    qb.push(" WHERE id = ").push_bind(id).push(" AND tenant_id = ").push_bind(tenant_id);
    qb.push(" RETURNING ").push(COLS);
    qb.build_query_as::<Branch>().fetch_optional(pool).await.map_err(|e| match e {
        sqlx::Error::Database(db) if db.code().as_deref() == Some("23514") => AppError::bad("closing time must be after opening time"),
        e => e.into(),
    })?
    .ok_or(AppError::NotFound)
}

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
