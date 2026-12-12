//! Reports (báo cáo). Read-only aggregates over invoices, payments and
//! commissions. Void invoices are excluded from sales figures; commissions
//! are counted by the date they were booked, so a void's negative entries
//! land in the month of the void. Net revenue follows §12: line totals
//! (after the allocated invoice discount), without top-ups and without
//! lines paid by a package session (the package was revenue when sold).

use axum::{Router, extract::State, routing::get};
use serde::{Deserialize, Serialize};
use time::{Date, OffsetDateTime};
use uuid::Uuid;

use crate::{
    auth::CurrentUser,
    error::{AppError, AppResult},
    extract::{Json, Path, Query},
    state::AppState,
    util::iso_date,
};

#[derive(Debug, Deserialize)]
pub struct RangeQuery {
    #[serde(with = "time::serde::rfc3339")]
    pub from: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub to: OffsetDateTime,
    /// All branches when absent.
    pub branch_id: Option<Uuid>,
}

impl RangeQuery {
    fn check(&self) -> AppResult<()> {
        if self.to <= self.from {
            return Err(AppError::bad("`to` must be after `from`"));
        }
        if self.to - self.from > time::Duration::days(400) {
            return Err(AppError::bad("the range may span at most 400 days"));
        }
        Ok(())
    }
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Totals {
    pub invoices: i64,
    pub subtotal: i64,
    pub discount: i64,
    /// Sales after discounts.
    pub total: i64,
    /// `total` without top-ups (and package sessions, which are 0).
    #[sqlx(default)]
    pub net_revenue: i64,
    /// Still owed on these invoices.
    pub debt: i64,
    /// Money received in the range (payments on non-void invoices).
    #[sqlx(default)]
    pub collected: i64,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct DayRow {
    #[serde(with = "iso_date")]
    pub day: Date,
    pub invoices: i64,
    pub total: i64,
    pub collected: i64,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Amount {
    pub key: String,
    pub amount: i64,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Customers {
    /// Distinct customers billed in the range.
    pub served: i64,
    /// Customers whose first paid visit (`first_visit_at`) is in the range.
    pub new: i64,
    /// Customers billed in the range whose first visit was before it.
    pub returning: i64,
}

#[derive(Debug, Serialize)]
pub struct Summary {
    pub totals: Totals,
    pub by_day: Vec<DayRow>,
    /// Collected by payment method.
    pub by_method: Vec<Amount>,
    /// Sales by line type: service | product | package | topup.
    pub by_type: Vec<Amount>,
    pub customers: Customers,
    pub timezone: String,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct ItemRow {
    pub item_type: String,
    pub ref_id: Uuid,
    pub name: String,
    pub qty: f64,
    pub amount: i64,
}

#[derive(Debug, Deserialize)]
pub struct ItemQuery {
    #[serde(flatten)]
    pub range: RangeQuery,
    pub item_type: Option<String>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct StaffRow {
    pub staff_id: Uuid,
    pub full_name: String,
    /// Service sessions performed (package sessions included).
    pub services: f64,
    /// Line totals of the services they performed.
    pub perform_revenue: i64,
    /// Units of lines they sold (any type).
    pub sold: f64,
    /// Line totals of the lines they sold.
    pub sell_revenue: i64,
    pub perform_commission: i64,
    pub sell_commission: i64,
    /// perform_commission + sell_commission.
    pub commission: i64,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct DebtRow {
    pub id: Uuid,
    pub code: String,
    pub customer_id: Option<Uuid>,
    pub customer_name: Option<String>,
    pub customer_phone: Option<String>,
    pub total: i64,
    pub paid: i64,
    pub owed: i64,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
}

#[derive(Debug, Deserialize)]
pub struct BranchOnly {
    pub branch_id: Option<Uuid>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct CommissionRow {
    pub id: Uuid,
    pub invoice_id: Uuid,
    pub invoice_code: String,
    pub item_name: String,
    pub line_total: i64,
    /// perform | sell
    pub role: String,
    /// What the rate was applied to (VND), as of the sale.
    pub base_amount: i64,
    pub rate_type: String,
    pub rate_value: i64,
    pub amount: i64,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
}

/// Either `month=YYYY-MM` (in the staff member's branch timezone) or
/// `from` + `to`.
#[derive(Debug, Deserialize)]
pub struct CommissionQuery {
    pub month: Option<String>,
    #[serde(default, with = "time::serde::rfc3339::option")]
    pub from: Option<OffsetDateTime>,
    #[serde(default, with = "time::serde::rfc3339::option")]
    pub to: Option<OffsetDateTime>,
}

#[derive(Debug, Serialize)]
pub struct StaffCommissions {
    #[serde(with = "time::serde::rfc3339")]
    pub from: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub to: OffsetDateTime,
    pub perform: i64,
    pub sell: i64,
    pub total: i64,
    pub lines: Vec<CommissionRow>,
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/reports/summary", get(summary))
        .route("/reports/items", get(items))
        .route("/reports/staff", get(staff))
        .route("/reports/debts", get(debts))
        .route("/staff/{id}/commissions", get(commissions))
}

/// Days are cut in the branch's timezone (the first branch's when the
/// report covers all branches).
pub async fn timezone(st: &AppState, tenant_id: Uuid, branch_id: Option<Uuid>) -> AppResult<String> {
    sqlx::query_scalar(
        "SELECT timezone FROM branches WHERE tenant_id = $1 AND ($2::uuid IS NULL OR id = $2) ORDER BY id LIMIT 1",
    )
    .bind(tenant_id)
    .bind(branch_id)
    .fetch_optional(&st.pool)
    .await?
    .ok_or_else(|| AppError::bad("branch_id not found"))
}

const INV_FILTER: &str = "i.tenant_id = $1 AND ($2::uuid IS NULL OR i.branch_id = $2) \
     AND i.created_at >= $3 AND i.created_at < $4 AND i.status <> 'void'";
const PAY_FILTER: &str = "i.tenant_id = $1 AND ($2::uuid IS NULL OR i.branch_id = $2) \
     AND p.created_at >= $3 AND p.created_at < $4 AND i.status <> 'void'";

async fn summary(State(st): State<AppState>, user: CurrentUser, Query(q): Query<RangeQuery>) -> AppResult<Json<Summary>> {
    user.require("report.view")?;
    q.check()?;
    let tz = timezone(&st, user.tenant_id, q.branch_id).await?;
    let p = &st.pool;

    let mut totals = sqlx::query_as::<_, Totals>(sqlf!(
        "SELECT COUNT(*) AS invoices, COALESCE(SUM(subtotal), 0)::int8 AS subtotal, \
                COALESCE(SUM(discount), 0)::int8 AS discount, COALESCE(SUM(total), 0)::int8 AS total, \
                COALESCE(SUM(total - paid), 0)::int8 AS debt, \
                COALESCE(SUM(total - (SELECT COALESCE(SUM(line_total), 0) FROM invoice_items \
                                      WHERE invoice_id = i.id AND item_type = 'topup')), 0)::int8 AS net_revenue \
         FROM invoices i WHERE {INV_FILTER}"
    ))
    .bind(user.tenant_id)
    .bind(q.branch_id)
    .bind(q.from)
    .bind(q.to)
    .fetch_one(p)
    .await?;

    let by_method = sqlx::query_as::<_, Amount>(sqlf!(
        "SELECT p.method AS key, SUM(p.amount)::int8 AS amount \
         FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE {PAY_FILTER} \
         GROUP BY p.method ORDER BY amount DESC"
    ))
    .bind(user.tenant_id)
    .bind(q.branch_id)
    .bind(q.from)
    .bind(q.to)
    .fetch_all(p)
    .await?;
    totals.collected = by_method.iter().map(|m| m.amount).sum();

    let by_day = sqlx::query_as::<_, DayRow>(sqlf!(
        "WITH inv AS ( \
           SELECT (i.created_at AT TIME ZONE $5)::date AS day, COUNT(*) AS invoices, SUM(i.total)::int8 AS total \
           FROM invoices i WHERE {INV_FILTER} GROUP BY 1), \
         pay AS ( \
           SELECT (p.created_at AT TIME ZONE $5)::date AS day, SUM(p.amount)::int8 AS collected \
           FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE {PAY_FILTER} GROUP BY 1) \
         SELECT COALESCE(inv.day, pay.day) AS day, COALESCE(inv.invoices, 0) AS invoices, \
                COALESCE(inv.total, 0) AS total, COALESCE(pay.collected, 0) AS collected \
         FROM inv FULL JOIN pay ON pay.day = inv.day ORDER BY 1"
    ))
    .bind(user.tenant_id)
    .bind(q.branch_id)
    .bind(q.from)
    .bind(q.to)
    .bind(&tz)
    .fetch_all(p)
    .await?;

    // Line totals after the allocated invoice-level discount.
    let by_type = sqlx::query_as::<_, Amount>(sqlf!(
        "SELECT it.item_type AS key, SUM(it.line_total)::int8 AS amount \
         FROM invoice_items it JOIN invoices i ON i.id = it.invoice_id WHERE {INV_FILTER} \
         GROUP BY it.item_type ORDER BY amount DESC"
    ))
    .bind(user.tenant_id)
    .bind(q.branch_id)
    .bind(q.from)
    .bind(q.to)
    .fetch_all(p)
    .await?;

    let customers = sqlx::query_as::<_, Customers>(sqlf!(
        "WITH served AS (SELECT DISTINCT i.customer_id FROM invoices i WHERE {INV_FILTER} AND i.customer_id IS NOT NULL) \
         SELECT (SELECT COUNT(*) FROM served) AS served, \
                (SELECT COUNT(*) FROM customers c WHERE c.tenant_id = $1 \
                   AND c.first_visit_at >= $3 AND c.first_visit_at < $4 \
                   AND ($2::uuid IS NULL OR EXISTS (SELECT 1 FROM invoices i WHERE i.customer_id = c.id \
                        AND i.branch_id = $2 AND i.created_at = c.first_visit_at))) AS new, \
                (SELECT COUNT(*) FROM served s JOIN customers c ON c.id = s.customer_id \
                   WHERE c.first_visit_at < $3) AS returning"
    ))
    .bind(user.tenant_id)
    .bind(q.branch_id)
    .bind(q.from)
    .bind(q.to)
    .fetch_one(p)
    .await?;

    Ok(Json(Summary { totals, by_day, by_method, by_type, customers, timezone: tz }))
}

async fn items(State(st): State<AppState>, user: CurrentUser, Query(q): Query<ItemQuery>) -> AppResult<Json<Vec<ItemRow>>> {
    user.require("report.view")?;
    q.range.check()?;
    let rows = sqlx::query_as::<_, ItemRow>(sqlf!(
        "SELECT it.item_type, it.ref_id, MAX(it.name) AS name, SUM(it.qty)::float8 AS qty, SUM(it.line_total)::int8 AS amount \
         FROM invoice_items it JOIN invoices i ON i.id = it.invoice_id \
         WHERE {INV_FILTER} AND ($5::text IS NULL OR it.item_type = $5) AND it.item_type <> 'topup' \
         GROUP BY it.item_type, it.ref_id ORDER BY amount DESC, qty DESC LIMIT 200"
    ))
    .bind(user.tenant_id)
    .bind(q.range.branch_id)
    .bind(q.range.from)
    .bind(q.range.to)
    .bind(&q.item_type)
    .fetch_all(&st.pool)
    .await?;
    Ok(Json(rows))
}

async fn staff(State(st): State<AppState>, user: CurrentUser, Query(q): Query<RangeQuery>) -> AppResult<Json<Vec<StaffRow>>> {
    user.require("report.view")?;
    q.check()?;
    let rows = sqlx::query_as::<_, StaffRow>(sqlf!(
        "WITH perf AS ( \
           SELECT it.staff_id, COALESCE(SUM(it.qty), 0)::float8 AS services, SUM(it.line_total)::int8 AS revenue \
           FROM invoice_items it JOIN invoices i ON i.id = it.invoice_id \
           WHERE {INV_FILTER} AND it.staff_id IS NOT NULL AND it.item_type = 'service' GROUP BY it.staff_id), \
         sold AS ( \
           SELECT it.seller_staff_id AS staff_id, COALESCE(SUM(it.qty), 0)::float8 AS sold, SUM(it.line_total)::int8 AS revenue \
           FROM invoice_items it JOIN invoices i ON i.id = it.invoice_id \
           WHERE {INV_FILTER} AND it.seller_staff_id IS NOT NULL GROUP BY it.seller_staff_id), \
         comm AS ( \
           SELECT c.staff_id, \
                  COALESCE(SUM(c.amount) FILTER (WHERE c.role = 'perform'), 0)::int8 AS perform, \
                  COALESCE(SUM(c.amount) FILTER (WHERE c.role = 'sell'), 0)::int8 AS sell \
           FROM commissions c JOIN invoice_items it ON it.id = c.invoice_item_id JOIN invoices i ON i.id = it.invoice_id \
           WHERE i.tenant_id = $1 AND ($2::uuid IS NULL OR i.branch_id = $2) \
             AND c.created_at >= $3 AND c.created_at < $4 GROUP BY c.staff_id) \
         SELECT s.id AS staff_id, s.full_name, \
                COALESCE(perf.services, 0) AS services, COALESCE(perf.revenue, 0) AS perform_revenue, \
                COALESCE(sold.sold, 0) AS sold, COALESCE(sold.revenue, 0) AS sell_revenue, \
                COALESCE(comm.perform, 0) AS perform_commission, COALESCE(comm.sell, 0) AS sell_commission, \
                COALESCE(comm.perform, 0) + COALESCE(comm.sell, 0) AS commission \
         FROM staff s LEFT JOIN perf ON perf.staff_id = s.id LEFT JOIN sold ON sold.staff_id = s.id \
         LEFT JOIN comm ON comm.staff_id = s.id \
         WHERE s.tenant_id = $1 AND (perf.staff_id IS NOT NULL OR sold.staff_id IS NOT NULL OR comm.staff_id IS NOT NULL) \
         ORDER BY COALESCE(perf.revenue, 0) + COALESCE(sold.revenue, 0) DESC, s.full_name"
    ))
    .bind(user.tenant_id)
    .bind(q.branch_id)
    .bind(q.from)
    .bind(q.to)
    .fetch_all(&st.pool)
    .await?;
    Ok(Json(rows))
}

async fn debts(State(st): State<AppState>, user: CurrentUser, Query(q): Query<BranchOnly>) -> AppResult<Json<Vec<DebtRow>>> {
    user.require("report.view")?;
    let rows = sqlx::query_as::<_, DebtRow>(
        "SELECT i.id, i.code, i.customer_id, c.full_name AS customer_name, c.phone AS customer_phone, \
                i.total, i.paid, i.total - i.paid AS owed, i.created_at \
         FROM invoices i LEFT JOIN customers c ON c.id = i.customer_id \
         WHERE i.tenant_id = $1 AND ($2::uuid IS NULL OR i.branch_id = $2) AND i.status IN ('open', 'partial') \
         ORDER BY i.created_at LIMIT 1000",
    )
    .bind(user.tenant_id)
    .bind(q.branch_id)
    .fetch_all(&st.pool)
    .await?;
    Ok(Json(rows))
}

/// Commission lines of one staff member (bảng hoa hồng), split by role.
async fn commissions(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Query(q): Query<CommissionQuery>,
) -> AppResult<Json<StaffCommissions>> {
    user.require("report.view")?;
    Ok(Json(staff_commissions(&st, user.tenant_id, id, q).await?))
}

/// Also serves `/me/commissions`.
pub async fn staff_commissions(st: &AppState, tenant_id: Uuid, staff_id: Uuid, q: CommissionQuery) -> AppResult<StaffCommissions> {
    let (from, to) = match (&q.month, q.from, q.to) {
        (Some(m), _, _) => month_range(st, tenant_id, staff_id, m).await?,
        (None, Some(f), Some(t)) => (f, t),
        _ => return Err(AppError::bad("give month=YYYY-MM, or from and to")),
    };
    if to <= from {
        return Err(AppError::bad("`to` must be after `from`"));
    }
    if to - from > time::Duration::days(400) {
        return Err(AppError::bad("the range may span at most 400 days"));
    }
    let lines = sqlx::query_as::<_, CommissionRow>(
        "SELECT c.id, i.id AS invoice_id, i.code AS invoice_code, it.name AS item_name, it.line_total, \
                c.role, c.base_amount, c.rate_type, c.rate_value, c.amount, c.created_at \
         FROM commissions c \
         JOIN staff s ON s.id = c.staff_id \
         JOIN invoice_items it ON it.id = c.invoice_item_id \
         JOIN invoices i ON i.id = it.invoice_id \
         WHERE s.tenant_id = $1 AND c.staff_id = $2 AND c.created_at >= $3 AND c.created_at < $4 \
         ORDER BY c.created_at DESC, c.id DESC LIMIT 2000",
    )
    .bind(tenant_id)
    .bind(staff_id)
    .bind(from)
    .bind(to)
    .fetch_all(&st.pool)
    .await?;
    let perform = lines.iter().filter(|l| l.role == "perform").map(|l| l.amount).sum();
    let sell = lines.iter().filter(|l| l.role == "sell").map(|l| l.amount).sum();
    Ok(StaffCommissions { from, to, perform, sell, total: perform + sell, lines })
}

/// `YYYY-MM` as [first day, first day of next month) in the staff member's
/// branch timezone.
async fn month_range(st: &AppState, tenant_id: Uuid, staff_id: Uuid, month: &str) -> AppResult<(OffsetDateTime, OffsetDateTime)> {
    let ok = month.len() == 7
        && month.as_bytes()[4] == b'-'
        && month[..4].parse::<u16>().is_ok_and(|y| (2000..=2100).contains(&y))
        && month[5..].parse::<u8>().is_ok_and(|m| (1..=12).contains(&m));
    if !ok {
        return Err(AppError::bad("month must be YYYY-MM"));
    }
    sqlx::query_as::<_, (OffsetDateTime, OffsetDateTime)>(
        "SELECT (($3 || '-01')::date::timestamp AT TIME ZONE b.timezone), \
                ((($3 || '-01')::date + interval '1 month')::timestamp AT TIME ZONE b.timezone) \
         FROM staff s JOIN branches b ON b.id = s.branch_id WHERE s.id = $1 AND s.tenant_id = $2",
    )
    .bind(staff_id)
    .bind(tenant_id)
    .bind(month)
    .fetch_optional(&st.pool)
    .await?
    .ok_or(AppError::NotFound)
}
