use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use uuid::Uuid;

use crate::util::double_option;

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Product {
    pub id: Uuid,
    pub category_id: Option<Uuid>,
    pub sku: String,
    pub name: String,
    pub unit: Option<String>,
    pub cost_price: i64,
    pub sale_price: i64,
    /// false = supplies used only inside services, not sold.
    pub is_retail: bool,
    pub sell_comm_type: String,
    pub sell_comm_value: i64,
    pub is_active: bool,
}

#[derive(Debug, Deserialize)]
pub struct CreateProduct {
    pub category_id: Option<Uuid>,
    /// Generated as `SP-XXXXXX` when absent.
    pub sku: Option<String>,
    pub name: String,
    pub unit: Option<String>,
    #[serde(default)]
    pub cost_price: i64,
    #[serde(default)]
    pub sale_price: i64,
    #[serde(default = "yes")]
    pub is_retail: bool,
    pub sell_comm_type: Option<String>,
    #[serde(default)]
    pub sell_comm_value: i64,
}

fn yes() -> bool {
    true
}

#[derive(Debug, Deserialize)]
pub struct UpdateProduct {
    #[serde(default, deserialize_with = "double_option")]
    pub category_id: Option<Option<Uuid>>,
    pub sku: Option<String>,
    pub name: Option<String>,
    #[serde(default, deserialize_with = "double_option")]
    pub unit: Option<Option<String>>,
    pub cost_price: Option<i64>,
    pub sale_price: Option<i64>,
    pub is_retail: Option<bool>,
    pub sell_comm_type: Option<String>,
    pub sell_comm_value: Option<i64>,
    pub is_active: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct ProductQuery {
    /// Matches name (contains) or SKU (prefix).
    pub q: Option<String>,
    #[serde(default)]
    pub include_inactive: bool,
    /// Only products that can be sold at the POS.
    #[serde(default)]
    pub retail_only: bool,
    /// With a branch, each product carries its stock there.
    pub branch_id: Option<Uuid>,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct ProductWithStock {
    #[sqlx(flatten)]
    #[serde(flatten)]
    pub product: Product,
    /// Stock at the requested branch (0 without one).
    pub stock: f64,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Material {
    pub product_id: Uuid,
    pub product_name: String,
    pub unit: Option<String>,
    /// Per session of the service.
    pub quantity: f64,
}

#[derive(Debug, Deserialize)]
pub struct MaterialIn {
    pub product_id: Uuid,
    pub quantity: f64,
}

#[derive(Debug, Deserialize)]
pub struct BranchQuery {
    pub branch_id: Uuid,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct StockLevel {
    pub product_id: Uuid,
    pub sku: String,
    pub name: String,
    pub unit: Option<String>,
    pub cost_price: i64,
    pub sale_price: i64,
    pub is_retail: bool,
    pub qty: f64,
    /// qty × cost price, VND.
    pub value: i64,
}

#[derive(Debug, Deserialize)]
pub struct ReceiptLine {
    pub product_id: Uuid,
    pub qty: f64,
    /// Purchase price per unit, VND. Also becomes the product's cost price.
    #[serde(default)]
    pub unit_cost: i64,
}

/// Goods receipt (phiếu nhập kho).
#[derive(Debug, Deserialize)]
pub struct ReceiptIn {
    pub branch_id: Uuid,
    pub note: Option<String>,
    /// Pay the supplier from the till: writes a cash book `out` entry.
    #[serde(default)]
    pub pay_cash: bool,
    pub items: Vec<ReceiptLine>,
}

#[derive(Debug, Deserialize)]
pub struct AdjustLine {
    pub product_id: Uuid,
    /// Counted quantity; the difference to the system stock is booked.
    pub actual_qty: f64,
}

/// Stocktake (kiểm kho).
#[derive(Debug, Deserialize)]
pub struct AdjustIn {
    pub branch_id: Uuid,
    pub note: Option<String>,
    pub items: Vec<AdjustLine>,
}

#[derive(Debug, Serialize)]
pub struct DocResult {
    /// Groups the movements this document wrote (`ref_id`).
    pub id: Uuid,
    pub movements: usize,
}

#[derive(Debug, Deserialize)]
pub struct MovementQuery {
    pub branch_id: Uuid,
    pub product_id: Option<Uuid>,
    #[serde(with = "time::serde::rfc3339")]
    pub from: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub to: OffsetDateTime,
}

#[derive(Debug, Serialize, sqlx::FromRow)]
pub struct Movement {
    pub id: Uuid,
    pub product_id: Uuid,
    pub product_name: String,
    pub unit: Option<String>,
    pub qty: f64,
    /// purchase | sale | service_use | adjust | transfer
    pub reason: String,
    /// invoice | invoice_void | receipt | stocktake
    pub ref_type: Option<String>,
    pub ref_id: Option<Uuid>,
    /// Invoice code when the movement came from an invoice.
    pub ref_code: Option<String>,
    pub unit_cost: Option<i64>,
    pub created_by_name: Option<String>,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
}
