//! Payroll (bảng lương) for one branch and month: base salary, days worked
//! and commissions per staff member, plus the commission lines behind them
//! (exported to Excel by the web app). Read-only; nothing here is stored.
//!
//! Commissions follow the reports: counted by the date they were booked, so a
//! void's negative lines land in the month of the void. A day worked is a
//! local date (branch timezone) with at least one checked-in shift.

use axum::{Router, extract::State, routing::get};
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::{
    auth::CurrentUser,
    error::{AppError, AppResult},
    extract::{Json, Query},
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct PayrollQuery {
    pub branch_id: Uuid,
    /// YYYY-MM, in the branch timezone.
    pub month: String,
    /// `/payroll/lines` only: one staff member instead of the whole branch.
    pub staff_id: Option<Uuid>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct PayrollRow {
    pub staff_id: Uuid,
    pub full_name: String,
    pub position: Option<String>,
    pub is_active: bool,
    pub base_salary: i64,
    pub work_days: i64,
    /// Revenue of the lines they earned on (`line_total`, negative for voids).
    pub revenue: i64,
    pub perform: i64,
    pub sell: i64,
    /// perform + sell.
    pub commission: i64,
    /// base_salary + commission.
    pub total: i64,
}

#[derive(Debug, Serialize)]
pub struct Payroll {
    #[serde(with = "time::serde::rfc3339")]
    pub from: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub to: OffsetDateTime,
    pub rows: Vec<PayrollRow>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct PayrollLine {
    pub id: Uuid,
    pub staff_id: Uuid,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    pub invoice_code: String,
    pub customer_code: Option<String>,
    pub customer_name: Option<String>,
    pub item_name: String,
    /// perform | sell
    pub role: String,
    /// What the customer paid for the line (0 for a package session);
    /// negative on a void's reversing line.
    pub revenue: i64,
    /// What the rate was applied to.
    pub base_amount: i64,
    pub rate_type: String,
    pub rate_value: i64,
    pub amount: i64,
}

pub fn routes() -> Router<AppState> {
    Router::new().route("/payroll", get(payroll)).route("/payroll/lines", get(lines))
}

const MAX_LINES: i64 = 20_000;

async fn payroll(State(st): State<AppState>, user: CurrentUser, Query(q): Query<PayrollQuery>) -> AppResult<Json<Payroll>> {
    user.require("payroll.view")?;
    let (from, to) = month_range(&st, user.tenant_id, q.branch_id, &q.month).await?;
    let rows = sqlx::query_as::<_, PayrollRow>(
        "WITH comm AS ( \
           SELECT c.staff_id, \
                  SUM(CASE WHEN c.base_amount < 0 THEN -it.line_total ELSE it.line_total END)::int8 AS revenue, \
                  COALESCE(SUM(c.amount) FILTER (WHERE c.role = 'perform'), 0)::int8 AS perform, \
                  COALESCE(SUM(c.amount) FILTER (WHERE c.role = 'sell'), 0)::int8 AS sell \
           FROM commissions c JOIN staff s ON s.id = c.staff_id JOIN invoice_items it ON it.id = c.invoice_item_id \
           WHERE s.tenant_id = $1 AND s.branch_id = $2 AND c.created_at >= $3 AND c.created_at < $4 \
           GROUP BY c.staff_id), \
         days AS ( \
           SELECT sh.staff_id, COUNT(DISTINCT (sh.checked_in_at AT TIME ZONE b.timezone)::date) AS work_days \
           FROM staff_shifts sh JOIN staff s ON s.id = sh.staff_id JOIN branches b ON b.id = s.branch_id \
           WHERE s.tenant_id = $1 AND s.branch_id = $2 AND sh.checked_in_at >= $3 AND sh.checked_in_at < $4 \
           GROUP BY sh.staff_id) \
         SELECT s.id AS staff_id, s.full_name, s.position, s.is_active, s.base_salary, \
                COALESCE(days.work_days, 0) AS work_days, COALESCE(comm.revenue, 0) AS revenue, \
                COALESCE(comm.perform, 0) AS perform, COALESCE(comm.sell, 0) AS sell, \
                COALESCE(comm.perform, 0) + COALESCE(comm.sell, 0) AS commission, \
                s.base_salary + COALESCE(comm.perform, 0) + COALESCE(comm.sell, 0) AS total \
         FROM staff s LEFT JOIN comm ON comm.staff_id = s.id LEFT JOIN days ON days.staff_id = s.id \
         WHERE s.tenant_id = $1 AND s.branch_id = $2 \
           AND (s.is_active OR comm.staff_id IS NOT NULL OR days.staff_id IS NOT NULL) \
         ORDER BY s.full_name",
    )
    .bind(user.tenant_id)
    .bind(q.branch_id)
    .bind(from)
    .bind(to)
    .fetch_all(&st.pool)
    .await?;
    Ok(Json(Payroll { from, to, rows }))
}

/// Commission lines, oldest first (the order of the exported sheet).
async fn lines(State(st): State<AppState>, user: CurrentUser, Query(q): Query<PayrollQuery>) -> AppResult<Json<Vec<PayrollLine>>> {
    user.require("payroll.view")?;
    let (from, to) = month_range(&st, user.tenant_id, q.branch_id, &q.month).await?;
    let rows = sqlx::query_as::<_, PayrollLine>(
        "SELECT c.id, c.staff_id, c.created_at, i.code AS invoice_code, \
                cu.code AS customer_code, cu.full_name AS customer_name, it.name AS item_name, c.role, \
                (CASE WHEN c.base_amount < 0 THEN -it.line_total ELSE it.line_total END)::int8 AS revenue, \
                c.base_amount, c.rate_type, c.rate_value, c.amount \
         FROM commissions c \
         JOIN staff s ON s.id = c.staff_id \
         JOIN invoice_items it ON it.id = c.invoice_item_id \
         JOIN invoices i ON i.id = it.invoice_id \
         LEFT JOIN customers cu ON cu.id = i.customer_id \
         WHERE s.tenant_id = $1 AND s.branch_id = $2 AND ($5::uuid IS NULL OR c.staff_id = $5) \
           AND c.created_at >= $3 AND c.created_at < $4 \
         ORDER BY c.created_at, c.id LIMIT $6",
    )
    .bind(user.tenant_id)
    .bind(q.branch_id)
    .bind(from)
    .bind(to)
    .bind(q.staff_id)
    .bind(MAX_LINES)
    .fetch_all(&st.pool)
    .await?;
    Ok(Json(rows))
}

/// `YYYY-MM` as [first day, first day of next month) in the branch timezone.
/// 404 when the branch is not the caller's.
async fn month_range(st: &AppState, tenant_id: Uuid, branch_id: Uuid, month: &str) -> AppResult<(OffsetDateTime, OffsetDateTime)> {
    let ok = month.len() == 7
        && month.as_bytes()[4] == b'-'
        && month[..4].parse::<u16>().is_ok_and(|y| (2000..=2100).contains(&y))
        && month[5..].parse::<u8>().is_ok_and(|m| (1..=12).contains(&m));
    if !ok {
        return Err(AppError::bad("month must be YYYY-MM"));
    }
    sqlx::query_as::<_, (OffsetDateTime, OffsetDateTime)>(
        "SELECT (($3 || '-01')::date::timestamp AT TIME ZONE timezone), \
                ((($3 || '-01')::date + interval '1 month')::timestamp AT TIME ZONE timezone) \
         FROM branches WHERE id = $1 AND tenant_id = $2",
    )
    .bind(branch_id)
    .bind(tenant_id)
    .bind(month)
    .fetch_optional(&st.pool)
    .await?
    .ok_or(AppError::NotFound)
}
