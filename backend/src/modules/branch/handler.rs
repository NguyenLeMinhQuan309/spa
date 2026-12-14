use axum::{Router, extract::State, http::StatusCode, routing::{get, patch}};
use uuid::Uuid;

use super::service::{self, Branch, CreateBranch, UpdateBranch};
use crate::{auth::CurrentUser, error::AppResult, extract::{Json, Path}, state::AppState};

pub fn routes() -> Router<AppState> {
    Router::new().route("/branches", get(list).post(create)).route("/branches/{id}", patch(update))
}

/// Any signed-in user may list branches (needed to pick one in the UI).
async fn list(State(st): State<AppState>, user: CurrentUser) -> AppResult<Json<Vec<Branch>>> {
    Ok(Json(service::list(&st.pool, user.tenant_id).await?))
}

async fn create(
    State(st): State<AppState>,
    user: CurrentUser,
    Json(body): Json<CreateBranch>,
) -> AppResult<(StatusCode, Json<Branch>)> {
    user.require("branch.manage")?;
    Ok((
        StatusCode::CREATED,
        Json(service::create(&st.pool, user.tenant_id, body).await?),
    ))
}

async fn update(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateBranch>,
) -> AppResult<Json<Branch>> {
    user.require("branch.manage")?;
    Ok(Json(service::update(&st.pool, user.tenant_id, id, body).await?))
}
