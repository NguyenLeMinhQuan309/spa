use axum::{Router, extract::State, http::StatusCode, routing::get};
use uuid::Uuid;

use super::{
    dto::{
        Category, CategoryQuery, CreateCategory, CreateService, Service, ServiceQuery,
        UpdateService,
    },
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
        .route("/categories", get(list_categories).post(create_category))
        .route("/services", get(list_services).post(create_service))
        .route("/services/{id}", get(get_service).patch(update_service))
}

async fn list_categories(
    State(st): State<AppState>,
    user: CurrentUser,
    Query(q): Query<CategoryQuery>,
) -> AppResult<Json<Vec<Category>>> {
    user.require("service.view")?;
    Ok(Json(
        service::list_categories(&st.pool, user.tenant_id, q.kind).await?,
    ))
}

async fn create_category(
    State(st): State<AppState>,
    user: CurrentUser,
    Json(body): Json<CreateCategory>,
) -> AppResult<(StatusCode, Json<Category>)> {
    user.require("service.manage")?;
    Ok((
        StatusCode::CREATED,
        Json(service::create_category(&st.pool, user.tenant_id, body).await?),
    ))
}

async fn list_services(
    State(st): State<AppState>,
    user: CurrentUser,
    Query(q): Query<ServiceQuery>,
) -> AppResult<Json<Vec<Service>>> {
    user.require("service.view")?;
    Ok(Json(
        service::list_services(&st.pool, user.tenant_id, q).await?,
    ))
}

async fn get_service(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Service>> {
    user.require("service.view")?;
    Ok(Json(
        service::get_service(&st.pool, user.tenant_id, id).await?,
    ))
}

async fn create_service(
    State(st): State<AppState>,
    user: CurrentUser,
    Json(body): Json<CreateService>,
) -> AppResult<(StatusCode, Json<Service>)> {
    user.require("service.manage")?;
    Ok((
        StatusCode::CREATED,
        Json(service::create_service(&st.pool, user.tenant_id, body).await?),
    ))
}

async fn update_service(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateService>,
) -> AppResult<Json<Service>> {
    user.require("service.manage")?;
    Ok(Json(
        service::update_service(&st.pool, user.tenant_id, id, body).await?,
    ))
}
