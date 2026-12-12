//! Rooms / beds (phòng, giường). Rooms have no `tenant_id` column: tenant
//! ownership always goes through `branches`.

use axum::{Router, extract::State, http::StatusCode, routing::get};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    auth::CurrentUser,
    error::{AppError, AppResult},
    extract::{Json, Path, Query},
    modules::{Owned, ensure_owned},
    state::AppState,
    util::required,
};

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Room {
    pub id: Uuid,
    pub branch_id: Uuid,
    pub name: String,
    pub is_active: bool,
}

#[derive(Debug, Deserialize)]
pub struct RoomQuery {
    pub branch_id: Option<Uuid>,
    #[serde(default)]
    pub include_inactive: bool,
}

#[derive(Debug, Deserialize)]
pub struct CreateRoom {
    pub branch_id: Uuid,
    pub name: String,
}

#[derive(Debug, Deserialize)]
pub struct UpdateRoom {
    pub name: Option<String>,
    pub is_active: Option<bool>,
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/rooms", get(list).post(create))
        .route("/rooms/{id}", axum::routing::patch(update))
}

/// Any signed-in user may list rooms (the calendar needs them).
async fn list(
    State(st): State<AppState>,
    user: CurrentUser,
    Query(q): Query<RoomQuery>,
) -> AppResult<Json<Vec<Room>>> {
    let rows = sqlx::query_as::<_, Room>(
        "SELECT r.id, r.branch_id, r.name, r.is_active FROM rooms r \
         JOIN branches b ON b.id = r.branch_id \
         WHERE b.tenant_id = $1 AND ($2::uuid IS NULL OR r.branch_id = $2) AND ($3 OR r.is_active) \
         ORDER BY r.name",
    )
    .bind(user.tenant_id)
    .bind(q.branch_id)
    .bind(q.include_inactive)
    .fetch_all(&st.pool)
    .await?;
    Ok(Json(rows))
}

async fn create(
    State(st): State<AppState>,
    user: CurrentUser,
    Json(body): Json<CreateRoom>,
) -> AppResult<(StatusCode, Json<Room>)> {
    user.require("branch.manage")?;
    ensure_owned(&st.pool, Owned::Branch, body.branch_id, user.tenant_id).await?;
    let room = sqlx::query_as::<_, Room>(
        "INSERT INTO rooms (id, branch_id, name) VALUES ($1, $2, $3) RETURNING id, branch_id, name, is_active",
    )
    .bind(Uuid::now_v7())
    .bind(body.branch_id)
    .bind(required(&body.name, "name")?)
    .fetch_one(&st.pool)
    .await?;
    Ok((StatusCode::CREATED, Json(room)))
}

async fn update(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateRoom>,
) -> AppResult<Json<Room>> {
    user.require("branch.manage")?;
    let name = match &body.name {
        Some(n) => Some(required(n, "name")?),
        None => None,
    };
    let room = sqlx::query_as::<_, Room>(
        "UPDATE rooms r SET name = COALESCE($3, r.name), is_active = COALESCE($4, r.is_active) \
         FROM branches b \
         WHERE r.id = $1 AND b.id = r.branch_id AND b.tenant_id = $2 \
         RETURNING r.id, r.branch_id, r.name, r.is_active",
    )
    .bind(id)
    .bind(user.tenant_id)
    .bind(name)
    .bind(body.is_active)
    .fetch_optional(&st.pool)
    .await?
    .ok_or(AppError::NotFound)?;
    Ok(Json(room))
}
