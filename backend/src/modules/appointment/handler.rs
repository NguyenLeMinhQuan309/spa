use axum::{
    Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::{get, patch},
};
use uuid::Uuid;

use super::{
    dto::{
        Appointment, AppointmentQuery, AvailabilityQuery, CreateAppointment, StaffAvailability,
        UpdateAppointment, UpdateItem,
    },
    service,
};
use crate::{
    auth::CurrentUser,
    error::AppResult,
    extract::{Json, Path, Query},
    idem,
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/appointments", get(list).post(create))
        .route("/appointments/{id}", get(get_one).patch(update))
        .route("/appointments/{id}/items/{item_id}", patch(update_item))
        .route("/staff/availability", get(availability))
}

async fn list(
    State(st): State<AppState>,
    user: CurrentUser,
    Query(q): Query<AppointmentQuery>,
) -> AppResult<Json<Vec<Appointment>>> {
    user.require("appointment.view")?;
    Ok(Json(service::list(&st.pool, user.tenant_id, q).await?))
}

async fn get_one(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Appointment>> {
    user.require("appointment.view")?;
    Ok(Json(service::get(&st.pool, user.tenant_id, id).await?))
}

async fn availability(
    State(st): State<AppState>,
    user: CurrentUser,
    Query(q): Query<AvailabilityQuery>,
) -> AppResult<Json<Vec<StaffAvailability>>> {
    user.require("appointment.view")?;
    Ok(Json(service::availability(&st.pool, user.tenant_id, q).await?))
}

async fn create(
    State(st): State<AppState>,
    user: CurrentUser,
    headers: HeaderMap,
    Json(body): Json<CreateAppointment>,
) -> AppResult<(StatusCode, Json<serde_json::Value>)> {
    user.require("appointment.create")?;
    let key = idem::key(&headers)?;
    let out = service::create(&st.pool, &st.hub, &st.push, &user, key, body).await?;
    idem::respond(out, StatusCode::CREATED)
}

async fn update(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateAppointment>,
) -> AppResult<Json<Appointment>> {
    user.require("appointment.update")?;
    Ok(Json(service::update(&st.pool, &st.hub, &st.push, &user, id, body).await?))
}

async fn update_item(
    State(st): State<AppState>,
    user: CurrentUser,
    Path((id, item_id)): Path<(Uuid, Uuid)>,
    Json(body): Json<UpdateItem>,
) -> AppResult<Json<Appointment>> {
    user.require("appointment.update")?;
    Ok(Json(service::update_item(&st.pool, &st.hub, &st.push, &user, id, item_id, body).await?))
}
