//! Web Push (RFC 8030) with VAPID (RFC 8292) and `aes128gcm` payload
//! encryption (RFC 8291), on RustCrypto crates so no OpenSSL is needed.
//!
//! `Push::notify_*` returns at once: delivery runs on a background task.
//! Every notification is stored in `notifications` (the in-app list and its
//! unread badge) and announced on the user's open WebSockets; it is also
//! sent as a Web Push to the user's devices when `VAPID_PRIVATE_KEY` is set.
//! Subscriptions the push service reports as gone (404/410) are deleted.

use std::sync::Arc;

use aes_gcm::{Aes128Gcm, KeyInit, aead::Aead};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as B64};
use hkdf::Hkdf;
use p256::{
    PublicKey, SecretKey,
    ecdsa::{Signature, SigningKey, signature::Signer},
};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use sqlx::PgPool;
use uuid::Uuid;

use crate::realtime::Hub;

/// What the service worker receives (as JSON) and shows.
#[derive(Debug, Clone, Serialize)]
pub struct Message {
    pub title: String,
    pub body: String,
    /// Page opened when the notification is clicked.
    pub url: String,
    /// Notifications with the same tag replace each other.
    pub tag: Option<String>,
}

/// The browser's `PushSubscription.toJSON()`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Subscription {
    pub endpoint: String,
    pub keys: Keys,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Keys {
    pub p256dh: String,
    pub auth: String,
}

pub struct Vapid {
    key: SigningKey,
    /// Uncompressed public key, base64url: the browser's `applicationServerKey`.
    pub public_key: String,
    subject: String,
}

impl Vapid {
    /// `private_b64`: the 32-byte private scalar, base64url.
    pub fn new(private_b64: &str, subject: String) -> Result<Self, String> {
        let raw = B64.decode(private_b64.trim()).map_err(|_| "VAPID_PRIVATE_KEY is not base64url")?;
        let secret = SecretKey::from_slice(&raw).map_err(|_| "VAPID_PRIVATE_KEY is not a P-256 key")?;
        Ok(Self {
            public_key: B64.encode(secret.public_key().to_sec1_bytes()),
            key: SigningKey::from(secret),
            subject,
        })
    }

    /// A fresh key pair: (private, public), both base64url.
    pub fn generate() -> (String, String) {
        let secret = random_secret();
        (B64.encode(secret.to_bytes()), B64.encode(secret.public_key().to_sec1_bytes()))
    }

    /// `Authorization` header value for a request to `endpoint`.
    fn authorization(&self, endpoint: &str) -> Result<String, String> {
        let url = reqwest::Url::parse(endpoint).map_err(|e| e.to_string())?;
        let aud = url.origin().ascii_serialization();
        let exp = time::OffsetDateTime::now_utc().unix_timestamp() + 12 * 3600;
        let header = B64.encode(br#"{"typ":"JWT","alg":"ES256"}"#);
        let claims = B64.encode(serde_json::json!({ "aud": aud, "exp": exp, "sub": self.subject }).to_string());
        let input = format!("{header}.{claims}");
        let sig: Signature = self.key.sign(input.as_bytes());
        Ok(format!("vapid t={input}.{}, k={}", B64.encode(sig.to_bytes()), self.public_key))
    }
}

fn random_secret() -> SecretKey {
    loop {
        let mut b = [0u8; 32];
        getrandom::fill(&mut b).expect("getrandom");
        if let Ok(k) = SecretKey::from_slice(&b) {
            return k;
        }
    }
}

/// RFC 8291 `aes128gcm` body for one record.
pub fn encrypt(sub_keys: &Keys, payload: &[u8]) -> Result<Vec<u8>, String> {
    let mut salt = [0u8; 16];
    getrandom::fill(&mut salt).map_err(|e| e.to_string())?;
    encrypt_with(sub_keys, payload, &random_secret(), salt)
}

fn encrypt_with(sub_keys: &Keys, payload: &[u8], as_secret: &SecretKey, salt: [u8; 16]) -> Result<Vec<u8>, String> {
    let ua_public_raw = B64.decode(sub_keys.p256dh.trim_end_matches('=')).map_err(|_| "bad p256dh")?;
    let auth = B64.decode(sub_keys.auth.trim_end_matches('=')).map_err(|_| "bad auth")?;
    let ua_public = PublicKey::from_sec1_bytes(&ua_public_raw).map_err(|_| "bad p256dh point")?;
    let as_public_raw = as_secret.public_key().to_sec1_bytes();
    if ua_public_raw.len() != 65 || as_public_raw.len() != 65 || auth.len() != 16 {
        return Err("unexpected key length".into());
    }
    if payload.len() > 3000 {
        return Err("payload too large".into());
    }

    let shared = p256::ecdh::diffie_hellman(as_secret.to_nonzero_scalar(), ua_public.as_affine());

    // IKM = HKDF(auth_secret, ecdh_secret, "WebPush: info" || 0x00 || ua_public || as_public, 32)
    let mut key_info = b"WebPush: info\0".to_vec();
    key_info.extend_from_slice(&ua_public_raw);
    key_info.extend_from_slice(&as_public_raw);
    let mut ikm = [0u8; 32];
    Hkdf::<Sha256>::new(Some(&auth), shared.raw_secret_bytes())
        .expand(&key_info, &mut ikm)
        .map_err(|e| e.to_string())?;

    let prk = Hkdf::<Sha256>::new(Some(&salt), &ikm);
    let mut cek = [0u8; 16];
    let mut nonce = [0u8; 12];
    prk.expand(b"Content-Encoding: aes128gcm\0", &mut cek).map_err(|e| e.to_string())?;
    prk.expand(b"Content-Encoding: nonce\0", &mut nonce).map_err(|e| e.to_string())?;

    // Single (last) record: payload || 0x02, no padding.
    let mut plain = payload.to_vec();
    plain.push(2);
    let cipher = Aes128Gcm::new_from_slice(&cek).map_err(|e| e.to_string())?;
    let ct = cipher.encrypt(&nonce.into(), plain.as_slice()).map_err(|e| e.to_string())?;

    let mut body = Vec::with_capacity(16 + 4 + 1 + 65 + ct.len());
    body.extend_from_slice(&salt);
    body.extend_from_slice(&4096u32.to_be_bytes());
    body.push(65);
    body.extend_from_slice(&as_public_raw);
    body.extend_from_slice(&ct);
    Ok(body)
}

/// Push services we deliver to. Anything else is refused when a device is
/// registered, so the API cannot be used to make requests to arbitrary hosts.
const PUSH_HOSTS: [&str; 5] = [
    "fcm.googleapis.com",
    ".push.services.mozilla.com",
    ".notify.windows.com",
    "web.push.apple.com",
    ".push.apple.com",
];

#[derive(Clone)]
pub struct Push {
    vapid: Option<Arc<Vapid>>,
    http: reqwest::Client,
    pool: PgPool,
    hub: Hub,
    /// Extra `host[:port]` values accepted over plain HTTP (local testing only).
    extra_hosts: Arc<Vec<String>>,
}

impl Push {
    pub fn new(pool: PgPool, hub: Hub, vapid: Option<Vapid>, extra_hosts: Vec<String>) -> Self {
        Self {
            hub,
            vapid: vapid.map(Arc::new),
            http: reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(15))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .expect("http client"),
            pool,
            extra_hosts: Arc::new(extra_hosts),
        }
    }

    pub fn public_key(&self) -> Option<&str> {
        self.vapid.as_deref().map(|v| v.public_key.as_str())
    }

    /// Whether `endpoint` is a push service we deliver to.
    pub fn endpoint_allowed(&self, endpoint: &str) -> bool {
        let Ok(url) = reqwest::Url::parse(endpoint) else { return false };
        let Some(host) = url.host_str() else { return false };
        let host_port = match url.port() {
            Some(p) => format!("{host}:{p}"),
            None => host.to_string(),
        };
        if self.extra_hosts.iter().any(|h| h == &host_port) {
            return matches!(url.scheme(), "http" | "https");
        }
        url.scheme() == "https"
            && url.port().is_none()
            && PUSH_HOSTS
                .iter()
                .any(|h| if let Some(suffix) = h.strip_prefix('.') { host.ends_with(&format!(".{suffix}")) } else { host == *h })
    }

    /// Notifies these users (staff accounts): stored, announced in the app,
    /// and pushed to their devices.
    pub fn notify_users(&self, user_ids: Vec<Uuid>, kind: &'static str, msg: Message) {
        if user_ids.is_empty() {
            return;
        }
        let this = self.clone();
        tokio::spawn(async move {
            if let Err(e) = this.deliver(&user_ids, kind, &msg).await {
                tracing::warn!("push delivery failed: {e}");
            }
        });
    }

    /// Tells the staff member assigned to an appointment about it, if they
    /// have an account. Details are read after the caller's commit.
    pub fn notify_appointment(&self, staff_id: Uuid, appointment_id: Uuid, title: &'static str) {
        let this = self.clone();
        tokio::spawn(async move {
            #[derive(sqlx::FromRow)]
            struct Row {
                user_id: Uuid,
                at: String,
                customer: Option<String>,
                services: Option<String>,
            }
            // The staff member's own first service and its time; the
            // appointment's if they are no longer on it (cancellation).
            let row = sqlx::query_as::<_, Row>(
                "SELECT s.user_id, \
                        to_char(COALESCE((SELECT MIN(ai.starts_at) FROM appointment_items ai \
                                          WHERE ai.appointment_id = a.id AND ai.staff_id = s.id), a.starts_at) \
                                AT TIME ZONE b.timezone, 'HH24:MI DD/MM') AS at, \
                        cu.full_name AS customer, \
                        COALESCE((SELECT string_agg(sv.name, ', ' ORDER BY ai.starts_at) FROM appointment_items ai \
                                  JOIN services sv ON sv.id = ai.service_id \
                                  WHERE ai.appointment_id = a.id AND ai.staff_id = s.id), \
                                 (SELECT string_agg(sv.name, ', ' ORDER BY ai.starts_at) FROM appointment_items ai \
                                  JOIN services sv ON sv.id = ai.service_id WHERE ai.appointment_id = a.id)) AS services \
                 FROM appointments a JOIN staff s ON s.id = $2 AND s.tenant_id = a.tenant_id \
                 JOIN branches b ON b.id = a.branch_id \
                 LEFT JOIN customers cu ON cu.id = a.customer_id \
                 WHERE a.id = $1 AND s.user_id IS NOT NULL",
            )
            .bind(appointment_id)
            .bind(staff_id)
            .fetch_optional(&this.pool)
            .await;
            match row {
                Ok(Some(r)) => {
                    let msg = Message {
                        title: format!("{title}: {}", r.at),
                        body: crate::jobs::describe(r.customer.as_deref(), r.services.as_deref()),
                        url: format!("/appointments/{appointment_id}"),
                        tag: Some(format!("appt-{appointment_id}")),
                    };
                    if let Err(e) = this.deliver(&[r.user_id], "appointment", &msg).await {
                        tracing::warn!("push delivery failed: {e}");
                    }
                }
                Ok(None) => {}
                Err(e) => tracing::warn!("push lookup failed: {e}"),
            }
        });
    }

    async fn deliver(&self, user_ids: &[Uuid], kind: &str, msg: &Message) -> Result<(), String> {
        let channel = if self.vapid.is_some() { "webpush" } else { "app" };
        let users: Vec<(Uuid, Uuid)> = sqlx::query_as("SELECT id, tenant_id FROM users WHERE id = ANY($1) AND is_active")
            .bind(user_ids)
            .fetch_all(&self.pool)
            .await
            .map_err(|e| e.to_string())?;
        for (uid, tenant_id) in &users {
            let n: serde_json::Value = sqlx::query_scalar(
                "INSERT INTO notifications (id, user_id, channel, kind, title, body, payload, sent_at) \
                 VALUES ($1, $2, $3, $4, $5, $6, $7, now()) \
                 RETURNING jsonb_build_object('id', id, 'kind', kind, 'title', title, 'body', body, \
                                              'payload', payload, 'created_at', created_at)",
            )
            .bind(Uuid::now_v7())
            .bind(uid)
            .bind(channel)
            .bind(kind)
            .bind(&msg.title)
            .bind(&msg.body)
            .bind(serde_json::json!({ "url": msg.url }))
            .fetch_one(&self.pool)
            .await
            .map_err(|e| e.to_string())?;
            self.hub.notification(*tenant_id, *uid, &n);
        }
        let Some(vapid) = self.vapid.as_ref() else { return Ok(()) };
        let devices: Vec<(Uuid, serde_json::Value)> =
            sqlx::query_as("SELECT id, push_subscription FROM devices WHERE user_id = ANY($1)")
                .bind(user_ids)
                .fetch_all(&self.pool)
                .await
                .map_err(|e| e.to_string())?;
        let payload = serde_json::to_vec(msg).map_err(|e| e.to_string())?;
        for (device_id, sub) in devices {
            let Ok(sub) = serde_json::from_value::<Subscription>(sub) else { continue };
            if !self.endpoint_allowed(&sub.endpoint) {
                continue;
            }
            match self.send(vapid, &sub, &payload).await {
                Ok(status) if status == 404 || status == 410 => {
                    let _ = sqlx::query("DELETE FROM devices WHERE id = $1").bind(device_id).execute(&self.pool).await;
                }
                Ok(status) if status >= 400 => tracing::warn!("push service answered {status} for device {device_id}"),
                Ok(_) => {
                    let _ = sqlx::query("UPDATE devices SET last_seen_at = now() WHERE id = $1").bind(device_id).execute(&self.pool).await;
                }
                Err(e) => tracing::warn!("push to device {device_id} failed: {e}"),
            }
        }
        Ok(())
    }

    async fn send(&self, vapid: &Vapid, sub: &Subscription, payload: &[u8]) -> Result<u16, String> {
        let body = encrypt(&sub.keys, payload)?;
        let res = self
            .http
            .post(&sub.endpoint)
            .header("Authorization", vapid.authorization(&sub.endpoint)?)
            .header("Content-Encoding", "aes128gcm")
            .header("Content-Type", "application/octet-stream")
            .header("TTL", "86400")
            .header("Urgency", "high")
            .body(body)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        Ok(res.status().as_u16())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// RFC 8291 Appendix A test vector.
    #[test]
    fn rfc8291_vector() {
        let as_secret = SecretKey::from_slice(&B64.decode("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw").unwrap()).unwrap();
        let keys = Keys {
            p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4".into(),
            auth: "BTBZMqHH6r4Tts7J_aSIgg".into(),
        };
        let salt: [u8; 16] = B64.decode("DGv6ra1nlYgDCS1FRnbzlw").unwrap().try_into().unwrap();
        let body = encrypt_with(&keys, b"When I grow up, I want to be a watermelon", &as_secret, salt).unwrap();
        assert_eq!(
            B64.encode(body),
            "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN"
        );
    }

    #[tokio::test]
    async fn vapid_roundtrip_and_hosts() {
        let (private, public) = Vapid::generate();
        let v = Vapid::new(&private, "mailto:test@example.com".into()).unwrap();
        assert_eq!(v.public_key, public);
        let h = v.authorization("https://fcm.googleapis.com/fcm/send/abc").unwrap();
        assert!(h.starts_with("vapid t=") && h.contains(", k="));

        let pool = sqlx::PgPool::connect_lazy("postgres://x@localhost/x").unwrap();
        let p = Push::new(pool, Hub::default(), None, vec!["localhost:9911".into()]);
        assert!(p.endpoint_allowed("https://fcm.googleapis.com/fcm/send/abc"));
        assert!(p.endpoint_allowed("https://wns2-par02p.notify.windows.com/w/?token=x"));
        assert!(p.endpoint_allowed("https://web.push.apple.com/abc"));
        assert!(p.endpoint_allowed("http://localhost:9911/push"));
        assert!(!p.endpoint_allowed("http://fcm.googleapis.com/x"));
        assert!(!p.endpoint_allowed("https://evil.com/fcm.googleapis.com"));
        assert!(!p.endpoint_allowed("https://notify.windows.com.evil.com/x"));
        assert!(!p.endpoint_allowed("https://169.254.169.254/latest"));
        assert!(!p.endpoint_allowed("http://localhost:5432/"));
    }
}
