//! The signed-in staff member's own data, for the mobile app: their
//! appointments, shifts, commissions and push devices. Everything is
//! scoped by the staff profile linked to the token's user, never by an id
//! from the request, so no extra permission is needed.

use axum::{
    Router,
    extract::State,
    http::{HeaderMap, StatusCode, header},
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use crate::{
    auth::CurrentUser,
    error::{AppError, AppResult},
    extract::{Json, Query},
    modules::{
        appointment::{dto::{Appointment, AppointmentQuery}, repo as appt_repo},
        report::{CommissionQuery, StaffCommissions, staff_commissions},
        shift::{SELECT as SHIFT_SELECT, Shift},
    },
    push::{Message, Subscription},
    state::AppState,
};

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct MyStaff {
    pub id: Uuid,
    pub full_name: String,
    pub branch_id: Uuid,
    pub branch_name: String,
    pub timezone: String,
    pub position: Option<String>,
}

/// The staff profile of the signed-in user, or 403.
pub async fn my_staff(st: &AppState, user: &CurrentUser) -> AppResult<MyStaff> {
    find_staff(st, user)
        .await?
        .ok_or_else(|| AppError::bad("this account is not linked to a staff profile"))
}

pub async fn find_staff(st: &AppState, user: &CurrentUser) -> AppResult<Option<MyStaff>> {
    Ok(sqlx::query_as::<_, MyStaff>(
        "SELECT s.id, s.full_name, s.branch_id, b.name AS branch_name, b.timezone, s.position \
         FROM staff s JOIN branches b ON b.id = s.branch_id \
         WHERE s.user_id = $1 AND s.tenant_id = $2 AND s.is_active",
    )
    .bind(user.user_id)
    .bind(user.tenant_id)
    .fetch_optional(&st.pool)
    .await?)
}

#[derive(Debug, Deserialize)]
pub struct Range {
    #[serde(with = "time::serde::rfc3339")]
    pub from: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub to: OffsetDateTime,
}

impl Range {
    fn check(&self, max_days: i64) -> AppResult<()> {
        if self.to <= self.from || self.to - self.from > Duration::days(max_days) {
            return Err(AppError::bad(format!("`to` must be after `from`, at most {max_days} days later")));
        }
        Ok(())
    }
}

#[derive(Debug, Serialize)]
pub struct Overview {
    pub staff: MyStaff,
    /// The open shift, if checked in.
    pub open_shift: Option<Shift>,
    /// The next planned shift not yet checked in (ending in the future).
    pub next_shift: Option<Shift>,
}

#[derive(Debug, Deserialize)]
pub struct DeviceIn {
    pub subscription: Subscription,
}

#[derive(Debug, Deserialize)]
pub struct DeviceOut {
    pub endpoint: String,
}

#[derive(Debug, Serialize)]
pub struct PushKey {
    /// `null` when the server has no VAPID key (push disabled).
    pub public_key: Option<String>,
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/me/staff", get(overview))
        .route("/me/appointments", get(appointments))
        .route("/me/shifts", get(shifts))
        .route("/me/commissions", get(commissions))
        .route("/push/public-key", get(public_key))
        .route("/devices", post(register).delete(unregister))
        .route("/devices/test", post(test_push))
}

async fn overview(State(st): State<AppState>, user: CurrentUser) -> AppResult<Json<Overview>> {
    let staff = my_staff(&st, &user).await?;
    let open_shift = sqlx::query_as::<_, Shift>(sqlf!(
        "{SHIFT_SELECT} WHERE sh.staff_id = $1 AND sh.checked_in_at IS NOT NULL AND sh.checked_out_at IS NULL"
    ))
    .bind(staff.id)
    .fetch_optional(&st.pool)
    .await?;
    let next_shift = sqlx::query_as::<_, Shift>(sqlf!(
        "{SHIFT_SELECT} WHERE sh.staff_id = $1 AND sh.scheduled AND sh.checked_in_at IS NULL AND sh.ends_at > now() \
         ORDER BY sh.starts_at LIMIT 1"
    ))
    .bind(staff.id)
    .fetch_optional(&st.pool)
    .await?;
    Ok(Json(Overview { staff, open_shift, next_shift }))
}

async fn appointments(State(st): State<AppState>, user: CurrentUser, Query(r): Query<Range>) -> AppResult<Json<Vec<Appointment>>> {
    r.check(14)?;
    let me = my_staff(&st, &user).await?;
    let q = AppointmentQuery {
        from: r.from,
        to: r.to,
        branch_id: None,
        staff_ids: vec![me.id],
        staff_id: None,
        room_id: None,
        customer_id: None,
        status: vec![],
        payment_status: vec![],
        include_cancelled: false,
        limit: None,
        after: None,
    };
    let mut conn = st.pool.acquire().await?;
    Ok(Json(appt_repo::list(&mut conn, user.tenant_id, &q).await?))
}

async fn shifts(State(st): State<AppState>, user: CurrentUser, Query(r): Query<Range>) -> AppResult<Json<Vec<Shift>>> {
    r.check(62)?;
    let me = my_staff(&st, &user).await?;
    Ok(Json(
        sqlx::query_as::<_, Shift>(sqlf!(
            "{SHIFT_SELECT} WHERE sh.staff_id = $1 AND sh.starts_at < $3 AND sh.ends_at > $2 ORDER BY sh.starts_at DESC"
        ))
        .bind(me.id)
        .bind(r.from)
        .bind(r.to)
        .fetch_all(&st.pool)
        .await?,
    ))
}

/// `month=YYYY-MM` or `from` + `to`, split into perform and sell.
async fn commissions(State(st): State<AppState>, user: CurrentUser, Query(q): Query<CommissionQuery>) -> AppResult<Json<StaffCommissions>> {
    let me = my_staff(&st, &user).await?;
    Ok(Json(staff_commissions(&st, user.tenant_id, me.id, q).await?))
}

async fn public_key(State(st): State<AppState>, _user: CurrentUser) -> Json<PushKey> {
    Json(PushKey { public_key: st.push.public_key().map(str::to_string) })
}

/// Saves this browser's push subscription for the signed-in user. The same
/// endpoint registered again (or by another user) is replaced.
async fn register(
    State(st): State<AppState>,
    user: CurrentUser,
    headers: HeaderMap,
    Json(b): Json<DeviceIn>,
) -> AppResult<StatusCode> {
    if st.push.public_key().is_none() {
        return Err(AppError::bad("push notifications are not configured on the server"));
    }
    if !st.push.endpoint_allowed(&b.subscription.endpoint) {
        return Err(AppError::bad("unsupported push service"));
    }
    if b.subscription.keys.p256dh.len() > 200 || b.subscription.keys.auth.len() > 100 || b.subscription.endpoint.len() > 1000 {
        return Err(AppError::bad("invalid subscription"));
    }
    let ua: Option<String> = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.chars().take(300).collect());
    let sub = serde_json::to_value(&b.subscription).map_err(|e| AppError::Internal(e.to_string()))?;
    sqlx::query(
        "INSERT INTO devices (id, user_id, push_subscription, user_agent) VALUES ($1, $2, $3, $4) \
         ON CONFLICT ((push_subscription->>'endpoint')) DO UPDATE \
           SET user_id = EXCLUDED.user_id, push_subscription = EXCLUDED.push_subscription, \
               user_agent = EXCLUDED.user_agent, customer_id = NULL, last_seen_at = now()",
    )
    .bind(Uuid::now_v7())
    .bind(user.user_id)
    .bind(sub)
    .bind(ua)
    .execute(&st.pool)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn unregister(State(st): State<AppState>, user: CurrentUser, Json(b): Json<DeviceOut>) -> AppResult<StatusCode> {
    sqlx::query("DELETE FROM devices WHERE user_id = $1 AND push_subscription->>'endpoint' = $2")
        .bind(user.user_id)
        .bind(b.endpoint)
        .execute(&st.pool)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Sends a test notification to all of the caller's devices.
async fn test_push(State(st): State<AppState>, user: CurrentUser) -> AppResult<StatusCode> {
    if st.push.public_key().is_none() {
        return Err(AppError::bad("push notifications are not configured on the server"));
    }
    let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM devices WHERE user_id = $1")
        .bind(user.user_id)
        .fetch_one(&st.pool)
        .await?;
    if n == 0 {
        return Err(AppError::bad("no device registered for push"));
    }
    st.push.notify_users(
        vec![user.user_id],
        "test",
        Message {
            title: "Thông báo thử".into(),
            body: "Điện thoại này đã nhận được thông báo từ Spa.".into(),
            url: "/staff/me".into(),
            tag: Some("test".into()),
        },
    );
    Ok(StatusCode::ACCEPTED)
}
