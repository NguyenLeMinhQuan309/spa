//! Online booking for customers (roadmap step 6).
//!
//! Public, no sign-in: `/public/{tenant_id}/info` (branches, bookable
//! services and staff) and `/public/{tenant_id}/slots` (free start times).
//! Signed in by OTP (`auth::customer`): the customer's own profile,
//! appointments, packages and invoices, booking and cancelling. Every
//! customer query is scoped by the ids in the token.
//!
//! Free times: within the branch's opening hours, from an hour from now, up
//! to 30 days ahead, every 30 minutes. If the branch has shifts scheduled
//! that day, only staff on shift count, within their shift; otherwise every
//! staff member taking online bookings does. A time is free when one staff
//! member can do all chosen services back to back without overlapping
//! another booking. The booking is given to that staff member, so the
//! EXCLUDE constraint still guards against two customers taking the slot.

use std::collections::HashMap;

use axum::{
    Router,
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::{get, patch, post},
};
use serde::{Deserialize, Serialize};
use time::{Date, Duration, OffsetDateTime, format_description::well_known::Rfc3339};
use uuid::Uuid;

use crate::{
    auth::{
        customer::{CurrentCustomer, find_customer, normalize_vn_phone},
        sha256_hex,
    },
    error::{AppError, AppResult},
    extract::{Json, Path, Query},
    idem,
    jobs::describe,
    modules::{
        appointment::{
            dto::{Appointment, CreateAppointment, ItemInput},
            repo as appt_repo, service as appts,
        },
        customer::{dto::CreateCustomer, service as customers},
        package::{dto::CustomerPackage, repo as packages},
    },
    push::Message,
    state::AppState,
    util::{iso_date, optional},
};

const STEP_MIN: i64 = 30;
const LEAD_MIN: i64 = 60;
const HORIZON_DAYS: i64 = 30;
/// Customers may cancel online until this long before the start.
const CANCEL_BEFORE_MIN: i64 = 120;
const MAX_SERVICES: usize = 5;
/// Upcoming online bookings one phone may hold without signing in.
const MAX_GUEST_UPCOMING: i64 = 3;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/public/{tenant_id}/info", get(info))
        .route("/public/{tenant_id}/slots", get(slots))
        .route("/public/{tenant_id}/appointments", post(book_guest))
        .route("/public/{tenant_id}/appointments/{id}", get(view_guest))
        .route("/public/{tenant_id}/appointments/{id}/cancel", post(cancel_guest))
        .route("/customer/me", get(me))
        .route("/customer/appointments", get(my_appointments).post(book))
        .route("/customer/appointments/{id}", patch(cancel))
        .route("/customer/packages", get(my_packages))
        .route("/customer/history", get(my_history))
}

// ---------- public ----------

#[derive(Serialize, sqlx::FromRow)]
struct PubBranch {
    id: Uuid,
    name: String,
    address: Option<String>,
    phone: Option<String>,
    timezone: String,
    open_time: String,
    close_time: String,
}

#[derive(Serialize, sqlx::FromRow)]
struct PubService {
    id: Uuid,
    name: String,
    price: i64,
    duration_min: i32,
    category: Option<String>,
}

#[derive(Serialize, sqlx::FromRow)]
struct PubStaff {
    id: Uuid,
    branch_id: Uuid,
    full_name: String,
    position: Option<String>,
}

#[derive(Serialize)]
struct Info {
    name: String,
    branches: Vec<PubBranch>,
    services: Vec<PubService>,
    staff: Vec<PubStaff>,
    lead_min: i64,
    horizon_days: i64,
    cancel_before_min: i64,
}

async fn info(State(st): State<AppState>, Path(tenant_id): Path<Uuid>) -> AppResult<Json<Info>> {
    let name: String = sqlx::query_scalar("SELECT name FROM tenants WHERE id = $1")
        .bind(tenant_id)
        .fetch_optional(&st.pool)
        .await?
        .ok_or(AppError::NotFound)?;
    let branches = sqlx::query_as::<_, PubBranch>(
        "SELECT id, name, address, phone, timezone, to_char(open_time, 'HH24:MI') AS open_time, \
                to_char(close_time, 'HH24:MI') AS close_time \
         FROM branches WHERE tenant_id = $1 AND is_active AND online_booking ORDER BY name",
    )
    .bind(tenant_id)
    .fetch_all(&st.pool)
    .await?;
    let services = sqlx::query_as::<_, PubService>(
        "SELECT s.id, s.name, s.price, s.duration_min, c.name AS category \
         FROM services s LEFT JOIN categories c ON c.id = s.category_id \
         WHERE s.tenant_id = $1 AND s.is_active AND s.online_booking \
         ORDER BY c.name NULLS LAST, s.name",
    )
    .bind(tenant_id)
    .fetch_all(&st.pool)
    .await?;
    let staff = sqlx::query_as::<_, PubStaff>(
        "SELECT s.id, s.branch_id, s.full_name, s.position FROM staff s JOIN branches b ON b.id = s.branch_id \
         WHERE s.tenant_id = $1 AND s.is_active AND s.online_booking AND b.is_active AND b.online_booking \
         ORDER BY s.full_name",
    )
    .bind(tenant_id)
    .fetch_all(&st.pool)
    .await?;
    Ok(Json(Info {
        name,
        branches,
        services,
        staff,
        lead_min: LEAD_MIN,
        horizon_days: HORIZON_DAYS,
        cancel_before_min: CANCEL_BEFORE_MIN,
    }))
}

#[derive(Deserialize)]
struct SlotQuery {
    branch_id: Uuid,
    #[serde(with = "iso_date")]
    date: Date,
    /// Comma-separated, in the order they will be done.
    service_ids: String,
    staff_id: Option<Uuid>,
}

#[derive(Serialize)]
struct Slots {
    duration_min: i64,
    /// RFC 3339 start times.
    slots: Vec<String>,
}

async fn slots(State(st): State<AppState>, Path(tenant_id): Path<Uuid>, Query(q): Query<SlotQuery>) -> AppResult<Json<Slots>> {
    let ids = parse_ids(&q.service_ids)?;
    let plan = plan_day(&st, tenant_id, q.branch_id, q.date, &ids, q.staff_id).await?;
    let slots = plan
        .free_starts()
        .into_iter()
        .map(|t| t.format(&Rfc3339).map_err(|e| AppError::Internal(e.to_string())))
        .collect::<AppResult<_>>()?;
    Ok(Json(Slots { duration_min: plan.duration.whole_minutes(), slots }))
}

fn parse_ids(csv: &str) -> AppResult<Vec<Uuid>> {
    let ids = csv
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.parse::<Uuid>().map_err(|_| AppError::bad("service_ids must be ids")))
        .collect::<AppResult<Vec<_>>>()?;
    if ids.is_empty() || ids.len() > MAX_SERVICES {
        return Err(AppError::bad("choose between 1 and 5 services"));
    }
    Ok(ids)
}

/// One day at one branch: who can work when, and what is taken.
struct DayPlan {
    open: OffsetDateTime,
    close: OffsetDateTime,
    earliest: OffsetDateTime,
    duration: Duration,
    services: Vec<(Uuid, i32)>,
    /// staff id → working windows (sorted by fewest bookings first).
    staff: Vec<(Uuid, Vec<(OffsetDateTime, OffsetDateTime)>)>,
    busy: HashMap<Uuid, Vec<(OffsetDateTime, OffsetDateTime)>>,
}

impl DayPlan {
    /// The staff member who can take `[start, start + duration)`, if any.
    fn who_at(&self, start: OffsetDateTime) -> Option<Uuid> {
        let end = start + self.duration;
        if start < self.earliest || start < self.open || end > self.close {
            return None;
        }
        self.staff.iter().find_map(|(id, windows)| {
            let on_duty = windows.iter().any(|(a, b)| *a <= start && end <= *b);
            let clash = self.busy.get(id).is_some_and(|v| v.iter().any(|(a, b)| *a < end && start < *b));
            (on_duty && !clash).then_some(*id)
        })
    }

    fn free_starts(&self) -> Vec<OffsetDateTime> {
        let mut out = vec![];
        let mut t = self.open;
        while t + self.duration <= self.close {
            if self.who_at(t).is_some() {
                out.push(t);
            }
            t += Duration::minutes(STEP_MIN);
        }
        out
    }
}

async fn plan_day(
    st: &AppState,
    tenant_id: Uuid,
    branch_id: Uuid,
    date: Date,
    service_ids: &[Uuid],
    staff_id: Option<Uuid>,
) -> AppResult<DayPlan> {
    // The branch's day, its opening hours and today in its timezone.
    let (open, close, today): (OffsetDateTime, OffsetDateTime, Date) = sqlx::query_as(
        "SELECT ($3::date + open_time) AT TIME ZONE timezone, ($3::date + close_time) AT TIME ZONE timezone, \
                (now() AT TIME ZONE timezone)::date \
         FROM branches WHERE id = $1 AND tenant_id = $2 AND is_active AND online_booking",
    )
    .bind(branch_id)
    .bind(tenant_id)
    .bind(date)
    .fetch_optional(&st.pool)
    .await?
    .ok_or_else(|| AppError::bad("this branch does not take online bookings"))?;
    if date < today || date > today + Duration::days(HORIZON_DAYS) {
        return Err(AppError::bad("pick a date within the next 30 days"));
    }

    let rows: Vec<(Uuid, i32)> = sqlx::query_as(
        "SELECT id, duration_min FROM services WHERE tenant_id = $1 AND id = ANY($2) AND is_active AND online_booking",
    )
    .bind(tenant_id)
    .bind(service_ids)
    .fetch_all(&st.pool)
    .await?;
    let services = service_ids
        .iter()
        .map(|id| rows.iter().find(|r| r.0 == *id).copied().ok_or_else(|| AppError::bad("a service cannot be booked online")))
        .collect::<AppResult<Vec<_>>>()?;
    let duration = Duration::minutes(services.iter().map(|s| s.1 as i64).sum());

    let staff_ids: Vec<Uuid> = sqlx::query_scalar(
        "SELECT id FROM staff WHERE tenant_id = $1 AND branch_id = $2 AND is_active AND online_booking \
           AND ($3::uuid IS NULL OR id = $3) ORDER BY full_name",
    )
    .bind(tenant_id)
    .bind(branch_id)
    .bind(staff_id)
    .fetch_all(&st.pool)
    .await?;
    if staff_id.is_some() && staff_ids.is_empty() {
        return Err(AppError::bad("this staff member does not take online bookings"));
    }

    // Shifts of the whole branch that day decide whether shifts are used.
    let shifts: Vec<(Uuid, OffsetDateTime, OffsetDateTime)> = sqlx::query_as(
        "SELECT sh.staff_id, sh.starts_at, sh.ends_at FROM staff_shifts sh JOIN staff s ON s.id = sh.staff_id \
         WHERE s.branch_id = $1 AND s.is_active AND sh.starts_at < $3 AND sh.ends_at > $2",
    )
    .bind(branch_id)
    .bind(open)
    .bind(close)
    .fetch_all(&st.pool)
    .await?;
    let busy_rows: Vec<(Uuid, OffsetDateTime, OffsetDateTime)> = sqlx::query_as(
        "SELECT staff_id, starts_at, ends_at FROM appointment_items \
         WHERE staff_id = ANY($1) AND blocks_slot AND starts_at < $3 AND ends_at > $2",
    )
    .bind(&staff_ids)
    .bind(open)
    .bind(close)
    .fetch_all(&st.pool)
    .await?;
    let mut busy: HashMap<Uuid, Vec<(OffsetDateTime, OffsetDateTime)>> = HashMap::new();
    for (s, a, b) in busy_rows {
        busy.entry(s).or_default().push((a, b));
    }

    let uses_shifts = !shifts.is_empty();
    let mut staff: Vec<(Uuid, Vec<(OffsetDateTime, OffsetDateTime)>)> = staff_ids
        .into_iter()
        .map(|id| {
            let windows = if uses_shifts {
                shifts.iter().filter(|s| s.0 == id).map(|s| (s.1.max(open), s.2.min(close))).collect()
            } else {
                vec![(open, close)]
            };
            (id, windows)
        })
        .filter(|(_, windows)| !windows.is_empty())
        .collect();
    // Spread bookings: the least booked staff member gets the next one.
    staff.sort_by_key(|(id, _)| busy.get(id).map_or(0, Vec::len));

    Ok(DayPlan {
        open,
        close,
        earliest: OffsetDateTime::now_utc() + Duration::minutes(LEAD_MIN),
        duration,
        services,
        staff,
        busy,
    })
}

// ---------- signed-in customer ----------

#[derive(Serialize, sqlx::FromRow)]
struct Me {
    id: Uuid,
    code: String,
    full_name: String,
    phone: Option<String>,
    points: i32,
    wallet_balance: i64,
    shop: String,
}

async fn me(State(st): State<AppState>, c: CurrentCustomer) -> AppResult<Json<Me>> {
    Ok(Json(
        sqlx::query_as::<_, Me>(
            "SELECT c.id, c.code, c.full_name, c.phone, c.points, c.wallet_balance, t.name AS shop \
             FROM customers c JOIN tenants t ON t.id = c.tenant_id \
             WHERE c.id = $1 AND c.tenant_id = $2 AND c.deleted_at IS NULL",
        )
        .bind(c.customer_id)
        .bind(c.tenant_id)
        .fetch_optional(&st.pool)
        .await?
        .ok_or(AppError::Unauthorized)?,
    ))
}

#[derive(Serialize, sqlx::FromRow)]
struct MyAppointment {
    id: Uuid,
    branch_id: Uuid,
    branch_name: String,
    branch_phone: Option<String>,
    #[serde(with = "time::serde::rfc3339")]
    starts_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    ends_at: OffsetDateTime,
    status: String,
    note: Option<String>,
    total: i64,
    can_cancel: bool,
    #[sqlx(skip)]
    items: Vec<MyItem>,
}

#[derive(Serialize, sqlx::FromRow)]
struct MyItem {
    #[serde(skip)]
    appointment_id: Uuid,
    service_name: String,
    staff_name: Option<String>,
    #[serde(with = "time::serde::rfc3339")]
    starts_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    ends_at: OffsetDateTime,
    price: i64,
}

async fn my_appointments(State(st): State<AppState>, c: CurrentCustomer) -> AppResult<Json<Vec<MyAppointment>>> {
    Ok(Json(load_appointments(&st, c.tenant_id, Some(c.customer_id), None).await?))
}

/// A customer's appointments (last 180 days), or one appointment by id.
async fn load_appointments(st: &AppState, tenant_id: Uuid, customer_id: Option<Uuid>, id: Option<Uuid>) -> AppResult<Vec<MyAppointment>> {
    if customer_id.is_none() && id.is_none() {
        return Ok(vec![]);
    }
    let mut rows = sqlx::query_as::<_, MyAppointment>(
        "SELECT a.id, a.branch_id, b.name AS branch_name, b.phone AS branch_phone, a.starts_at, a.ends_at, a.status, a.note, \
                COALESCE((SELECT SUM(i.price) FROM appointment_items i WHERE i.appointment_id = a.id), 0)::int8 AS total, \
                (a.status IN ('booked', 'confirmed') AND a.starts_at > now() + make_interval(mins => $3)) AS can_cancel \
         FROM appointments a JOIN branches b ON b.id = a.branch_id \
         WHERE a.tenant_id = $1 AND ($2::uuid IS NULL OR a.customer_id = $2) AND ($4::uuid IS NULL OR a.id = $4) \
           AND a.starts_at > now() - interval '180 days' \
         ORDER BY a.starts_at DESC LIMIT 100",
    )
    .bind(tenant_id)
    .bind(customer_id)
    .bind(CANCEL_BEFORE_MIN as i32)
    .bind(id)
    .fetch_all(&st.pool)
    .await?;
    let ids: Vec<Uuid> = rows.iter().map(|a| a.id).collect();
    let items = sqlx::query_as::<_, MyItem>(
        "SELECT i.appointment_id, s.name AS service_name, st.full_name AS staff_name, i.starts_at, i.ends_at, i.price \
         FROM appointment_items i JOIN services s ON s.id = i.service_id LEFT JOIN staff st ON st.id = i.staff_id \
         WHERE i.appointment_id = ANY($1) ORDER BY i.sort, i.starts_at",
    )
    .bind(&ids)
    .fetch_all(&st.pool)
    .await?;
    for it in items {
        if let Some(a) = rows.iter_mut().find(|a| a.id == it.appointment_id) {
            a.items.push(it);
        }
    }
    Ok(rows)
}

#[derive(Deserialize)]
struct BookReq {
    branch_id: Uuid,
    service_ids: Vec<Uuid>,
    #[serde(with = "time::serde::rfc3339")]
    starts_at: OffsetDateTime,
    /// A chosen staff member; any free one when absent.
    staff_id: Option<Uuid>,
    note: Option<String>,
}

/// Booking by a signed-in customer (OTP session).
async fn book(
    State(st): State<AppState>,
    c: CurrentCustomer,
    headers: HeaderMap,
    Json(b): Json<BookReq>,
) -> AppResult<(StatusCode, Json<serde_json::Value>)> {
    let key = idem::key(&headers)?;
    if let Some(prev) = idem::stored(&st.pool, c.customer_id, key.as_deref()).await? {
        return Ok((StatusCode::OK, Json(prev)));
    }
    let input = checked_booking(&st, c.tenant_id, &b).await?;
    let out = create(&st, c.tenant_id, c.customer_id, key, input, None).await?;
    idem::respond(out, StatusCode::CREATED)
}

#[derive(Deserialize)]
struct GuestBookReq {
    #[serde(flatten)]
    booking: BookReq,
    full_name: String,
    phone: String,
}

#[derive(Serialize)]
struct GuestBooked {
    #[serde(flatten)]
    appointment: serde_json::Value,
    /// Lets this browser view and cancel the booking; shown only once.
    manage_token: Option<String>,
}

/// Booking without signing in: name and phone, no verification. The
/// customer with that phone is used (or created); a random token, stored
/// hashed on the appointment, lets the booker view and cancel it. A phone may
/// hold at most `MAX_GUEST_UPCOMING` upcoming online bookings.
async fn book_guest(
    State(st): State<AppState>,
    Path(tenant_id): Path<Uuid>,
    headers: HeaderMap,
    Json(b): Json<GuestBookReq>,
) -> AppResult<(StatusCode, Json<GuestBooked>)> {
    let phone = normalize_vn_phone(&b.phone).ok_or_else(|| AppError::bad("enter a valid mobile number"))?;
    let name = b.full_name.trim();
    if name.is_empty() || name.chars().count() > 100 {
        return Err(AppError::bad("full_name is required for a new customer"));
    }
    let key = idem::key(&headers)?;
    let existing = find_customer(&st, tenant_id, &phone).await?;
    if let Some(c) = &existing
        && let Some(prev) = idem::stored(&st.pool, c.id, key.as_deref()).await?
    {
        // The token was handed out with the first answer only.
        return Ok((StatusCode::OK, Json(GuestBooked { appointment: prev, manage_token: None })));
    }
    let input = checked_booking(&st, tenant_id, &b.booking).await?;
    // The desk sees who booked when the typed name differs from the record.
    let booker = existing.as_ref().filter(|c| !c.full_name.trim().eq_ignore_ascii_case(name)).map(|_| format!("Người đặt: {name}"));
    let customer_id = match existing {
        Some(c) => {
            let upcoming: i64 = sqlx::query_scalar(
                "SELECT COUNT(*) FROM appointments WHERE customer_id = $1 AND source = 'online' \
                   AND status IN ('booked', 'confirmed') AND starts_at > now()",
            )
            .bind(c.id)
            .fetch_one(&st.pool)
            .await?;
            if upcoming >= MAX_GUEST_UPCOMING {
                return Err(AppError::TooManyRequests("this phone already has 3 upcoming online bookings".into()));
            }
            c.id
        }
        None => {
            customers::create(
                &st.pool,
                tenant_id,
                CreateCustomer {
                    code: None,
                    full_name: name.to_string(),
                    phone: Some(phone.clone()),
                    birthday: None,
                    gender: None,
                    skin_note: None,
                    source: Some("online".into()),
                    photo_consent: false,
                },
            )
            .await?
            .id
        }
    };
    let token = random_token()?;
    let out = create(&st, tenant_id, customer_id, key, input, Some((sha256_hex(&token), booker))).await?;
    let (status, Json(appointment)) = idem::respond(out, StatusCode::CREATED)?;
    let manage_token = (status == StatusCode::CREATED).then_some(token);
    Ok((status, Json(GuestBooked { appointment, manage_token })))
}

/// Validates the request against today's free times and builds the
/// appointment: all services back to back with the staff member found free.
async fn checked_booking(st: &AppState, tenant_id: Uuid, b: &BookReq) -> AppResult<CreateAppointment> {
    if b.service_ids.is_empty() || b.service_ids.len() > MAX_SERVICES {
        return Err(AppError::bad("choose between 1 and 5 services"));
    }
    if b.note.as_deref().is_some_and(|n| n.chars().count() > 500) {
        return Err(AppError::bad("the note may be at most 500 characters"));
    }
    let date: Date = sqlx::query_scalar("SELECT ($1 AT TIME ZONE timezone)::date FROM branches WHERE id = $2 AND tenant_id = $3")
        .bind(b.starts_at)
        .bind(b.branch_id)
        .bind(tenant_id)
        .fetch_optional(&st.pool)
        .await?
        .ok_or_else(|| AppError::bad("this branch does not take online bookings"))?;
    let plan = plan_day(st, tenant_id, b.branch_id, date, &b.service_ids, b.staff_id).await?;
    let on_grid = (b.starts_at - plan.open).whole_minutes() % STEP_MIN == 0;
    let Some(staff) = plan.who_at(b.starts_at).filter(|_| on_grid) else {
        return Err(AppError::Conflict("this time is no longer available".into()));
    };
    let items = plan
        .services
        .iter()
        .map(|(service_id, _)| ItemInput {
            id: None,
            service_id: *service_id,
            staff_id: Some(staff),
            seller_staff_id: None,
            room_id: None,
            starts_at: None,
            ends_at: None,
            price: None,
        })
        .collect();
    Ok(CreateAppointment {
        branch_id: b.branch_id,
        customer_id: None,
        starts_at: Some(b.starts_at),
        source: Some("online".into()),
        note: optional(b.note.clone()),
        items,
    })
}

/// Creates the booking for `customer_id`. A guest booking also stores the
/// token hash and may prepend a line for the desk to the note.
async fn create(
    st: &AppState,
    tenant_id: Uuid,
    customer_id: Uuid,
    key: Option<String>,
    mut input: CreateAppointment,
    guest: Option<(String, Option<String>)>,
) -> AppResult<idem::Outcome<Appointment>> {
    input.customer_id = Some(customer_id);
    if let Some((_, Some(line))) = &guest {
        input.note = Some(match input.note.take() {
            Some(n) => format!("{line}\n{n}"),
            None => line.clone(),
        });
    }
    let out = appts::create_online(&st.pool, &st.hub, &st.push, tenant_id, customer_id, key, input)
        .await
        .map_err(|e| match e {
            // Someone took the slot between the check and the insert.
            AppError::Conflict(_) | AppError::ConflictWith(..) => AppError::Conflict("this time is no longer available".into()),
            other => other,
        })?;
    if let idem::Outcome::Done(a) = &out {
        if let Some((hash, ..)) = &guest {
            sqlx::query("UPDATE appointments SET manage_token_hash = $2 WHERE id = $1")
                .bind(a.id)
                .bind(hash)
                .execute(&st.pool)
                .await?;
        }
        notify_desk(st, tenant_id, a.id, "Lịch hẹn online mới");
    }
    Ok(out)
}

#[derive(Deserialize)]
struct CancelReq {
    status: String,
}

/// `{"status": "cancelled"}` is the only change a customer can make.
async fn cancel(
    State(st): State<AppState>,
    c: CurrentCustomer,
    Path(id): Path<Uuid>,
    Json(b): Json<CancelReq>,
) -> AppResult<StatusCode> {
    if b.status != "cancelled" {
        return Err(AppError::bad("customers can only cancel"));
    }
    cancel_as(&st, c.tenant_id, id, Some(c.customer_id), None).await
}

/// The booking token from the `X-Booking-Token` header, hashed.
fn token_hash(headers: &HeaderMap) -> AppResult<String> {
    let t = headers
        .get("x-booking-token")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|t| t.len() == 64)
        .ok_or(AppError::NotFound)?;
    Ok(sha256_hex(t))
}

async fn view_guest(
    State(st): State<AppState>,
    Path((tenant_id, id)): Path<(Uuid, Uuid)>,
    headers: HeaderMap,
) -> AppResult<Json<MyAppointment>> {
    let hash = token_hash(&headers)?;
    let ok: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM appointments WHERE id = $1 AND tenant_id = $2 AND manage_token_hash = $3)")
        .bind(id)
        .bind(tenant_id)
        .bind(&hash)
        .fetch_one(&st.pool)
        .await?;
    if !ok {
        return Err(AppError::NotFound);
    }
    load_appointments(&st, tenant_id, None, Some(id)).await?.pop().map(Json).ok_or(AppError::NotFound)
}

async fn cancel_guest(
    State(st): State<AppState>,
    Path((tenant_id, id)): Path<(Uuid, Uuid)>,
    headers: HeaderMap,
) -> AppResult<StatusCode> {
    let hash = token_hash(&headers)?;
    cancel_as(&st, tenant_id, id, None, Some(hash)).await
}

/// Cancels an appointment owned by the customer or matching the token.
async fn cancel_as(st: &AppState, tenant_id: Uuid, id: Uuid, customer_id: Option<Uuid>, token_hash: Option<String>) -> AppResult<StatusCode> {
    if customer_id.is_none() && token_hash.is_none() {
        return Err(AppError::NotFound);
    }
    let mut tx = st.pool.begin().await?;
    let row: Option<(String, OffsetDateTime)> = sqlx::query_as(
        "SELECT status, starts_at FROM appointments WHERE id = $1 AND tenant_id = $2 \
           AND ($3::uuid IS NULL OR customer_id = $3) AND ($4::text IS NULL OR manage_token_hash = $4) FOR UPDATE",
    )
    .bind(id)
    .bind(tenant_id)
    .bind(customer_id)
    .bind(token_hash)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((status, starts_at)) = row else { return Err(AppError::NotFound) };
    if !matches!(status.as_str(), "booked" | "confirmed") {
        return Err(AppError::Conflict("this appointment can no longer be cancelled".into()));
    }
    if starts_at <= OffsetDateTime::now_utc() + Duration::minutes(CANCEL_BEFORE_MIN) {
        return Err(AppError::Conflict("it is too late to cancel online; please call the shop".into()));
    }
    sqlx::query("UPDATE appointments SET status = 'cancelled' WHERE id = $1").bind(id).execute(&mut *tx).await?;
    let staff: Vec<Uuid> = sqlx::query_scalar(
        "UPDATE appointment_items SET blocks_slot = false WHERE appointment_id = $1 AND staff_id IS NOT NULL RETURNING staff_id",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    let appt = appt_repo::get(&mut tx, tenant_id, id).await?.ok_or(AppError::NotFound)?;
    tx.commit().await?;

    st.hub.appointment("appointment.updated", tenant_id, &appt);
    let mut seen = vec![];
    for s in staff {
        if !seen.contains(&s) {
            seen.push(s);
            st.push.notify_appointment(s, id, "Khách hủy lịch");
        }
    }
    notify_desk(st, tenant_id, id, "Khách hủy lịch online");
    Ok(StatusCode::NO_CONTENT)
}

fn random_token() -> AppResult<String> {
    let mut b = [0u8; 32];
    getrandom::fill(&mut b).map_err(|e| AppError::Internal(format!("getrandom: {e}")))?;
    Ok(hex::encode(b))
}

async fn my_packages(State(st): State<AppState>, c: CurrentCustomer) -> AppResult<Json<Vec<CustomerPackage>>> {
    let mut list = packages::customer_packages(&st.pool, c.customer_id, false).await?;
    list.retain(|p| p.status != "void");
    Ok(Json(list))
}

#[derive(Serialize, sqlx::FromRow)]
struct MyInvoice {
    id: Uuid,
    code: String,
    branch_name: String,
    #[serde(with = "time::serde::rfc3339")]
    created_at: OffsetDateTime,
    total: i64,
    paid: i64,
    status: String,
    items: Option<String>,
}

async fn my_history(State(st): State<AppState>, c: CurrentCustomer) -> AppResult<Json<Vec<MyInvoice>>> {
    Ok(Json(
        sqlx::query_as::<_, MyInvoice>(
            "SELECT i.id, i.code, b.name AS branch_name, i.created_at, i.total, i.paid, i.status, \
                    (SELECT string_agg(it.name, ', ' ORDER BY it.id) FROM invoice_items it WHERE it.invoice_id = i.id) AS items \
             FROM invoices i JOIN branches b ON b.id = i.branch_id \
             WHERE i.tenant_id = $1 AND i.customer_id = $2 AND i.status <> 'void' \
             ORDER BY i.created_at DESC LIMIT 100",
        )
        .bind(c.tenant_id)
        .bind(c.customer_id)
        .fetch_all(&st.pool)
        .await?,
    ))
}

/// Recipients, start time, customer name and services of a booking.
type DeskNotice = (Vec<Uuid>, String, Option<String>, Option<String>);

/// Tells the staff who manage the calendar (`appointment.update`) about a
/// booking or cancellation made online.
fn notify_desk(st: &AppState, tenant_id: Uuid, appointment_id: Uuid, title: &'static str) {
    let st = st.clone();
    tokio::spawn(async move {
        let row: Result<Option<DeskNotice>, sqlx::Error> = sqlx::query_as(
            "SELECT ARRAY(SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id \
                          WHERE u.tenant_id = $1 AND u.is_active \
                            AND r.permissions && ARRAY['*', 'appointment.*', 'appointment.update']), \
                    to_char(a.starts_at AT TIME ZONE b.timezone, 'HH24:MI DD/MM'), cu.full_name, \
                    (SELECT string_agg(s.name, ', ' ORDER BY i.starts_at) FROM appointment_items i \
                     JOIN services s ON s.id = i.service_id WHERE i.appointment_id = a.id) \
             FROM appointments a JOIN branches b ON b.id = a.branch_id LEFT JOIN customers cu ON cu.id = a.customer_id \
             WHERE a.id = $2 AND a.tenant_id = $1",
        )
        .bind(tenant_id)
        .bind(appointment_id)
        .fetch_optional(&st.pool)
        .await;
        match row {
            Ok(Some((users, at, customer, services))) => st.push.notify_users(
                users,
                "online_booking",
                Message {
                    title: format!("{title}: {at}"),
                    body: describe(customer.as_deref(), services.as_deref()),
                    url: format!("/appointments/{appointment_id}"),
                    tag: Some(format!("appt-{appointment_id}")),
                },
            ),
            Ok(None) => {}
            Err(e) => tracing::warn!("online booking notice: {e}"),
        }
    });
}
