use serde::{Deserialize, Deserializer, Serialize};
use time::{Date, OffsetDateTime};
use uuid::Uuid;

use crate::util::{double_option, iso_date};

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Customer {
    pub id: Uuid,
    pub code: String,
    pub full_name: String,
    pub phone: Option<String>,
    #[serde(with = "iso_date::option")]
    pub birthday: Option<Date>,
    pub gender: Option<String>,
    pub skin_note: Option<String>,
    pub source: Option<String>,
    pub points: i32,
    pub wallet_balance: i64,
    #[serde(with = "time::serde::rfc3339::option")]
    pub photo_consent_at: Option<OffsetDateTime>,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
}

/// Points and wallet balance are not accepted here: only POS/top-up flows change them.
#[derive(Debug, Deserialize)]
pub struct CreateCustomer {
    /// Optional; generated as `KH-XXXXXX` when absent.
    pub code: Option<String>,
    pub full_name: String,
    pub phone: Option<String>,
    #[serde(default, with = "iso_date::option")]
    pub birthday: Option<Date>,
    pub gender: Option<String>,
    pub skin_note: Option<String>,
    pub source: Option<String>,
    #[serde(default)]
    pub photo_consent: bool,
}

/// PATCH body. Absent field = unchanged; `null` = clear.
#[derive(Debug, Deserialize)]
pub struct UpdateCustomer {
    pub full_name: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    pub phone: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option_date")]
    pub birthday: Option<Option<Date>>,
    #[serde(default, deserialize_with = "double_option")]
    pub gender: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    pub skin_note: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    pub source: Option<Option<String>>,
    /// `true` records consent now, `false` withdraws it.
    pub photo_consent: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct CustomerQuery {
    /// Matches name (contains), phone (prefix) or exact code.
    pub q: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

fn double_option_date<'de, D: Deserializer<'de>>(d: D) -> Result<Option<Option<Date>>, D::Error> {
    iso_date::option::deserialize(d).map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn patch_distinguishes_absent_and_null() {
        let u: UpdateCustomer =
            serde_json::from_str(r#"{"phone": null, "birthday": "1990-05-02"}"#).unwrap();
        assert_eq!(u.phone, Some(None));
        assert_eq!(u.gender, None);
        assert_eq!(
            u.birthday.flatten().map(|d| d.to_string()),
            Some("1990-05-02".into())
        );
    }
}
