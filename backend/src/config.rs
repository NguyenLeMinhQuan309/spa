use std::env;

#[derive(Debug, Clone)]
pub struct Config {
    pub database_url: String,
    pub bind_addr: String,
    pub jwt_secret: String,
    pub cors_origin: String,
    pub access_ttl_secs: i64,
    pub refresh_ttl_days: i64,
    /// Set the `Secure` flag on the refresh-token cookie. Turn off only for
    /// plain-HTTP development on a non-localhost host.
    pub cookie_secure: bool,
    /// Web Push signing key (base64url P-256 scalar); push is off without it.
    pub vapid_private_key: Option<String>,
    /// Contact for push services, e.g. `mailto:admin@your-spa.vn`.
    pub vapid_subject: String,
    /// Extra push endpoint hosts (`host:port`, plain HTTP allowed) for local tests.
    pub push_extra_hosts: Vec<String>,
    /// Where customer texts (OTP, reminders) are POSTed; logged only when unset.
    pub sms_webhook_url: Option<String>,
    pub sms_webhook_token: Option<String>,
}

impl Config {
    pub fn from_env() -> Result<Self, String> {
        let jwt_secret = req("JWT_SECRET")?;
        if jwt_secret.len() < 32 {
            return Err("JWT_SECRET must be at least 32 bytes".into());
        }
        Ok(Self {
            database_url: req("DATABASE_URL")?,
            bind_addr: opt("BIND_ADDR", "0.0.0.0:8080"),
            jwt_secret,
            cors_origin: opt("CORS_ORIGIN", "http://localhost:5173"),
            access_ttl_secs: num("ACCESS_TTL_SECS", 900)?,
            refresh_ttl_days: num("REFRESH_TTL_DAYS", 30)?,
            cookie_secure: opt("COOKIE_SECURE", "true") != "false",
            vapid_private_key: env::var("VAPID_PRIVATE_KEY").ok().filter(|v| !v.trim().is_empty()),
            vapid_subject: opt("VAPID_SUBJECT", "mailto:admin@example.com"),
            push_extra_hosts: opt("PUSH_EXTRA_HOSTS", "")
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect(),
            sms_webhook_url: env::var("SMS_WEBHOOK_URL").ok().filter(|v| !v.trim().is_empty()),
            sms_webhook_token: env::var("SMS_WEBHOOK_TOKEN").ok().filter(|v| !v.trim().is_empty()),
        })
    }
}

fn req(key: &str) -> Result<String, String> {
    env::var(key).map_err(|_| format!("missing env var {key}"))
}

fn opt(key: &str, default: &str) -> String {
    env::var(key).unwrap_or_else(|_| default.to_string())
}

fn num(key: &str, default: i64) -> Result<i64, String> {
    match env::var(key) {
        Ok(v) => v.parse().map_err(|_| format!("{key} must be an integer")),
        Err(_) => Ok(default),
    }
}
