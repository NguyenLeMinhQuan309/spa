use sqlx::PgPool;
use uuid::Uuid;

use super::{
    dto::{CreateStaff, Staff, StaffQuery, UpdateStaff},
    repo,
};
use crate::{
    auth::CurrentUser,
    error::{AppError, AppResult},
    modules::{Owned, ensure_owned},
    util::{normalize_phone, optional, required},
};

pub async fn list(pool: &PgPool, user: &CurrentUser, q: StaffQuery) -> AppResult<Vec<Staff>> {
    let rows = repo::list(pool, user.tenant_id, q.branch_id, q.include_inactive).await?;
    Ok(rows.into_iter().map(|s| redact(user, s)).collect())
}

pub async fn get(pool: &PgPool, user: &CurrentUser, id: Uuid) -> AppResult<Staff> {
    let s = repo::get(pool, user.tenant_id, id)
        .await?
        .ok_or(AppError::NotFound)?;
    Ok(redact(user, s))
}

pub async fn create(pool: &PgPool, tenant_id: Uuid, mut s: CreateStaff) -> AppResult<Staff> {
    s.full_name = required(&s.full_name, "full_name")?;
    s.phone = normalize_phone(s.phone);
    s.position = optional(s.position);
    check_salary(Some(s.base_salary))?;
    ensure_owned(pool, Owned::Branch, s.branch_id, tenant_id).await?;
    if let Some(uid) = s.user_id {
        ensure_owned(pool, Owned::User, uid, tenant_id).await?;
    }
    repo::insert(pool, tenant_id, s).await
}

pub async fn update(
    pool: &PgPool,
    tenant_id: Uuid,
    id: Uuid,
    mut u: UpdateStaff,
) -> AppResult<Staff> {
    if let Some(name) = &u.full_name {
        u.full_name = Some(required(name, "full_name")?);
    }
    u.phone = u.phone.map(normalize_phone);
    u.position = u.position.map(optional);
    check_salary(u.base_salary)?;
    if let Some(b) = u.branch_id {
        ensure_owned(pool, Owned::Branch, b, tenant_id).await?;
    }
    if let Some(Some(uid)) = u.user_id {
        ensure_owned(pool, Owned::User, uid, tenant_id).await?;
    }
    repo::update(pool, tenant_id, id, u)
        .await?
        .ok_or(AppError::NotFound)
}

fn check_salary(v: Option<i64>) -> AppResult<()> {
    if v.is_some_and(|s| s < 0) {
        Err(AppError::bad("base_salary must be >= 0"))
    } else {
        Ok(())
    }
}

/// Salary is visible only to users who may manage staff.
fn redact(user: &CurrentUser, mut s: Staff) -> Staff {
    if !user.can("staff.manage") {
        s.base_salary = None;
    }
    if !user.can("staff.view") {
        s.phone = None;
    }
    s
}
