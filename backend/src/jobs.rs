//! Background jobs. Each runs on a timer in this process; with several API
//! instances, the `UPDATE ... RETURNING` claim keeps a reminder from being
//! sent twice.

use std::time::Duration;

use sqlx::PgPool;
use uuid::Uuid;

use crate::{
    push::{Message, Push},
    sms::Sms,
};

/// Staff are reminded this many minutes before an appointment.
const REMIND_BEFORE_MIN: i32 = 30;

pub fn spawn(pool: PgPool, push: Push, sms: Sms) {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(60));
        loop {
            tick.tick().await;
            if let Err(e) = remind_staff(&pool, &push).await {
                tracing::warn!("reminder job: {e}");
            }
            if let Err(e) = remind_checkout(&pool, &push).await {
                tracing::warn!("check-out reminder job: {e}");
            }
            if let Err(e) = remind_customers(&pool, &sms).await {
                tracing::warn!("customer reminder job: {e}");
            }
        }
    });
}

#[derive(sqlx::FromRow)]
struct Due {
    appointment_id: Uuid,
    user_id: Uuid,
    at: String,
    customer: Option<String>,
    services: Option<String>,
}

/// Claims the services starting within the next 30 minutes whose performer
/// has an account and has not been reminded, then notifies each performer
/// once per appointment.
async fn remind_staff(pool: &PgPool, push: &Push) -> Result<(), sqlx::Error> {
    let due = sqlx::query_as::<_, Due>(
        "WITH claimed AS ( \
           UPDATE appointment_items ai SET staff_reminded_at = now() \
           FROM appointments a, staff s \
           WHERE a.id = ai.appointment_id AND s.id = ai.staff_id AND s.user_id IS NOT NULL \
             AND ai.staff_reminded_at IS NULL AND ai.blocks_slot \
             AND a.status IN ('booked', 'confirmed', 'arrived') \
             AND ai.starts_at > now() AND ai.starts_at <= now() + make_interval(mins => $1) \
           RETURNING ai.appointment_id, s.user_id, ai.starts_at, ai.service_id, a.branch_id, a.customer_id) \
         SELECT c.appointment_id, c.user_id, \
                to_char(MIN(c.starts_at) AT TIME ZONE MIN(b.timezone), 'HH24:MI') AS at, \
                MIN(cu.full_name) AS customer, string_agg(sv.name, ', ' ORDER BY c.starts_at) AS services \
         FROM claimed c JOIN branches b ON b.id = c.branch_id JOIN services sv ON sv.id = c.service_id \
         LEFT JOIN customers cu ON cu.id = c.customer_id \
         GROUP BY c.appointment_id, c.user_id",
    )
    .bind(REMIND_BEFORE_MIN)
    .fetch_all(pool)
    .await?;
    for d in due {
        push.notify_users(
            vec![d.user_id],
            "appointment_reminder",
            Message {
                title: format!("Sắp đến giờ: {}", d.at),
                body: describe(d.customer.as_deref(), d.services.as_deref()),
                url: format!("/appointments/{}", d.appointment_id),
                tag: Some(format!("appt-{}", d.appointment_id)),
            },
        );
    }
    Ok(())
}

/// Reminds staff still checked in 15 minutes after their shift ended.
async fn remind_checkout(pool: &PgPool, push: &Push) -> Result<(), sqlx::Error> {
    let due: Vec<(Uuid, Uuid)> = sqlx::query_as(
        "UPDATE staff_shifts sh SET checkout_reminded_at = now() FROM staff s \
         WHERE s.id = sh.staff_id AND s.user_id IS NOT NULL \
           AND sh.checked_in_at IS NOT NULL AND sh.checked_out_at IS NULL \
           AND sh.checkout_reminded_at IS NULL AND sh.ends_at < now() - interval '15 minutes' \
         RETURNING sh.id, s.user_id",
    )
    .fetch_all(pool)
    .await?;
    for (shift, user) in due {
        push.notify_users(
            vec![user],
            "shift_checkout",
            Message {
                title: "Nhắc đóng ca".into(),
                body: "Ca làm đã kết thúc, nhớ chấm công ra.".into(),
                url: "/me".into(),
                tag: Some(format!("shift-{shift}")),
            },
        );
    }
    Ok(())
}

#[derive(sqlx::FromRow)]
struct CustomerDue {
    appointment_id: Uuid,
    customer_id: Uuid,
    phone: String,
    at: String,
    shop: String,
    branch: String,
    branch_phone: Option<String>,
}

/// Texts each customer once about an appointment in the next 24 hours
/// (at least an hour away, and booked over two hours ago, so a booking made
/// just now is not echoed back). Each text is also stored in `notifications`.
async fn remind_customers(pool: &PgPool, sms: &Sms) -> Result<(), sqlx::Error> {
    let due = sqlx::query_as::<_, CustomerDue>(
        "UPDATE appointments a SET customer_reminded_at = now() \
         FROM customers c, branches b, tenants t \
         WHERE c.id = a.customer_id AND b.id = a.branch_id AND t.id = a.tenant_id \
           AND a.customer_reminded_at IS NULL AND a.status IN ('booked', 'confirmed') \
           AND c.deleted_at IS NULL AND c.phone IS NOT NULL \
           AND a.starts_at > now() + interval '1 hour' AND a.starts_at <= now() + interval '24 hours' \
           AND a.created_at < now() - interval '2 hours' \
         RETURNING a.id AS appointment_id, c.id AS customer_id, c.phone, \
                   to_char(a.starts_at AT TIME ZONE b.timezone, 'HH24:MI DD/MM') AS at, \
                   t.name AS shop, b.name AS branch, b.phone AS branch_phone",
    )
    .fetch_all(pool)
    .await?;
    for d in due {
        let call = d.branch_phone.map(|p| format!(" Doi/huy lich vui long goi {p}.")).unwrap_or_default();
        let text = format!("{}: nhac ban co lich hen luc {} tai {}.{call}", d.shop, d.at, d.branch);
        let sent = match sms.send(&d.phone, &text, "appointment_reminder").await {
            Ok(()) => true,
            Err(e) => {
                tracing::warn!("reminder sms failed: {e}");
                false
            }
        };
        sqlx::query(
            "INSERT INTO notifications (id, customer_id, channel, kind, title, body, payload, sent_at) \
             VALUES ($1, $2, 'sms', 'appointment_reminder', 'Nhắc lịch hẹn', $3, $4, CASE WHEN $5 THEN now() END)",
        )
        .bind(Uuid::now_v7())
        .bind(d.customer_id)
        .bind(&text)
        .bind(serde_json::json!({ "appointment_id": d.appointment_id }))
        .bind(sent)
        .execute(pool)
        .await?;
    }
    Ok(())
}

pub fn describe(customer: Option<&str>, services: Option<&str>) -> String {
    let who = customer.unwrap_or("Khách vãng lai");
    match services {
        Some(s) if !s.is_empty() => format!("{who} · {s}"),
        _ => who.to_string(),
    }
}
