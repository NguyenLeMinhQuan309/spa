//! Background jobs. Each runs on a timer in this process; with several API
//! instances, the `UPDATE ... RETURNING` claim keeps a reminder from being
//! sent twice.

use std::time::Duration;

use sqlx::PgPool;
use uuid::Uuid;

use crate::push::{Message, Push};

/// Staff are reminded this many minutes before an appointment.
const REMIND_BEFORE_MIN: i32 = 30;

pub fn spawn(pool: PgPool, push: Push) {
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

pub fn describe(customer: Option<&str>, services: Option<&str>) -> String {
    let who = customer.unwrap_or("Khách vãng lai");
    match services {
        Some(s) if !s.is_empty() => format!("{who} · {s}"),
        _ => who.to_string(),
    }
}
