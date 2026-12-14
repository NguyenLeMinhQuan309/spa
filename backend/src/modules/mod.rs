pub mod account;
pub mod appointment;
pub mod branch;
pub mod cashbook;
pub mod catalog;
pub mod commission_rate;
pub mod customer;
pub mod dashboard;
pub mod inventory;
pub mod invoice;
pub mod me;
pub mod notification;
pub mod package;
pub mod payroll;
pub mod public_booking;
pub mod report;
pub mod room;
pub mod shift;
pub mod staff;

use axum::Router;
use sqlx::PgPool;
use uuid::Uuid;

use crate::{
    error::{AppError, AppResult},
    state::AppState,
};

pub fn routes() -> Router<AppState> {
    Router::new()
        .merge(account::routes())
        .merge(appointment::handler::routes())
        .merge(branch::handler::routes())
        .merge(cashbook::routes())
        .merge(catalog::handler::routes())
        .merge(commission_rate::routes())
        .merge(customer::handler::routes())
        .merge(dashboard::routes())
        .merge(inventory::handler::routes())
        .merge(invoice::handler::routes())
        .merge(me::routes())
        .merge(notification::routes())
        .merge(package::handler::routes())
        .merge(payroll::routes())
        .merge(public_booking::routes())
        .merge(report::routes())
        .merge(room::routes())
        .merge(shift::routes())
        .merge(staff::handler::routes())
}

/// Tenant-owned tables that other rows may reference.
#[derive(Clone, Copy)]
pub enum Owned {
    Branch,
    User,
}

/// Foreign keys only prove a row exists, not that it belongs to the caller's
/// tenant. Call this before storing any id taken from a request body.
pub async fn ensure_owned(pool: &PgPool, table: Owned, id: Uuid, tenant_id: Uuid) -> AppResult<()> {
    let (sql, field) = match table {
        Owned::Branch => (
            "SELECT EXISTS (SELECT 1 FROM branches WHERE id = $1 AND tenant_id = $2)",
            "branch_id",
        ),
        Owned::User => (
            "SELECT EXISTS (SELECT 1 FROM users WHERE id = $1 AND tenant_id = $2)",
            "user_id",
        ),
    };
    let ok: bool = sqlx::query_scalar(sql)
        .bind(id)
        .bind(tenant_id)
        .fetch_one(pool)
        .await?;
    if ok {
        Ok(())
    } else {
        Err(AppError::bad(format!("{field} not found")))
    }
}
