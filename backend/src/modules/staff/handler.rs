use axum::{Router, extract::State, http::StatusCode, routing::get};
use uuid::Uuid;

use super::{
    dto::{CreateStaff, Staff, StaffQuery, UpdateStaff},
    service,
};
use crate::{
    auth::CurrentUser,
    error::AppResult,
    extract::{Json, Path, Query},
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/staff", get(list).post(create))
        .route("/staff/{id}", get(get_one).patch(update))
}

async fn list(
    State(st): State<AppState>,
    user: CurrentUser,
    Query(q): Query<StaffQuery>,
) -> AppResult<Json<Vec<Staff>>> {
    // Booking needs the list of performers, so appointment.view is enough
    // to list them (contact details are redacted for such callers).
    if !user.can("appointment.view") {
        user.require("staff.view")?;
    }
    Ok(Json(service::list(&st.pool, &user, q).await?))
}

async fn get_one(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Staff>> {
    user.require("staff.view")?;
    Ok(Json(service::get(&st.pool, &user, id).await?))
}

async fn create(
    State(st): State<AppState>,
    user: CurrentUser,
    Json(body): Json<CreateStaff>,
) -> AppResult<(StatusCode, Json<Staff>)> {
    user.require("staff.manage")?;
    Ok((
        StatusCode::CREATED,
        Json(service::create(&st.pool, user.tenant_id, body).await?),
    ))
}

async fn update(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateStaff>,
) -> AppResult<Json<Staff>> {
    user.require("staff.manage")?;
    Ok(Json(
        service::update(&st.pool, user.tenant_id, id, body).await?,
    ))
}
