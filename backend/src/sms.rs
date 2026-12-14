//! Text messages to customers (OTP codes, appointment reminders).
//!
//! With `SMS_WEBHOOK_URL` set, each message is POSTed there as JSON
//! `{"to", "text", "kind"}` (with `Authorization: Bearer <SMS_WEBHOOK_TOKEN>`
//! when a token is set). Point it at a small adapter for the shop's provider
//! (eSMS, SpeedSMS, Zalo ZNS, n8n ...). Without it, messages are only written
//! to the server log, which is enough for development but means customers
//! receive nothing.

use std::sync::Arc;

use serde_json::json;

#[derive(Clone)]
pub struct Sms {
    http: reqwest::Client,
    webhook: Option<Arc<(reqwest::Url, Option<String>)>>,
}

impl Sms {
    pub fn new(url: Option<&str>, token: Option<String>) -> Result<Self, String> {
        let webhook = match url {
            Some(u) => {
                let url = reqwest::Url::parse(u).map_err(|e| format!("SMS_WEBHOOK_URL: {e}"))?;
                Some(Arc::new((url, token)))
            }
            None => None,
        };
        Ok(Self {
            http: reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(15))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|e| e.to_string())?,
            webhook,
        })
    }

    pub fn enabled(&self) -> bool {
        self.webhook.is_some()
    }

    /// Sends one message; `kind` is `otp` or `appointment_reminder`.
    pub async fn send(&self, to: &str, text: &str, kind: &str) -> Result<(), String> {
        let Some(hook) = &self.webhook else {
            tracing::warn!(target: "sms", kind, to, text, "SMS_WEBHOOK_URL not set: message logged, not sent");
            return Ok(());
        };
        let (url, token) = hook.as_ref();
        let mut req = self.http.post(url.clone()).json(&json!({ "to": to, "text": text, "kind": kind }));
        if let Some(t) = token {
            req = req.bearer_auth(t);
        }
        let res = req.send().await.map_err(|e| format!("sms webhook: {e}"))?;
        if !res.status().is_success() {
            return Err(format!("sms webhook answered {}", res.status()));
        }
        Ok(())
    }
}
