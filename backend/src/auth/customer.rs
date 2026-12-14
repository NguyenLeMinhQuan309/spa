//! Customer sign-in by one-time code sent to their phone (§8): the code is
//! stored hashed, expires after 5 minutes, allows 5 guesses, and a phone may
//! ask for one code a minute and five an hour. A verified phone signs in as
//! the shop's customer with that number, created on first use.
//!
//! Customer tokens carry `typ = "customer"` and `sub` = customer id; staff
//! extractors refuse them. The refresh token works like the staff one but
//! lives in its own cookie (`spa_crt`, path `/v1/auth/customer`).

use axum::{
    Router,
    extract::{FromRequestParts, State},
    http::{HeaderMap, HeaderValue, StatusCode, header, request::Parts},
    response::IntoResponse,
    routing::post,
};
use serde::{Deserialize, Serialize};
use sqlx::{Postgres, Transaction};
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

use super::{
    jwt::{CUSTOMER, Claims},
    read_cookie, sha256_hex,
};
use crate::{
    error::{AppError, AppResult},
    extract::Json,
    modules::customer::{dto::CreateCustomer, service as customers},
    state::AppState,
};

const COOKIE: &str = "spa_crt";
const COOKIE_PATH: &str = "/v1/auth/customer";
const CODE_TTL_MIN: i64 = 5;
const MAX_ATTEMPTS: i32 = 5;
const PER_HOUR: i64 = 5;
const MIN_GAP_SECS: i64 = 60;

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/auth/otp/request", post(request_code))
        .route("/auth/otp/verify", post(verify_code))
        .route("/auth/customer/refresh", post(refresh))
        .route("/auth/customer/logout", post(logout))
}

/// A signed-in customer. Both ids come from the token only.
#[derive(Debug, Clone)]
pub struct CurrentCustomer {
    pub customer_id: Uuid,
    pub tenant_id: Uuid,
}

impl FromRequestParts<AppState> for CurrentCustomer {
    type Rejection = AppError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, Self::Rejection> {
        let token = parts
            .headers
            .get(header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .ok_or(AppError::Unauthorized)?;
        let claims = state.jwt.verify(token).map_err(|_| AppError::Unauthorized)?;
        if claims.typ.as_deref() != Some(CUSTOMER) {
            return Err(AppError::Unauthorized);
        }
        Ok(Self { customer_id: claims.sub, tenant_id: claims.tid })
    }
}

/// A Vietnamese mobile number as `0xxxxxxxxx`; accepts spaces, dots, dashes
/// and the `+84` / `84` prefix.
pub fn normalize_vn_phone(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let digits: String = trimmed.chars().filter(|c| c.is_ascii_digit()).collect();
    let local = if trimmed.starts_with('+') || (digits.starts_with("84") && digits.len() == 11) {
        format!("0{}", digits.strip_prefix("84")?)
    } else {
        digits
    };
    let ok = local.len() == 10 && local.starts_with('0') && !local.starts_with("00");
    ok.then_some(local)
}

/// The forms an existing customer's phone may have been typed in.
fn phone_forms(p: &str) -> [String; 3] {
    let rest = &p[1..];
    [p.to_string(), format!("+84{rest}"), format!("84{rest}")]
}

#[derive(Deserialize)]
struct CodeReq {
    tenant_id: Uuid,
    phone: String,
}

#[derive(Serialize)]
struct CodeSent {
    phone: String,
    expires_in: i64,
    resend_after: i64,
}

async fn request_code(State(st): State<AppState>, Json(b): Json<CodeReq>) -> AppResult<(StatusCode, Json<CodeSent>)> {
    let phone = normalize_vn_phone(&b.phone).ok_or_else(|| AppError::bad("enter a valid mobile number"))?;
    let shop: String = sqlx::query_scalar("SELECT name FROM tenants WHERE id = $1")
        .bind(b.tenant_id)
        .fetch_optional(&st.pool)
        .await?
        .ok_or(AppError::NotFound)?;

    let mut tx = st.pool.begin().await?;
    // One request per phone at a time, so the limits below hold.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
        .bind(format!("otp:{}:{phone}", b.tenant_id))
        .execute(&mut *tx)
        .await?;
    let (last_hour, last_gap): (i64, Option<i64>) = sqlx::query_as(
        "SELECT COUNT(*), EXTRACT(EPOCH FROM now() - MAX(created_at))::int8 FROM otp_codes \
         WHERE tenant_id = $1 AND phone = $2 AND created_at > now() - interval '1 hour'",
    )
    .bind(b.tenant_id)
    .bind(&phone)
    .fetch_one(&mut *tx)
    .await?;
    if let Some(gap) = last_gap
        && gap < MIN_GAP_SECS
    {
        return Err(AppError::TooManyRequests(format!("wait {} seconds before asking for another code", MIN_GAP_SECS - gap)));
    }
    if last_hour >= PER_HOUR {
        return Err(AppError::TooManyRequests("too many codes requested; try again later".into()));
    }

    let code = six_digits()?;
    let id = Uuid::now_v7();
    // Only the newest code works.
    sqlx::query("UPDATE otp_codes SET used_at = now() WHERE tenant_id = $1 AND phone = $2 AND used_at IS NULL")
        .bind(b.tenant_id)
        .bind(&phone)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "INSERT INTO otp_codes (id, tenant_id, phone, code_hash, expires_at) \
         VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5))",
    )
    .bind(id)
    .bind(b.tenant_id)
    .bind(&phone)
    .bind(code_hash(&st, id, &code))
    .bind(CODE_TTL_MIN as i32)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;

    let text = format!("{code} la ma xac nhan dat lich tai {shop}. Ma het han sau {CODE_TTL_MIN} phut. Khong chia se ma nay.");
    if let Err(e) = st.sms.send(&phone, &text, "otp").await {
        tracing::warn!("otp sms failed: {e}");
        return Err(AppError::Unavailable("could not send the code; try again later".into()));
    }
    Ok((
        StatusCode::ACCEPTED,
        Json(CodeSent { phone, expires_in: CODE_TTL_MIN * 60, resend_after: MIN_GAP_SECS }),
    ))
}

#[derive(Deserialize)]
struct VerifyReq {
    tenant_id: Uuid,
    phone: String,
    code: String,
    /// Needed only when no customer has this phone yet.
    full_name: Option<String>,
}

#[derive(Serialize)]
pub struct CustomerBrief {
    pub id: Uuid,
    pub full_name: String,
    pub phone: Option<String>,
}

#[derive(Serialize)]
struct SignedIn {
    access_token: String,
    token_type: &'static str,
    expires_in: i64,
    customer: CustomerBrief,
    /// The customer was created by this sign-in.
    created: bool,
}

async fn verify_code(State(st): State<AppState>, Json(b): Json<VerifyReq>) -> AppResult<impl IntoResponse> {
    let phone = normalize_vn_phone(&b.phone).ok_or_else(|| AppError::bad("enter a valid mobile number"))?;
    let code = b.code.trim();
    let existing = find_customer(&st, b.tenant_id, &phone).await?;
    let name = b.full_name.as_deref().map(str::trim).filter(|s| !s.is_empty());
    if existing.is_none() && name.is_none() {
        return Err(AppError::bad("full_name is required for a new customer"));
    }

    let mut tx = st.pool.begin().await?;
    let row: Option<(Uuid, String, i32)> = sqlx::query_as(
        "SELECT id, code_hash, attempts FROM otp_codes \
         WHERE tenant_id = $1 AND phone = $2 AND used_at IS NULL AND expires_at > now() \
         ORDER BY created_at DESC LIMIT 1 FOR UPDATE",
    )
    .bind(b.tenant_id)
    .bind(&phone)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((otp_id, hash, attempts)) = row.filter(|r| r.2 < MAX_ATTEMPTS) else {
        return Err(AppError::bad("the code has expired; ask for a new one"));
    };
    if !eq_ct(&code_hash(&st, otp_id, code), &hash) {
        let left = MAX_ATTEMPTS - attempts - 1;
        sqlx::query("UPDATE otp_codes SET attempts = attempts + 1, used_at = CASE WHEN $2 <= 0 THEN now() END WHERE id = $1")
            .bind(otp_id)
            .bind(left)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        return Err(if left > 0 {
            AppError::BadRequestWith("the code is wrong".into(), serde_json::json!({ "attempts_left": left }))
        } else {
            AppError::bad("the code has expired; ask for a new one")
        });
    }
    sqlx::query("UPDATE otp_codes SET used_at = now() WHERE id = $1").bind(otp_id).execute(&mut *tx).await?;
    tx.commit().await?;

    let (customer, created) = match existing {
        Some(c) => (c, false),
        None => {
            let c = customers::create(
                &st.pool,
                b.tenant_id,
                CreateCustomer {
                    code: None,
                    full_name: name.unwrap_or_default().to_string(),
                    phone: Some(phone.clone()),
                    birthday: None,
                    gender: None,
                    skin_note: None,
                    source: Some("online".into()),
                    photo_consent: false,
                },
            )
            .await?;
            (CustomerBrief { id: c.id, full_name: c.full_name, phone: c.phone }, true)
        }
    };

    let mut tx = st.pool.begin().await?;
    let refresh = issue_refresh(&mut tx, &st, customer.id).await?;
    tx.commit().await?;
    let (headers, access_token) = tokens(&st, customer.id, b.tenant_id, &refresh)?;
    Ok((
        headers,
        Json(SignedIn { access_token, token_type: "Bearer", expires_in: st.cfg.access_ttl_secs, customer, created }),
    ))
}

pub async fn find_customer(st: &AppState, tenant_id: Uuid, phone: &str) -> AppResult<Option<CustomerBrief>> {
    let forms = phone_forms(phone);
    Ok(sqlx::query_as::<_, (Uuid, String, Option<String>)>(
        "SELECT id, full_name, phone FROM customers \
         WHERE tenant_id = $1 AND deleted_at IS NULL AND phone = ANY($2) ORDER BY created_at LIMIT 1",
    )
    .bind(tenant_id)
    .bind(&forms[..])
    .fetch_optional(&st.pool)
    .await?
    .map(|(id, full_name, phone)| CustomerBrief { id, full_name, phone }))
}

#[derive(Serialize)]
struct Refreshed {
    access_token: String,
    token_type: &'static str,
    expires_in: i64,
    customer: CustomerBrief,
    tenant_id: Uuid,
}

async fn refresh(State(st): State<AppState>, headers: HeaderMap) -> AppResult<impl IntoResponse> {
    let token = read_cookie(&headers, COOKIE).ok_or(AppError::Unauthorized)?;
    let token_hash = sha256_hex(&token);
    let mut tx = st.pool.begin().await?;
    let used: Option<Uuid> = sqlx::query_scalar(
        "UPDATE refresh_tokens SET revoked_at = now() \
         WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now() AND customer_id IS NOT NULL \
         RETURNING customer_id",
    )
    .bind(&token_hash)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(customer_id) = used else {
        // Reuse of a revoked token: sign that customer out everywhere.
        sqlx::query(
            "UPDATE refresh_tokens SET revoked_at = now() WHERE revoked_at IS NULL AND customer_id = \
               (SELECT customer_id FROM refresh_tokens WHERE token_hash = $1 AND revoked_at IS NOT NULL)",
        )
        .bind(&token_hash)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        return Err(AppError::Unauthorized);
    };
    let row: Option<(Uuid, String, Option<String>)> =
        sqlx::query_as("SELECT tenant_id, full_name, phone FROM customers WHERE id = $1 AND deleted_at IS NULL")
            .bind(customer_id)
            .fetch_optional(&mut *tx)
            .await?;
    let Some((tenant_id, full_name, phone)) = row else {
        tx.commit().await?;
        return Err(AppError::Unauthorized);
    };
    let refresh = issue_refresh(&mut tx, &st, customer_id).await?;
    tx.commit().await?;
    let (h, access_token) = tokens(&st, customer_id, tenant_id, &refresh)?;
    Ok((
        h,
        Json(Refreshed {
            access_token,
            token_type: "Bearer",
            expires_in: st.cfg.access_ttl_secs,
            customer: CustomerBrief { id: customer_id, full_name, phone },
            tenant_id,
        }),
    ))
}

async fn logout(State(st): State<AppState>, headers: HeaderMap) -> AppResult<impl IntoResponse> {
    if let Some(token) = read_cookie(&headers, COOKIE) {
        sqlx::query("UPDATE refresh_tokens SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL")
            .bind(sha256_hex(&token))
            .execute(&st.pool)
            .await?;
    }
    let mut h = HeaderMap::new();
    h.insert(header::SET_COOKIE, cookie(&st, "", 0)?);
    Ok((StatusCode::NO_CONTENT, h))
}

// ---------- helpers ----------

async fn issue_refresh(tx: &mut Transaction<'_, Postgres>, st: &AppState, customer_id: Uuid) -> AppResult<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| AppError::Internal(format!("getrandom: {e}")))?;
    let token = hex::encode(bytes);
    sqlx::query(
        "INSERT INTO refresh_tokens (id, customer_id, token_hash, device_label, expires_at) VALUES ($1, $2, $3, 'online', $4)",
    )
    .bind(Uuid::now_v7())
    .bind(customer_id)
    .bind(sha256_hex(&token))
    .bind(OffsetDateTime::now_utc() + Duration::days(st.cfg.refresh_ttl_days))
    .execute(&mut **tx)
    .await?;
    Ok(token)
}

fn tokens(st: &AppState, customer_id: Uuid, tenant_id: Uuid, refresh: &str) -> AppResult<(HeaderMap, String)> {
    let now = OffsetDateTime::now_utc().unix_timestamp();
    let claims = Claims {
        sub: customer_id,
        tid: tenant_id,
        perms: vec![],
        iat: now,
        exp: now + st.cfg.access_ttl_secs,
        typ: Some(CUSTOMER.into()),
    };
    let access = st.jwt.sign(&claims).map_err(|e| AppError::Internal(format!("jwt: {e}")))?;
    let mut h = HeaderMap::new();
    h.insert(header::SET_COOKIE, cookie(st, refresh, st.cfg.refresh_ttl_days * 86_400)?);
    Ok((h, access))
}

fn cookie(st: &AppState, value: &str, max_age: i64) -> AppResult<HeaderValue> {
    let secure = if st.cfg.cookie_secure { "; Secure" } else { "" };
    HeaderValue::from_str(&format!("{COOKIE}={value}; HttpOnly; SameSite=Strict; Path={COOKIE_PATH}; Max-Age={max_age}{secure}"))
        .map_err(|e| AppError::Internal(e.to_string()))
}

fn six_digits() -> AppResult<String> {
    let mut b = [0u8; 4];
    getrandom::fill(&mut b).map_err(|e| AppError::Internal(format!("getrandom: {e}")))?;
    Ok(format!("{:06}", u32::from_le_bytes(b) % 1_000_000))
}

/// Keyed with the JWT secret, so a leaked table cannot be brute-forced offline.
fn code_hash(st: &AppState, otp_id: Uuid, code: &str) -> String {
    sha256_hex(&format!("{}:{otp_id}:{code}", st.cfg.jwt_secret))
}

fn eq_ct(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vn_phones() {
        assert_eq!(normalize_vn_phone("0901 234 567").as_deref(), Some("0901234567"));
        assert_eq!(normalize_vn_phone("+84 901-234-567").as_deref(), Some("0901234567"));
        assert_eq!(normalize_vn_phone("84901234567").as_deref(), Some("0901234567"));
        assert_eq!(normalize_vn_phone("090123456"), None);
        assert_eq!(normalize_vn_phone("abc"), None);
        assert_eq!(normalize_vn_phone("0012345678"), None);
    }

    #[test]
    fn constant_time_compare() {
        assert!(eq_ct("abc", "abc"));
        assert!(!eq_ct("abc", "abd"));
        assert!(!eq_ct("abc", "ab"));
    }
}
