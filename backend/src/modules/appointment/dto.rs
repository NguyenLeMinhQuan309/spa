use serde::{Deserialize, Deserializer, Serialize};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::util::double_option;

/// An appointment with the names the calendar needs to render it.
/// `starts_at`/`ends_at` are the span of its items, kept by the server.
#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct Appointment {
    pub id: Uuid,
    pub branch_id: Uuid,
    pub customer_id: Option<Uuid>,
    pub customer_name: Option<String>,
    pub customer_phone: Option<String>,
    #[serde(with = "time::serde::rfc3339")]
    pub starts_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub ends_at: OffsetDateTime,
    /// Customer status: booked | confirmed | arrived | in_service | done | cancelled | no_show
    pub status: String,
    /// unpaid | partial | paid
    pub payment_status: String,
    pub source: Option<String>,
    pub note: Option<String>,
    pub invoice_id: Option<Uuid>,
    /// Sum of the item prices (VND).
    pub total: i64,
    pub created_by: Option<Uuid>,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    #[sqlx(skip)]
    pub items: Vec<AppointmentItem>,
}

/// One service of an appointment, with its own performer, room and slot.
#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct AppointmentItem {
    pub id: Uuid,
    #[serde(skip)]
    pub appointment_id: Uuid,
    pub service_id: Uuid,
    pub service_name: String,
    pub staff_id: Option<Uuid>,
    pub staff_name: Option<String>,
    pub seller_staff_id: Option<Uuid>,
    pub seller_name: Option<String>,
    pub room_id: Option<Uuid>,
    pub room_name: Option<String>,
    #[serde(with = "time::serde::rfc3339")]
    pub starts_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub ends_at: OffsetDateTime,
    /// VND, copied from the service when the item was added.
    pub price: i64,
    pub duration_min: i32,
}

#[derive(Debug, Deserialize)]
pub struct AppointmentQuery {
    /// RFC 3339; encode `+` as `%2B` in the URL.
    #[serde(with = "time::serde::rfc3339")]
    pub from: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub to: OffsetDateTime,
    pub branch_id: Option<Uuid>,
    /// Comma-separated: appointments with an item performed by any of them.
    #[serde(default, deserialize_with = "csv_uuids")]
    pub staff_ids: Vec<Uuid>,
    /// Alias of a one-element `staff_ids`.
    pub staff_id: Option<Uuid>,
    pub room_id: Option<Uuid>,
    pub customer_id: Option<Uuid>,
    /// Comma-separated customer statuses. Without it, cancelled ones are
    /// hidden unless `include_cancelled` is true.
    #[serde(default, deserialize_with = "csv_strings")]
    pub status: Vec<String>,
    /// Comma-separated: unpaid, partial, paid.
    #[serde(default, deserialize_with = "csv_strings")]
    pub payment_status: Vec<String>,
    #[serde(default)]
    pub include_cancelled: bool,
    /// Page size for infinite scroll (1–200); all rows when absent.
    pub limit: Option<i64>,
    /// Cursor: the id of the last appointment of the previous page.
    pub after: Option<Uuid>,
}

impl AppointmentQuery {
    pub fn staff_filter(&self) -> Vec<Uuid> {
        let mut v = self.staff_ids.clone();
        v.extend(self.staff_id);
        v
    }
}

fn csv_strings<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<String>, D::Error> {
    let s = Option::<String>::deserialize(d)?.unwrap_or_default();
    Ok(s.split(',').map(str::trim).filter(|x| !x.is_empty()).map(String::from).collect())
}

fn csv_uuids<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<Uuid>, D::Error> {
    csv_strings(d)?
        .iter()
        .map(|s| Uuid::parse_str(s).map_err(serde::de::Error::custom))
        .collect()
}

#[derive(Debug, Clone, Deserialize)]
pub struct ItemInput {
    /// An existing item to keep (PATCH with `items`); absent = new item.
    pub id: Option<Uuid>,
    pub service_id: Uuid,
    pub staff_id: Option<Uuid>,
    pub seller_staff_id: Option<Uuid>,
    pub room_id: Option<Uuid>,
    /// Defaults to the end of the previous item (or the appointment's
    /// `starts_at` for the first one).
    #[serde(default, with = "time::serde::rfc3339::option")]
    pub starts_at: Option<OffsetDateTime>,
    /// Defaults to `starts_at` + the service duration.
    #[serde(default, with = "time::serde::rfc3339::option")]
    pub ends_at: Option<OffsetDateTime>,
    /// Price override; needs `appointment.price`. Defaults to the list price.
    pub price: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct CreateAppointment {
    pub branch_id: Uuid,
    pub customer_id: Option<Uuid>,
    /// Start of the first item when it has no `starts_at` of its own.
    #[serde(default, with = "time::serde::rfc3339::option")]
    pub starts_at: Option<OffsetDateTime>,
    pub source: Option<String>,
    pub note: Option<String>,
    pub items: Vec<ItemInput>,
}

/// PATCH body. Absent = unchanged; `null` = clear (for nullable fields).
/// `starts_at` moves every item by the same amount. `items`, when present,
/// replaces the list: entries with an `id` update that item, others are
/// added, and items left out are removed.
#[derive(Debug, Default, Deserialize)]
pub struct UpdateAppointment {
    #[serde(default, with = "time::serde::rfc3339::option")]
    pub starts_at: Option<OffsetDateTime>,
    #[serde(default, deserialize_with = "double_option")]
    pub customer_id: Option<Option<Uuid>>,
    pub status: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    pub source: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    pub note: Option<Option<String>>,
    pub items: Option<Vec<ItemInput>>,
}

impl UpdateAppointment {
    /// True if the request changes who/where/when/what, as opposed to only
    /// status or note.
    pub fn touches_schedule(&self) -> bool {
        self.starts_at.is_some() || self.customer_id.is_some() || self.items.is_some()
    }
}

/// PATCH /appointments/{id}/items/{item_id}: move or reassign one service.
/// Moving only `starts_at` keeps its duration.
#[derive(Debug, Default, Deserialize)]
pub struct UpdateItem {
    #[serde(default, with = "time::serde::rfc3339::option")]
    pub starts_at: Option<OffsetDateTime>,
    #[serde(default, with = "time::serde::rfc3339::option")]
    pub ends_at: Option<OffsetDateTime>,
    #[serde(default, deserialize_with = "double_option")]
    pub staff_id: Option<Option<Uuid>>,
    #[serde(default, deserialize_with = "double_option")]
    pub seller_staff_id: Option<Option<Uuid>>,
    #[serde(default, deserialize_with = "double_option")]
    pub room_id: Option<Option<Uuid>>,
    pub price: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub struct AvailabilityQuery {
    pub branch_id: Uuid,
    #[serde(with = "time::serde::rfc3339")]
    pub starts_at: OffsetDateTime,
    /// Defaults to `starts_at` + the duration of `service_id`.
    #[serde(default, with = "time::serde::rfc3339::option")]
    pub ends_at: Option<OffsetDateTime>,
    pub service_id: Option<Uuid>,
    /// Ignore this appointment's own items (when editing it).
    pub exclude_appointment_id: Option<Uuid>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct StaffAvailability {
    pub staff_id: Uuid,
    pub full_name: String,
    pub position: Option<String>,
    pub free: bool,
    /// When the clashing booking ends, if busy.
    #[serde(with = "time::serde::rfc3339::option")]
    pub busy_until: Option<OffsetDateTime>,
}
