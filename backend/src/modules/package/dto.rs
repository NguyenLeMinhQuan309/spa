use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::util::double_option;

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Package {
    pub id: Uuid,
    pub name: String,
    /// VND
    pub price: i64,
    /// None = never expires.
    pub validity_days: Option<i32>,
    /// Commission of the seller when the package is sold: `percent`
    /// (0.01 % units) or `fixed` (VND).
    pub sell_comm_type: String,
    pub sell_comm_value: i64,
    pub is_active: bool,
    #[sqlx(skip)]
    pub items: Vec<PackageItem>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct PackageItem {
    #[serde(skip)]
    pub package_id: Uuid,
    pub service_id: Uuid,
    pub service_name: String,
    pub sessions: i32,
}

#[derive(Debug, Deserialize)]
pub struct ItemIn {
    pub service_id: Uuid,
    pub sessions: i32,
}

#[derive(Debug, Deserialize)]
pub struct CreatePackage {
    pub name: String,
    pub price: i64,
    pub validity_days: Option<i32>,
    pub sell_comm_type: Option<String>,
    #[serde(default)]
    pub sell_comm_value: i64,
    pub items: Vec<ItemIn>,
}

/// Changing a template affects only future sales: customers keep what they bought.
#[derive(Debug, Deserialize)]
pub struct UpdatePackage {
    pub name: Option<String>,
    pub price: Option<i64>,
    #[serde(default, deserialize_with = "double_option")]
    pub validity_days: Option<Option<i32>>,
    pub sell_comm_type: Option<String>,
    pub sell_comm_value: Option<i64>,
    pub is_active: Option<bool>,
    pub items: Option<Vec<ItemIn>>,
}

#[derive(Debug, Deserialize)]
pub struct PackageQuery {
    #[serde(default)]
    pub include_inactive: bool,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct CustomerPackage {
    pub id: Uuid,
    pub package_id: Uuid,
    pub package_name: String,
    pub invoice_id: Option<Uuid>,
    pub invoice_code: Option<String>,
    #[serde(with = "time::serde::rfc3339")]
    pub purchased_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339::option")]
    pub expires_at: Option<OffsetDateTime>,
    #[serde(with = "time::serde::rfc3339::option")]
    pub voided_at: Option<OffsetDateTime>,
    /// active | expired | used_up | void
    pub status: String,
    #[sqlx(skip)]
    pub balances: Vec<Balance>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Balance {
    #[serde(skip)]
    pub customer_package_id: Uuid,
    pub service_id: Uuid,
    pub service_name: String,
    pub remaining: i32,
    pub total: i32,
}

#[derive(Debug, Deserialize)]
pub struct CustomerPackageQuery {
    /// Only packages with sessions left that can still be used.
    #[serde(default)]
    pub active_only: bool,
}

#[derive(Debug, Serialize)]
pub struct Wallet {
    pub balance: i64,
    pub transactions: Vec<WalletTx>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct WalletTx {
    pub id: Uuid,
    /// + credit, − spend
    pub amount: i64,
    /// topup | payment | refund | void
    pub reason: String,
    pub invoice_id: Option<Uuid>,
    pub invoice_code: Option<String>,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
}
