use axum::{Router, extract::State, http::StatusCode, routing::get};
use uuid::Uuid;

use super::{
    dto::{CreatePackage, CustomerPackage, CustomerPackageQuery, Package, PackageQuery, UpdatePackage, Wallet},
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
        .route("/packages", get(list).post(create))
        .route("/packages/{id}", get(get_one).patch(update))
        .route("/customers/{id}/packages", get(customer_packages))
        .route("/customers/{id}/wallet", get(wallet))
}

async fn list(State(st): State<AppState>, user: CurrentUser, Query(q): Query<PackageQuery>) -> AppResult<Json<Vec<Package>>> {
    user.require("service.view")?;
    Ok(Json(service::list(&st.pool, user.tenant_id, q.include_inactive).await?))
}

async fn get_one(State(st): State<AppState>, user: CurrentUser, Path(id): Path<Uuid>) -> AppResult<Json<Package>> {
    user.require("service.view")?;
    Ok(Json(service::get(&st.pool, user.tenant_id, id).await?))
}

async fn create(State(st): State<AppState>, user: CurrentUser, Json(body): Json<CreatePackage>) -> AppResult<(StatusCode, Json<Package>)> {
    user.require("service.manage")?;
    Ok((StatusCode::CREATED, Json(service::create(&st.pool, user.tenant_id, body).await?)))
}

async fn update(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdatePackage>,
) -> AppResult<Json<Package>> {
    user.require("service.manage")?;
    Ok(Json(service::update(&st.pool, user.tenant_id, id, body).await?))
}

async fn customer_packages(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Query(q): Query<CustomerPackageQuery>,
) -> AppResult<Json<Vec<CustomerPackage>>> {
    user.require("customer.view")?;
    Ok(Json(service::customer_packages(&st.pool, user.tenant_id, id, q.active_only).await?))
}

async fn wallet(State(st): State<AppState>, user: CurrentUser, Path(id): Path<Uuid>) -> AppResult<Json<Wallet>> {
    user.require("customer.view")?;
    Ok(Json(service::wallet(&st.pool, user.tenant_id, id).await?))
}
