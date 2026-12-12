use std::collections::HashMap;

use sqlx::PgConnection;
use uuid::Uuid;

use super::dto::{Invoice, InvoiceItem, InvoiceQuery, Payment};
use crate::error::AppResult;

const SELECT: &str = "SELECT i.id, i.branch_id, i.code, i.customer_id, c.full_name AS customer_name, \
       c.phone AS customer_phone, i.appointment_id, i.subtotal, i.discount, i.total, i.paid, i.status, \
       i.created_by, u.username AS created_by_name, i.created_at \
     FROM invoices i \
     LEFT JOIN customers c ON c.id = i.customer_id \
     LEFT JOIN users u ON u.id = i.created_by";

pub async fn list(
    conn: &mut PgConnection,
    tenant_id: Uuid,
    q: &InvoiceQuery,
) -> AppResult<Vec<Invoice>> {
    Ok(sqlx::query_as::<_, Invoice>(sqlf!(
        "{SELECT} \
         WHERE i.tenant_id = $1 AND i.created_at >= $2 AND i.created_at < $3 \
           AND ($4::uuid IS NULL OR i.branch_id = $4) \
           AND ($5::uuid IS NULL OR i.customer_id = $5) \
           AND ($6::text IS NULL OR i.status = $6) \
         ORDER BY i.created_at DESC LIMIT 500"
    ))
    .bind(tenant_id)
    .bind(q.from)
    .bind(q.to)
    .bind(q.branch_id)
    .bind(q.customer_id)
    .bind(&q.status)
    .fetch_all(conn)
    .await?)
}

/// Full invoice with items and payments.
pub async fn get(conn: &mut PgConnection, tenant_id: Uuid, id: Uuid) -> AppResult<Option<Invoice>> {
    let inv = sqlx::query_as::<_, Invoice>(sqlf!("{SELECT} WHERE i.tenant_id = $1 AND i.id = $2"))
        .bind(tenant_id)
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?;
    let Some(mut inv) = inv else { return Ok(None) };
    inv.items = sqlx::query_as::<_, InvoiceItem>(
        "SELECT it.id, it.item_type, it.ref_id, it.name, it.qty::float8 AS qty, it.unit_price, \
                it.discount, it.order_discount, it.line_total, it.staff_id, s.full_name AS staff_name, \
                it.seller_staff_id, se.full_name AS seller_name, it.appointment_item_id, it.paid_by_package_id \
         FROM invoice_items it LEFT JOIN staff s ON s.id = it.staff_id LEFT JOIN staff se ON se.id = it.seller_staff_id \
         WHERE it.invoice_id = $1 ORDER BY it.id",
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    inv.payments = sqlx::query_as::<_, Payment>(
        "SELECT id, method, amount, created_at FROM payments WHERE invoice_id = $1 ORDER BY created_at, id",
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    Ok(Some(inv))
}

#[derive(sqlx::FromRow)]
pub struct ServiceForSale {
    pub id: Uuid,
    pub name: String,
    pub price: i64,
    pub perform_comm_type: String,
    pub perform_comm_value: i64,
    pub sell_comm_type: String,
    pub sell_comm_value: i64,
}

pub async fn services(
    conn: &mut PgConnection,
    tenant_id: Uuid,
    ids: &[Uuid],
) -> AppResult<HashMap<Uuid, ServiceForSale>> {
    let rows = sqlx::query_as::<_, ServiceForSale>(
        "SELECT id, name, price, perform_comm_type, perform_comm_value, sell_comm_type, sell_comm_value FROM services \
         WHERE tenant_id = $1 AND id = ANY($2) AND is_active",
    )
    .bind(tenant_id)
    .bind(ids)
    .fetch_all(conn)
    .await?;
    Ok(rows.into_iter().map(|s| (s.id, s)).collect())
}

#[derive(sqlx::FromRow)]
pub struct ProductForSale {
    pub id: Uuid,
    pub name: String,
    pub sale_price: i64,
    pub cost_price: i64,
    pub sell_comm_type: String,
    pub sell_comm_value: i64,
}

/// Active retail products (internal-use supplies cannot be sold).
pub async fn products(
    conn: &mut PgConnection,
    tenant_id: Uuid,
    ids: &[Uuid],
) -> AppResult<HashMap<Uuid, ProductForSale>> {
    let rows = sqlx::query_as::<_, ProductForSale>(
        "SELECT id, name, sale_price, cost_price, sell_comm_type, sell_comm_value FROM products \
         WHERE tenant_id = $1 AND id = ANY($2) AND is_active AND is_retail",
    )
    .bind(tenant_id)
    .bind(ids)
    .fetch_all(conn)
    .await?;
    Ok(rows.into_iter().map(|p| (p.id, p)).collect())
}

#[derive(sqlx::FromRow)]
pub struct PackageForSale {
    pub id: Uuid,
    pub name: String,
    pub price: i64,
    pub validity_days: Option<i32>,
    pub sell_comm_type: String,
    pub sell_comm_value: i64,
}

pub async fn packages(
    conn: &mut PgConnection,
    tenant_id: Uuid,
    ids: &[Uuid],
) -> AppResult<HashMap<Uuid, PackageForSale>> {
    let rows = sqlx::query_as::<_, PackageForSale>(
        "SELECT id, name, price, validity_days, sell_comm_type, sell_comm_value FROM packages \
         WHERE tenant_id = $1 AND id = ANY($2) AND is_active",
    )
    .bind(tenant_id)
    .bind(ids)
    .fetch_all(conn)
    .await?;
    Ok(rows.into_iter().map(|p| (p.id, p)).collect())
}

/// Moves stock and keeps the `stock_levels` cache in step. `qty_milli` is in
/// thousandths of a unit (positive = in, negative = out), so fractional
/// material quantities stay exact.
#[allow(clippy::too_many_arguments)]
pub async fn move_stock(
    conn: &mut PgConnection,
    branch_id: Uuid,
    product_id: Uuid,
    qty_milli: i64,
    reason: &str,
    ref_type: Option<&str>,
    ref_id: Option<Uuid>,
    unit_cost: Option<i64>,
    user_id: Uuid,
) -> AppResult<()> {
    if qty_milli == 0 {
        return Ok(());
    }
    sqlx::query(
        "INSERT INTO stock_movements (id, branch_id, product_id, qty, reason, ref_type, ref_id, unit_cost, created_by) \
         VALUES ($1, $2, $3, $4::numeric / 1000, $5, $6, $7, $8, $9)",
    )
    .bind(Uuid::now_v7())
    .bind(branch_id)
    .bind(product_id)
    .bind(qty_milli)
    .bind(reason)
    .bind(ref_type)
    .bind(ref_id)
    .bind(unit_cost)
    .bind(user_id)
    .execute(&mut *conn)
    .await?;
    sqlx::query(
        "INSERT INTO stock_levels (branch_id, product_id, qty) VALUES ($1, $2, $3::numeric / 1000) \
         ON CONFLICT (branch_id, product_id) DO UPDATE SET qty = stock_levels.qty + EXCLUDED.qty",
    )
    .bind(branch_id)
    .bind(product_id)
    .bind(qty_milli)
    .execute(conn)
    .await?;
    Ok(())
}

#[derive(sqlx::FromRow)]
pub struct Material {
    pub product_id: Uuid,
    pub qty_milli: i64,
    pub cost_price: i64,
}

/// What one session of `service_id` consumes.
pub async fn materials(conn: &mut PgConnection, service_id: Uuid) -> AppResult<Vec<Material>> {
    Ok(sqlx::query_as::<_, Material>(
        "SELECT m.product_id, round(m.quantity * 1000)::int8 AS qty_milli, p.cost_price \
         FROM service_materials m JOIN products p ON p.id = m.product_id WHERE m.service_id = $1",
    )
    .bind(service_id)
    .fetch_all(conn)
    .await?)
}

/// A per-staff override of a service's commission rates.
#[derive(sqlx::FromRow)]
pub struct Override {
    pub staff_id: Uuid,
    pub service_id: Uuid,
    pub perform_comm_type: Option<String>,
    pub perform_comm_value: Option<i64>,
    pub sell_comm_type: Option<String>,
    pub sell_comm_value: Option<i64>,
}

/// Overrides for these (staff, service) pairs.
pub async fn overrides(
    conn: &mut PgConnection,
    pairs: &[(Uuid, Uuid)],
) -> AppResult<HashMap<(Uuid, Uuid), Override>> {
    if pairs.is_empty() {
        return Ok(HashMap::new());
    }
    let (staff, services): (Vec<Uuid>, Vec<Uuid>) = pairs.iter().copied().unzip();
    let rows = sqlx::query_as::<_, Override>(
        "SELECT o.staff_id, o.service_id, o.perform_comm_type, o.perform_comm_value, o.sell_comm_type, o.sell_comm_value \
         FROM staff_service_commissions o \
         JOIN (SELECT unnest($1::uuid[]) AS staff_id, unnest($2::uuid[]) AS service_id) p \
           ON p.staff_id = o.staff_id AND p.service_id = o.service_id",
    )
    .bind(&staff)
    .bind(&services)
    .fetch_all(conn)
    .await?;
    Ok(rows.into_iter().map(|o| ((o.staff_id, o.service_id), o)).collect())
}

/// Value of one session of a customer package: what was paid for it divided
/// by the sessions it held. `None` if the package does not exist.
pub async fn session_value(conn: &mut PgConnection, customer_package_id: Uuid) -> AppResult<Option<i64>> {
    Ok(sqlx::query_scalar(
        "SELECT (cp.price / GREATEST(SUM(b.total), 1))::int8 FROM customer_packages cp \
         JOIN customer_package_balances b ON b.customer_package_id = cp.id \
         WHERE cp.id = $1 GROUP BY cp.id, cp.price",
    )
    .bind(customer_package_id)
    .fetch_optional(conn)
    .await?)
}
