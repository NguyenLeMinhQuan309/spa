use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::util::double_option;

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Staff {
    pub id: Uuid,
    pub branch_id: Uuid,
    pub user_id: Option<Uuid>,
    pub full_name: String,
    pub phone: Option<String>,
    pub position: Option<String>,
    /// VND. Returned only to callers with `staff.manage`; `null` otherwise.
    pub base_salary: Option<i64>,
    pub is_active: bool,
    /// Customers can be booked with them online.
    pub online_booking: bool,
}

#[derive(Debug, Deserialize)]
pub struct CreateStaff {
    pub branch_id: Uuid,
    /// Login account, if this staff member signs in.
    pub user_id: Option<Uuid>,
    pub full_name: String,
    pub phone: Option<String>,
    pub position: Option<String>,
    #[serde(default)]
    pub base_salary: i64,
}

#[derive(Debug, Deserialize)]
pub struct UpdateStaff {
    pub branch_id: Option<Uuid>,
    #[serde(default, deserialize_with = "double_option")]
    pub user_id: Option<Option<Uuid>>,
    pub full_name: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    pub phone: Option<Option<String>>,
    #[serde(default, deserialize_with = "double_option")]
    pub position: Option<Option<String>>,
    pub base_salary: Option<i64>,
    pub is_active: Option<bool>,
    pub online_booking: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct StaffQuery {
    pub branch_id: Option<Uuid>,
    #[serde(default)]
    pub include_inactive: bool,
}
