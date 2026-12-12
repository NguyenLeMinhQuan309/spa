-- Roadmap step 4: products & stock, packages, prepaid wallet, cash book, reports.

-- Products earn commission like services, and can be retired.
ALTER TABLE products
  ADD COLUMN commission_type text NOT NULL DEFAULT 'percent'
    CHECK (commission_type IN ('percent','fixed')),
  ADD COLUMN commission_value bigint NOT NULL DEFAULT 0,
  ADD COLUMN is_active boolean NOT NULL DEFAULT true;

ALTER TABLE service_materials ADD CONSTRAINT service_materials_qty_pos CHECK (quantity > 0);
ALTER TABLE package_items ADD CONSTRAINT package_items_sessions_pos CHECK (sessions > 0);

-- Voiding an invoice must not delete what it created: mark instead.
ALTER TABLE customer_packages ADD COLUMN voided_at timestamptz;
ALTER TABLE package_usages ADD COLUMN voided_at timestamptz;
-- Sessions bought, so the UI can show "3 / 10 left" after the template changes.
ALTER TABLE customer_package_balances ADD COLUMN total int NOT NULL DEFAULT 0;

ALTER TABLE cash_entries ADD COLUMN created_by uuid REFERENCES users(id);
ALTER TABLE wallet_transactions ADD COLUMN created_by uuid REFERENCES users(id);

CREATE INDEX ON cash_entries (branch_id, created_at);
CREATE INDEX ON customer_packages (customer_id);
CREATE INDEX ON wallet_transactions (customer_id, created_at);
CREATE INDEX ON commissions (staff_id, created_at);
CREATE INDEX ON invoice_items (invoice_id);
CREATE INDEX ON stock_movements (branch_id, created_at);
CREATE INDEX ON stock_movements (ref_type, ref_id);
CREATE INDEX ON package_usages (customer_package_id);
CREATE INDEX ON invoices (tenant_id, status);
