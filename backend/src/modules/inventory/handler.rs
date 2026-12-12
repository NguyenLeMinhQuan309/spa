use axum::{
    Router,
    extract::State,
    http::StatusCode,
    routing::{get, post},
};
use uuid::Uuid;

use super::{
    dto::{
        AdjustIn, BranchQuery, CreateProduct, DocResult, Material, MaterialIn, Movement,
        MovementQuery, Product, ProductQuery, ProductWithStock, ReceiptIn, StockLevel,
        UpdateProduct,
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
        .route("/products", get(list).post(create))
        .route("/products/{id}", get(get_one).patch(update))
        .route("/services/{id}/materials", get(materials).put(set_materials))
        .route("/inventory/levels", get(levels))
        .route("/inventory/movements", get(movements))
        .route("/inventory/receipts", post(receive))
        .route("/inventory/adjust", post(adjust))
}

/// Products are part of the catalog: same permissions as services.
async fn list(
    State(st): State<AppState>,
    user: CurrentUser,
    Query(q): Query<ProductQuery>,
) -> AppResult<Json<Vec<ProductWithStock>>> {
    user.require("service.view")?;
    Ok(Json(service::list(&st.pool, user.tenant_id, q).await?))
}

async fn get_one(State(st): State<AppState>, user: CurrentUser, Path(id): Path<Uuid>) -> AppResult<Json<Product>> {
    user.require("service.view")?;
    Ok(Json(service::get(&st.pool, user.tenant_id, id).await?))
}

async fn create(
    State(st): State<AppState>,
    user: CurrentUser,
    Json(body): Json<CreateProduct>,
) -> AppResult<(StatusCode, Json<Product>)> {
    user.require("service.manage")?;
    Ok((StatusCode::CREATED, Json(service::create(&st.pool, user.tenant_id, body).await?)))
}

async fn update(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(body): Json<UpdateProduct>,
) -> AppResult<Json<Product>> {
    user.require("service.manage")?;
    Ok(Json(service::update(&st.pool, user.tenant_id, id, body).await?))
}

async fn materials(State(st): State<AppState>, user: CurrentUser, Path(id): Path<Uuid>) -> AppResult<Json<Vec<Material>>> {
    user.require("service.view")?;
    Ok(Json(service::materials(&st.pool, user.tenant_id, id).await?))
}

async fn set_materials(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(body): Json<Vec<MaterialIn>>,
) -> AppResult<Json<Vec<Material>>> {
    user.require("service.manage")?;
    Ok(Json(service::set_materials(&st.pool, user.tenant_id, id, body).await?))
}

async fn levels(State(st): State<AppState>, user: CurrentUser, Query(q): Query<BranchQuery>) -> AppResult<Json<Vec<StockLevel>>> {
    user.require("inventory.view")?;
    Ok(Json(service::levels(&st.pool, user.tenant_id, q.branch_id).await?))
}

async fn movements(State(st): State<AppState>, user: CurrentUser, Query(q): Query<MovementQuery>) -> AppResult<Json<Vec<Movement>>> {
    user.require("inventory.view")?;
    Ok(Json(service::movements(&st.pool, user.tenant_id, q).await?))
}

async fn receive(State(st): State<AppState>, user: CurrentUser, Json(body): Json<ReceiptIn>) -> AppResult<(StatusCode, Json<DocResult>)> {
    user.require("inventory.manage")?;
    Ok((StatusCode::CREATED, Json(service::receive(&st.pool, &user, body).await?)))
}

async fn adjust(State(st): State<AppState>, user: CurrentUser, Json(body): Json<AdjustIn>) -> AppResult<(StatusCode, Json<DocResult>)> {
    user.require("inventory.manage")?;
    Ok((StatusCode::CREATED, Json(service::adjust(&st.pool, &user, body).await?)))
}
