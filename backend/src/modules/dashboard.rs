//! Dashboard (Tổng quan, §10.2 / §12). Figures are cut in the branch's
//! timezone and exclude void invoices. Each figure comes with the previous
//! period of equal length: today vs yesterday, last 7 days vs the 7 before,
//! this month (so far) vs the same number of days of last month, last month
//! vs the month before.
//!
//! `GET /dashboard` returns the cards and the top lists in one call; the
//! charts with tabs (hour / day / weekday) are separate calls so the first
//! screen loads fast.

use axum::{Router, extract::State, routing::get};
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::{
    auth::CurrentUser,
    error::{AppError, AppResult},
    extract::{Json, Query},
    modules::report::timezone,
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub struct DashQuery {
    /// today | yesterday | last7 | this_month | last_month (default today).
    pub range: Option<String>,
    /// All branches when absent (days cut in the first branch's timezone).
    pub branch_id: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct ChartQuery {
    #[serde(flatten)]
    pub q: DashQuery,
    /// hour | day | weekday (default day).
    pub group: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct TopStaffQuery {
    #[serde(flatten)]
    pub q: DashQuery,
    /// revenue | count | commission (default revenue).
    pub by: Option<String>,
    /// perform | sell (default perform).
    pub role: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, sqlx::FromRow)]
pub struct Period {
    #[serde(with = "time::serde::rfc3339")]
    pub from: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub to: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub prev_from: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub prev_to: OffsetDateTime,
}

/// A figure and its value in the previous period.
#[derive(Debug, Serialize)]
pub struct Compare {
    pub current: i64,
    pub previous: i64,
}

#[derive(Debug, Serialize)]
pub struct Dashboard {
    pub range: String,
    pub period: Period,
    pub timezone: String,
    pub net_revenue: Compare,
    pub cash_in: Compare,
    pub cash_out: Compare,
    pub new_customers: Compare,
    pub returning_customers: Compare,
    /// Performers and sellers of the period, by revenue.
    pub staff_perform: Vec<StaffRow>,
    pub staff_sell: Vec<StaffRow>,
    pub top_services: Vec<ServiceRow>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct StaffRow {
    pub staff_id: Uuid,
    pub full_name: String,
    /// Units (services performed, or items sold).
    pub count: f64,
    pub revenue: i64,
    pub commission: i64,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct ServiceRow {
    pub service_id: Uuid,
    pub name: String,
    /// Times performed, package sessions included.
    pub count: f64,
    pub revenue: i64,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Point {
    /// hour 0–23, weekday 1 (Monday) – 7, or day offset from the period start.
    pub key: i32,
    pub current: i64,
    pub previous: i64,
}

#[derive(Debug, Serialize)]
pub struct Chart {
    pub group: String,
    pub period: Period,
    pub points: Vec<Point>,
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/dashboard", get(dashboard))
        .route("/dashboard/traffic", get(traffic))
        .route("/dashboard/revenue", get(revenue))
        .route("/dashboard/top-staff", get(top_staff))
        .route("/dashboard/top-services", get(top_services))
}

const RANGES: [&str; 5] = ["today", "yesterday", "last7", "this_month", "last_month"];

/// Invoices of the period ($3–$4) in scope ($1 tenant, $2 branch or all).
const INV: &str = "i.tenant_id = $1 AND ($2::uuid IS NULL OR i.branch_id = $2) AND i.status <> 'void' \
     AND i.created_at >= $3 AND i.created_at < $4";

/// Net revenue of the line (§12): no top-ups, no package sessions.
const NET_LINE: &str = "it.item_type <> 'topup' AND it.paid_by_package_id IS NULL";

struct Scope {
    tenant_id: Uuid,
    branch_id: Option<Uuid>,
    tz: String,
    range: String,
    period: Period,
}

async fn scope(st: &AppState, user: &CurrentUser, q: &DashQuery) -> AppResult<Scope> {
    user.require("report.view")?;
    let range = q.range.clone().unwrap_or_else(|| "today".into());
    if !RANGES.contains(&range.as_str()) {
        return Err(AppError::bad("range must be today, yesterday, last7, this_month or last_month"));
    }
    let tz = timezone(st, user.tenant_id, q.branch_id).await?;
    let period = period(st, &tz, &range).await?;
    Ok(Scope { tenant_id: user.tenant_id, branch_id: q.branch_id, tz, range, period })
}

/// The period and its predecessor, from the current local time in `tz`.
async fn period(st: &AppState, tz: &str, range: &str) -> AppResult<Period> {
    Ok(sqlx::query_as::<_, Period>(
        "WITH n AS (SELECT date_trunc('day', now() AT TIME ZONE $1) AS d), \
         r AS ( \
           SELECT CASE $2 \
                    WHEN 'today' THEN d WHEN 'yesterday' THEN d - interval '1 day' \
                    WHEN 'last7' THEN d - interval '6 days' WHEN 'this_month' THEN date_trunc('month', d) \
                    ELSE date_trunc('month', d) - interval '1 month' END AS f, \
                  CASE $2 \
                    WHEN 'yesterday' THEN d WHEN 'last_month' THEN date_trunc('month', d) \
                    ELSE d + interval '1 day' END AS t \
           FROM n), \
         p AS ( \
           SELECT f, t, \
                  CASE WHEN $2 IN ('this_month', 'last_month') THEN f - interval '1 month' ELSE f - (t - f) END AS pf, \
                  CASE WHEN $2 = 'this_month' THEN f - interval '1 month' + (t - f) \
                       WHEN $2 = 'last_month' THEN f ELSE f END AS pt \
           FROM r) \
         SELECT f AT TIME ZONE $1 AS from, t AT TIME ZONE $1 AS to, \
                pf AT TIME ZONE $1 AS prev_from, LEAST(pt, f) AT TIME ZONE $1 AS prev_to FROM p",
    )
    .bind(tz)
    .bind(range)
    .fetch_one(&st.pool)
    .await?)
}

async fn dashboard(State(st): State<AppState>, user: CurrentUser, Query(q): Query<DashQuery>) -> AppResult<Json<Dashboard>> {
    let s = scope(&st, &user, &q).await?;
    let p = s.period;
    let net_revenue = Compare {
        current: net_revenue(&st, &s, p.from, p.to).await?,
        previous: net_revenue(&st, &s, p.prev_from, p.prev_to).await?,
    };
    let (ci, co) = cash(&st, &s, p.from, p.to).await?;
    let (pi, po) = cash(&st, &s, p.prev_from, p.prev_to).await?;
    let (nc, rc) = customers(&st, &s, p.from, p.to).await?;
    let (pnc, prc) = customers(&st, &s, p.prev_from, p.prev_to).await?;

    Ok(Json(Dashboard {
        net_revenue,
        cash_in: Compare { current: ci, previous: pi },
        cash_out: Compare { current: co, previous: po },
        new_customers: Compare { current: nc, previous: pnc },
        returning_customers: Compare { current: rc, previous: prc },
        staff_perform: staff_rows(&st, &s, "perform", "revenue", 10).await?,
        staff_sell: staff_rows(&st, &s, "sell", "revenue", 10).await?,
        top_services: service_rows(&st, &s, 10).await?,
        range: s.range,
        period: p,
        timezone: s.tz,
    }))
}

async fn net_revenue(st: &AppState, s: &Scope, from: OffsetDateTime, to: OffsetDateTime) -> AppResult<i64> {
    Ok(sqlx::query_scalar(sqlf!(
        "SELECT COALESCE(SUM(it.line_total), 0)::int8 FROM invoice_items it JOIN invoices i ON i.id = it.invoice_id \
         WHERE {INV} AND {NET_LINE}"
    ))
    .bind(s.tenant_id)
    .bind(s.branch_id)
    .bind(from)
    .bind(to)
    .fetch_one(&st.pool)
    .await?)
}

/// Money in and out of the cash book (every method; wallet payments are
/// not cash book entries).
async fn cash(st: &AppState, s: &Scope, from: OffsetDateTime, to: OffsetDateTime) -> AppResult<(i64, i64)> {
    Ok(sqlx::query_as(
        "SELECT COALESCE(SUM(e.amount) FILTER (WHERE e.kind = 'in'), 0)::int8, \
                COALESCE(SUM(e.amount) FILTER (WHERE e.kind = 'out'), 0)::int8 \
         FROM cash_entries e JOIN branches b ON b.id = e.branch_id \
         WHERE b.tenant_id = $1 AND ($2::uuid IS NULL OR e.branch_id = $2) AND e.created_at >= $3 AND e.created_at < $4",
    )
    .bind(s.tenant_id)
    .bind(s.branch_id)
    .bind(from)
    .bind(to)
    .fetch_one(&st.pool)
    .await?)
}

/// (new, returning) customers: first paid visit in the period, or billed
/// in the period after a first visit before it.
async fn customers(st: &AppState, s: &Scope, from: OffsetDateTime, to: OffsetDateTime) -> AppResult<(i64, i64)> {
    Ok(sqlx::query_as(sqlf!(
        "SELECT \
           (SELECT COUNT(*) FROM customers c WHERE c.tenant_id = $1 AND c.first_visit_at >= $3 AND c.first_visit_at < $4 \
              AND ($2::uuid IS NULL OR EXISTS (SELECT 1 FROM invoices i WHERE i.customer_id = c.id \
                   AND i.branch_id = $2 AND i.created_at = c.first_visit_at))), \
           (SELECT COUNT(DISTINCT i.customer_id) FROM invoices i JOIN customers c ON c.id = i.customer_id \
              WHERE {INV} AND c.first_visit_at < $3)"
    ))
    .bind(s.tenant_id)
    .bind(s.branch_id)
    .bind(from)
    .bind(to)
    .fetch_one(&st.pool)
    .await?)
}

async fn staff_rows(st: &AppState, s: &Scope, role: &str, by: &str, limit: i64) -> AppResult<Vec<StaffRow>> {
    let (col, filter) = if role == "sell" {
        ("it.seller_staff_id", "TRUE")
    } else {
        ("it.staff_id", "it.item_type = 'service'")
    };
    let order = match by {
        "count" => "count DESC, revenue DESC",
        "commission" => "commission DESC, revenue DESC",
        _ => "revenue DESC, count DESC",
    };
    Ok(sqlx::query_as::<_, StaffRow>(sqlf!(
        "WITH lines AS ( \
           SELECT {col} AS staff_id, COALESCE(SUM(it.qty), 0)::float8 AS count, \
                  COALESCE(SUM(it.line_total) FILTER (WHERE {NET_LINE}), 0)::int8 AS revenue \
           FROM invoice_items it JOIN invoices i ON i.id = it.invoice_id \
           WHERE {INV} AND {col} IS NOT NULL AND {filter} GROUP BY 1), \
         comm AS ( \
           SELECT c.staff_id, SUM(c.amount)::int8 AS commission \
           FROM commissions c JOIN invoice_items it ON it.id = c.invoice_item_id JOIN invoices i ON i.id = it.invoice_id \
           WHERE {INV} AND c.role = $5 GROUP BY 1) \
         SELECT s.id AS staff_id, s.full_name, COALESCE(l.count, 0) AS count, COALESCE(l.revenue, 0) AS revenue, \
                COALESCE(c.commission, 0) AS commission \
         FROM staff s LEFT JOIN lines l ON l.staff_id = s.id LEFT JOIN comm c ON c.staff_id = s.id \
         WHERE s.tenant_id = $1 AND (l.staff_id IS NOT NULL OR c.staff_id IS NOT NULL) \
         ORDER BY {order}, s.full_name LIMIT $6"
    ))
    .bind(s.tenant_id)
    .bind(s.branch_id)
    .bind(s.period.from)
    .bind(s.period.to)
    .bind(role)
    .bind(limit)
    .fetch_all(&st.pool)
    .await?)
}

async fn service_rows(st: &AppState, s: &Scope, limit: i64) -> AppResult<Vec<ServiceRow>> {
    Ok(sqlx::query_as::<_, ServiceRow>(sqlf!(
        "SELECT it.ref_id AS service_id, MAX(it.name) AS name, COALESCE(SUM(it.qty), 0)::float8 AS count, \
                COALESCE(SUM(it.line_total) FILTER (WHERE {NET_LINE}), 0)::int8 AS revenue \
         FROM invoice_items it JOIN invoices i ON i.id = it.invoice_id \
         WHERE {INV} AND it.item_type = 'service' \
         GROUP BY it.ref_id ORDER BY count DESC, revenue DESC LIMIT $5"
    ))
    .bind(s.tenant_id)
    .bind(s.branch_id)
    .bind(s.period.from)
    .bind(s.period.to)
    .bind(limit)
    .fetch_all(&st.pool)
    .await?)
}

/// SQL bucket of an invoice for a chart grouping. Day buckets count days
/// from the start of their own period, so both periods line up.
fn bucket(group: &str) -> AppResult<&'static str> {
    Ok(match group {
        "hour" => "extract(hour FROM i.created_at AT TIME ZONE $5)::int",
        "weekday" => "extract(isodow FROM i.created_at AT TIME ZONE $5)::int",
        "day" => "((i.created_at AT TIME ZONE $5)::date - ($3 AT TIME ZONE $5)::date)::int",
        _ => return Err(AppError::bad("group must be hour, day or weekday")),
    })
}

/// Distinct customers billed per bucket; each walk-in invoice counts as one.
async fn traffic(State(st): State<AppState>, user: CurrentUser, Query(c): Query<ChartQuery>) -> AppResult<Json<Chart>> {
    let value = "(COUNT(DISTINCT i.customer_id) + COUNT(*) FILTER (WHERE i.customer_id IS NULL))::int8";
    chart(&st, &user, c, value, "invoices i").await
}

/// Net revenue per bucket.
async fn revenue(State(st): State<AppState>, user: CurrentUser, Query(c): Query<ChartQuery>) -> AppResult<Json<Chart>> {
    chart(
        &st,
        &user,
        c,
        "COALESCE(SUM(it.line_total) FILTER (WHERE it.item_type <> 'topup' AND it.paid_by_package_id IS NULL), 0)::int8",
        "invoices i JOIN invoice_items it ON it.invoice_id = i.id",
    )
    .await
}

async fn chart(st: &AppState, user: &CurrentUser, c: ChartQuery, value: &str, from_clause: &str) -> AppResult<Json<Chart>> {
    let s = scope(st, user, &c.q).await?;
    let group = c.group.unwrap_or_else(|| "day".into());
    let b = bucket(&group)?;
    let p = s.period;
    let mut cur = Vec::new();
    let mut prev = Vec::new();
    for (from, to, out) in [(p.from, p.to, &mut cur), (p.prev_from, p.prev_to, &mut prev)] {
        *out = sqlx::query_as::<_, (i32, i64)>(sqlf!(
            "SELECT {b} AS key, {value} AS v FROM {from_clause} WHERE {INV} GROUP BY 1 ORDER BY 1"
        ))
        .bind(s.tenant_id)
        .bind(s.branch_id)
        .bind(from)
        .bind(to)
        .bind(&s.tz)
        .fetch_all(&st.pool)
        .await?;
    }
    let keys: Vec<i32> = match group.as_str() {
        "hour" => (0..24).collect(),
        "weekday" => (1..=7).collect(),
        _ => {
            let days = ((p.to - p.from).whole_hours() as f64 / 24.0).ceil() as i32;
            (0..days.max(1)).collect()
        }
    };
    let get = |v: &[(i32, i64)], k: i32| v.iter().find(|x| x.0 == k).map_or(0, |x| x.1);
    let points = keys.into_iter().map(|k| Point { key: k, current: get(&cur, k), previous: get(&prev, k) }).collect();
    Ok(Json(Chart { group, period: p, points }))
}

async fn top_staff(State(st): State<AppState>, user: CurrentUser, Query(t): Query<TopStaffQuery>) -> AppResult<Json<Vec<StaffRow>>> {
    let s = scope(&st, &user, &t.q).await?;
    let role = t.role.as_deref().unwrap_or("perform");
    if !matches!(role, "perform" | "sell") {
        return Err(AppError::bad("role must be perform or sell"));
    }
    let by = t.by.as_deref().unwrap_or("revenue");
    if !matches!(by, "revenue" | "count" | "commission") {
        return Err(AppError::bad("by must be revenue, count or commission"));
    }
    Ok(Json(staff_rows(&st, &s, role, by, 10).await?))
}

async fn top_services(State(st): State<AppState>, user: CurrentUser, Query(q): Query<DashQuery>) -> AppResult<Json<Vec<ServiceRow>>> {
    let s = scope(&st, &user, &q).await?;
    Ok(Json(service_rows(&st, &s, 10).await?))
}
