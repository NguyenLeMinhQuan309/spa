use std::collections::HashMap;

use sqlx::{PgConnection, Postgres, QueryBuilder};
use time::OffsetDateTime;
use uuid::Uuid;

use super::dto::{Appointment, AppointmentItem, AppointmentQuery, StaffAvailability};
use crate::error::AppResult;

const SELECT: &str = "SELECT a.id, a.branch_id, a.customer_id, c.full_name AS customer_name, \
       c.phone AS customer_phone, a.starts_at, a.ends_at, a.status, a.payment_status, a.source, a.note, \
       a.invoice_id, (SELECT COALESCE(SUM(price), 0)::int8 FROM appointment_items WHERE appointment_id = a.id) AS total, \
       a.created_by, a.created_at \
     FROM appointments a \
     LEFT JOIN customers c ON c.id = a.customer_id";

const ITEM_SELECT: &str = "SELECT i.id, i.appointment_id, i.service_id, sv.name AS service_name, \
       i.staff_id, st.full_name AS staff_name, i.seller_staff_id, se.full_name AS seller_name, \
       i.room_id, r.name AS room_name, i.starts_at, i.ends_at, i.price, sv.duration_min \
     FROM appointment_items i JOIN services sv ON sv.id = i.service_id \
     LEFT JOIN staff st ON st.id = i.staff_id \
     LEFT JOIN staff se ON se.id = i.seller_staff_id \
     LEFT JOIN rooms r ON r.id = i.room_id";

pub async fn list(
    conn: &mut PgConnection,
    tenant_id: Uuid,
    q: &AppointmentQuery,
) -> AppResult<Vec<Appointment>> {
    let staff = q.staff_filter();
    let mut rows = sqlx::query_as::<_, Appointment>(sqlf!(
        "{SELECT} \
         WHERE a.tenant_id = $1 AND a.starts_at < $3 AND a.ends_at > $2 \
           AND ($4::uuid IS NULL OR a.branch_id = $4) \
           AND (cardinality($5::uuid[]) = 0 OR EXISTS (SELECT 1 FROM appointment_items x \
                WHERE x.appointment_id = a.id AND x.staff_id = ANY($5))) \
           AND ($6::uuid IS NULL OR EXISTS (SELECT 1 FROM appointment_items x \
                WHERE x.appointment_id = a.id AND x.room_id = $6)) \
           AND ($7::uuid IS NULL OR a.customer_id = $7) \
           AND (CASE WHEN cardinality($8::text[]) > 0 THEN a.status = ANY($8) \
                     ELSE $9 OR a.status <> 'cancelled' END) \
           AND (cardinality($10::text[]) = 0 OR a.payment_status = ANY($10)) \
           AND ($11::uuid IS NULL OR (a.starts_at, a.id) > \
                (SELECT starts_at, id FROM appointments WHERE id = $11 AND tenant_id = $1)) \
         ORDER BY a.starts_at, a.id \
         LIMIT $12"
    ))
    .bind(tenant_id)
    .bind(q.from)
    .bind(q.to)
    .bind(q.branch_id)
    .bind(&staff)
    .bind(q.room_id)
    .bind(q.customer_id)
    .bind(&q.status)
    .bind(q.include_cancelled)
    .bind(&q.payment_status)
    .bind(q.after)
    .bind(q.limit)
    .fetch_all(&mut *conn)
    .await?;
    attach_items(conn, &mut rows).await?;
    Ok(rows)
}

pub async fn get(
    conn: &mut PgConnection,
    tenant_id: Uuid,
    id: Uuid,
) -> AppResult<Option<Appointment>> {
    let row =
        sqlx::query_as::<_, Appointment>(sqlf!("{SELECT} WHERE a.tenant_id = $1 AND a.id = $2"))
            .bind(tenant_id)
            .bind(id)
            .fetch_optional(&mut *conn)
            .await?;
    let Some(row) = row else { return Ok(None) };
    let mut rows = vec![row];
    attach_items(conn, &mut rows).await?;
    Ok(rows.pop())
}

async fn attach_items(conn: &mut PgConnection, rows: &mut [Appointment]) -> AppResult<()> {
    if rows.is_empty() {
        return Ok(());
    }
    let ids: Vec<Uuid> = rows.iter().map(|a| a.id).collect();
    let items = sqlx::query_as::<_, AppointmentItem>(sqlf!(
        "{ITEM_SELECT} WHERE i.appointment_id = ANY($1) ORDER BY i.sort, i.starts_at, i.id"
    ))
    .bind(&ids)
    .fetch_all(&mut *conn)
    .await?;
    let mut by_appt: HashMap<Uuid, Vec<AppointmentItem>> = HashMap::new();
    for it in items {
        by_appt.entry(it.appointment_id).or_default().push(it);
    }
    for a in rows.iter_mut() {
        a.items = by_appt.remove(&a.id).unwrap_or_default();
    }
    Ok(())
}

/// Current state, locked for the rest of the transaction.
#[derive(sqlx::FromRow)]
pub struct Locked {
    pub branch_id: Uuid,
    pub starts_at: OffsetDateTime,
    pub status: String,
}

pub async fn lock(conn: &mut PgConnection, tenant_id: Uuid, id: Uuid) -> AppResult<Option<Locked>> {
    Ok(sqlx::query_as::<_, Locked>(
        "SELECT branch_id, starts_at, status FROM appointments \
         WHERE tenant_id = $1 AND id = $2 FOR UPDATE",
    )
    .bind(tenant_id)
    .bind(id)
    .fetch_optional(&mut *conn)
    .await?)
}

/// Scheduling state of the items, for diffing and notifications.
#[derive(Debug, Clone, sqlx::FromRow)]
pub struct ItemState {
    pub id: Uuid,
    pub service_id: Uuid,
    pub staff_id: Option<Uuid>,
    pub seller_staff_id: Option<Uuid>,
    pub room_id: Option<Uuid>,
    pub starts_at: OffsetDateTime,
    pub ends_at: OffsetDateTime,
    pub price: i64,
}

pub async fn item_states(conn: &mut PgConnection, appointment_id: Uuid) -> AppResult<Vec<ItemState>> {
    Ok(sqlx::query_as::<_, ItemState>(
        "SELECT id, service_id, staff_id, seller_staff_id, room_id, starts_at, ends_at, price \
         FROM appointment_items WHERE appointment_id = $1 ORDER BY sort, starts_at, id",
    )
    .bind(appointment_id)
    .fetch_all(conn)
    .await?)
}

pub struct NewAppointment {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub branch_id: Uuid,
    pub customer_id: Option<Uuid>,
    pub starts_at: OffsetDateTime,
    pub ends_at: OffsetDateTime,
    pub source: Option<String>,
    pub note: Option<String>,
    /// The staff user who booked it; `None` when the customer booked online.
    pub created_by: Option<Uuid>,
}

pub async fn insert(conn: &mut PgConnection, a: &NewAppointment) -> AppResult<()> {
    sqlx::query(
        "INSERT INTO appointments (id, tenant_id, branch_id, customer_id, starts_at, ends_at, source, note, created_by) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
    )
    .bind(a.id)
    .bind(a.tenant_id)
    .bind(a.branch_id)
    .bind(a.customer_id)
    .bind(a.starts_at)
    .bind(a.ends_at)
    .bind(&a.source)
    .bind(&a.note)
    .bind(a.created_by)
    .execute(conn)
    .await?;
    Ok(())
}

/// Validated changes to apply; `None` = unchanged.
#[derive(Default)]
pub struct Changes {
    pub customer_id: Option<Option<Uuid>>,
    pub status: Option<String>,
    pub source: Option<Option<String>>,
    pub note: Option<Option<String>>,
}

pub async fn update(conn: &mut PgConnection, id: Uuid, c: Changes) -> AppResult<()> {
    let mut qb = QueryBuilder::<Postgres>::new("UPDATE appointments SET ");
    let mut sep = qb.separated(", ");
    sep.push("id = id");
    if let Some(v) = c.customer_id {
        sep.push("customer_id = ").push_bind_unseparated(v);
    }
    if let Some(v) = &c.status {
        sep.push("status = ").push_bind_unseparated(v.clone());
    }
    if let Some(v) = c.source {
        sep.push("source = ").push_bind_unseparated(v);
    }
    if let Some(v) = c.note {
        sep.push("note = ").push_bind_unseparated(v);
    }
    qb.push(" WHERE id = ").push_bind(id);
    qb.build().execute(&mut *conn).await?;
    // A cancelled / no-show appointment frees its slots.
    if matches!(c.status.as_deref(), Some("cancelled" | "no_show")) {
        sqlx::query("UPDATE appointment_items SET blocks_slot = false WHERE appointment_id = $1")
            .bind(id)
            .execute(conn)
            .await?;
    }
    Ok(())
}

/// One item to write. `id` is the existing item for an update.
#[derive(Debug, Clone)]
pub struct NewItem {
    pub id: Uuid,
    pub service_id: Uuid,
    pub staff_id: Option<Uuid>,
    pub seller_staff_id: Option<Uuid>,
    pub room_id: Option<Uuid>,
    pub starts_at: OffsetDateTime,
    pub ends_at: OffsetDateTime,
    pub price: i64,
}

pub async fn insert_item(conn: &mut PgConnection, appointment_id: Uuid, sort: i32, it: &NewItem) -> AppResult<()> {
    sqlx::query(
        "INSERT INTO appointment_items (id, appointment_id, service_id, staff_id, seller_staff_id, room_id, starts_at, ends_at, price, sort) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
    )
    .bind(it.id)
    .bind(appointment_id)
    .bind(it.service_id)
    .bind(it.staff_id)
    .bind(it.seller_staff_id)
    .bind(it.room_id)
    .bind(it.starts_at)
    .bind(it.ends_at)
    .bind(it.price)
    .bind(sort)
    .execute(conn)
    .await?;
    Ok(())
}

/// Rewrites an existing item. A new time or performer gets a fresh reminder.
pub async fn update_item(conn: &mut PgConnection, sort: i32, it: &NewItem) -> AppResult<()> {
    sqlx::query(
        "UPDATE appointment_items SET service_id = $2, staff_id = $3, seller_staff_id = $4, room_id = $5, \
           staff_reminded_at = CASE WHEN starts_at IS DISTINCT FROM $6 OR staff_id IS DISTINCT FROM $3 \
                                    THEN NULL ELSE staff_reminded_at END, \
           starts_at = $6, ends_at = $7, price = $8, sort = $9 \
         WHERE id = $1",
    )
    .bind(it.id)
    .bind(it.service_id)
    .bind(it.staff_id)
    .bind(it.seller_staff_id)
    .bind(it.room_id)
    .bind(it.starts_at)
    .bind(it.ends_at)
    .bind(it.price)
    .bind(sort)
    .execute(conn)
    .await?;
    Ok(())
}

pub async fn delete_items(conn: &mut PgConnection, ids: &[Uuid]) -> AppResult<()> {
    if !ids.is_empty() {
        sqlx::query("DELETE FROM appointment_items WHERE id = ANY($1)")
            .bind(ids)
            .execute(conn)
            .await?;
    }
    Ok(())
}

/// Re-derives the appointment's span from its items.
pub async fn refresh_span(conn: &mut PgConnection, id: Uuid) -> AppResult<()> {
    sqlx::query(
        "UPDATE appointments a SET starts_at = s.lo, ends_at = s.hi \
         FROM (SELECT MIN(starts_at) AS lo, MAX(ends_at) AS hi FROM appointment_items WHERE appointment_id = $1) s \
         WHERE a.id = $1 AND s.lo IS NOT NULL",
    )
    .bind(id)
    .execute(conn)
    .await?;
    Ok(())
}

#[derive(sqlx::FromRow)]
pub struct ServiceInfo {
    pub id: Uuid,
    pub price: i64,
    pub duration_min: i32,
}

/// Active services of the tenant among `ids`.
pub async fn services(
    conn: &mut PgConnection,
    tenant_id: Uuid,
    ids: &[Uuid],
) -> AppResult<Vec<ServiceInfo>> {
    Ok(sqlx::query_as::<_, ServiceInfo>(
        "SELECT id, price, duration_min FROM services WHERE tenant_id = $1 AND id = ANY($2) AND is_active",
    )
    .bind(tenant_id)
    .bind(ids)
    .fetch_all(conn)
    .await?)
}

pub async fn availability(
    conn: &mut PgConnection,
    tenant_id: Uuid,
    branch_id: Uuid,
    from: OffsetDateTime,
    to: OffsetDateTime,
    exclude: Option<Uuid>,
) -> AppResult<Vec<StaffAvailability>> {
    Ok(sqlx::query_as::<_, StaffAvailability>(
        "SELECT s.id AS staff_id, s.full_name, s.position, b.until IS NULL AS free, b.until AS busy_until \
         FROM staff s \
         LEFT JOIN LATERAL ( \
           SELECT MAX(i.ends_at) AS until FROM appointment_items i \
           WHERE i.staff_id = s.id AND i.blocks_slot AND i.starts_at < $4 AND i.ends_at > $3 \
             AND ($5::uuid IS NULL OR i.appointment_id <> $5) \
           HAVING COUNT(*) > 0) b ON true \
         WHERE s.tenant_id = $1 AND s.branch_id = $2 AND s.is_active \
         ORDER BY s.full_name",
    )
    .bind(tenant_id)
    .bind(branch_id)
    .bind(from)
    .bind(to)
    .bind(exclude)
    .fetch_all(conn)
    .await?)
}

pub async fn customer_ok(conn: &mut PgConnection, tenant_id: Uuid, id: Uuid) -> AppResult<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM customers WHERE id = $1 AND tenant_id = $2 AND deleted_at IS NULL)",
    )
    .bind(id)
    .bind(tenant_id)
    .fetch_one(conn)
    .await?)
}

/// Active staff member working at `branch_id`.
pub async fn staff_ok(
    conn: &mut PgConnection,
    tenant_id: Uuid,
    branch_id: Uuid,
    id: Uuid,
) -> AppResult<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM staff WHERE id = $1 AND tenant_id = $2 AND branch_id = $3 AND is_active)",
    )
    .bind(id)
    .bind(tenant_id)
    .bind(branch_id)
    .fetch_one(conn)
    .await?)
}

/// Active room in `branch_id` (the branch's tenant is checked separately).
pub async fn room_ok(conn: &mut PgConnection, branch_id: Uuid, id: Uuid) -> AppResult<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM rooms WHERE id = $1 AND branch_id = $2 AND is_active)",
    )
    .bind(id)
    .bind(branch_id)
    .fetch_one(conn)
    .await?)
}

pub async fn branch_ok(conn: &mut PgConnection, tenant_id: Uuid, id: Uuid) -> AppResult<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM branches WHERE id = $1 AND tenant_id = $2)",
    )
    .bind(id)
    .bind(tenant_id)
    .fetch_one(conn)
    .await?)
}
