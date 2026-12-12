-- Design revision (thiet-ke §3, §4, §11, §12):
--   * each appointment item has its own staff, room, seller and time slot;
--     double booking is prevented on appointment_items, not appointments
--   * appointments carry a payment_status
--   * two commission roles (perform / sell) with per-staff overrides,
--     percent rates in 0.01 % units
--   * the invoice-level discount is allocated to the lines
--   * every real payment (not only cash) is written to the cash book, with its method
--   * customers.first_visit_at for new / returning customers

-- ========== CUSTOMERS ==========
ALTER TABLE customers ADD COLUMN first_visit_at timestamptz;
UPDATE customers c SET first_visit_at = f.at
FROM (SELECT customer_id, MIN(created_at) AS at FROM invoices
      WHERE status = 'paid' AND customer_id IS NOT NULL GROUP BY customer_id) f
WHERE f.customer_id = c.id;
CREATE INDEX ON customers (tenant_id, first_visit_at);

-- ========== COMMISSION RATES ==========
-- Percent rates were whole percents; they are now 0.01 % units (1500 = 15 %).
ALTER TABLE services RENAME COLUMN commission_type TO perform_comm_type;
ALTER TABLE services RENAME COLUMN commission_value TO perform_comm_value;
UPDATE services SET perform_comm_value = perform_comm_value * 100 WHERE perform_comm_type = 'percent';
ALTER TABLE services
  ADD COLUMN sell_comm_type text NOT NULL DEFAULT 'percent'
    CHECK (sell_comm_type IN ('percent','fixed')),
  ADD COLUMN sell_comm_value bigint NOT NULL DEFAULT 0;

-- Products and packages are sold, not performed: one "sell" rate each.
ALTER TABLE products RENAME COLUMN commission_type TO sell_comm_type;
ALTER TABLE products RENAME COLUMN commission_value TO sell_comm_value;
UPDATE products SET sell_comm_value = sell_comm_value * 100 WHERE sell_comm_type = 'percent';
ALTER TABLE packages
  ADD COLUMN sell_comm_type text NOT NULL DEFAULT 'percent'
    CHECK (sell_comm_type IN ('percent','fixed')),
  ADD COLUMN sell_comm_value bigint NOT NULL DEFAULT 0;

-- Optional per-staff override of a service's rates. A NULL pair falls back
-- to the service's rate for that role.
CREATE TABLE staff_service_commissions (
  staff_id uuid REFERENCES staff(id),
  service_id uuid REFERENCES services(id),
  perform_comm_type text CHECK (perform_comm_type IN ('percent','fixed')),
  perform_comm_value bigint CHECK (perform_comm_value >= 0),
  sell_comm_type text CHECK (sell_comm_type IN ('percent','fixed')),
  sell_comm_value bigint CHECK (sell_comm_value >= 0),
  PRIMARY KEY (staff_id, service_id),
  CHECK ((perform_comm_type IS NULL) = (perform_comm_value IS NULL)),
  CHECK ((sell_comm_type IS NULL) = (sell_comm_value IS NULL))
);
CREATE INDEX ON staff_service_commissions (service_id);

-- ========== APPOINTMENTS ==========
ALTER TABLE appointments
  ADD COLUMN payment_status text NOT NULL DEFAULT 'unpaid'
    CHECK (payment_status IN ('unpaid','partial','paid')),
  ADD COLUMN created_by uuid REFERENCES users(id);
UPDATE appointments a SET payment_status = CASE i.status WHEN 'paid' THEN 'paid' WHEN 'partial' THEN 'partial' ELSE 'unpaid' END
FROM invoices i WHERE i.id = a.invoice_id;
CREATE INDEX ON appointments (branch_id, status, payment_status);

ALTER TABLE appointment_items
  ADD COLUMN seller_staff_id uuid REFERENCES staff(id),
  ADD COLUMN room_id uuid REFERENCES rooms(id),
  ADD COLUMN starts_at timestamptz,
  ADD COLUMN ends_at timestamptz,
  ADD COLUMN blocks_slot boolean NOT NULL DEFAULT true,
  ADD COLUMN sort int NOT NULL DEFAULT 0,
  -- Reminder job: when the item's staff member was reminded.
  ADD COLUMN staff_reminded_at timestamptz;

-- Existing items run back to back from the appointment's start (clamped to
-- its end) and inherit its staff member and room.
WITH x AS (
  SELECT i.id, a.starts_at AS a_start, a.ends_at AS a_end, a.staff_id AS a_staff, a.room_id AS a_room,
         a.status NOT IN ('cancelled','no_show') AS blocks,
         SUM(sv.duration_min) OVER (PARTITION BY i.appointment_id ORDER BY i.id) AS cum,
         sv.duration_min AS dur,
         ROW_NUMBER() OVER (PARTITION BY i.appointment_id ORDER BY i.id) AS n
  FROM appointment_items i
  JOIN appointments a ON a.id = i.appointment_id
  JOIN services sv ON sv.id = i.service_id
), t AS (
  SELECT x.*,
         LEAST(a_start + make_interval(mins => (cum - dur)::int), a_end - interval '1 minute') AS s
  FROM x
)
UPDATE appointment_items i SET
  starts_at = t.s,
  ends_at = GREATEST(LEAST(t.a_start + make_interval(mins => t.cum::int), t.a_end), t.s + interval '1 minute'),
  staff_id = COALESCE(i.staff_id, t.a_staff),
  room_id = t.a_room,
  blocks_slot = t.blocks,
  sort = t.n::int
FROM t WHERE t.id = i.id;

ALTER TABLE appointment_items
  ALTER COLUMN starts_at SET NOT NULL,
  ALTER COLUMN ends_at SET NOT NULL,
  ADD CONSTRAINT appointment_items_range CHECK (ends_at > starts_at),
  -- A staff member cannot perform two services at overlapping times.
  ADD CONSTRAINT appointment_items_staff_excl EXCLUDE USING gist (
    staff_id WITH =, tstzrange(starts_at, ends_at) WITH &&
  ) WHERE (blocks_slot AND staff_id IS NOT NULL),
  -- Nor can a room / bed hold two.
  ADD CONSTRAINT appointment_items_room_excl EXCLUDE USING gist (
    room_id WITH =, tstzrange(starts_at, ends_at) WITH &&
  ) WHERE (blocks_slot AND room_id IS NOT NULL);
CREATE INDEX ON appointment_items (appointment_id);
CREATE INDEX ON appointment_items (staff_id, starts_at);
CREATE INDEX appointment_items_reminder_idx ON appointment_items (starts_at)
  WHERE staff_reminded_at IS NULL AND blocks_slot AND staff_id IS NOT NULL;

-- Dropping the columns drops the old EXCLUDE constraints with them.
ALTER TABLE appointments DROP COLUMN staff_id, DROP COLUMN room_id;

-- ========== INVOICES ==========
ALTER TABLE invoice_items
  ADD COLUMN seller_staff_id uuid REFERENCES staff(id),
  -- Editing a reopened appointment may remove an item a void invoice pointed at.
  ADD COLUMN appointment_item_id uuid REFERENCES appointment_items(id) ON DELETE SET NULL,
  -- This line's share of the invoice-level discount; line_total is after it.
  ADD COLUMN order_discount bigint NOT NULL DEFAULT 0 CHECK (order_discount >= 0);

-- What the customer paid for a package (its line total), so a session used
-- later is valued at price / sessions for the performer's commission.
ALTER TABLE customer_packages ADD COLUMN price bigint NOT NULL DEFAULT 0;
UPDATE customer_packages cp SET price = it.line_total
FROM invoice_items it
WHERE it.invoice_id = cp.invoice_id AND it.item_type = 'package' AND it.ref_id = cp.package_id;

ALTER TABLE commissions
  ADD COLUMN role text NOT NULL DEFAULT 'perform' CHECK (role IN ('perform','sell')),
  ADD COLUMN base_amount bigint NOT NULL DEFAULT 0,
  ADD COLUMN rate_type text NOT NULL DEFAULT 'fixed' CHECK (rate_type IN ('percent','fixed')),
  ADD COLUMN rate_value bigint NOT NULL DEFAULT 0;
UPDATE commissions SET rate_value = amount, base_amount = amount;
ALTER TABLE commissions
  ALTER COLUMN role DROP DEFAULT,
  ALTER COLUMN base_amount DROP DEFAULT,
  ALTER COLUMN rate_type DROP DEFAULT,
  ALTER COLUMN rate_value DROP DEFAULT;

-- ========== CASH BOOK ==========
ALTER TABLE cash_entries ADD COLUMN method text;
UPDATE cash_entries SET method = 'cash';
