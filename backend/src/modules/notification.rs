//! In-app notifications of the signed-in user (§10.7): new / moved /
//! cancelled appointments, reminders, shift check-out. Rows are written by
//! `Push`; the badge is updated live over the WebSocket.

use axum::{
    Router,
    extract::State,
    http::StatusCode,
    routing::{get, patch, post},
};
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::{
    auth::CurrentUser,
    error::{AppError, AppResult},
    extract::{Json, Path, Query},
    state::AppState,
};

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Notification {
    pub id: Uuid,
    pub kind: String,
    pub title: String,
    pub body: Option<String>,
    /// `{ "url": "/appointments/…" }`: where a tap leads.
    pub payload: Option<serde_json::Value>,
    #[serde(with = "time::serde::rfc3339::option")]
    pub read_at: Option<OffsetDateTime>,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
}

#[derive(Debug, Deserialize)]
pub struct ListQuery {
    #[serde(default)]
    pub unread: bool,
    /// Page size (1–100, default 50).
    pub limit: Option<i64>,
    /// Cursor: id of the last notification of the previous page.
    pub before: Option<Uuid>,
}

#[derive(Debug, Serialize)]
pub struct Unread {
    pub unread: i64,
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/notifications", get(list))
        .route("/notifications/unread-count", get(unread))
        .route("/notifications/{id}/read", patch(read_one))
        .route("/notifications/read-all", post(read_all))
}

async fn list(State(st): State<AppState>, user: CurrentUser, Query(q): Query<ListQuery>) -> AppResult<Json<Vec<Notification>>> {
    let limit = q.limit.unwrap_or(50);
    if !(1..=100).contains(&limit) {
        return Err(AppError::bad("limit must be between 1 and 100"));
    }
    // Ids are UUID v7, so they sort by time.
    Ok(Json(
        sqlx::query_as::<_, Notification>(
            "SELECT id, kind, title, body, payload, read_at, created_at FROM notifications \
             WHERE user_id = $1 AND (NOT $2 OR read_at IS NULL) AND ($3::uuid IS NULL OR id < $3) \
             ORDER BY id DESC LIMIT $4",
        )
        .bind(user.user_id)
        .bind(q.unread)
        .bind(q.before)
        .bind(limit)
        .fetch_all(&st.pool)
        .await?,
    ))
}

async fn unread(State(st): State<AppState>, user: CurrentUser) -> AppResult<Json<Unread>> {
    let unread = sqlx::query_scalar("SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND read_at IS NULL")
        .bind(user.user_id)
        .fetch_one(&st.pool)
        .await?;
    Ok(Json(Unread { unread }))
}

async fn read_one(State(st): State<AppState>, user: CurrentUser, Path(id): Path<Uuid>) -> AppResult<StatusCode> {
    let n = sqlx::query("UPDATE notifications SET read_at = COALESCE(read_at, now()) WHERE id = $1 AND user_id = $2")
        .bind(id)
        .bind(user.user_id)
        .execute(&st.pool)
        .await?
        .rows_affected();
    if n == 0 {
        return Err(AppError::NotFound);
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn read_all(State(st): State<AppState>, user: CurrentUser) -> AppResult<StatusCode> {
    sqlx::query("UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL")
        .bind(user.user_id)
        .execute(&st.pool)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}
