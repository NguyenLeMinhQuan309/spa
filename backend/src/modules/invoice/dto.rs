use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct Invoice {
    pub id: Uuid,
    pub branch_id: Uuid,
    pub code: String,
    pub customer_id: Option<Uuid>,
    pub customer_name: Option<String>,
    pub customer_phone: Option<String>,
    pub appointment_id: Option<Uuid>,
    /// All amounts are VND.
    pub subtotal: i64,
    pub discount: i64,
    pub total: i64,
    pub paid: i64,
    /// open | partial | paid | void
    pub status: String,
    pub created_by: Option<Uuid>,
    pub created_by_name: Option<String>,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
    #[sqlx(skip)]
    pub items: Vec<InvoiceItem>,
    #[sqlx(skip)]
    pub payments: Vec<Payment>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct InvoiceItem {
    pub id: Uuid,
    pub item_type: String,
    pub ref_id: Uuid,
    /// Name at the time of sale.
    pub name: String,
    pub qty: f64,
    pub unit_price: i64,
    /// Line discount (VND).
    pub discount: i64,
    /// This line's share of the invoice-level discount.
    pub order_discount: i64,
    /// qty × unit_price − discount − order_discount.
    pub line_total: i64,
    /// Who performed the service.
    pub staff_id: Option<Uuid>,
    pub staff_name: Option<String>,
    /// Who sold / recommended it.
    pub seller_staff_id: Option<Uuid>,
    pub seller_name: Option<String>,
    pub appointment_item_id: Option<Uuid>,
    /// Set when a package session paid for this service line.
    pub paid_by_package_id: Option<Uuid>,
}

#[derive(Debug, Clone, Serialize, sqlx::FromRow)]
pub struct Payment {
    pub id: Uuid,
    pub method: String,
    pub amount: i64,
    #[serde(with = "time::serde::rfc3339")]
    pub created_at: OffsetDateTime,
}

#[derive(Debug, Deserialize)]
pub struct InvoiceQuery {
    #[serde(with = "time::serde::rfc3339")]
    pub from: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    pub to: OffsetDateTime,
    pub branch_id: Option<Uuid>,
    pub customer_id: Option<Uuid>,
    pub status: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct ItemIn {
    /// service | product | package | topup (default service)
    #[serde(default = "service")]
    pub item_type: String,
    /// The service, product or package id. Ignored for `topup`, whose
    /// ref is the invoice's customer.
    #[serde(alias = "service_id")]
    pub ref_id: Option<Uuid>,
    /// Who performed the service (earns the "perform" commission). On a
    /// product or package line it stands in for the seller when
    /// `seller_staff_id` is absent.
    pub staff_id: Option<Uuid>,
    /// Who sold / recommended it (earns the "sell" commission).
    pub seller_staff_id: Option<Uuid>,
    /// The appointment item this line bills (checkout of `appointment_id`).
    pub appointment_item_id: Option<Uuid>,
    #[serde(default = "one")]
    pub qty: i32,
    /// Line discount in VND.
    #[serde(default)]
    pub discount: i64,
    /// `topup` only: the amount credited to the wallet.
    pub amount: Option<i64>,
    /// `service` only: use one session of this customer package instead of paying.
    pub customer_package_id: Option<Uuid>,
}

fn service() -> String {
    "service".into()
}

fn one() -> i32 {
    1
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct PayIn {
    /// cash | bank | card | momo | zalopay | wallet (the customer's prepaid balance)
    pub method: String,
    pub amount: i64,
}

#[derive(Debug, Deserialize)]
pub struct CreateInvoice {
    pub branch_id: Uuid,
    pub customer_id: Option<Uuid>,
    /// Checking out an appointment marks it `done`.
    pub appointment_id: Option<Uuid>,
    pub items: Vec<ItemIn>,
    /// Invoice-level discount in VND, allocated to the lines (top-ups excluded)
    /// in proportion to their totals.
    #[serde(default)]
    pub discount: i64,
    /// May be empty or cover only part of the total (customer owes the rest).
    #[serde(default)]
    pub payments: Vec<PayIn>,
}

#[derive(Debug, Deserialize)]
pub struct AddPayments {
    pub payments: Vec<PayIn>,
}

#[derive(Debug, Deserialize)]
pub struct VoidInvoice {
    pub reason: String,
}
