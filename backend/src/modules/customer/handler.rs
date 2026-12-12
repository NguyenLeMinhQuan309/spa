use axum::{Router, extract::State, http::StatusCode, routing::get};
use uuid::Uuid;

use super::{
    dto::{CreateCustomer, Customer, CustomerQuery, UpdateCustomer},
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
        .route("/customers", get(list).post(create))
        .route("/customers/{id}", get(get_one).patch(update).delete(delete))
}

async fn list(
    State(st): State<AppState>,
    user: CurrentUser,
    Query(q): Query<CustomerQuery>,
) -> AppResult<Json<Vec<Customer>>> {
    user.require("customer.view")?;
    Ok(Json(service::list(&st.pool, user.tenant_id, q).await?))
}

async fn get_one(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Customer>> {
    user.require("customer.view")?;
    Ok(Json(service::get(&st.pool, user.tenant_id, id).await?))
}

async fn create(
    State(st): State<AppState>,
    user: CurrentUser,
    Json(body): Json<CreateCustomer>,
) -> AppResult<(StatusCode, Json<Customer>)> {
    user.require("customer.create")?;
    Ok((
        StatusCode::CREATED,
        Json(service::create(&st.pool, user.tenant_id, body).await?),
    ))
}

async fn update(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateCustomer>,
) -> AppResult<Json<Customer>> {
    user.require("customer.update")?;
    Ok(Json(
        service::update(&st.pool, user.tenant_id, id, body).await?,
    ))
}

async fn delete(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    user.require("customer.delete")?;
    service::delete(&st.pool, user.tenant_id, id).await?;
    Ok(StatusCode::NO_CONTENT)
}
