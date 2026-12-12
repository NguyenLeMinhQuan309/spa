//! POS checkout. Everything a sale touches happens in ONE transaction (§4):
//! invoice + items (name/price snapshot), package sessions, stock, payments,
//! wallet, commissions, cash book, appointment → done + payment status,
//! loyalty points and the customer's first visit. Paid invoices are never
//! edited: they are voided, and the void writes reversing entries.
//!
//! Lines may be services (optionally paid by a package session), products,
//! packages sold, or prepaid wallet top-ups. The invoice-level discount is
//! allocated to the lines (top-ups excluded) so that every line total, and
//! every commission based on it, is what was really charged (§11).
//!
//! Commissions (§11): a service line pays its performer (`staff_id`, role
//! `perform`) and its seller (`seller_staff_id`, role `sell`), at the
//! staff member's override for that service if there is one, else the
//! service's rate. A product or package line pays its seller only. A
//! service paid by a package session pays its performer on the session's
//! value (package price / sessions); the sell commission was paid when the
//! package was sold. Percent rates are in 0.01 % units.

use std::collections::{HashMap, HashSet};

use sqlx::{PgConnection, PgPool};
use time::OffsetDateTime;
use uuid::Uuid;

use super::{
    dto::{AddPayments, CreateInvoice, Invoice, InvoiceQuery, ItemIn, PayIn, VoidInvoice},
    repo,
};
use crate::{
    auth::CurrentUser,
    error::{AppError, AppResult},
    idem::{self, Outcome},
    modules::appointment::repo as appt_repo,
    util::required,
};

/// Customers earn 1 loyalty point per this many VND of a fully paid invoice.
pub const VND_PER_POINT: i64 = 10_000;
pub const METHODS: [&str; 6] = ["cash", "bank", "card", "momo", "zalopay", "wallet"];
/// Percent commission rates are in 0.01 % units: 1500 = 15 %.
pub const PERCENT_SCALE: i64 = 10_000;

pub async fn list(pool: &PgPool, tenant_id: Uuid, q: InvoiceQuery) -> AppResult<Vec<Invoice>> {
    if q.to <= q.from {
        return Err(AppError::bad("`to` must be after `from`"));
    }
    let mut conn = pool.acquire().await?;
    repo::list(&mut conn, tenant_id, &q).await
}

pub async fn get(pool: &PgPool, tenant_id: Uuid, id: Uuid) -> AppResult<Invoice> {
    let mut conn = pool.acquire().await?;
    repo::get(&mut conn, tenant_id, id)
        .await?
        .ok_or(AppError::NotFound)
}

#[derive(sqlx::FromRow)]
struct ApptForSale {
    branch_id: Uuid,
    customer_id: Option<Uuid>,
    status: String,
    invoice_id: Option<Uuid>,
}

/// A commission rate: `percent` (0.01 % units) or `fixed` (VND per unit).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Rate {
    pub kind: String,
    pub value: i64,
}

impl Rate {
    fn of(kind: &str, value: i64) -> Option<Self> {
        (value > 0).then(|| Self { kind: kind.to_string(), value })
    }

    /// Commission on `base` VND for `qty` units.
    pub fn amount(&self, base: i64, qty: i32) -> i64 {
        match self.kind.as_str() {
            "percent" => i64::try_from(i128::from(base) * i128::from(self.value) / i128::from(PERCENT_SCALE)).unwrap_or(0),
            "fixed" => self.value * i64::from(qty),
            _ => 0,
        }
    }
}

/// One priced invoice line, ready to insert.
struct Line {
    item_type: &'static str,
    ref_id: Uuid,
    name: String,
    qty: i32,
    unit_price: i64,
    discount: i64,
    /// Share of the invoice-level discount (set by `allocate`).
    order_discount: i64,
    /// After the line discount; after the order discount once allocated.
    line_total: i64,
    staff_id: Option<Uuid>,
    seller_staff_id: Option<Uuid>,
    appointment_item_id: Option<Uuid>,
    /// (recipient, rate) for the performer.
    perform: Option<(Uuid, Rate)>,
    /// (recipient, rate) for the seller.
    sell: Option<(Uuid, Rate)>,
    /// Service line paid by a session of this customer package, and the
    /// value of one session.
    package_use: Option<(Uuid, i64)>,
    /// Product sold: cost price for the stock movement.
    product_cost: Option<i64>,
    /// Package sold: validity in days.
    package_validity: Option<Option<i32>>,
}

impl Line {
    /// What the performer's commission is computed on.
    fn perform_base(&self) -> i64 {
        match self.package_use {
            Some((_, value)) => value * i64::from(self.qty),
            None => self.line_total,
        }
    }
}

pub async fn create(
    pool: &PgPool,
    user: &CurrentUser,
    idem_key: Option<String>,
    input: CreateInvoice,
) -> AppResult<Outcome<Invoice>> {
    let tenant_id = user.tenant_id;
    if input.items.is_empty() || input.items.len() > 50 {
        return Err(AppError::bad("an invoice needs between 1 and 50 items"));
    }
    check_payments(&input.payments)?;

    let mut tx = pool.begin().await?;
    if let Some(prev) = idem::claim(&mut tx, user.user_id, idem_key.as_deref()).await? {
        return Ok(prev);
    }

    let branch_id = input.branch_id;
    if !appt_repo::branch_ok(&mut tx, tenant_id, branch_id).await? {
        return Err(AppError::bad("branch_id not found"));
    }

    // Appointment being checked out: lock it so it cannot be billed twice.
    let mut customer_id = input.customer_id;
    // Booked items of the appointment: id → (service_id, booked price).
    let mut appt_items: HashMap<Uuid, (Uuid, i64)> = HashMap::new();
    if let Some(aid) = input.appointment_id {
        let appt = sqlx::query_as::<_, ApptForSale>(
            "SELECT branch_id, customer_id, status, invoice_id FROM appointments \
             WHERE id = $1 AND tenant_id = $2 FOR UPDATE",
        )
        .bind(aid)
        .bind(tenant_id)
        .fetch_optional(&mut *tx)
        .await?
        .ok_or_else(|| AppError::bad("appointment_id not found"))?;
        if appt.branch_id != branch_id {
            return Err(AppError::bad("appointment belongs to another branch"));
        }
        if appt.invoice_id.is_some() {
            return Err(AppError::Conflict("appointment already has an invoice".into()));
        }
        if matches!(appt.status.as_str(), "done" | "cancelled" | "no_show") {
            return Err(AppError::Conflict(format!("appointment is '{}'", appt.status)));
        }
        customer_id = customer_id.or(appt.customer_id);
        appt_items = appt_repo::item_states(&mut tx, aid)
            .await?
            .into_iter()
            .map(|i| (i.id, (i.service_id, i.price)))
            .collect();
    }
    if input.items.iter().any(|i| i.appointment_item_id.is_some_and(|x| !appt_items.contains_key(&x))) {
        return Err(AppError::bad("appointment_item_id does not belong to this invoice's appointment"));
    }
    if let Some(c) = customer_id
        && !appt_repo::customer_ok(&mut tx, tenant_id, c).await?
    {
        return Err(AppError::bad("customer_id not found"));
    }

    let mut lines = price_lines(&mut tx, tenant_id, branch_id, customer_id, &input.items, &appt_items).await?;
    let subtotal: i64 = lines.iter().map(|l| l.line_total).sum();
    allocate_discount(&mut lines, input.discount)?;
    let total = subtotal - input.discount;
    let paid: i64 = input.payments.iter().map(|p| p.amount).sum();
    if paid > total {
        return Err(AppError::bad("payments exceed the invoice total"));
    }
    let topup: i64 = lines.iter().filter(|l| l.item_type == "topup").map(|l| l.line_total).sum();
    if topup > 0 {
        // Credit is handed out only against money actually received.
        if paid < total {
            return Err(AppError::bad("an invoice with a wallet top-up must be paid in full"));
        }
        if input.payments.iter().any(|p| p.method == "wallet") {
            return Err(AppError::bad("a wallet top-up cannot be paid from the wallet"));
        }
    }
    let status = status_for(total, paid);

    let id = Uuid::now_v7();
    let code = next_code(&mut tx, tenant_id).await?;
    let created_at: OffsetDateTime = sqlx::query_scalar(
        "INSERT INTO invoices (id, tenant_id, branch_id, code, customer_id, appointment_id, subtotal, discount, total, paid, status, created_by) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING created_at",
    )
    .bind(id)
    .bind(tenant_id)
    .bind(branch_id)
    .bind(&code)
    .bind(customer_id)
    .bind(input.appointment_id)
    .bind(subtotal)
    .bind(input.discount)
    .bind(total)
    .bind(paid)
    .bind(status)
    .bind(user.user_id)
    .fetch_one(&mut *tx)
    .await?;

    for l in &lines {
        let item_id = Uuid::now_v7();
        sqlx::query(
            "INSERT INTO invoice_items (id, invoice_id, item_type, ref_id, name, qty, unit_price, discount, order_discount, \
                                        line_total, staff_id, seller_staff_id, appointment_item_id, paid_by_package_id) \
             VALUES ($1, $2, $3, $4, $5, $6::numeric, $7, $8, $9, $10, $11, $12, $13, $14)",
        )
        .bind(item_id)
        .bind(id)
        .bind(l.item_type)
        .bind(l.ref_id)
        .bind(&l.name)
        .bind(l.qty)
        .bind(l.unit_price)
        .bind(l.discount)
        .bind(l.order_discount)
        .bind(l.line_total)
        .bind(l.staff_id)
        .bind(l.seller_staff_id)
        .bind(l.appointment_item_id)
        .bind(l.package_use.map(|p| p.0))
        .execute(&mut *tx)
        .await?;

        if let Some((staff, rate)) = &l.perform {
            add_commission(&mut tx, *staff, item_id, "perform", l.perform_base(), rate, l.qty).await?;
        }
        if let Some((staff, rate)) = &l.sell {
            add_commission(&mut tx, *staff, item_id, "sell", l.line_total, rate, l.qty).await?;
        }

        match l.item_type {
            "service" => {
                if let Some((cp, _)) = l.package_use {
                    use_package_session(&mut tx, tenant_id, customer_id, cp, l, item_id).await?;
                }
                for m in repo::materials(&mut tx, l.ref_id).await? {
                    repo::move_stock(
                        &mut tx,
                        branch_id,
                        m.product_id,
                        -m.qty_milli * i64::from(l.qty),
                        "service_use",
                        Some("invoice"),
                        Some(id),
                        Some(m.cost_price),
                        user.user_id,
                    )
                    .await?;
                }
            }
            "product" => {
                repo::move_stock(
                    &mut tx,
                    branch_id,
                    l.ref_id,
                    -1000 * i64::from(l.qty),
                    "sale",
                    Some("invoice"),
                    Some(id),
                    l.product_cost,
                    user.user_id,
                )
                .await?;
            }
            "package" => {
                let customer = customer_id.ok_or_else(|| AppError::bad("selling a package needs a customer"))?;
                sell_package(&mut tx, customer, l, id).await?;
            }
            "topup" => {
                sqlx::query("UPDATE customers SET wallet_balance = wallet_balance + $2 WHERE id = $1")
                    .bind(l.ref_id)
                    .bind(l.line_total)
                    .execute(&mut *tx)
                    .await?;
                wallet_tx(&mut tx, l.ref_id, l.line_total, "topup", id, user.user_id).await?;
            }
            _ => unreachable!(),
        }
    }

    record_payments(&mut tx, user, branch_id, customer_id, id, &code, &input.payments).await?;

    if let Some(aid) = input.appointment_id {
        sqlx::query("UPDATE appointments SET status = 'done', invoice_id = $2, payment_status = $3 WHERE id = $1")
            .bind(aid)
            .bind(id)
            .bind(payment_status(status))
            .execute(&mut *tx)
            .await?;
    }
    if status == "paid" {
        on_fully_paid(&mut tx, customer_id, total - topup, created_at).await?;
    }
    audit(
        &mut tx,
        user,
        "invoice.create",
        id,
        serde_json::json!({ "code": code, "total": total, "paid": paid }),
    )
    .await?;

    let inv = repo::get(&mut tx, tenant_id, id)
        .await?
        .ok_or(AppError::NotFound)?;
    idem::store(&mut tx, user.user_id, idem_key.as_deref(), &inv).await?;
    tx.commit().await?;
    Ok(Outcome::Done(inv))
}

/// Prices every line from the catalog, checks it against the rules of its
/// type, and picks the commission rate of each recipient.
async fn price_lines(
    conn: &mut PgConnection,
    tenant_id: Uuid,
    branch_id: Uuid,
    customer_id: Option<Uuid>,
    items: &[ItemIn],
    booked: &HashMap<Uuid, (Uuid, i64)>,
) -> AppResult<Vec<Line>> {
    let ids_of = |t: &str| -> Vec<Uuid> {
        items
            .iter()
            .filter(|i| i.item_type == t)
            .filter_map(|i| i.ref_id)
            .collect()
    };
    let services = repo::services(conn, tenant_id, &ids_of("service")).await?;
    let products = repo::products(conn, tenant_id, &ids_of("product")).await?;
    let packages = repo::packages(conn, tenant_id, &ids_of("package")).await?;
    let pairs: Vec<(Uuid, Uuid)> = items
        .iter()
        .filter(|i| i.item_type == "service")
        .filter_map(|i| i.ref_id.map(|r| (i, r)))
        .flat_map(|(i, r)| [i.staff_id, i.seller_staff_id].into_iter().flatten().map(move |s| (s, r)))
        .collect();
    let overrides = repo::overrides(conn, &pairs).await?;

    let mut checked: HashSet<Uuid> = HashSet::new();
    let mut lines = Vec::with_capacity(items.len());
    for it in items {
        for s in [it.staff_id, it.seller_staff_id].into_iter().flatten() {
            if checked.insert(s) && !appt_repo::staff_ok(conn, tenant_id, branch_id, s).await? {
                return Err(AppError::bad("item staff_id not found in this branch or inactive"));
            }
        }
        let ref_id = || it.ref_id.ok_or_else(|| AppError::bad("item ref_id is required"));
        let base = |item_type, ref_id, name: String, unit_price, line_total| Line {
            item_type,
            ref_id,
            name,
            qty: it.qty,
            unit_price,
            discount: it.discount,
            order_discount: 0,
            line_total,
            staff_id: it.staff_id,
            seller_staff_id: it.seller_staff_id,
            appointment_item_id: it.appointment_item_id,
            perform: None,
            sell: None,
            package_use: None,
            product_cost: None,
            package_validity: None,
        };
        let line = match it.item_type.as_str() {
            "service" => {
                let svc = services.get(&ref_id()?).ok_or_else(|| {
                    AppError::bad(format!("service {} not found or inactive", ref_id().unwrap_or_default()))
                })?;
                let rate_for = |staff: Uuid, perform: bool| -> Option<Rate> {
                    let o = overrides.get(&(staff, svc.id));
                    let (ot, ov) = match o {
                        Some(o) if perform => (o.perform_comm_type.as_deref(), o.perform_comm_value),
                        Some(o) => (o.sell_comm_type.as_deref(), o.sell_comm_value),
                        None => (None, None),
                    };
                    match (ot, ov) {
                        (Some(t), Some(v)) => Rate::of(t, v),
                        _ if perform => Rate::of(&svc.perform_comm_type, svc.perform_comm_value),
                        _ => Rate::of(&svc.sell_comm_type, svc.sell_comm_value),
                    }
                };
                match it.customer_package_id {
                    // Prepaid: nothing to pay now; the performer earns on the session's value.
                    Some(cp) => {
                        if customer_id.is_none() {
                            return Err(AppError::bad("using a package needs a customer"));
                        }
                        check_qty(it.qty, 99)?;
                        let value = repo::session_value(conn, cp).await?.unwrap_or(0);
                        Line {
                            discount: 0,
                            perform: it.staff_id.and_then(|s| rate_for(s, true).map(|r| (s, r))),
                            package_use: Some((cp, value)),
                            ..base("service", svc.id, format!("{} (trừ liệu trình)", svc.name), 0, 0)
                        }
                    }
                    None => {
                        // Billing a booked service keeps the price agreed at booking.
                        let price = it
                            .appointment_item_id
                            .and_then(|a| booked.get(&a))
                            .filter(|(sid, _)| *sid == svc.id)
                            .map_or(svc.price, |(_, p)| *p);
                        Line {
                            perform: it.staff_id.and_then(|s| rate_for(s, true).map(|r| (s, r))),
                            sell: it.seller_staff_id.and_then(|s| rate_for(s, false).map(|r| (s, r))),
                            ..base("service", svc.id, svc.name.clone(), price, price_line(price, it.qty, it.discount, 99)?)
                        }
                    }
                }
            }
            "product" => {
                if it.customer_package_id.is_some() {
                    return Err(AppError::bad("only services can be paid by a package"));
                }
                let p = products.get(&ref_id()?).ok_or_else(|| {
                    AppError::bad(format!("product {} not found, inactive or not for sale", ref_id().unwrap_or_default()))
                })?;
                let seller = it.seller_staff_id.or(it.staff_id);
                Line {
                    seller_staff_id: seller,
                    sell: seller.and_then(|s| Rate::of(&p.sell_comm_type, p.sell_comm_value).map(|r| (s, r))),
                    product_cost: Some(p.cost_price),
                    ..base("product", p.id, p.name.clone(), p.sale_price, price_line(p.sale_price, it.qty, it.discount, 999)?)
                }
            }
            "package" => {
                if customer_id.is_none() {
                    return Err(AppError::bad("selling a package needs a customer"));
                }
                if it.qty != 1 || it.customer_package_id.is_some() {
                    return Err(AppError::bad("a package line must have qty 1"));
                }
                let p = packages.get(&ref_id()?).ok_or_else(|| {
                    AppError::bad(format!("package {} not found or inactive", ref_id().unwrap_or_default()))
                })?;
                let seller = it.seller_staff_id.or(it.staff_id);
                Line {
                    seller_staff_id: seller,
                    sell: seller.and_then(|s| Rate::of(&p.sell_comm_type, p.sell_comm_value).map(|r| (s, r))),
                    package_validity: Some(p.validity_days),
                    ..base("package", p.id, p.name.clone(), p.price, price_line(p.price, 1, it.discount, 1)?)
                }
            }
            "topup" => {
                let customer = customer_id.ok_or_else(|| AppError::bad("a wallet top-up needs a customer"))?;
                let amount = it.amount.unwrap_or(0);
                if !(1..=1_000_000_000).contains(&amount) {
                    return Err(AppError::bad("top-up amount must be between 1 and 1,000,000,000"));
                }
                if it.qty != 1 || it.discount != 0 || it.customer_package_id.is_some() {
                    return Err(AppError::bad("a top-up line takes only an amount"));
                }
                base("topup", customer, "Nạp thẻ trả trước".into(), amount, amount)
            }
            other => {
                return Err(AppError::bad(format!(
                    "item_type must be service, product, package or topup, not '{other}'"
                )));
            }
        };
        lines.push(line);
    }
    Ok(lines)
}

/// Spreads the invoice-level discount over the lines (top-ups excluded) in
/// proportion to their totals, and lowers each line total by its share.
fn allocate_discount(lines: &mut [Line], discount: i64) -> AppResult<()> {
    let idx: Vec<usize> = (0..lines.len())
        .filter(|&i| lines[i].item_type != "topup" && lines[i].line_total > 0)
        .collect();
    let totals: Vec<i64> = idx.iter().map(|&i| lines[i].line_total).collect();
    let shares = allocate(discount, &totals)
        .ok_or_else(|| AppError::bad("discount must be between 0 and the subtotal (top-ups excluded)"))?;
    for (k, &i) in idx.iter().enumerate() {
        lines[i].order_discount = shares[k];
        lines[i].line_total -= shares[k];
    }
    Ok(())
}

/// Largest-remainder split of `discount` over `totals`: shares sum to
/// `discount` exactly and none exceeds its total. `None` if the discount is
/// negative or larger than the sum.
fn allocate(discount: i64, totals: &[i64]) -> Option<Vec<i64>> {
    let sum: i64 = totals.iter().sum();
    if discount < 0 || discount > sum {
        return None;
    }
    if discount == 0 {
        return Some(vec![0; totals.len()]);
    }
    let (d, s) = (i128::from(discount), i128::from(sum));
    let mut shares: Vec<i64> = Vec::with_capacity(totals.len());
    let mut rema: Vec<(i128, usize)> = Vec::with_capacity(totals.len());
    for (i, &t) in totals.iter().enumerate() {
        let exact = i128::from(t) * d;
        shares.push(i64::try_from(exact / s).ok()?);
        rema.push((exact % s, i));
    }
    let mut left = discount - shares.iter().sum::<i64>();
    rema.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
    for (_, i) in rema {
        if left == 0 {
            break;
        }
        if shares[i] < totals[i] {
            shares[i] += 1;
            left -= 1;
        }
    }
    (left == 0).then_some(shares)
}

async fn add_commission(
    conn: &mut PgConnection,
    staff_id: Uuid,
    invoice_item_id: Uuid,
    role: &str,
    base: i64,
    rate: &Rate,
    qty: i32,
) -> AppResult<()> {
    let amount = rate.amount(base, qty);
    if amount == 0 {
        return Ok(());
    }
    sqlx::query(
        "INSERT INTO commissions (id, staff_id, invoice_item_id, role, base_amount, rate_type, rate_value, amount) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
    )
    .bind(Uuid::now_v7())
    .bind(staff_id)
    .bind(invoice_item_id)
    .bind(role)
    .bind(base)
    .bind(&rate.kind)
    .bind(rate.value)
    .bind(amount)
    .execute(conn)
    .await?;
    Ok(())
}

/// Deducts sessions with a conditional UPDATE: the row lock it takes stops
/// two cashiers from spending the same session.
async fn use_package_session(
    conn: &mut PgConnection,
    tenant_id: Uuid,
    customer_id: Option<Uuid>,
    customer_package_id: Uuid,
    l: &Line,
    invoice_item_id: Uuid,
) -> AppResult<()> {
    let n = sqlx::query(
        "UPDATE customer_package_balances b SET remaining = b.remaining - $3 \
         FROM customer_packages cp JOIN customers c ON c.id = cp.customer_id \
         WHERE b.customer_package_id = $1 AND b.service_id = $2 AND b.remaining >= $3 \
           AND cp.id = b.customer_package_id AND cp.customer_id = $4 AND c.tenant_id = $5 \
           AND cp.voided_at IS NULL AND (cp.expires_at IS NULL OR cp.expires_at > now())",
    )
    .bind(customer_package_id)
    .bind(l.ref_id)
    .bind(l.qty)
    .bind(customer_id)
    .bind(tenant_id)
    .execute(&mut *conn)
    .await?
    .rows_affected();
    if n != 1 {
        return Err(AppError::Conflict(
            "the package has no sessions left for this service, has expired, or is not this customer's".into(),
        ));
    }
    for _ in 0..l.qty {
        sqlx::query(
            "INSERT INTO package_usages (id, customer_package_id, service_id, invoice_item_id, staff_id) \
             VALUES ($1, $2, $3, $4, $5)",
        )
        .bind(Uuid::now_v7())
        .bind(customer_package_id)
        .bind(l.ref_id)
        .bind(invoice_item_id)
        .bind(l.staff_id)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

async fn sell_package(
    conn: &mut PgConnection,
    customer_id: Uuid,
    l: &Line,
    invoice_id: Uuid,
) -> AppResult<()> {
    let cp = Uuid::now_v7();
    let validity = l.package_validity.flatten();
    sqlx::query(
        "INSERT INTO customer_packages (id, customer_id, package_id, invoice_id, price, expires_at) \
         VALUES ($1, $2, $3, $4, $5, CASE WHEN $6::int IS NULL THEN NULL ELSE now() + make_interval(days => $6::int) END)",
    )
    .bind(cp)
    .bind(customer_id)
    .bind(l.ref_id)
    .bind(invoice_id)
    .bind(l.line_total)
    .bind(validity)
    .execute(&mut *conn)
    .await?;
    let n = sqlx::query(
        "INSERT INTO customer_package_balances (customer_package_id, service_id, remaining, total) \
         SELECT $1, service_id, sessions, sessions FROM package_items WHERE package_id = $2",
    )
    .bind(cp)
    .bind(l.ref_id)
    .execute(conn)
    .await?
    .rows_affected();
    if n == 0 {
        return Err(AppError::bad("package has no services"));
    }
    Ok(())
}

async fn wallet_tx(
    conn: &mut PgConnection,
    customer_id: Uuid,
    amount: i64,
    reason: &str,
    invoice_id: Uuid,
    user_id: Uuid,
) -> AppResult<()> {
    sqlx::query(
        "INSERT INTO wallet_transactions (id, customer_id, amount, reason, invoice_id, created_by) \
         VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(Uuid::now_v7())
    .bind(customer_id)
    .bind(amount)
    .bind(reason)
    .bind(invoice_id)
    .bind(user_id)
    .execute(conn)
    .await?;
    Ok(())
}

#[derive(sqlx::FromRow)]
struct LockedInvoice {
    branch_id: Uuid,
    code: String,
    customer_id: Option<Uuid>,
    appointment_id: Option<Uuid>,
    total: i64,
    paid: i64,
    status: String,
    created_at: OffsetDateTime,
}

async fn lock_invoice(
    conn: &mut PgConnection,
    tenant_id: Uuid,
    id: Uuid,
) -> AppResult<LockedInvoice> {
    sqlx::query_as::<_, LockedInvoice>(
        "SELECT branch_id, code, customer_id, appointment_id, total, paid, status, created_at FROM invoices \
         WHERE id = $1 AND tenant_id = $2 FOR UPDATE",
    )
    .bind(id)
    .bind(tenant_id)
    .fetch_optional(conn)
    .await?
    .ok_or(AppError::NotFound)
}

/// Collects (more of) what the customer owes.
pub async fn add_payments(
    pool: &PgPool,
    user: &CurrentUser,
    idem_key: Option<String>,
    id: Uuid,
    input: AddPayments,
) -> AppResult<Outcome<Invoice>> {
    if input.payments.is_empty() {
        return Err(AppError::bad("payments must not be empty"));
    }
    check_payments(&input.payments)?;
    let mut tx = pool.begin().await?;
    if let Some(prev) = idem::claim(&mut tx, user.user_id, idem_key.as_deref()).await? {
        return Ok(prev);
    }

    let inv = lock_invoice(&mut tx, user.tenant_id, id).await?;
    if matches!(inv.status.as_str(), "void" | "paid") {
        return Err(AppError::Conflict(format!("invoice is '{}'", inv.status)));
    }
    let adding: i64 = input.payments.iter().map(|p| p.amount).sum();
    if inv.paid + adding > inv.total {
        return Err(AppError::bad(format!(
            "only {} VND is still owed",
            inv.total - inv.paid
        )));
    }
    record_payments(&mut tx, user, inv.branch_id, inv.customer_id, id, &inv.code, &input.payments).await?;
    let paid = inv.paid + adding;
    let status = status_for(inv.total, paid);
    sqlx::query("UPDATE invoices SET paid = $2, status = $3 WHERE id = $1")
        .bind(id)
        .bind(paid)
        .bind(status)
        .execute(&mut *tx)
        .await?;
    if let Some(aid) = inv.appointment_id {
        sqlx::query("UPDATE appointments SET payment_status = $2 WHERE id = $1 AND invoice_id = $3")
            .bind(aid)
            .bind(payment_status(status))
            .bind(id)
            .execute(&mut *tx)
            .await?;
    }
    if status == "paid" {
        let topup = topup_total(&mut tx, id).await?;
        on_fully_paid(&mut tx, inv.customer_id, inv.total - topup, inv.created_at).await?;
    }
    audit(
        &mut tx,
        user,
        "invoice.pay",
        id,
        serde_json::json!({ "amount": adding }),
    )
    .await?;

    let out = repo::get(&mut tx, user.tenant_id, id)
        .await?
        .ok_or(AppError::NotFound)?;
    idem::store(&mut tx, user.user_id, idem_key.as_deref(), &out).await?;
    tx.commit().await?;
    Ok(Outcome::Done(out))
}

#[derive(sqlx::FromRow)]
struct StockMove {
    product_id: Uuid,
    qty_milli: i64,
    unit_cost: Option<i64>,
}

#[derive(sqlx::FromRow)]
struct CommissionRow {
    staff_id: Uuid,
    invoice_item_id: Uuid,
    role: String,
    base_amount: i64,
    rate_type: String,
    rate_value: i64,
    amount: i64,
}

/// Cancels a sale. Nothing is deleted: commissions get negative entries,
/// money taken is paid out of the cash book by the same method, wallet
/// payments are refunded, a top-up is taken back, package sessions are
/// returned, packages sold are marked void, stock moves back, points are
/// taken back, and the appointment reopens for a new invoice.
pub async fn void(
    pool: &PgPool,
    user: &CurrentUser,
    id: Uuid,
    input: VoidInvoice,
) -> AppResult<Invoice> {
    let reason = required(&input.reason, "reason")?;
    let mut tx = pool.begin().await?;
    let inv = lock_invoice(&mut tx, user.tenant_id, id).await?;
    if inv.status == "void" {
        return Err(AppError::Conflict("invoice is already void".into()));
    }

    // Packages sold here can be taken back only while untouched.
    let used: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM package_usages u JOIN customer_packages cp ON cp.id = u.customer_package_id \
         WHERE cp.invoice_id = $1 AND u.voided_at IS NULL",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await?;
    if used > 0 {
        return Err(AppError::Conflict(
            "sessions of a package sold on this invoice were already used".into(),
        ));
    }
    sqlx::query("UPDATE customer_packages SET voided_at = now() WHERE invoice_id = $1 AND voided_at IS NULL")
        .bind(id)
        .execute(&mut *tx)
        .await?;

    // Wallet credit handed out by a top-up comes back, if it is still there.
    let topup = topup_total(&mut tx, id).await?;
    if topup > 0 {
        let customer = inv.customer_id.ok_or_else(|| AppError::Internal("top-up without customer".into()))?;
        let n = sqlx::query(
            "UPDATE customers SET wallet_balance = wallet_balance - $2 WHERE id = $1 AND wallet_balance >= $2",
        )
        .bind(customer)
        .bind(topup)
        .execute(&mut *tx)
        .await?
        .rows_affected();
        if n != 1 {
            return Err(AppError::Conflict(
                "the topped-up wallet balance was already spent".into(),
            ));
        }
        wallet_tx(&mut tx, customer, -topup, "void", id, user.user_id).await?;
    }

    // Money received goes back: to the wallet for wallet payments, out of
    // the cash book (by the same method) for the rest.
    let by_method: Vec<(String, i64)> = sqlx::query_as(
        "SELECT method, SUM(amount)::int8 FROM payments WHERE invoice_id = $1 GROUP BY method ORDER BY method",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    for (method, amount) in &by_method {
        if *amount <= 0 {
            continue;
        }
        if method == "wallet" {
            let customer = inv.customer_id.ok_or_else(|| AppError::Internal("wallet payment without customer".into()))?;
            sqlx::query("UPDATE customers SET wallet_balance = wallet_balance + $2 WHERE id = $1")
                .bind(customer)
                .bind(amount)
                .execute(&mut *tx)
                .await?;
            wallet_tx(&mut tx, customer, *amount, "refund", id, user.user_id).await?;
        } else {
            sqlx::query(
                "INSERT INTO cash_entries (id, branch_id, kind, amount, method, category, note, ref_type, ref_id, created_by) \
                 VALUES ($1, $2, 'out', $3, $4, 'refund', $5, 'invoice', $6, $7)",
            )
            .bind(Uuid::now_v7())
            .bind(inv.branch_id)
            .bind(amount)
            .bind(method)
            .bind(format!("Hủy hóa đơn {}: {reason}", inv.code))
            .bind(id)
            .bind(user.user_id)
            .execute(&mut *tx)
            .await?;
        }
    }

    // Package sessions used here are given back.
    sqlx::query(
        "UPDATE customer_package_balances b SET remaining = b.remaining + it.qty::int \
         FROM invoice_items it \
         WHERE it.invoice_id = $1 AND it.paid_by_package_id = b.customer_package_id AND it.ref_id = b.service_id",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE package_usages SET voided_at = now() \
         WHERE voided_at IS NULL AND invoice_item_id IN (SELECT id FROM invoice_items WHERE invoice_id = $1)",
    )
    .bind(id)
    .execute(&mut *tx)
    .await?;

    // Stock moved by the sale moves back.
    let moves = sqlx::query_as::<_, StockMove>(
        "SELECT product_id, round(qty * 1000)::int8 AS qty_milli, unit_cost FROM stock_movements \
         WHERE ref_type = 'invoice' AND ref_id = $1 AND branch_id = $2",
    )
    .bind(id)
    .bind(inv.branch_id)
    .fetch_all(&mut *tx)
    .await?;
    for m in moves {
        repo::move_stock(
            &mut tx,
            inv.branch_id,
            m.product_id,
            -m.qty_milli,
            "adjust",
            Some("invoice_void"),
            Some(id),
            m.unit_cost,
            user.user_id,
        )
        .await?;
    }

    sqlx::query("UPDATE invoices SET status = 'void' WHERE id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await?;

    let rows = sqlx::query_as::<_, CommissionRow>(
        "SELECT c.staff_id, c.invoice_item_id, c.role, c.base_amount, c.rate_type, c.rate_value, c.amount \
         FROM commissions c JOIN invoice_items it ON it.id = c.invoice_item_id WHERE it.invoice_id = $1",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;
    for c in rows {
        sqlx::query(
            "INSERT INTO commissions (id, staff_id, invoice_item_id, role, base_amount, rate_type, rate_value, amount) \
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)",
        )
        .bind(Uuid::now_v7())
        .bind(c.staff_id)
        .bind(c.invoice_item_id)
        .bind(&c.role)
        .bind(-c.base_amount)
        .bind(&c.rate_type)
        .bind(c.rate_value)
        .bind(-c.amount)
        .execute(&mut *tx)
        .await?;
    }

    if inv.status == "paid"
        && let Some(c) = inv.customer_id
    {
        sqlx::query("UPDATE customers SET points = GREATEST(points - $2, 0) WHERE id = $1")
            .bind(c)
            .bind(points_for(inv.total - topup))
            .execute(&mut *tx)
            .await?;
        // The first visit is the earliest paid invoice still standing.
        sqlx::query(
            "UPDATE customers SET first_visit_at = \
               (SELECT MIN(created_at) FROM invoices WHERE customer_id = $1 AND status = 'paid') \
             WHERE id = $1",
        )
        .bind(c)
        .execute(&mut *tx)
        .await?;
    }
    if let Some(aid) = inv.appointment_id {
        sqlx::query(
            "UPDATE appointments SET status = 'in_service', invoice_id = NULL, payment_status = 'unpaid' \
             WHERE id = $1 AND invoice_id = $2",
        )
        .bind(aid)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    }
    let refunded: i64 = by_method.iter().filter(|(m, _)| m != "wallet").map(|(_, a)| a).sum();
    audit(
        &mut tx,
        user,
        "invoice.void",
        id,
        serde_json::json!({ "reason": reason, "refund": refunded }),
    )
    .await?;

    let out = repo::get(&mut tx, user.tenant_id, id)
        .await?
        .ok_or(AppError::NotFound)?;
    tx.commit().await?;
    Ok(out)
}

// ---------- helpers ----------

/// Payments, plus their cash book entries (every method but the wallet,
/// whose money was booked when it was topped up) and wallet deductions.
async fn record_payments(
    conn: &mut PgConnection,
    user: &CurrentUser,
    branch_id: Uuid,
    customer_id: Option<Uuid>,
    invoice_id: Uuid,
    code: &str,
    payments: &[PayIn],
) -> AppResult<()> {
    for p in payments {
        sqlx::query(
            "INSERT INTO payments (id, invoice_id, method, amount) VALUES ($1, $2, $3, $4)",
        )
        .bind(Uuid::now_v7())
        .bind(invoice_id)
        .bind(&p.method)
        .bind(p.amount)
        .execute(&mut *conn)
        .await?;
        if p.method == "wallet" {
            let customer = customer_id.ok_or_else(|| AppError::bad("wallet payment needs a customer"))?;
            // Conditional UPDATE: the balance can never go negative,
            // even with two cashiers at once.
            let n = sqlx::query(
                "UPDATE customers SET wallet_balance = wallet_balance - $2 \
                 WHERE id = $1 AND wallet_balance >= $2",
            )
            .bind(customer)
            .bind(p.amount)
            .execute(&mut *conn)
            .await?
            .rows_affected();
            if n != 1 {
                return Err(AppError::Conflict("insufficient wallet balance".into()));
            }
            wallet_tx(conn, customer, -p.amount, "payment", invoice_id, user.user_id).await?;
        } else {
            sqlx::query(
                "INSERT INTO cash_entries (id, branch_id, kind, amount, method, category, note, ref_type, ref_id, created_by) \
                 VALUES ($1, $2, 'in', $3, $4, 'sale', $5, 'invoice', $6, $7)",
            )
            .bind(Uuid::now_v7())
            .bind(branch_id)
            .bind(p.amount)
            .bind(&p.method)
            .bind(format!("Thu tiền hóa đơn {code}"))
            .bind(invoice_id)
            .bind(user.user_id)
            .execute(&mut *conn)
            .await?;
        }
    }
    Ok(())
}

async fn topup_total(conn: &mut PgConnection, invoice_id: Uuid) -> AppResult<i64> {
    Ok(sqlx::query_scalar(
        "SELECT COALESCE(SUM(line_total), 0)::int8 FROM invoice_items WHERE invoice_id = $1 AND item_type = 'topup'",
    )
    .bind(invoice_id)
    .fetch_one(conn)
    .await?)
}

/// Points for a fully paid invoice, and the customer's first visit if this
/// is it.
async fn on_fully_paid(
    conn: &mut PgConnection,
    customer_id: Option<Uuid>,
    total: i64,
    invoice_at: OffsetDateTime,
) -> AppResult<()> {
    let Some(c) = customer_id else { return Ok(()) };
    sqlx::query(
        "UPDATE customers SET points = points + $2, \
           first_visit_at = LEAST(COALESCE(first_visit_at, $3), $3) \
         WHERE id = $1",
    )
    .bind(c)
    .bind(points_for(total))
    .bind(invoice_at)
    .execute(conn)
    .await?;
    Ok(())
}

async fn audit(
    conn: &mut PgConnection,
    user: &CurrentUser,
    action: &str,
    id: Uuid,
    diff: serde_json::Value,
) -> AppResult<()> {
    sqlx::query("INSERT INTO audit_logs (tenant_id, user_id, action, entity, entity_id, diff) VALUES ($1, $2, $3, 'invoice', $4, $5)")
        .bind(user.tenant_id)
        .bind(user.user_id)
        .bind(action)
        .bind(id)
        .bind(diff)
        .execute(conn)
        .await?;
    Ok(())
}

/// HD-000001, HD-000002, … per tenant. The advisory lock serializes
/// concurrent checkouts of the same tenant for the rest of the transaction.
async fn next_code(conn: &mut PgConnection, tenant_id: Uuid) -> AppResult<String> {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(format!("invoice-code:{tenant_id}"))
        .execute(&mut *conn)
        .await?;
    let n: i64 = sqlx::query_scalar(
        "SELECT COALESCE(MAX(substring(code from 4)::int8), 0) + 1 FROM invoices \
         WHERE tenant_id = $1 AND code ~ '^HD-[0-9]+$'",
    )
    .bind(tenant_id)
    .fetch_one(conn)
    .await?;
    Ok(format!("HD-{n:06}"))
}

fn check_payments(payments: &[PayIn]) -> AppResult<()> {
    for p in payments {
        if !METHODS.contains(&p.method.as_str()) {
            return Err(AppError::bad(format!(
                "unknown payment method '{}'",
                p.method
            )));
        }
        if p.amount <= 0 {
            return Err(AppError::bad("payment amount must be > 0"));
        }
    }
    Ok(())
}

fn check_qty(qty: i32, max: i32) -> AppResult<()> {
    if (1..=max).contains(&qty) {
        Ok(())
    } else {
        Err(AppError::bad(format!("qty must be between 1 and {max}")))
    }
}

/// Line total = price × qty − line discount.
fn price_line(price: i64, qty: i32, discount: i64, max_qty: i32) -> AppResult<i64> {
    check_qty(qty, max_qty)?;
    let gross = price * i64::from(qty);
    if discount < 0 || discount > gross {
        return Err(AppError::bad(
            "line discount must be between 0 and the line amount",
        ));
    }
    Ok(gross - discount)
}

fn status_for(total: i64, paid: i64) -> &'static str {
    if paid >= total {
        "paid"
    } else if paid > 0 {
        "partial"
    } else {
        "open"
    }
}

/// The appointment's payment status for an invoice status.
fn payment_status(invoice_status: &str) -> &'static str {
    match invoice_status {
        "paid" => "paid",
        "partial" => "partial",
        _ => "unpaid",
    }
}

fn points_for(total: i64) -> i32 {
    i32::try_from(total / VND_PER_POINT).unwrap_or(i32::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lines() {
        assert_eq!(price_line(350_000, 2, 50_000, 99).unwrap(), 650_000);
        assert!(price_line(100, 0, 0, 99).is_err());
        assert!(price_line(100, 100, 0, 99).is_err());
        assert!(price_line(100, 500, 0, 999).is_ok());
        assert!(price_line(100, 1, 101, 99).is_err());
        assert!(price_line(100, 1, -1, 99).is_err());
    }

    #[test]
    fn commissions() {
        let pct = |v| Rate { kind: "percent".into(), value: v };
        // 1500 = 15 %.
        assert_eq!(pct(1500).amount(350_000, 1), 52_500);
        assert_eq!(pct(1000).amount(99_999, 1), 9_999);
        assert_eq!(pct(250).amount(400_000, 1), 10_000);
        assert_eq!(Rate { kind: "fixed".into(), value: 20_000 }.amount(0, 3), 60_000);
        assert!(Rate::of("percent", 0).is_none());
    }

    #[test]
    fn discount_allocation() {
        // Proportional, exact sum.
        assert_eq!(allocate(100_000, &[300_000, 100_000]).unwrap(), vec![75_000, 25_000]);
        // Remainders go to the largest fractions.
        let s = allocate(100, &[1, 1, 1]);
        assert_eq!(s, None);
        let s = allocate(2, &[1, 1, 1]).unwrap();
        assert_eq!(s.iter().sum::<i64>(), 2);
        assert!(s.iter().zip([1, 1, 1]).all(|(a, t)| *a <= t));
        let s = allocate(10_000, &[33_333, 33_333, 33_334]).unwrap();
        assert_eq!(s.iter().sum::<i64>(), 10_000);
        // Full discount.
        assert_eq!(allocate(500, &[200, 300]).unwrap(), vec![200, 300]);
        assert_eq!(allocate(0, &[200]).unwrap(), vec![0]);
        assert!(allocate(-1, &[200]).is_none());
        assert!(allocate(5, &[]).is_none());
    }

    #[test]
    fn statuses() {
        assert_eq!(status_for(100, 100), "paid");
        assert_eq!(status_for(0, 0), "paid");
        assert_eq!(status_for(100, 40), "partial");
        assert_eq!(status_for(100, 0), "open");
        assert_eq!(payment_status("open"), "unpaid");
    }

    #[test]
    fn payment_rules() {
        let p = |m: &str, a| PayIn {
            method: m.into(),
            amount: a,
        };
        assert!(check_payments(&[p("cash", 1), p("momo", 2)]).is_ok());
        assert!(check_payments(&[p("wallet", 1)]).is_ok());
        assert!(check_payments(&[p("bitcoin", 1)]).is_err());
        assert!(check_payments(&[p("cash", 0)]).is_err());
        assert_eq!(points_for(355_000), 35);
    }
}
