use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::util::double_option;

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Category {
    pub id: Uuid,
    pub kind: String,
    pub name: String,
}

#[derive(Debug, Deserialize)]
pub struct CreateCategory {
    /// `service` or `product`
    pub kind: String,
    pub name: String,
}

#[derive(Debug, Deserialize)]
pub struct CategoryQuery {
    pub kind: Option<String>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Service {
    pub id: Uuid,
    pub category_id: Option<Uuid>,
    pub name: String,
    /// VND
    pub price: i64,
    pub duration_min: i32,
    /// Commission of the performer: `percent` (value in 0.01 %, 1500 = 15 %,
    /// at most 10000) or `fixed` (VND per session).
    pub perform_comm_type: String,
    pub perform_comm_value: i64,
    /// Commission of the seller, same units.
    pub sell_comm_type: String,
    pub sell_comm_value: i64,
    pub is_active: bool,
    /// Customers may book it online.
    pub online_booking: bool,
}

#[derive(Debug, Deserialize)]
pub struct CreateService {
    pub category_id: Option<Uuid>,
    pub name: String,
    pub price: i64,
    pub duration_min: i32,
    pub perform_comm_type: Option<String>,
    #[serde(default)]
    pub perform_comm_value: i64,
    pub sell_comm_type: Option<String>,
    #[serde(default)]
    pub sell_comm_value: i64,
}

#[derive(Debug, Deserialize)]
pub struct UpdateService {
    #[serde(default, deserialize_with = "double_option")]
    pub category_id: Option<Option<Uuid>>,
    pub name: Option<String>,
    pub price: Option<i64>,
    pub duration_min: Option<i32>,
    pub perform_comm_type: Option<String>,
    pub perform_comm_value: Option<i64>,
    pub sell_comm_type: Option<String>,
    pub sell_comm_value: Option<i64>,
    pub is_active: Option<bool>,
    pub online_booking: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct ServiceQuery {
    pub category_id: Option<Uuid>,
    /// Include deactivated services (default false).
    #[serde(default)]
    pub include_inactive: bool,
}
