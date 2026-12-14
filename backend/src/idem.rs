//! `Idempotency-Key` support for write requests that may be retried (POS
//! checkout, saving an appointment from a phone). The key is stored as
//! `<user_id>:<key>` in `idempotency_keys` inside the request's own
//! transaction, so a repeat returns the stored response instead of writing
//! twice.

use axum::http::{HeaderMap, StatusCode};
use serde::Serialize;
use sqlx::PgConnection;
use uuid::Uuid;

use crate::{
    error::{AppError, AppResult},
    extract::Json,
};

pub enum Outcome<T> {
    Done(T),
    /// Same key seen before: the stored response.
    Replayed(serde_json::Value),
}

/// Optional `Idempotency-Key` header (1–100 chars).
pub fn key(headers: &HeaderMap) -> AppResult<Option<String>> {
    match headers.get("idempotency-key") {
        None => Ok(None),
        Some(v) => {
            let s = v
                .to_str()
                .map_err(|_| AppError::bad("invalid Idempotency-Key"))?
                .trim();
            if s.is_empty() || s.len() > 100 {
                return Err(AppError::bad("Idempotency-Key must be 1-100 characters"));
            }
            Ok(Some(s.to_string()))
        }
    }
}

/// Claims the key inside the caller's transaction. `Ok(Some(outcome))`
/// means the request already ran: return that instead of doing it again.
/// A concurrent request with the same key waits on the primary key until
/// the first one commits or rolls back.
pub async fn claim<T>(conn: &mut PgConnection, user_id: Uuid, key: Option<&str>) -> AppResult<Option<Outcome<T>>> {
    let Some(key) = key else { return Ok(None) };
    let full = format!("{user_id}:{key}");
    let inserted = sqlx::query(
        "INSERT INTO idempotency_keys (key, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
    )
    .bind(&full)
    .bind(user_id)
    .execute(&mut *conn)
    .await?
    .rows_affected();
    if inserted == 1 {
        return Ok(None);
    }
    let resp: Option<serde_json::Value> =
        sqlx::query_scalar("SELECT response FROM idempotency_keys WHERE key = $1")
            .bind(&full)
            .fetch_one(conn)
            .await?;
    match resp {
        Some(v) => Ok(Some(Outcome::Replayed(v))),
        None => Err(AppError::Conflict(
            "a request with this Idempotency-Key is still in progress".into(),
        )),
    }
}

/// The stored response of a finished request with this key, if any. For
/// handlers that validate against current state before claiming, so a retry
/// is answered before it fails that check.
pub async fn stored(pool: &sqlx::PgPool, owner: Uuid, key: Option<&str>) -> AppResult<Option<serde_json::Value>> {
    let Some(key) = key else { return Ok(None) };
    Ok(sqlx::query_scalar::<_, Option<serde_json::Value>>("SELECT response FROM idempotency_keys WHERE key = $1")
        .bind(format!("{owner}:{key}"))
        .fetch_optional(pool)
        .await?
        .flatten())
}

/// Stores the response for a claimed key (same transaction).
pub async fn store<T: Serialize>(conn: &mut PgConnection, user_id: Uuid, key: Option<&str>, response: &T) -> AppResult<()> {
    let Some(key) = key else { return Ok(()) };
    let v = serde_json::to_value(response).map_err(|e| AppError::Internal(e.to_string()))?;
    sqlx::query("UPDATE idempotency_keys SET response = $2 WHERE key = $1")
        .bind(format!("{user_id}:{key}"))
        .bind(v)
        .execute(conn)
        .await?;
    Ok(())
}

/// HTTP response: `status` for a fresh result, 200 for a replay.
pub fn respond<T: Serialize>(out: Outcome<T>, status: StatusCode) -> AppResult<(StatusCode, Json<serde_json::Value>)> {
    match out {
        Outcome::Done(v) => {
            let v = serde_json::to_value(v).map_err(|e| AppError::Internal(e.to_string()))?;
            Ok((status, Json(v)))
        }
        Outcome::Replayed(v) => Ok((StatusCode::OK, Json(v))),
    }
}
