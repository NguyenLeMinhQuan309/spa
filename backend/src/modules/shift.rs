//! Shifts and attendance (ca làm, chấm công).
//!
//! Managers plan shifts. A staff member checks in from the staff app: the
//! check-in attaches to their planned shift (from 2 hours before it starts
//! until it ends), or opens an unplanned shift that closes at check-out.
//! A partial unique index allows only one open shift per staff member.

use axum::{
    Router,
    extract::State,
    http::StatusCode,
    routing::{get, patch, post},
};
use serde::{Deserialize, Serialize};
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use crate::{
    auth::CurrentUser,
    error::{AppError, AppResult},
    extract::{Json, Path, Query},
    modules::me::my_staff,
    state::AppState,
    util::{double_option, optional},
};

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Shift {
    pub id: Uuid,
    pub staff_id: Uuid,
    pub staff_name: String,
    #[serde(with = "time::serde::rfc3339")]
    pub starts_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub ends_at: OffsetDateTime,
    /// false = opened by a check-in without a planned shift.
    pub scheduled: bool,
    #[serde(with = "time::serde::rfc3339::option")]
    pub checked_in_at: Option<OffsetDateTime>,
    #[serde(with = "time::serde::rfc3339::option")]
    pub checked_out_at: Option<OffsetDateTime>,
    pub note: Option<String>,
    /// Minutes between check-in and check-out.
    pub worked_min: Option<i32>,
    /// Minutes checked in after a planned start.
    pub late_min: Option<i32>,
}

#[derive(Debug, Deserialize)]
pub struct ShiftQuery {
    #[serde(with = "time::serde::rfc3339")]
    pub from: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub to: OffsetDateTime,
    pub branch_id: Option<Uuid>,
    pub staff_id: Option<Uuid>,
}

#[derive(Debug, Deserialize)]
pub struct NewShift {
    pub staff_id: Uuid,
    #[serde(with = "time::serde::rfc3339")]
    pub starts_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub ends_at: OffsetDateTime,
    pub note: Option<String>,
}

/// Manager corrections, e.g. a forgotten check-out.
#[derive(Debug, Deserialize)]
pub struct ShiftPatch {
    #[serde(default, with = "time::serde::rfc3339::option")]
    pub starts_at: Option<OffsetDateTime>,
    #[serde(default, with = "time::serde::rfc3339::option")]
    pub ends_at: Option<OffsetDateTime>,
    #[serde(default, deserialize_with = "double_option_ts")]
    pub checked_in_at: Option<Option<OffsetDateTime>>,
    #[serde(default, deserialize_with = "double_option_ts")]
    pub checked_out_at: Option<Option<OffsetDateTime>>,
    #[serde(default, deserialize_with = "double_option")]
    pub note: Option<Option<String>>,
}

fn double_option_ts<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Option<OffsetDateTime>>, D::Error> {
    time::serde::rfc3339::option::deserialize(d).map(Some)
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/shifts", get(list).post(create))
        .route("/shifts/{id}", patch(update).delete(remove))
        .route("/shifts/check-in", post(check_in))
        .route("/shifts/check-out", post(check_out))
}

pub const SELECT: &str = "SELECT sh.id, sh.staff_id, s.full_name AS staff_name, sh.starts_at, sh.ends_at, sh.scheduled, \
       sh.checked_in_at, sh.checked_out_at, sh.note, \
       (EXTRACT(EPOCH FROM (sh.checked_out_at - sh.checked_in_at)) / 60)::int AS worked_min, \
       CASE WHEN sh.scheduled AND sh.checked_in_at > sh.starts_at \
            THEN (EXTRACT(EPOCH FROM (sh.checked_in_at - sh.starts_at)) / 60)::int END AS late_min \
     FROM staff_shifts sh JOIN staff s ON s.id = sh.staff_id";

pub async fn query_shifts(
    st: &AppState,
    tenant_id: Uuid,
    from: OffsetDateTime,
    to: OffsetDateTime,
    branch_id: Option<Uuid>,
    staff_id: Option<Uuid>,
) -> AppResult<Vec<Shift>> {
    if to <= from || to - from > Duration::days(62) {
        return Err(AppError::bad("`to` must be after `from`, at most 62 days later"));
    }
    Ok(sqlx::query_as::<_, Shift>(sqlf!(
        "{SELECT} WHERE s.tenant_id = $1 AND sh.starts_at < $3 AND sh.ends_at > $2 \
           AND ($4::uuid IS NULL OR s.branch_id = $4) AND ($5::uuid IS NULL OR sh.staff_id = $5) \
         ORDER BY sh.starts_at, s.full_name"
    ))
    .bind(tenant_id)
    .bind(from)
    .bind(to)
    .bind(branch_id)
    .bind(staff_id)
    .fetch_all(&st.pool)
    .await?)
}

async fn get_shift(st: &AppState, tenant_id: Uuid, id: Uuid) -> AppResult<Shift> {
    sqlx::query_as::<_, Shift>(sqlf!("{SELECT} WHERE s.tenant_id = $1 AND sh.id = $2"))
        .bind(tenant_id)
        .bind(id)
        .fetch_optional(&st.pool)
        .await?
        .ok_or(AppError::NotFound)
}

async fn list(State(st): State<AppState>, user: CurrentUser, Query(q): Query<ShiftQuery>) -> AppResult<Json<Vec<Shift>>> {
    user.require("staff.view")?;
    Ok(Json(query_shifts(&st, user.tenant_id, q.from, q.to, q.branch_id, q.staff_id).await?))
}

async fn create(State(st): State<AppState>, user: CurrentUser, Json(b): Json<NewShift>) -> AppResult<(StatusCode, Json<Shift>)> {
    user.require("staff.manage")?;
    check_window(b.starts_at, b.ends_at)?;
    let ok: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM staff WHERE id = $1 AND tenant_id = $2)")
        .bind(b.staff_id)
        .bind(user.tenant_id)
        .fetch_one(&st.pool)
        .await?;
    if !ok {
        return Err(AppError::bad("staff_id not found"));
    }
    let overlap: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM staff_shifts WHERE staff_id = $1 AND starts_at < $3 AND ends_at > $2)",
    )
    .bind(b.staff_id)
    .bind(b.starts_at)
    .bind(b.ends_at)
    .fetch_one(&st.pool)
    .await?;
    if overlap {
        return Err(AppError::Conflict("the staff member already has a shift at this time".into()));
    }
    let id = Uuid::now_v7();
    sqlx::query("INSERT INTO staff_shifts (id, staff_id, starts_at, ends_at, note) VALUES ($1, $2, $3, $4, $5)")
        .bind(id)
        .bind(b.staff_id)
        .bind(b.starts_at)
        .bind(b.ends_at)
        .bind(optional(b.note))
        .execute(&st.pool)
        .await?;
    Ok((StatusCode::CREATED, Json(get_shift(&st, user.tenant_id, id).await?)))
}

async fn update(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(b): Json<ShiftPatch>,
) -> AppResult<Json<Shift>> {
    user.require("staff.manage")?;
    let cur = get_shift(&st, user.tenant_id, id).await?;
    let starts = b.starts_at.unwrap_or(cur.starts_at);
    let ends = b.ends_at.unwrap_or(cur.ends_at);
    check_window(starts, ends)?;
    let cin = b.checked_in_at.unwrap_or(cur.checked_in_at);
    let cout = b.checked_out_at.unwrap_or(cur.checked_out_at);
    if cout.is_some() && (cin.is_none() || cout < cin) {
        return Err(AppError::bad("check-out must come after check-in"));
    }
    sqlx::query(
        "UPDATE staff_shifts SET starts_at = $2, ends_at = $3, checked_in_at = $4, checked_out_at = $5, \
           note = CASE WHEN $6 THEN $7 ELSE note END WHERE id = $1",
    )
    .bind(id)
    .bind(starts)
    .bind(ends)
    .bind(cin)
    .bind(cout)
    .bind(b.note.is_some())
    .bind(b.note.flatten().and_then(|n| optional(Some(n))))
    .execute(&st.pool)
    .await?;
    Ok(Json(get_shift(&st, user.tenant_id, id).await?))
}

async fn remove(State(st): State<AppState>, user: CurrentUser, Path(id): Path<Uuid>) -> AppResult<StatusCode> {
    user.require("staff.manage")?;
    let cur = get_shift(&st, user.tenant_id, id).await?;
    if cur.checked_in_at.is_some() {
        return Err(AppError::Conflict("a shift with a check-in cannot be deleted".into()));
    }
    sqlx::query("DELETE FROM staff_shifts WHERE id = $1").bind(id).execute(&st.pool).await?;
    Ok(StatusCode::NO_CONTENT)
}

fn check_window(starts: OffsetDateTime, ends: OffsetDateTime) -> AppResult<()> {
    if ends <= starts || ends - starts > Duration::hours(24) {
        return Err(AppError::bad("a shift must end after it starts, within 24 hours"));
    }
    Ok(())
}

/// Staff app: start work now.
async fn check_in(State(st): State<AppState>, user: CurrentUser) -> AppResult<Json<Shift>> {
    let me = my_staff(&st, &user).await?;
    let mut tx = st.pool.begin().await?;
    // Serialize check-ins of this staff member.
    sqlx::query("SELECT 1 FROM staff WHERE id = $1 FOR UPDATE").bind(me.id).execute(&mut *tx).await?;
    let open: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM staff_shifts WHERE staff_id = $1 AND checked_in_at IS NOT NULL AND checked_out_at IS NULL)",
    )
    .bind(me.id)
    .fetch_one(&mut *tx)
    .await?;
    if open {
        return Err(AppError::Conflict("already checked in".into()));
    }
    let planned: Option<Uuid> = sqlx::query_scalar(
        "SELECT id FROM staff_shifts WHERE staff_id = $1 AND scheduled AND checked_in_at IS NULL \
           AND now() >= starts_at - interval '2 hours' AND now() < ends_at \
         ORDER BY starts_at LIMIT 1",
    )
    .bind(me.id)
    .fetch_optional(&mut *tx)
    .await?;
    let id = match planned {
        Some(id) => {
            sqlx::query("UPDATE staff_shifts SET checked_in_at = now() WHERE id = $1").bind(id).execute(&mut *tx).await?;
            id
        }
        None => {
            // Unplanned: ends_at is provisional until check-out.
            let id = Uuid::now_v7();
            sqlx::query(
                "INSERT INTO staff_shifts (id, staff_id, starts_at, ends_at, checked_in_at, scheduled) \
                 VALUES ($1, $2, now(), now() + interval '8 hours', now(), false)",
            )
            .bind(id)
            .bind(me.id)
            .execute(&mut *tx)
            .await?;
            id
        }
    };
    tx.commit().await?;
    Ok(Json(get_shift(&st, user.tenant_id, id).await?))
}

/// Staff app: end work now.
async fn check_out(State(st): State<AppState>, user: CurrentUser) -> AppResult<Json<Shift>> {
    let me = my_staff(&st, &user).await?;
    let id: Option<Uuid> = sqlx::query_scalar(
        "UPDATE staff_shifts SET checked_out_at = now(), \
           ends_at = CASE WHEN scheduled THEN ends_at ELSE GREATEST(now(), starts_at + interval '1 second') END \
         WHERE staff_id = $1 AND checked_in_at IS NOT NULL AND checked_out_at IS NULL RETURNING id",
    )
    .bind(me.id)
    .fetch_optional(&st.pool)
    .await?;
    let id = id.ok_or_else(|| AppError::Conflict("not checked in".into()))?;
    Ok(Json(get_shift(&st, user.tenant_id, id).await?))
}
