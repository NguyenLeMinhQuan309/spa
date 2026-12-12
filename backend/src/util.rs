//! Small helpers shared by modules.

/// `format!` for SQL text, marked as audited for sqlx 0.9's `SqlSafeStr`.
/// Interpolate only constants (such as column lists), never request data:
/// user values must go through `.bind()`.
macro_rules! sqlf {
    ($($t:tt)*) => { sqlx::AssertSqlSafe(format!($($t)*)) };
}

use serde::{Deserialize, Deserializer};

use crate::error::{AppError, AppResult};

time::serde::format_description!(pub iso_date, Date, "[year]-[month]-[day]");

/// For PATCH bodies: distinguishes "field absent" (`None`) from
/// "field set to null" (`Some(None)`). Use with `#[serde(default, deserialize_with = "double_option")]`.
pub fn double_option<'de, D, T>(d: D) -> Result<Option<Option<T>>, D::Error>
where
    D: Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(d).map(Some)
}

/// Trims a required text field and rejects it if empty.
pub fn required(value: &str, field: &str) -> AppResult<String> {
    let v = value.trim();
    if v.is_empty() {
        return Err(AppError::bad(format!("{field} is required")));
    }
    Ok(v.to_string())
}

/// Trims an optional text field; empty becomes `None`.
pub fn optional(value: Option<String>) -> Option<String> {
    value
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

/// Removes spaces, dots and dashes from a phone number.
pub fn normalize_phone(value: Option<String>) -> Option<String> {
    optional(value).map(|p| {
        p.chars()
            .filter(|c| !matches!(c, ' ' | '.' | '-'))
            .collect()
    })
}

/// Escapes `%`, `_` and `\` so user text is matched literally in LIKE.
pub fn escape_like(q: &str) -> String {
    let mut out = String::with_capacity(q.len());
    for c in q.chars() {
        if matches!(c, '%' | '_' | '\\') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

#[derive(Debug, Deserialize)]
pub struct Page {
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

impl Page {
    pub fn limit(&self) -> i64 {
        self.limit.unwrap_or(50).clamp(1, 200)
    }
    pub fn offset(&self) -> i64 {
        self.offset.unwrap_or(0).max(0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escape_like_escapes_wildcards() {
        assert_eq!(escape_like(r"50%_a\b"), r"50\%\_a\\b");
    }

    #[test]
    fn phone_is_normalized() {
        assert_eq!(
            normalize_phone(Some(" 090 123-45.67 ".into())),
            Some("0901234567".into())
        );
        assert_eq!(normalize_phone(Some("  ".into())), None);
    }

    #[test]
    fn page_is_clamped() {
        let p = Page {
            limit: Some(10_000),
            offset: Some(-5),
        };
        assert_eq!((p.limit(), p.offset()), (200, 0));
    }
}
