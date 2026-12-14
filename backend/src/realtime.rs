//! Realtime calendar updates over WebSocket (`GET /v1/ws/calendar`).
//!
//! Protocol (JSON text frames):
//! 1. Client connects, then within 10 s sends
//!    `{"type":"auth","token":"<access token>","branch_id":"<uuid>"}`.
//!    Browsers cannot set an Authorization header on a WebSocket, and a token
//!    in the URL would end up in logs, hence the first message.
//! 2. Server replies `{"type":"ready"}`, or `{"type":"error",...}` and closes.
//! 3. Server pushes `{"type":"appointment.created"|"appointment.updated","appointment":{...}}`
//!    for that branch, and `{"type":"notification","notification":{...}}` for a
//!    notification addressed to the signed-in user (badge count).
//!    `{"type":"resync"}` means events were dropped: refetch.
//! 4. When the access token expires the server closes with code 4001;
//!    the client refreshes its token and reconnects.
//!
//! Events go through an in-process broadcast channel, so this works with one
//! API instance. Running several instances needs Postgres LISTEN/NOTIFY or Redis.

use std::{sync::Arc, time::Duration as StdDuration};

use axum::{
    Router,
    extract::{
        State, WebSocketUpgrade,
        ws::{CloseFrame, Message, WebSocket},
    },
    response::Response,
    routing::get,
};
use serde::Deserialize;
use serde_json::json;
use tokio::sync::broadcast;
use uuid::Uuid;

use crate::{auth::CurrentUser, modules::appointment::dto::Appointment, state::AppState};

const AUTH_TIMEOUT: StdDuration = StdDuration::from_secs(10);
const CLOSE_TOKEN_EXPIRED: u16 = 4001;
const CLOSE_AUTH_FAILED: u16 = 4003;

#[derive(Clone)]
pub struct CalendarEvent {
    tenant_id: Uuid,
    /// Only sessions of this branch (None = every branch).
    branch_id: Option<Uuid>,
    /// Only sessions of this user (None = everyone).
    user_id: Option<Uuid>,
    json: Arc<str>,
}

#[derive(Clone)]
pub struct Hub {
    tx: broadcast::Sender<CalendarEvent>,
}

impl Default for Hub {
    fn default() -> Self {
        Self {
            tx: broadcast::channel(256).0,
        }
    }
}

impl Hub {
    /// Publishes an appointment change. Call after the transaction commits.
    pub fn appointment(&self, kind: &str, tenant_id: Uuid, a: &Appointment) {
        let json = json!({ "type": kind, "appointment": a }).to_string();
        // An error only means nobody is listening.
        let _ = self.tx.send(CalendarEvent {
            tenant_id,
            branch_id: Some(a.branch_id),
            user_id: None,
            json: json.into(),
        });
    }

    /// Tells one user's open sessions about a new notification.
    pub fn notification(&self, tenant_id: Uuid, user_id: Uuid, n: &serde_json::Value) {
        let json = json!({ "type": "notification", "notification": n }).to_string();
        let _ = self.tx.send(CalendarEvent {
            tenant_id,
            branch_id: None,
            user_id: Some(user_id),
            json: json.into(),
        });
    }
}

pub fn routes() -> Router<AppState> {
    Router::new().route("/ws/calendar", get(upgrade))
}

async fn upgrade(State(st): State<AppState>, ws: WebSocketUpgrade) -> Response {
    ws.on_upgrade(move |socket| session(st, socket))
}

#[derive(Deserialize)]
struct AuthMsg {
    #[serde(rename = "type")]
    kind: String,
    token: String,
    branch_id: Uuid,
}

async fn session(st: AppState, mut socket: WebSocket) {
    let (tenant_id, user_id, branch_id, exp) = match authenticate(&st, &mut socket).await {
        Ok(v) => v,
        Err(msg) => {
            let _ = send_json(&mut socket, json!({ "type": "error", "message": msg })).await;
            let _ = close(&mut socket, CLOSE_AUTH_FAILED, msg).await;
            return;
        }
    };
    // Subscribe before announcing ready so no event is missed after "ready".
    let mut rx = st.hub.tx.subscribe();
    if send_json(&mut socket, json!({ "type": "ready" }))
        .await
        .is_err()
    {
        return;
    }

    let now = time::OffsetDateTime::now_utc().unix_timestamp();
    let expires = tokio::time::sleep(StdDuration::from_secs(exp.saturating_sub(now).max(0) as u64));
    tokio::pin!(expires);

    loop {
        tokio::select! {
            _ = &mut expires => {
                let _ = close(&mut socket, CLOSE_TOKEN_EXPIRED, "token expired").await;
                return;
            }
            ev = rx.recv() => match ev {
                Ok(ev) if ev.tenant_id == tenant_id
                    && ev.branch_id.is_none_or(|b| b == branch_id)
                    && ev.user_id.is_none_or(|u| u == user_id) => {
                    if socket.send(Message::Text(ev.json.as_ref().into())).await.is_err() {
                        return;
                    }
                }
                Ok(_) => {}
                Err(broadcast::error::RecvError::Lagged(_)) => {
                    if send_json(&mut socket, json!({ "type": "resync" })).await.is_err() {
                        return;
                    }
                }
                Err(broadcast::error::RecvError::Closed) => return,
            },
            incoming = socket.recv() => match incoming {
                // Pings are answered by the library; other client frames are ignored.
                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => return,
                Some(Ok(_)) => {}
            },
        }
    }
}

/// Returns (tenant_id, user_id, branch_id, token expiry as unix seconds).
async fn authenticate(
    st: &AppState,
    socket: &mut WebSocket,
) -> Result<(Uuid, Uuid, Uuid, i64), &'static str> {
    let first = tokio::time::timeout(AUTH_TIMEOUT, socket.recv())
        .await
        .map_err(|_| "auth timeout")?;
    let Some(Ok(Message::Text(text))) = first else {
        return Err("expected an auth message");
    };
    let msg: AuthMsg = serde_json::from_str(text.as_str()).map_err(|_| "invalid auth message")?;
    if msg.kind != "auth" {
        return Err("expected an auth message");
    }
    let claims = st
        .jwt
        .verify(&msg.token)
        .map_err(|_| "invalid or expired token")?;
    if claims.typ.is_some() {
        return Err("forbidden");
    }
    let user = CurrentUser {
        user_id: claims.sub,
        tenant_id: claims.tid,
        perms: claims.perms,
    };
    if !user.can("appointment.view") {
        return Err("forbidden");
    }
    let branch_ok: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM branches WHERE id = $1 AND tenant_id = $2)",
    )
    .bind(msg.branch_id)
    .bind(user.tenant_id)
    .fetch_one(&st.pool)
    .await
    .map_err(|_| "server error")?;
    if !branch_ok {
        return Err("branch not found");
    }
    Ok((user.tenant_id, user.user_id, msg.branch_id, claims.exp))
}

async fn send_json(socket: &mut WebSocket, v: serde_json::Value) -> Result<(), axum::Error> {
    socket.send(Message::Text(v.to_string().into())).await
}

async fn close(socket: &mut WebSocket, code: u16, reason: &str) -> Result<(), axum::Error> {
    socket
        .send(Message::Close(Some(CloseFrame {
            code,
            reason: reason.to_string().into(),
        })))
        .await
}
