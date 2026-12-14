//! Roles (vai trò) and staff login accounts.
//!
//! A staff member signs in through a `users` row linked by `staff.user_id`.
//! Roles hold permission strings. A role containing `*` is the owner role:
//! it cannot be edited here, so nobody can lock the tenant out of itself.

use axum::{
    Router,
    extract::State,
    http::StatusCode,
    routing::{get, patch, post},
};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{
    auth::{CurrentUser, password},
    error::{AppError, AppResult},
    extract::{Json, Path},
    state::AppState,
    util::required,
};

/// Every permission the API checks. `*` and `<module>.*` are also accepted.
pub const PERMISSIONS: &[&str] = &[
    "appointment.view",
    "appointment.create",
    "appointment.update",
    "appointment.price",
    "invoice.view",
    "invoice.create",
    "invoice.void",
    "customer.view",
    "customer.create",
    "customer.update",
    "customer.delete",
    "service.view",
    "service.manage",
    "staff.view",
    "staff.manage",
    "inventory.view",
    "inventory.manage",
    "cashbook.view",
    "cashbook.manage",
    "report.view",
    "payroll.view",
    "branch.manage",
];

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Role {
    pub id: Uuid,
    pub name: String,
    pub permissions: Vec<String>,
    /// Accounts using this role.
    pub users: i64,
}

#[derive(Debug, Deserialize)]
pub struct RoleIn {
    pub name: String,
    pub permissions: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct RolePatch {
    pub name: Option<String>,
    pub permissions: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
pub struct AccountIn {
    pub username: String,
    pub password: String,
    pub role_id: Uuid,
}

#[derive(Debug, Deserialize)]
pub struct AccountPatch {
    pub password: Option<String>,
    pub role_id: Option<Uuid>,
    pub is_active: Option<bool>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Account {
    pub user_id: Uuid,
    pub username: String,
    pub role_id: Uuid,
    pub role_name: String,
    pub is_active: bool,
}

pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/permissions", get(permissions))
        .route("/roles", get(list_roles).post(create_role))
        .route("/accounts", get(list_accounts))
        .route("/roles/{id}", patch(update_role).delete(delete_role))
        .route("/staff/{id}/account", post(create_account).get(get_account).patch(update_account))
}

async fn permissions(user: CurrentUser) -> AppResult<Json<&'static [&'static str]>> {
    user.require("staff.manage")?;
    Ok(Json(PERMISSIONS))
}

const ROLE_SQL: &str = "SELECT r.id, r.name, r.permissions, \
     (SELECT COUNT(*) FROM users u WHERE u.role_id = r.id) AS users FROM roles r";

async fn list_roles(State(st): State<AppState>, user: CurrentUser) -> AppResult<Json<Vec<Role>>> {
    user.require("staff.manage")?;
    Ok(Json(
        sqlx::query_as::<_, Role>(sqlf!("{ROLE_SQL} WHERE r.tenant_id = $1 ORDER BY r.name"))
            .bind(user.tenant_id)
            .fetch_all(&st.pool)
            .await?,
    ))
}

async fn get_role(st: &AppState, tenant_id: Uuid, id: Uuid) -> AppResult<Role> {
    sqlx::query_as::<_, Role>(sqlf!("{ROLE_SQL} WHERE r.tenant_id = $1 AND r.id = $2"))
        .bind(tenant_id)
        .bind(id)
        .fetch_optional(&st.pool)
        .await?
        .ok_or(AppError::NotFound)
}

async fn create_role(State(st): State<AppState>, user: CurrentUser, Json(b): Json<RoleIn>) -> AppResult<(StatusCode, Json<Role>)> {
    user.require("staff.manage")?;
    let name = required(&b.name, "name")?;
    let perms = check_perms(b.permissions)?;
    let id = Uuid::now_v7();
    sqlx::query("INSERT INTO roles (id, tenant_id, name, permissions) VALUES ($1, $2, $3, $4)")
        .bind(id)
        .bind(user.tenant_id)
        .bind(name)
        .bind(perms)
        .execute(&st.pool)
        .await?;
    Ok((StatusCode::CREATED, Json(get_role(&st, user.tenant_id, id).await?)))
}

async fn update_role(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(b): Json<RolePatch>,
) -> AppResult<Json<Role>> {
    user.require("staff.manage")?;
    let cur = get_role(&st, user.tenant_id, id).await?;
    if cur.permissions.iter().any(|p| p == "*") {
        return Err(AppError::bad("the owner role cannot be changed"));
    }
    let name = b.name.as_deref().map(|n| required(n, "name")).transpose()?;
    let perms = b.permissions.map(check_perms).transpose()?;
    sqlx::query("UPDATE roles SET name = COALESCE($3, name), permissions = COALESCE($4, permissions) WHERE id = $1 AND tenant_id = $2")
        .bind(id)
        .bind(user.tenant_id)
        .bind(name)
        .bind(perms)
        .execute(&st.pool)
        .await?;
    Ok(Json(get_role(&st, user.tenant_id, id).await?))
}

/// Only a role nobody uses; the owner role never.
async fn delete_role(State(st): State<AppState>, user: CurrentUser, Path(id): Path<Uuid>) -> AppResult<StatusCode> {
    user.require("staff.manage")?;
    let cur = get_role(&st, user.tenant_id, id).await?;
    if cur.permissions.iter().any(|p| p == "*") {
        return Err(AppError::bad("the owner role cannot be changed"));
    }
    if cur.users > 0 {
        return Err(AppError::Conflict("the role is still assigned to accounts".into()));
    }
    sqlx::query("DELETE FROM roles WHERE id = $1 AND tenant_id = $2")
        .bind(id)
        .bind(user.tenant_id)
        .execute(&st.pool)
        .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// Known permissions or `<module>.*`; `*` (owner) cannot be granted here.
fn check_perms(perms: Vec<String>) -> AppResult<Vec<String>> {
    let modules: Vec<&str> = PERMISSIONS.iter().filter_map(|p| p.split_once('.').map(|(m, _)| m)).collect();
    let mut out: Vec<String> = Vec::new();
    for p in perms {
        let p = p.trim().to_string();
        let ok = PERMISSIONS.contains(&p.as_str())
            || p.strip_suffix(".*").is_some_and(|m| modules.contains(&m));
        if !ok {
            return Err(AppError::bad(format!("unknown permission '{p}'")));
        }
        if !out.contains(&p) {
            out.push(p);
        }
    }
    out.sort();
    Ok(out)
}

// ---------- staff accounts ----------

/// Every login of the tenant, with the staff profile it is linked to (the
/// owner account may have none).
#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct AccountRow {
    pub user_id: Uuid,
    pub username: String,
    pub role_id: Uuid,
    pub role_name: String,
    /// The role holds `*`.
    pub is_owner: bool,
    pub is_active: bool,
    pub staff_id: Option<Uuid>,
    pub staff_name: Option<String>,
    pub branch_id: Option<Uuid>,
    /// Signed-in devices (unrevoked, unexpired refresh tokens).
    pub sessions: i64,
}

async fn list_accounts(State(st): State<AppState>, user: CurrentUser) -> AppResult<Json<Vec<AccountRow>>> {
    user.require("staff.manage")?;
    Ok(Json(
        sqlx::query_as::<_, AccountRow>(
            "SELECT u.id AS user_id, u.username, u.role_id, r.name AS role_name, '*' = ANY(r.permissions) AS is_owner, \
                    u.is_active, s.id AS staff_id, s.full_name AS staff_name, s.branch_id, \
                    (SELECT COUNT(*) FROM refresh_tokens t WHERE t.user_id = u.id AND t.revoked_at IS NULL \
                       AND t.expires_at > now()) AS sessions \
             FROM users u JOIN roles r ON r.id = u.role_id LEFT JOIN staff s ON s.user_id = u.id \
             WHERE u.tenant_id = $1 ORDER BY is_owner DESC, u.is_active DESC, u.username",
        )
        .bind(user.tenant_id)
        .fetch_all(&st.pool)
        .await?,
    ))
}

const ACCOUNT_SQL: &str = "SELECT u.id AS user_id, u.username, u.role_id, r.name AS role_name, u.is_active \
     FROM staff s JOIN users u ON u.id = s.user_id JOIN roles r ON r.id = u.role_id";

async fn load_account(st: &AppState, tenant_id: Uuid, staff_id: Uuid) -> AppResult<Option<Account>> {
    Ok(sqlx::query_as::<_, Account>(sqlf!("{ACCOUNT_SQL} WHERE s.tenant_id = $1 AND s.id = $2"))
        .bind(tenant_id)
        .bind(staff_id)
        .fetch_optional(&st.pool)
        .await?)
}

async fn get_account(State(st): State<AppState>, user: CurrentUser, Path(id): Path<Uuid>) -> AppResult<Json<Account>> {
    user.require("staff.manage")?;
    Ok(Json(load_account(&st, user.tenant_id, id).await?.ok_or(AppError::NotFound)?))
}

async fn role_owned(conn: &mut sqlx::PgConnection, tenant_id: Uuid, role_id: Uuid) -> AppResult<()> {
    let ok: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM roles WHERE id = $1 AND tenant_id = $2)")
        .bind(role_id)
        .bind(tenant_id)
        .fetch_one(conn)
        .await?;
    if ok { Ok(()) } else { Err(AppError::bad("role_id not found")) }
}

pub fn check_password(p: &str) -> AppResult<()> {
    if p.chars().count() < 8 {
        return Err(AppError::bad("password must be at least 8 characters"));
    }
    Ok(())
}

/// Gives a staff member a login.
async fn create_account(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(b): Json<AccountIn>,
) -> AppResult<(StatusCode, Json<Account>)> {
    user.require("staff.manage")?;
    let username = required(&b.username, "username")?.to_lowercase();
    if username.len() > 50 || !username.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-')) {
        return Err(AppError::bad("username may use only letters, digits, '.', '_' and '-'"));
    }
    check_password(&b.password)?;
    let hash = password::hash(&b.password).map_err(|e| AppError::Internal(e.to_string()))?;
    let mut tx = st.pool.begin().await?;
    let linked: Option<Option<Uuid>> = sqlx::query_scalar("SELECT user_id FROM staff WHERE id = $1 AND tenant_id = $2 FOR UPDATE")
        .bind(id)
        .bind(user.tenant_id)
        .fetch_optional(&mut *tx)
        .await?;
    match linked {
        None => return Err(AppError::NotFound),
        Some(Some(_)) => return Err(AppError::Conflict("this staff member already has an account".into())),
        Some(None) => {}
    }
    role_owned(&mut tx, user.tenant_id, b.role_id).await?;
    let uid = Uuid::now_v7();
    sqlx::query("INSERT INTO users (id, tenant_id, username, password_hash, role_id) VALUES ($1, $2, $3, $4, $5)")
        .bind(uid)
        .bind(user.tenant_id)
        .bind(&username)
        .bind(hash)
        .bind(b.role_id)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE staff SET user_id = $2 WHERE id = $1")
        .bind(id)
        .bind(uid)
        .execute(&mut *tx)
        .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(load_account(&st, user.tenant_id, id).await?.ok_or(AppError::NotFound)?)))
}

/// Resets the password, changes the role, or locks/unlocks the account.
/// Locking or a new password also signs the account out everywhere.
async fn update_account(
    State(st): State<AppState>,
    user: CurrentUser,
    Path(id): Path<Uuid>,
    Json(b): Json<AccountPatch>,
) -> AppResult<Json<Account>> {
    user.require("staff.manage")?;
    let acc = load_account(&st, user.tenant_id, id).await?.ok_or(AppError::NotFound)?;
    if acc.user_id == user.user_id && (b.is_active == Some(false) || b.role_id.is_some()) {
        return Err(AppError::bad("you cannot lock your own account or change your own role"));
    }
    let hash = match &b.password {
        Some(p) => {
            check_password(p)?;
            Some(password::hash(p).map_err(|e| AppError::Internal(e.to_string()))?)
        }
        None => None,
    };
    let mut tx = st.pool.begin().await?;
    if let Some(r) = b.role_id {
        role_owned(&mut tx, user.tenant_id, r).await?;
    }
    sqlx::query(
        "UPDATE users SET password_hash = COALESCE($2, password_hash), role_id = COALESCE($3, role_id), \
           is_active = COALESCE($4, is_active) WHERE id = $1",
    )
    .bind(acc.user_id)
    .bind(&hash)
    .bind(b.role_id)
    .bind(b.is_active)
    .execute(&mut *tx)
    .await?;
    if hash.is_some() || b.is_active == Some(false) {
        sqlx::query("UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL")
            .bind(acc.user_id)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(Json(load_account(&st, user.tenant_id, id).await?.ok_or(AppError::NotFound)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permission_rules() {
        assert_eq!(
            check_perms(vec!["invoice.create".into(), " appointment.* ".into(), "invoice.create".into()]).unwrap(),
            vec!["appointment.*".to_string(), "invoice.create".to_string()]
        );
        assert!(check_perms(vec!["*".into()]).is_err());
        assert!(check_perms(vec!["nope.view".into()]).is_err());
        assert!(check_perms(vec!["nope.*".into()]).is_err());
    }
}
