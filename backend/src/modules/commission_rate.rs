//! Per-staff commission overrides (§11): a staff member may earn a
//! different rate on a service than the service's default, for performing
//! it, for selling it, or both. A role left empty falls back to the
//! service's rate.

use axum::{Router, extract::State, routing::get};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    auth::CurrentUser,
    error::{AppError, AppResult},
    extract::{Json, Path},
    modules::catalog::service::check_commission,
    state::AppState,
};

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Override {
    pub staff_id: Uuid,
    pub staff_name: String,
    pub service_id: Uuid,
    pub service_name: String,
    pub perform_comm_type: Option<String>,
    pub perform_comm_value: Option<i64>,
    pub sell_comm_type: Option<String>,
    pub sell_comm_value: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct OverrideIn {
    pub staff_id: Uuid,
    pub perform_comm_type: Option<String>,
    pub perform_comm_value: Option<i64>,
    pub sell_comm_type: Option<String>,
    pub sell_comm_value: Option<i64>,
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/services/{id}/staff-commissions", get(by_service).put(replace))
        .route("/staff/{id}/service-commissions", get(by_staff))
}

const SELECT: &str = "SELECT o.staff_id, st.full_name AS staff_name, o.service_id, sv.name AS service_name, \
       o.perform_comm_type, o.perform_comm_value, o.sell_comm_type, o.sell_comm_value \
     FROM staff_service_commissions o \
     JOIN staff st ON st.id = o.staff_id JOIN services sv ON sv.id = o.service_id";

async fn by_service(State(st): State<AppState>, user: CurrentUser, Path(id): Path<Uuid>) -> AppResult<Json<Vec<Override>>> {
    user.require("service.view")?;
    Ok(Json(
        sqlx::query_as::<_, Override>(sqlf!("{SELECT} WHERE sv.tenant_id = $1 AND o.service_id = $2 ORDER BY st.full_name"))
            .bind(user.tenant_id)
            .bind(id)
            .fetch_all(&st.pool)
            .await?,
    ))
}

async fn by_staff(State(st): State<AppState>, user: CurrentUser, Path(id): Path<Uuid>) -> AppResult<Json<Vec<Override>>> {
    user.require("staff.view")?;
    Ok(Json(
        sqlx::query_as::<_, Override>(sqlf!("{SELECT} WHERE st.tenant_id = $1 AND o.staff_id = $2 ORDER BY sv.name"))
            .bind(user.tenant_id)
            .bind(id)
            .fetch_all(&st.pool)
            .await?,
    ))
}

/// Replaces every override of a service. Rows with neither role set are dropped.
async fn replace(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(rows): Json<Vec<OverrideIn>>,
) -> AppResult<Json<Vec<Override>>> {
    user.require("service.manage")?;
    if rows.len() > 500 {
        return Err(AppError::bad("at most 500 overrides per service"));
    }
    let mut tx = st.pool.begin().await?;
    let owned: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM services WHERE id = $1 AND tenant_id = $2)")
        .bind(id)
        .bind(user.tenant_id)
        .fetch_one(&mut *tx)
        .await?;
    if !owned {
        return Err(AppError::NotFound);
    }
    let staff: Vec<Uuid> = rows.iter().map(|r| r.staff_id).collect();
    let mut uniq = staff.clone();
    uniq.sort();
    uniq.dedup();
    if uniq.len() != staff.len() {
        return Err(AppError::bad("a staff member appears twice"));
    }
    let found: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM staff WHERE tenant_id = $1 AND id = ANY($2)")
        .bind(user.tenant_id)
        .bind(&uniq)
        .fetch_one(&mut *tx)
        .await?;
    if found != i64::try_from(uniq.len()).unwrap_or(i64::MAX) {
        return Err(AppError::bad("staff_id not found"));
    }
    sqlx::query("DELETE FROM staff_service_commissions WHERE service_id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    for r in &rows {
        let perform = pair(&r.perform_comm_type, r.perform_comm_value)?;
        let sell = pair(&r.sell_comm_type, r.sell_comm_value)?;
        if perform.is_none() && sell.is_none() {
            continue;
        }
        sqlx::query(
            "INSERT INTO staff_service_commissions (staff_id, service_id, perform_comm_type, perform_comm_value, sell_comm_type, sell_comm_value) \
             VALUES ($1, $2, $3, $4, $5, $6)",
        )
        .bind(r.staff_id)
        .bind(id)
        .bind(perform.as_ref().map(|p| p.0.clone()))
        .bind(perform.map(|p| p.1))
        .bind(sell.as_ref().map(|p| p.0.clone()))
        .bind(sell.map(|p| p.1))
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    by_service(State(st), user, Path(id)).await
}

/// A role's override: both type and value, or neither.
fn pair(ty: &Option<String>, value: Option<i64>) -> AppResult<Option<(String, i64)>> {
    match (ty, value) {
        (Some(t), Some(v)) => {
            check_commission(t, v)?;
            Ok(Some((t.clone(), v)))
        }
        (None, None) => Ok(None),
        _ => Err(AppError::bad("commission type and value must be given together")),
    }
}
