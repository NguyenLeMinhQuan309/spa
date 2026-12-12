//! Cash book (sổ quỹ) of a branch. Every real payment (cash, bank, card,
//! momo, zalopay; not the wallet, whose money was booked at top-up), refund
//! and supplier payment writes an entry with its method automatically; staff add other income and
//! expenses by hand. Entries are never edited or deleted: a mistake is
//! corrected with an opposite entry.

use axum::{Router, extract::State, http::StatusCode, routing::get};
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::{
    auth::CurrentUser,
    error::{AppError, AppResult},
    extract::{Json, Query},
    modules::{Owned, ensure_owned},
    state::AppState,
    util::{optional, required},
};

#[derive(Debug, Deserialize)]
pub struct CashQuery {
    pub branch_id: Uuid,
    #[serde(with = "time::serde::rfc3339")]
    pub from: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub to: OffsetDateTime,
    /// Only entries of this method (e.g. `cash` to count the till).
    pub method: Option<String>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct CashEntry {
    pub id: Uuid,
    /// in | out
    pub kind: String,
    pub amount: i64,
    /// cash | bank | card | momo | zalopay
    pub method: Option<String>,
    /// sale | refund | purchase | salary | rent | utilities | other ...
    pub category: Option<String>,
    pub note: Option<String>,
    /// invoice | receipt | manual
    pub ref_type: Option<String>,
    pub ref_id: Option<Uuid>,
    pub ref_code: Option<String>,
    pub created_by_name: Option<String>,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
}

#[derive(Debug, Serialize)]
pub struct CashBook {
    /// Balance before `from`.
    pub opening: i64,
    pub total_in: i64,
    pub total_out: i64,
    /// opening + in − out.
    pub closing: i64,
    /// In and out per method within the range.
    pub by_method: Vec<MethodTotal>,
    pub entries: Vec<CashEntry>,
}

#[derive(Debug, Serialize)]
pub struct MethodTotal {
    pub method: String,
    pub total_in: i64,
    pub total_out: i64,
}

#[derive(Debug, Deserialize)]
pub struct NewEntry {
    pub branch_id: Uuid,
    pub kind: String,
    pub amount: i64,
    /// Defaults to cash.
    pub method: Option<String>,
    pub category: String,
    pub note: Option<String>,
}

const CASH_METHODS: [&str; 5] = ["cash", "bank", "card", "momo", "zalopay"];

pub fn routes() -> Router<AppState> {
    Router::new().route("/cashbook", get(list).post(create))
}

async fn list(State(st): State<AppState>, user: CurrentUser, Query(q): Query<CashQuery>) -> AppResult<Json<CashBook>> {
    user.require("cashbook.view")?;
    if q.to <= q.from {
        return Err(AppError::bad("`to` must be after `from`"));
    }
    ensure_owned(&st.pool, Owned::Branch, q.branch_id, user.tenant_id).await?;
    let opening: i64 = sqlx::query_scalar(
        "SELECT COALESCE(SUM(CASE WHEN kind = 'in' THEN amount ELSE -amount END), 0)::int8 \
         FROM cash_entries WHERE branch_id = $1 AND created_at < $2 AND ($3::text IS NULL OR method = $3)",
    )
    .bind(q.branch_id)
    .bind(q.from)
    .bind(&q.method)
    .fetch_one(&st.pool)
    .await?;
    let entries = sqlx::query_as::<_, CashEntry>(
        "SELECT e.id, e.kind, e.amount, e.method, e.category, e.note, e.ref_type, e.ref_id, i.code AS ref_code, \
                u.username AS created_by_name, e.created_at \
         FROM cash_entries e \
         LEFT JOIN invoices i ON i.id = e.ref_id AND e.ref_type = 'invoice' \
         LEFT JOIN users u ON u.id = e.created_by \
         WHERE e.branch_id = $1 AND e.created_at >= $2 AND e.created_at < $3 \
           AND ($4::text IS NULL OR e.method = $4) \
         ORDER BY e.created_at DESC, e.id DESC",
    )
    .bind(q.branch_id)
    .bind(q.from)
    .bind(q.to)
    .bind(&q.method)
    .fetch_all(&st.pool)
    .await?;
    let total_in: i64 = entries.iter().filter(|e| e.kind == "in").map(|e| e.amount).sum();
    let total_out: i64 = entries.iter().filter(|e| e.kind == "out").map(|e| e.amount).sum();
    let mut by_method: Vec<MethodTotal> = Vec::new();
    for e in &entries {
        let m = e.method.clone().unwrap_or_else(|| "cash".into());
        let i = match by_method.iter().position(|t| t.method == m) {
            Some(i) => i,
            None => {
                by_method.push(MethodTotal { method: m, total_in: 0, total_out: 0 });
                by_method.len() - 1
            }
        };
        if e.kind == "in" {
            by_method[i].total_in += e.amount;
        } else {
            by_method[i].total_out += e.amount;
        }
    }
    by_method.sort_by(|a, b| a.method.cmp(&b.method));
    Ok(Json(CashBook {
        opening,
        total_in,
        total_out,
        closing: opening + total_in - total_out,
        by_method,
        entries,
    }))
}

async fn create(State(st): State<AppState>, user: CurrentUser, Json(b): Json<NewEntry>) -> AppResult<(StatusCode, Json<CashEntry>)> {
    user.require("cashbook.manage")?;
    if !matches!(b.kind.as_str(), "in" | "out") {
        return Err(AppError::bad("kind must be 'in' or 'out'"));
    }
    if !(1..=10_000_000_000).contains(&b.amount) {
        return Err(AppError::bad("amount must be > 0"));
    }
    let category = required(&b.category, "category")?;
    let method = b.method.clone().unwrap_or_else(|| "cash".into());
    if !CASH_METHODS.contains(&method.as_str()) {
        return Err(AppError::bad("method must be cash, bank, card, momo or zalopay"));
    }
    ensure_owned(&st.pool, Owned::Branch, b.branch_id, user.tenant_id).await?;
    let id = Uuid::now_v7();
    let mut tx = st.pool.begin().await?;
    sqlx::query(
        "INSERT INTO cash_entries (id, branch_id, kind, amount, method, category, note, ref_type, created_by) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'manual', $8)",
    )
    .bind(id)
    .bind(b.branch_id)
    .bind(&b.kind)
    .bind(b.amount)
    .bind(&method)
    .bind(&category)
    .bind(optional(b.note))
    .bind(user.user_id)
    .execute(&mut *tx)
    .await?;
    sqlx::query("INSERT INTO audit_logs (tenant_id, user_id, action, entity, entity_id, diff) VALUES ($1, $2, 'cashbook.create', 'cash_entry', $3, $4)")
        .bind(user.tenant_id)
        .bind(user.user_id)
        .bind(id)
        .bind(serde_json::json!({ "kind": b.kind, "amount": b.amount, "method": method, "category": category }))
        .execute(&mut *tx)
        .await?;
    let e = sqlx::query_as::<_, CashEntry>(
        "SELECT e.id, e.kind, e.amount, e.method, e.category, e.note, e.ref_type, e.ref_id, NULL::text AS ref_code, \
                u.username AS created_by_name, e.created_at \
         FROM cash_entries e LEFT JOIN users u ON u.id = e.created_by WHERE e.id = $1",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(e)))
}
