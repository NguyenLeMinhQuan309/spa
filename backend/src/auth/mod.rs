//! Staff authentication: username/password login, short-lived JWT access
//! tokens, and refresh tokens rotated per device and kept in an HttpOnly cookie.
//! Customers sign in by OTP (`customer.rs`).

pub mod current_user;
pub mod customer;
pub mod jwt;
pub mod password;

use axum::{
    Router,
    extract::State,
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::IntoResponse,
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{Postgres, Transaction};
use time::{Duration, OffsetDateTime};
use uuid::Uuid;

pub use current_user::CurrentUser;
use jwt::Claims;

use crate::{
    error::{AppError, AppResult},
    extract::Json,
    state::AppState,
};

const REFRESH_COOKIE: &str = "spa_rt";
const COOKIE_PATH: &str = "/v1/auth";

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/auth/login", post(login))
        .route("/auth/refresh", post(refresh))
        .route("/auth/logout", post(logout))
        .route("/auth/password", post(change_password))
        .route("/me", get(me))
        .merge(customer::routes())
}

#[derive(Deserialize)]
struct LoginReq {
    tenant_id: Uuid,
    username: String,
    password: String,
    device_label: Option<String>,
}

#[derive(Serialize)]
struct TokenResp {
    access_token: String,
    token_type: &'static str,
    expires_in: i64,
}

#[derive(sqlx::FromRow)]
struct AuthUser {
    id: Uuid,
    tenant_id: Uuid,
    password_hash: String,
    is_active: bool,
    permissions: Vec<String>,
}

const AUTH_USER_SQL: &str = "SELECT u.id, u.tenant_id, u.password_hash, u.is_active, r.permissions \
     FROM users u JOIN roles r ON r.id = u.role_id";

async fn login(
    State(st): State<AppState>,
    Json(req): Json<LoginReq>,
) -> AppResult<impl IntoResponse> {
    let user = sqlx::query_as::<_, AuthUser>(sqlf!(
        "{AUTH_USER_SQL} WHERE u.tenant_id = $1 AND u.username = $2"
    ))
    .bind(req.tenant_id)
    .bind(req.username.trim())
    .fetch_optional(&st.pool)
    .await?;

    let user = match user {
        Some(u) if password::verify(&req.password, &u.password_hash) && u.is_active => u,
        Some(_) => return Err(AppError::Unauthorized),
        None => {
            password::verify_dummy(&req.password);
            return Err(AppError::Unauthorized);
        }
    };

    let mut tx = st.pool.begin().await?;
    let refresh = issue_refresh(&mut tx, &st, user.id, req.device_label.as_deref()).await?;
    tx.commit().await?;
    token_response(&st, &user, &refresh)
}

#[derive(sqlx::FromRow)]
struct RevokedToken {
    user_id: Uuid,
    device_label: Option<String>,
}

async fn refresh(State(st): State<AppState>, headers: HeaderMap) -> AppResult<impl IntoResponse> {
    let token = read_cookie(&headers, REFRESH_COOKIE).ok_or(AppError::Unauthorized)?;
    let token_hash = sha256_hex(&token);
    let mut tx = st.pool.begin().await?;

    // Rotate: the presented token is revoked as it is used.
    let used = sqlx::query_as::<_, RevokedToken>(
        "UPDATE refresh_tokens SET revoked_at = now() \
         WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now() AND user_id IS NOT NULL \
         RETURNING user_id, device_label",
    )
    .bind(&token_hash)
    .fetch_optional(&mut *tx)
    .await?;

    let Some(used) = used else {
        // A revoked token presented again suggests it was stolen: revoke
        // every session of that user.
        sqlx::query(
            "UPDATE refresh_tokens SET revoked_at = now() \
             WHERE revoked_at IS NULL AND user_id = \
               (SELECT user_id FROM refresh_tokens WHERE token_hash = $1 AND revoked_at IS NOT NULL)",
        )
        .bind(&token_hash)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        return Err(AppError::Unauthorized);
    };

    let user = sqlx::query_as::<_, AuthUser>(sqlf!("{AUTH_USER_SQL} WHERE u.id = $1"))
        .bind(used.user_id)
        .fetch_one(&mut *tx)
        .await?;
    if !user.is_active {
        tx.commit().await?;
        return Err(AppError::Unauthorized);
    }

    let refresh = issue_refresh(&mut tx, &st, user.id, used.device_label.as_deref()).await?;
    tx.commit().await?;
    token_response(&st, &user, &refresh)
}

async fn logout(State(st): State<AppState>, headers: HeaderMap) -> AppResult<impl IntoResponse> {
    if let Some(token) = read_cookie(&headers, REFRESH_COOKIE) {
        sqlx::query("UPDATE refresh_tokens SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL")
            .bind(sha256_hex(&token))
            .execute(&st.pool)
            .await?;
    }
    let mut h = HeaderMap::new();
    h.insert(header::SET_COOKIE, cookie(&st, "", 0)?);
    Ok((StatusCode::NO_CONTENT, h))
}

#[derive(Deserialize)]
struct PasswordReq {
    current_password: String,
    new_password: String,
}

/// Changes one's own password. Every other device is signed out; this one
/// (the refresh cookie sent with the request) stays signed in.
async fn change_password(
    State(st): State<AppState>,
    user: CurrentUser,
    headers: HeaderMap,
    Json(b): Json<PasswordReq>,
) -> AppResult<StatusCode> {
    let hash: String = sqlx::query_scalar("SELECT password_hash FROM users WHERE id = $1 AND tenant_id = $2")
        .bind(user.user_id)
        .bind(user.tenant_id)
        .fetch_optional(&st.pool)
        .await?
        .ok_or(AppError::NotFound)?;
    if !password::verify(&b.current_password, &hash) {
        return Err(AppError::bad("the current password is wrong"));
    }
    crate::modules::account::check_password(&b.new_password)?;
    let new_hash = password::hash(&b.new_password)?;
    let keep = read_cookie(&headers, REFRESH_COOKIE).map(|t| sha256_hex(&t));
    let mut tx = st.pool.begin().await?;
    sqlx::query("UPDATE users SET password_hash = $2 WHERE id = $1")
        .bind(user.user_id)
        .bind(new_hash)
        .execute(&mut *tx)
        .await?;
    sqlx::query(
        "UPDATE refresh_tokens SET revoked_at = now() \
         WHERE user_id = $1 AND revoked_at IS NULL AND ($2::text IS NULL OR token_hash <> $2)",
    )
    .bind(user.user_id)
    .bind(keep)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize)]
struct MeResp {
    user_id: Uuid,
    tenant_id: Uuid,
    permissions: Vec<String>,
    username: String,
    role_name: String,
    shop_name: String,
}

async fn me(State(st): State<AppState>, user: CurrentUser) -> AppResult<Json<MeResp>> {
    let (username, role_name, shop_name): (String, String, String) = sqlx::query_as(
        "SELECT u.username, r.name, t.name FROM users u JOIN roles r ON r.id = u.role_id JOIN tenants t ON t.id = u.tenant_id \
         WHERE u.id = $1 AND u.tenant_id = $2",
    )
    .bind(user.user_id)
    .bind(user.tenant_id)
    .fetch_one(&st.pool)
    .await?;
    Ok(Json(MeResp {
        user_id: user.user_id,
        tenant_id: user.tenant_id,
        permissions: user.perms,
        username,
        role_name,
        shop_name,
    }))
}

// ---------- helpers ----------

pub(crate) async fn issue_refresh(
    tx: &mut Transaction<'_, Postgres>,
    st: &AppState,
    user_id: Uuid,
    device_label: Option<&str>,
) -> AppResult<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| AppError::Internal(format!("getrandom: {e}")))?;
    let token = hex::encode(bytes);
    let expires_at = OffsetDateTime::now_utc() + Duration::days(st.cfg.refresh_ttl_days);
    sqlx::query(
        "INSERT INTO refresh_tokens (id, user_id, token_hash, device_label, expires_at) VALUES ($1, $2, $3, $4, $5)",
    )
    .bind(Uuid::now_v7())
    .bind(user_id)
    .bind(sha256_hex(&token))
    .bind(device_label)
    .bind(expires_at)
    .execute(&mut **tx)
    .await?;
    Ok(token)
}

fn token_response(
    st: &AppState,
    user: &AuthUser,
    refresh: &str,
) -> AppResult<(HeaderMap, Json<TokenResp>)> {
    let now = OffsetDateTime::now_utc().unix_timestamp();
    let claims = Claims {
        sub: user.id,
        tid: user.tenant_id,
        perms: user.permissions.clone(),
        iat: now,
        exp: now + st.cfg.access_ttl_secs,
        typ: None,
    };
    let access_token = st
        .jwt
        .sign(&claims)
        .map_err(|e| AppError::Internal(format!("jwt: {e}")))?;
    let mut h = HeaderMap::new();
    h.insert(
        header::SET_COOKIE,
        cookie(st, refresh, st.cfg.refresh_ttl_days * 86_400)?,
    );
    Ok((
        h,
        Json(TokenResp {
            access_token,
            token_type: "Bearer",
            expires_in: st.cfg.access_ttl_secs,
        }),
    ))
}

fn cookie(st: &AppState, value: &str, max_age: i64) -> AppResult<HeaderValue> {
    let secure = if st.cfg.cookie_secure { "; Secure" } else { "" };
    let s = format!(
        "{REFRESH_COOKIE}={value}; HttpOnly; SameSite=Strict; Path={COOKIE_PATH}; Max-Age={max_age}{secure}"
    );
    HeaderValue::from_str(&s).map_err(|e| AppError::Internal(e.to_string()))
}

pub(crate) fn read_cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|kv| kv.trim().split_once('='))
        .find(|(k, v)| *k == name && !v.is_empty())
        .map(|(_, v)| v.to_string())
}

pub(crate) fn sha256_hex(s: &str) -> String {
    hex::encode(Sha256::digest(s.as_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_cookie_among_others() {
        let mut h = HeaderMap::new();
        h.insert(
            header::COOKIE,
            HeaderValue::from_static("a=1; spa_rt=abc; b=2"),
        );
        assert_eq!(read_cookie(&h, "spa_rt").as_deref(), Some("abc"));
        assert_eq!(read_cookie(&h, "missing"), None);
    }

    #[test]
    fn sha256_is_hex() {
        assert_eq!(sha256_hex("abc").len(), 64);
    }
}
