use sqlx::PgPool;
use uuid::Uuid;

use super::{
    dto::{CreateCustomer, Customer, CustomerQuery, UpdateCustomer},
    repo::{self, NewCustomer},
};
use crate::{
    error::{AppError, AppResult},
    util::{Page, escape_like, normalize_phone, optional, required},
};

pub async fn list(pool: &PgPool, tenant_id: Uuid, q: CustomerQuery) -> AppResult<Vec<Customer>> {
    let page = Page {
        limit: q.limit,
        offset: q.offset,
    };
    let term = optional(q.q);
    // Phone numbers are stored without separators, so search the same way.
    let like = term.as_deref().map(|t| {
        let looks_like_phone = t
            .chars()
            .all(|c| c.is_ascii_digit() || matches!(c, ' ' | '.' | '-' | '+'));
        if looks_like_phone {
            escape_like(&normalize_phone(Some(t.to_string())).unwrap_or_default())
        } else {
            escape_like(t)
        }
    });
    repo::search(
        pool,
        tenant_id,
        term.as_deref(),
        like.as_deref(),
        page.limit(),
        page.offset(),
    )
    .await
}

pub async fn get(pool: &PgPool, tenant_id: Uuid, id: Uuid) -> AppResult<Customer> {
    repo::get(pool, tenant_id, id)
        .await?
        .ok_or(AppError::NotFound)
}

pub async fn create(pool: &PgPool, tenant_id: Uuid, input: CreateCustomer) -> AppResult<Customer> {
    let explicit_code = optional(input.code);
    let mut c = NewCustomer {
        id: Uuid::now_v7(),
        tenant_id,
        code: String::new(),
        full_name: required(&input.full_name, "full_name")?,
        phone: normalize_phone(input.phone),
        birthday: input.birthday,
        gender: optional(input.gender),
        skin_note: optional(input.skin_note),
        source: optional(input.source),
        photo_consent: input.photo_consent,
    };

    if let Some(code) = explicit_code {
        c.code = code;
        return Ok(repo::insert(pool, &c).await?);
    }

    // Generated codes can collide (6 hex digits); retry a few times.
    for _ in 0..5 {
        c.code = generate_code();
        match repo::insert(pool, &c).await {
            Ok(v) => return Ok(v),
            Err(sqlx::Error::Database(db)) if db.code().as_deref() == Some("23505") => continue,
            Err(e) => return Err(e.into()),
        }
    }
    Err(AppError::Internal(
        "could not generate a unique customer code".into(),
    ))
}

pub async fn update(
    pool: &PgPool,
    tenant_id: Uuid,
    id: Uuid,
    mut u: UpdateCustomer,
) -> AppResult<Customer> {
    if let Some(name) = &u.full_name {
        u.full_name = Some(required(name, "full_name")?);
    }
    u.phone = u.phone.map(normalize_phone);
    u.gender = u.gender.map(optional);
    u.skin_note = u.skin_note.map(optional);
    u.source = u.source.map(optional);
    repo::update(pool, tenant_id, id, u)
        .await?
        .ok_or(AppError::NotFound)
}

pub async fn delete(pool: &PgPool, tenant_id: Uuid, id: Uuid) -> AppResult<()> {
    if repo::soft_delete(pool, tenant_id, id).await? {
        Ok(())
    } else {
        Err(AppError::NotFound)
    }
}

fn generate_code() -> String {
    let mut b = [0u8; 3];
    let _ = getrandom::fill(&mut b);
    format!("KH-{}", hex::encode_upper(b))
}

#[cfg(test)]
mod tests {
    #[test]
    fn code_format() {
        let c = super::generate_code();
        assert!(c.starts_with("KH-") && c.len() == 9, "{c}");
    }
}
