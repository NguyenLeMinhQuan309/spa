use axum::{extract::FromRequestParts, http::request::Parts};
use uuid::Uuid;

use crate::{
    error::{AppError, AppResult},
    state::AppState,
};

/// The authenticated staff user. `tenant_id` comes from the token only:
/// handlers must never take a tenant id from the request.
#[derive(Debug, Clone)]
pub struct CurrentUser {
    pub user_id: Uuid,
    pub tenant_id: Uuid,
    pub perms: Vec<String>,
}

impl CurrentUser {
    /// True if the role grants `perm` (e.g. `customer.create`), either exactly,
    /// through `<module>.*`, or through the superuser `*`.
    pub fn can(&self, perm: &str) -> bool {
        let module_wildcard = perm.split_once('.').map(|(m, _)| format!("{m}.*"));
        self.perms
            .iter()
            .any(|p| p == "*" || p == perm || module_wildcard.as_deref() == Some(p.as_str()))
    }

    pub fn require(&self, perm: &str) -> AppResult<()> {
        if self.can(perm) {
            Ok(())
        } else {
            Err(AppError::Forbidden)
        }
    }
}

impl FromRequestParts<AppState> for CurrentUser {
    type Rejection = AppError;

    async fn from_request_parts(
        parts: &mut Parts,
        state: &AppState,
    ) -> Result<Self, Self::Rejection> {
        let token = parts
            .headers
            .get(axum::http::header::AUTHORIZATION)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .ok_or(AppError::Unauthorized)?;
        let claims = state
            .jwt
            .verify(token)
            .map_err(|_| AppError::Unauthorized)?;
        if claims.typ.is_some() {
            return Err(AppError::Unauthorized);
        }
        Ok(Self {
            user_id: claims.sub,
            tenant_id: claims.tid,
            perms: claims.perms,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn user(perms: &[&str]) -> CurrentUser {
        CurrentUser {
            user_id: Uuid::nil(),
            tenant_id: Uuid::nil(),
            perms: perms.iter().map(|s| s.to_string()).collect(),
        }
    }

    #[test]
    fn permission_matching() {
        assert!(user(&["*"]).can("invoice.create"));
        assert!(user(&["customer.*"]).can("customer.delete"));
        assert!(user(&["customer.view"]).can("customer.view"));
        assert!(!user(&["customer.view"]).can("customer.create"));
        assert!(!user(&["customer.*"]).can("staff.view"));
        assert!(!user(&[]).can("customer.view"));
    }
}
