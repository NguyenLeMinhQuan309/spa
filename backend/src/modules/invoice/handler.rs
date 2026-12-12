use axum::{
    Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::{get, post},
};
use uuid::Uuid;

use super::{
    dto::{AddPayments, CreateInvoice, Invoice, InvoiceQuery, VoidInvoice},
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
        .route("/invoices", get(list).post(create))
        .route("/invoices/{id}", get(get_one))
        .route("/invoices/{id}/payments", post(add_payments))
        .route("/invoices/{id}/void", post(void))
}

async fn list(
    State(st): State<AppState>,
    user: CurrentUser,
    Query(q): Query<InvoiceQuery>,
) -> AppResult<Json<Vec<Invoice>>> {
    user.require("invoice.view")?;
    Ok(Json(service::list(&st.pool, user.tenant_id, q).await?))
}

async fn get_one(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Invoice>> {
    user.require("invoice.view")?;
    Ok(Json(service::get(&st.pool, user.tenant_id, id).await?))
}

async fn create(
    State(st): State<AppState>,
    user: CurrentUser,
    headers: HeaderMap,
    Json(body): Json<CreateInvoice>,
) -> AppResult<(StatusCode, Json<serde_json::Value>)> {
    user.require("invoice.create")?;
    let key = idem::key(&headers)?;
    idem::respond(
        service::create(&st.pool, &user, key, body).await?,
        StatusCode::CREATED,
    )
}

async fn add_payments(
    State(st): State<AppState>,
    user: CurrentUser,
    headers: HeaderMap,
    Path(id): Path<Uuid>,
    Json(body): Json<AddPayments>,
) -> AppResult<(StatusCode, Json<serde_json::Value>)> {
    user.require("invoice.create")?;
    let key = idem::key(&headers)?;
    idem::respond(
        service::add_payments(&st.pool, &user, key, id, body).await?,
        StatusCode::OK,
    )
}

async fn void(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(body): Json<VoidInvoice>,
) -> AppResult<Json<Invoice>> {
    user.require("invoice.void")?;
    Ok(Json(service::void(&st.pool, &user, id, body).await?))
}
