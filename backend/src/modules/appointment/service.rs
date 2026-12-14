//! Appointments. Each item (service) has its own performer, room, seller
//! and time slot; the appointment's `starts_at`/`ends_at` is the span of its
//! items. Double booking is prevented by EXCLUDE constraints on
//! `appointment_items` (→ 409). A pre-check in the same transaction finds
//! the clashing line first, so the 409 can name it and suggest a free time;
//! the constraint still settles races.

use std::collections::{HashMap, HashSet};

use sqlx::{PgConnection, PgPool};
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use super::{
    dto::{
        Appointment, AppointmentQuery, AvailabilityQuery, CreateAppointment, ItemInput,
        StaffAvailability, UpdateAppointment, UpdateItem,
    },
    repo::{self, Changes, ItemState, NewAppointment, NewItem},
};
use crate::{
    auth::CurrentUser,
    error::{AppError, AppResult},
    idem::{self, Outcome},
    push::Push,
    realtime::Hub,
    util::optional,
};

/// Longest item, and longest span of one appointment.
const MAX_LENGTH: Duration = Duration::hours(12);
/// Widest window a list request may cover.
const MAX_RANGE: Duration = Duration::days(42);
const MAX_ITEMS: usize = 20;
pub const STATUSES: [&str; 7] = ["booked", "confirmed", "arrived", "in_service", "done", "cancelled", "no_show"];
const PAYMENT_STATUSES: [&str; 3] = ["unpaid", "partial", "paid"];

pub async fn list(pool: &PgPool, tenant_id: Uuid, q: AppointmentQuery) -> AppResult<Vec<Appointment>> {
    if q.to <= q.from {
        return Err(AppError::bad("`to` must be after `from`"));
    }
    if q.to - q.from > MAX_RANGE {
        return Err(AppError::bad("the range from `from` to `to` may not exceed 42 days"));
    }
    if let Some(s) = q.status.iter().find(|s| !STATUSES.contains(&s.as_str())) {
        return Err(AppError::bad(format!("unknown status '{s}'")));
    }
    if let Some(s) = q.payment_status.iter().find(|s| !PAYMENT_STATUSES.contains(&s.as_str())) {
        return Err(AppError::bad(format!("unknown payment_status '{s}'")));
    }
    if q.limit.is_some_and(|l| !(1..=200).contains(&l)) {
        return Err(AppError::bad("limit must be between 1 and 200"));
    }
    let mut conn = pool.acquire().await?;
    repo::list(&mut conn, tenant_id, &q).await
}

pub async fn get(pool: &PgPool, tenant_id: Uuid, id: Uuid) -> AppResult<Appointment> {
    let mut conn = pool.acquire().await?;
    repo::get(&mut conn, tenant_id, id).await?.ok_or(AppError::NotFound)
}

/// Which staff members of a branch are free in a time window.
pub async fn availability(pool: &PgPool, tenant_id: Uuid, q: AvailabilityQuery) -> AppResult<Vec<StaffAvailability>> {
    let mut conn = pool.acquire().await?;
    if !repo::branch_ok(&mut conn, tenant_id, q.branch_id).await? {
        return Err(AppError::bad("branch_id not found"));
    }
    let ends_at = match (q.ends_at, q.service_id) {
        (Some(e), _) => e,
        (None, Some(sid)) => {
            let svc = repo::services(&mut conn, tenant_id, &[sid])
                .await?
                .pop()
                .ok_or_else(|| AppError::bad("service_id not found or inactive"))?;
            q.starts_at + Duration::minutes(i64::from(svc.duration_min))
        }
        (None, None) => return Err(AppError::bad("ends_at or service_id is required")),
    };
    check_window(q.starts_at, ends_at)?;
    repo::availability(&mut conn, tenant_id, q.branch_id, q.starts_at, ends_at, q.exclude_appointment_id).await
}

pub async fn create(
    pool: &PgPool,
    hub: &Hub,
    push: &Push,
    user: &CurrentUser,
    idem_key: Option<String>,
    input: CreateAppointment,
) -> AppResult<Outcome<Appointment>> {
    create_as(pool, hub, push, user, Some(user.user_id), idem_key, input).await
}

/// A booking made by the customer (online): no staff user, no price
/// overrides. The idempotency key is scoped to the customer.
pub async fn create_online(
    pool: &PgPool,
    hub: &Hub,
    push: &Push,
    tenant_id: Uuid,
    customer_id: Uuid,
    idem_key: Option<String>,
    input: CreateAppointment,
) -> AppResult<Outcome<Appointment>> {
    let actor = CurrentUser { user_id: customer_id, tenant_id, perms: vec![] };
    create_as(pool, hub, push, &actor, None, idem_key, input).await
}

async fn create_as(
    pool: &PgPool,
    hub: &Hub,
    push: &Push,
    user: &CurrentUser,
    created_by: Option<Uuid>,
    idem_key: Option<String>,
    input: CreateAppointment,
) -> AppResult<Outcome<Appointment>> {
    let tenant_id = user.tenant_id;
    let mut tx = pool.begin().await?;
    if let Some(prev) = idem::claim(&mut tx, user.user_id, idem_key.as_deref()).await? {
        return Ok(prev);
    }
    let branch_id = input.branch_id;
    if !repo::branch_ok(&mut tx, tenant_id, branch_id).await? {
        return Err(AppError::bad("branch_id not found"));
    }
    if let Some(c) = input.customer_id
        && !repo::customer_ok(&mut tx, tenant_id, c).await?
    {
        return Err(AppError::bad("customer_id not found"));
    }
    let items = resolve_items(&mut tx, user, branch_id, &input.items, input.starts_at, &[]).await?;
    check_slots(&mut tx, None, &items).await?;
    let (starts_at, ends_at) = span(&items);

    let id = Uuid::now_v7();
    repo::insert(
        &mut tx,
        &NewAppointment {
            id,
            tenant_id,
            branch_id,
            customer_id: input.customer_id,
            starts_at,
            ends_at,
            source: optional(input.source),
            note: optional(input.note),
            created_by,
        },
    )
    .await?;
    for (n, it) in items.iter().enumerate() {
        repo::insert_item(&mut tx, id, sort(n), it).await?;
    }
    let appt = repo::get(&mut tx, tenant_id, id).await?.ok_or(AppError::NotFound)?;
    idem::store(&mut tx, user.user_id, idem_key.as_deref(), &appt).await?;
    tx.commit().await?;

    hub.appointment("appointment.created", tenant_id, &appt);
    notify_changes(push, &appt, &[], &items, false);
    Ok(Outcome::Done(appt))
}

pub async fn update(
    pool: &PgPool,
    hub: &Hub,
    push: &Push,
    user: &CurrentUser,
    id: Uuid,
    u: UpdateAppointment,
) -> AppResult<Appointment> {
    let tenant_id = user.tenant_id;
    let mut tx = pool.begin().await?;
    let cur = repo::lock(&mut tx, tenant_id, id).await?.ok_or(AppError::NotFound)?;

    if u.touches_schedule() && is_closed(&cur.status) {
        return Err(AppError::Conflict(format!(
            "appointment is '{}' and can no longer be rescheduled",
            cur.status
        )));
    }

    let mut ch = Changes::default();
    if let Some(status) = u.status.as_deref()
        && status != cur.status
    {
        check_transition(&cur.status, status)?;
        ch.status = Some(status.to_string());
    }
    if let Some(Some(c)) = u.customer_id
        && !repo::customer_ok(&mut tx, tenant_id, c).await?
    {
        return Err(AppError::bad("customer_id not found"));
    }
    ch.customer_id = u.customer_id;
    ch.source = u.source.map(optional);
    ch.note = u.note.map(optional);

    let before = repo::item_states(&mut tx, id).await?;
    let new_items = match (&u.items, u.starts_at) {
        (Some(list), start) => Some(resolve_items(&mut tx, user, cur.branch_id, list, start, &before).await?),
        // Moving the appointment moves every item by the same amount.
        (None, Some(start)) if start != cur.starts_at => {
            let delta = start - cur.starts_at;
            Some(
                before
                    .iter()
                    .map(|b| NewItem { starts_at: b.starts_at + delta, ends_at: b.ends_at + delta, ..to_new(b) })
                    .collect(),
            )
        }
        _ => None,
    };
    if let Some(items) = &new_items {
        check_slots(&mut tx, Some(id), items).await?;
    }

    let cancelling = matches!(ch.status.as_deref(), Some("cancelled" | "no_show"));
    repo::update(&mut tx, id, ch).await?;
    if let Some(items) = &new_items {
        write_items(&mut tx, id, &before, items).await?;
    }
    let appt = repo::get(&mut tx, tenant_id, id).await?.ok_or(AppError::NotFound)?;
    tx.commit().await?;

    hub.appointment("appointment.updated", tenant_id, &appt);
    let after: Vec<NewItem> = new_items.unwrap_or_else(|| before.iter().map(to_new).collect());
    notify_changes(push, &appt, &before, &after, cancelling);
    Ok(appt)
}

/// Moves or reassigns one service of an appointment.
pub async fn update_item(
    pool: &PgPool,
    hub: &Hub,
    push: &Push,
    user: &CurrentUser,
    id: Uuid,
    item_id: Uuid,
    u: UpdateItem,
) -> AppResult<Appointment> {
    let tenant_id = user.tenant_id;
    let mut tx = pool.begin().await?;
    let cur = repo::lock(&mut tx, tenant_id, id).await?.ok_or(AppError::NotFound)?;
    if is_closed(&cur.status) {
        return Err(AppError::Conflict(format!(
            "appointment is '{}' and can no longer be rescheduled",
            cur.status
        )));
    }
    let before = repo::item_states(&mut tx, id).await?;
    let Some(old) = before.iter().find(|b| b.id == item_id) else {
        return Err(AppError::NotFound);
    };
    if let Some(p) = u.price {
        user.require("appointment.price")?;
        if p < 0 {
            return Err(AppError::bad("price must be >= 0"));
        }
    }
    let (starts_at, ends_at) = match (u.starts_at, u.ends_at) {
        (Some(s), Some(e)) => (s, e),
        (Some(s), None) => (s, s + (old.ends_at - old.starts_at)),
        (None, Some(e)) => (old.starts_at, e),
        (None, None) => (old.starts_at, old.ends_at),
    };
    let next = NewItem {
        staff_id: u.staff_id.unwrap_or(old.staff_id),
        seller_staff_id: u.seller_staff_id.unwrap_or(old.seller_staff_id),
        room_id: u.room_id.unwrap_or(old.room_id),
        starts_at,
        ends_at,
        price: u.price.unwrap_or(old.price),
        ..to_new(old)
    };
    check_item(&mut tx, tenant_id, cur.branch_id, &next).await?;
    let after: Vec<NewItem> = before.iter().map(|b| if b.id == item_id { next.clone() } else { to_new(b) }).collect();
    check_span(&after)?;
    check_slots(&mut tx, Some(id), &after).await?;
    write_items(&mut tx, id, &before, &after).await?;
    let appt = repo::get(&mut tx, tenant_id, id).await?.ok_or(AppError::NotFound)?;
    tx.commit().await?;

    hub.appointment("appointment.updated", tenant_id, &appt);
    notify_changes(push, &appt, &before, &after, false);
    Ok(appt)
}

// ---------- writing ----------

/// Replaces the items of an appointment with `items` (matched by id) and
/// refreshes its span. Existing items stop blocking their slots while they
/// are rewritten, so moves inside the same appointment (two services
/// swapping times) do not clash with their own old positions.
async fn write_items(conn: &mut PgConnection, id: Uuid, before: &[ItemState], items: &[NewItem]) -> AppResult<()> {
    sqlx::query("UPDATE appointment_items SET blocks_slot = false WHERE appointment_id = $1")
        .bind(id)
        .execute(&mut *conn)
        .await?;
    let keep: HashSet<Uuid> = items.iter().map(|i| i.id).collect();
    let removed: Vec<Uuid> = before.iter().map(|b| b.id).filter(|b| !keep.contains(b)).collect();
    repo::delete_items(conn, &removed).await?;
    let existing: HashSet<Uuid> = before.iter().map(|b| b.id).collect();
    for (n, it) in items.iter().enumerate() {
        if existing.contains(&it.id) {
            repo::update_item(conn, sort(n), it).await?;
        } else {
            repo::insert_item(conn, id, sort(n), it).await?;
        }
    }
    sqlx::query("UPDATE appointment_items SET blocks_slot = true WHERE appointment_id = $1")
        .bind(id)
        .execute(&mut *conn)
        .await?;
    repo::refresh_span(conn, id).await
}

fn to_new(b: &ItemState) -> NewItem {
    NewItem {
        id: b.id,
        service_id: b.service_id,
        staff_id: b.staff_id,
        seller_staff_id: b.seller_staff_id,
        room_id: b.room_id,
        starts_at: b.starts_at,
        ends_at: b.ends_at,
        price: b.price,
    }
}

fn sort(n: usize) -> i32 {
    i32::try_from(n).unwrap_or(i32::MAX)
}

// ---------- validation ----------

/// Builds the items: looks up the services, fills in default times (each
/// item follows the previous one unless it has its own time) and prices.
async fn resolve_items(
    conn: &mut PgConnection,
    user: &CurrentUser,
    branch_id: Uuid,
    input: &[ItemInput],
    default_start: Option<OffsetDateTime>,
    existing: &[ItemState],
) -> AppResult<Vec<NewItem>> {
    if input.is_empty() || input.len() > MAX_ITEMS {
        return Err(AppError::bad("an appointment needs between 1 and 20 services"));
    }
    if input.iter().any(|i| i.price.is_some()) {
        user.require("appointment.price")?;
    }
    let ids: Vec<Uuid> = input.iter().map(|i| i.service_id).collect();
    let services: HashMap<Uuid, repo::ServiceInfo> = repo::services(conn, user.tenant_id, &ids)
        .await?
        .into_iter()
        .map(|s| (s.id, s))
        .collect();
    let old: HashMap<Uuid, &ItemState> = existing.iter().map(|e| (e.id, e)).collect();

    let mut seen = HashSet::new();
    let mut items: Vec<NewItem> = Vec::with_capacity(input.len());
    for (n, it) in input.iter().enumerate() {
        let item = build_item(it, &services, &old, &mut seen, items.last(), default_start)
            .map_err(|e| with_index(e, n))?;
        check_item(conn, user.tenant_id, branch_id, &item).await.map_err(|e| with_index(e, n))?;
        items.push(item);
    }
    check_span(&items)?;
    Ok(items)
}

fn build_item(
    it: &ItemInput,
    services: &HashMap<Uuid, repo::ServiceInfo>,
    old: &HashMap<Uuid, &ItemState>,
    seen: &mut HashSet<Uuid>,
    last: Option<&NewItem>,
    default_start: Option<OffsetDateTime>,
) -> AppResult<NewItem> {
    let svc = services
        .get(&it.service_id)
        .ok_or_else(|| AppError::bad(format!("service {} not found or inactive", it.service_id)))?;
    let prev = match it.id {
        Some(iid) => {
            if !seen.insert(iid) {
                return Err(AppError::bad("an item id appears twice"));
            }
            Some(*old.get(&iid).ok_or_else(|| AppError::bad("item id not found in this appointment"))?)
        }
        None => None,
    };
    let same_service = prev.is_some_and(|p| p.service_id == svc.id);
    let starts_at = match (it.starts_at, prev) {
        (Some(s), _) => s,
        // A kept item without a new time stays where it is.
        (None, Some(p)) => p.starts_at,
        (None, None) => last
            .map(|l| l.ends_at)
            .or(default_start)
            .ok_or_else(|| AppError::bad("starts_at is required for the first service"))?,
    };
    let ends_at = match (it.ends_at, prev) {
        (Some(e), _) => e,
        (None, Some(p)) if same_service => starts_at + (p.ends_at - p.starts_at),
        _ => starts_at + Duration::minutes(i64::from(svc.duration_min)),
    };
    let price = match (it.price, prev) {
        (Some(p), _) if p < 0 => return Err(AppError::bad("price must be >= 0")),
        (Some(p), _) => p,
        (None, Some(p)) if same_service => p.price,
        _ => svc.price,
    };
    Ok(NewItem {
        id: it.id.unwrap_or_else(Uuid::now_v7),
        service_id: svc.id,
        staff_id: it.staff_id,
        seller_staff_id: it.seller_staff_id,
        room_id: it.room_id,
        starts_at,
        ends_at,
        price,
    })
}

/// Staff, seller and room belong to the branch; the slot is sane.
async fn check_item(conn: &mut PgConnection, tenant_id: Uuid, branch_id: Uuid, it: &NewItem) -> AppResult<()> {
    check_window(it.starts_at, it.ends_at)?;
    for (s, field) in [(it.staff_id, "staff_id"), (it.seller_staff_id, "seller_staff_id")] {
        if let Some(s) = s
            && !repo::staff_ok(conn, tenant_id, branch_id, s).await?
        {
            return Err(AppError::bad(format!("{field} not found in this branch or inactive")));
        }
    }
    if let Some(r) = it.room_id
        && !repo::room_ok(conn, branch_id, r).await?
    {
        return Err(AppError::bad("room_id not found in this branch or inactive"));
    }
    Ok(())
}

/// Finds the first item whose performer or room is already taken, by this
/// appointment's other items or by another booking, and reports it with
/// the nearest free start for that performer.
async fn check_slots(conn: &mut PgConnection, appointment_id: Option<Uuid>, items: &[NewItem]) -> AppResult<()> {
    for (n, it) in items.iter().enumerate() {
        let earlier = &items[..n];
        if let Some(staff) = it.staff_id
            && (earlier.iter().any(|o| o.staff_id == Some(staff) && overlaps(o, it))
                || taken(conn, Slot::Staff(staff), it, appointment_id).await?)
        {
            let suggestion = next_free(conn, staff, it, items, appointment_id).await?;
            return Err(slot_conflict("the staff member is already booked at this time", "staff", n, it, suggestion));
        }
        if let Some(room) = it.room_id
            && (earlier.iter().any(|o| o.room_id == Some(room) && overlaps(o, it))
                || taken(conn, Slot::Room(room), it, appointment_id).await?)
        {
            return Err(slot_conflict("the room is already booked at this time", "room", n, it, None));
        }
    }
    Ok(())
}

fn overlaps(a: &NewItem, b: &NewItem) -> bool {
    a.starts_at < b.ends_at && b.starts_at < a.ends_at
}

enum Slot {
    Staff(Uuid),
    Room(Uuid),
}

/// Whether another appointment holds this staff member / room in the item's slot.
async fn taken(conn: &mut PgConnection, slot: Slot, it: &NewItem, appointment_id: Option<Uuid>) -> AppResult<bool> {
    let (col, id) = match slot {
        Slot::Staff(id) => ("staff_id", id),
        Slot::Room(id) => ("room_id", id),
    };
    Ok(sqlx::query_scalar(sqlf!(
        "SELECT EXISTS (SELECT 1 FROM appointment_items WHERE {col} = $1 AND blocks_slot \
           AND starts_at < $3 AND ends_at > $2 AND ($4::uuid IS NULL OR appointment_id <> $4))"
    ))
    .bind(id)
    .bind(it.starts_at)
    .bind(it.ends_at)
    .bind(appointment_id)
    .fetch_one(conn)
    .await?)
}

/// Earliest start at or after the requested one, within 24 h, where the
/// performer is free for the item's whole duration.
async fn next_free(
    conn: &mut PgConnection,
    staff_id: Uuid,
    it: &NewItem,
    items: &[NewItem],
    appointment_id: Option<Uuid>,
) -> AppResult<Option<OffsetDateTime>> {
    let horizon = it.starts_at + Duration::hours(24);
    let mut busy: Vec<(OffsetDateTime, OffsetDateTime)> = sqlx::query_as(
        "SELECT starts_at, ends_at FROM appointment_items \
         WHERE staff_id = $1 AND blocks_slot AND starts_at < $3 AND ends_at > $2 \
           AND ($4::uuid IS NULL OR appointment_id <> $4)",
    )
    .bind(staff_id)
    .bind(it.starts_at)
    .bind(horizon)
    .bind(appointment_id)
    .fetch_all(conn)
    .await?;
    busy.extend(
        items
            .iter()
            .filter(|o| o.id != it.id && o.staff_id == Some(staff_id))
            .map(|o| (o.starts_at, o.ends_at)),
    );
    Ok(first_gap(it.starts_at, it.ends_at - it.starts_at, horizon, busy))
}

fn first_gap(
    from: OffsetDateTime,
    len: Duration,
    horizon: OffsetDateTime,
    mut busy: Vec<(OffsetDateTime, OffsetDateTime)>,
) -> Option<OffsetDateTime> {
    busy.sort();
    let mut t = from;
    for (s, e) in busy {
        if e <= t {
            continue;
        }
        if s >= t + len {
            break;
        }
        t = e;
    }
    (t + len <= horizon).then_some(t)
}

fn slot_conflict(msg: &str, field: &str, n: usize, it: &NewItem, suggestion: Option<OffsetDateTime>) -> AppError {
    let fmt = |t: OffsetDateTime| t.format(&time::format_description::well_known::Rfc3339).ok();
    AppError::ConflictWith(
        msg.into(),
        serde_json::json!({
            "item_index": n,
            "item_id": it.id,
            "field": field,
            "suggested_starts_at": suggestion.and_then(fmt),
        }),
    )
}

/// Tags a validation error with the index of the item it is about.
fn with_index(e: AppError, n: usize) -> AppError {
    match e {
        AppError::BadRequest(m) => AppError::BadRequestWith(m, serde_json::json!({ "item_index": n })),
        other => other,
    }
}

fn span(items: &[NewItem]) -> (OffsetDateTime, OffsetDateTime) {
    let lo = items.iter().map(|i| i.starts_at).min().unwrap_or(OffsetDateTime::UNIX_EPOCH);
    let hi = items.iter().map(|i| i.ends_at).max().unwrap_or(lo);
    (lo, hi)
}

fn check_span(items: &[NewItem]) -> AppResult<()> {
    let (lo, hi) = span(items);
    if hi - lo > MAX_LENGTH {
        return Err(AppError::bad("an appointment may not span more than 12 hours"));
    }
    Ok(())
}

fn check_window(starts_at: OffsetDateTime, ends_at: OffsetDateTime) -> AppResult<()> {
    if ends_at <= starts_at {
        return Err(AppError::bad("ends_at must be after starts_at"));
    }
    if ends_at - starts_at > MAX_LENGTH {
        return Err(AppError::bad("an appointment may not be longer than 12 hours"));
    }
    Ok(())
}

fn is_closed(status: &str) -> bool {
    matches!(status, "done" | "cancelled" | "no_show")
}

/// booked → confirmed → arrived → in_service → done.
/// booked/confirmed may be cancelled or marked no_show; arrived may be cancelled.
/// `done` is normally set by the POS payment.
fn check_transition(from: &str, to: &str) -> AppResult<()> {
    if !STATUSES.contains(&to) {
        return Err(AppError::bad(format!("unknown status '{to}'")));
    }
    let allowed: &[&str] = match from {
        "booked" => &["confirmed", "arrived", "cancelled", "no_show"],
        "confirmed" => &["arrived", "cancelled", "no_show"],
        "arrived" => &["in_service", "cancelled"],
        "in_service" => &["done"],
        _ => &[],
    };
    if allowed.contains(&to) {
        Ok(())
    } else {
        Err(AppError::Conflict(format!("cannot change status from '{from}' to '{to}'")))
    }
}

// ---------- notifications ----------

/// Tells performers about what changed for them: a new assignment, a new
/// time, or a cancellation (including being taken off the appointment).
fn notify_changes(push: &Push, appt: &Appointment, before: &[ItemState], after: &[NewItem], cancelled: bool) {
    const NEW: &str = "Lịch hẹn mới";
    const MOVED: &str = "Lịch hẹn đổi giờ";
    const GONE: &str = "Lịch hẹn đã hủy";
    let mut titles: HashMap<Uuid, &'static str> = HashMap::new();
    if cancelled {
        for s in before.iter().filter_map(|b| b.staff_id) {
            titles.insert(s, GONE);
        }
    } else {
        let old: HashMap<Uuid, &ItemState> = before.iter().map(|b| (b.id, b)).collect();
        let still: HashSet<Uuid> = after.iter().filter_map(|a| a.staff_id).collect();
        for s in before.iter().filter_map(|b| b.staff_id) {
            if !still.contains(&s) {
                titles.insert(s, GONE);
            }
        }
        for a in after {
            let Some(s) = a.staff_id else { continue };
            let title = match old.get(&a.id) {
                Some(o) if o.staff_id == Some(s) => {
                    ((o.starts_at, o.ends_at) != (a.starts_at, a.ends_at)).then_some(MOVED)
                }
                _ => Some(NEW),
            };
            if let Some(t) = title {
                // "new" wins over "moved" for the same person.
                let e = titles.entry(s).or_insert(t);
                if t == NEW {
                    *e = t;
                }
            }
        }
    }
    for (staff, title) in titles {
        push.notify_appointment(staff, appt.id, title);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use time::macros::datetime;

    #[test]
    fn transitions() {
        assert!(check_transition("booked", "confirmed").is_ok());
        assert!(check_transition("booked", "arrived").is_ok());
        assert!(check_transition("arrived", "in_service").is_ok());
        assert!(check_transition("in_service", "done").is_ok());
        assert!(check_transition("booked", "done").is_err());
        assert!(check_transition("cancelled", "booked").is_err());
        assert!(check_transition("done", "cancelled").is_err());
        assert!(matches!(check_transition("booked", "nope"), Err(AppError::BadRequest(_))));
    }

    #[test]
    fn window_rules() {
        let s = datetime!(2026-12-12 02:00 UTC);
        assert!(check_window(s, s + Duration::minutes(60)).is_ok());
        assert!(check_window(s, s).is_err());
        assert!(check_window(s, s + Duration::hours(13)).is_err());
    }

    #[test]
    fn gaps() {
        let t = |h: i64, m: i64| datetime!(2026-12-12 00:00 UTC) + Duration::hours(h) + Duration::minutes(m);
        let hour = Duration::hours(1);
        assert_eq!(first_gap(t(9, 0), hour, t(24, 0), vec![]), Some(t(9, 0)));
        // 8:30–10:00 busy → 10:00; then 10:30–11:00 leaves only 30 min → 11:00.
        assert_eq!(
            first_gap(t(9, 0), hour, t(24, 0), vec![(t(10, 30), t(11, 0)), (t(8, 30), t(10, 0))]),
            Some(t(11, 0))
        );
        // An exact one-hour gap fits.
        assert_eq!(first_gap(t(9, 0), hour, t(24, 0), vec![(t(9, 0), t(10, 0)), (t(11, 0), t(12, 0))]), Some(t(10, 0)));
        assert_eq!(first_gap(t(9, 0), hour, t(9, 30), vec![]), None);
    }

    #[test]
    fn items_follow_each_other() {
        let svc = Uuid::now_v7();
        let services = HashMap::from([(svc, repo::ServiceInfo { id: svc, price: 300_000, duration_min: 45 })]);
        let start = datetime!(2026-12-12 02:00 UTC);
        let input = |s: Option<OffsetDateTime>| ItemInput {
            id: None,
            service_id: svc,
            staff_id: None,
            seller_staff_id: None,
            room_id: None,
            starts_at: s,
            ends_at: None,
            price: None,
        };
        let mut seen = HashSet::new();
        let old = HashMap::new();
        let a = build_item(&input(None), &services, &old, &mut seen, None, Some(start)).unwrap();
        assert_eq!((a.starts_at, a.ends_at, a.price), (start, start + Duration::minutes(45), 300_000));
        let b = build_item(&input(None), &services, &old, &mut seen, Some(&a), Some(start)).unwrap();
        assert_eq!(b.starts_at, a.ends_at);
        // Parallel: its own start.
        let c = build_item(&input(Some(start)), &services, &old, &mut seen, Some(&b), None).unwrap();
        assert_eq!(c.starts_at, start);
        assert!(build_item(&input(None), &services, &old, &mut seen, None, None).is_err());
    }
}
