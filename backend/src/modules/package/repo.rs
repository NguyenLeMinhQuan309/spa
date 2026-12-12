use sqlx::{PgConnection, PgPool};
use uuid::Uuid;

use super::dto::{Balance, CustomerPackage, ItemIn, Package, PackageItem, WalletTx};
use crate::error::AppResult;

pub async fn list(pool: &PgPool, tenant_id: Uuid, include_inactive: bool, id: Option<Uuid>) -> AppResult<Vec<Package>> {
    let mut pkgs = sqlx::query_as::<_, Package>(
        "SELECT id, name, price, validity_days, sell_comm_type, sell_comm_value, is_active FROM packages \
         WHERE tenant_id = $1 AND ($2 OR is_active) AND ($3::uuid IS NULL OR id = $3) ORDER BY name",
    )
    .bind(tenant_id)
    .bind(include_inactive)
    .bind(id)
    .fetch_all(pool)
    .await?;
    let ids: Vec<Uuid> = pkgs.iter().map(|p| p.id).collect();
    let items = sqlx::query_as::<_, PackageItem>(
        "SELECT pi.package_id, pi.service_id, s.name AS service_name, pi.sessions \
         FROM package_items pi JOIN services s ON s.id = pi.service_id \
         WHERE pi.package_id = ANY($1) ORDER BY s.name",
    )
    .bind(&ids)
    .fetch_all(pool)
    .await?;
    for it in items {
        if let Some(p) = pkgs.iter_mut().find(|p| p.id == it.package_id) {
            p.items.push(it);
        }
    }
    Ok(pkgs)
}

pub async fn replace_items(conn: &mut PgConnection, package_id: Uuid, items: &[ItemIn]) -> AppResult<()> {
    sqlx::query("DELETE FROM package_items WHERE package_id = $1")
        .bind(package_id)
        .execute(&mut *conn)
        .await?;
    for it in items {
        sqlx::query("INSERT INTO package_items (package_id, service_id, sessions) VALUES ($1, $2, $3)")
            .bind(package_id)
            .bind(it.service_id)
            .bind(it.sessions)
            .execute(&mut *conn)
            .await?;
    }
    Ok(())
}

pub async fn services_owned(conn: &mut PgConnection, tenant_id: Uuid, ids: &[Uuid]) -> AppResult<i64> {
    Ok(sqlx::query_scalar("SELECT COUNT(*) FROM services WHERE tenant_id = $1 AND id = ANY($2)")
        .bind(tenant_id)
        .bind(ids)
        .fetch_one(conn)
        .await?)
}

pub async fn customer_exists(pool: &PgPool, tenant_id: Uuid, id: Uuid) -> AppResult<bool> {
    Ok(sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM customers WHERE id = $1 AND tenant_id = $2)")
        .bind(id)
        .bind(tenant_id)
        .fetch_one(pool)
        .await?)
}

pub async fn customer_packages(pool: &PgPool, customer_id: Uuid, active_only: bool) -> AppResult<Vec<CustomerPackage>> {
    let mut cps = sqlx::query_as::<_, CustomerPackage>(
        "SELECT * FROM ( \
           SELECT cp.id, cp.package_id, p.name AS package_name, cp.invoice_id, i.code AS invoice_code, \
                  cp.purchased_at, cp.expires_at, cp.voided_at, \
                  CASE WHEN cp.voided_at IS NOT NULL THEN 'void' \
                       WHEN cp.expires_at IS NOT NULL AND cp.expires_at <= now() THEN 'expired' \
                       WHEN NOT EXISTS (SELECT 1 FROM customer_package_balances b \
                                        WHERE b.customer_package_id = cp.id AND b.remaining > 0) THEN 'used_up' \
                       ELSE 'active' END AS status \
           FROM customer_packages cp \
           JOIN packages p ON p.id = cp.package_id \
           LEFT JOIN invoices i ON i.id = cp.invoice_id \
           WHERE cp.customer_id = $1 \
         ) x WHERE NOT $2 OR status = 'active' \
         ORDER BY (status = 'active') DESC, purchased_at DESC",
    )
    .bind(customer_id)
    .bind(active_only)
    .fetch_all(pool)
    .await?;
    let ids: Vec<Uuid> = cps.iter().map(|c| c.id).collect();
    let bals = sqlx::query_as::<_, Balance>(
        "SELECT b.customer_package_id, b.service_id, s.name AS service_name, b.remaining, b.total \
         FROM customer_package_balances b JOIN services s ON s.id = b.service_id \
         WHERE b.customer_package_id = ANY($1) ORDER BY s.name",
    )
    .bind(&ids)
    .fetch_all(pool)
    .await?;
    for b in bals {
        if let Some(c) = cps.iter_mut().find(|c| c.id == b.customer_package_id) {
            c.balances.push(b);
        }
    }
    Ok(cps)
}

pub async fn wallet_balance(pool: &PgPool, customer_id: Uuid) -> AppResult<i64> {
    Ok(sqlx::query_scalar("SELECT wallet_balance FROM customers WHERE id = $1")
        .bind(customer_id)
        .fetch_one(pool)
        .await?)
}

pub async fn wallet_txs(pool: &PgPool, customer_id: Uuid) -> AppResult<Vec<WalletTx>> {
    Ok(sqlx::query_as::<_, WalletTx>(
        "SELECT w.id, w.amount, w.reason, w.invoice_id, i.code AS invoice_code, w.created_at \
         FROM wallet_transactions w LEFT JOIN invoices i ON i.id = w.invoice_id \
         WHERE w.customer_id = $1 ORDER BY w.created_at DESC, w.id DESC LIMIT 200",
    )
    .bind(customer_id)
    .fetch_all(pool)
    .await?)
}
