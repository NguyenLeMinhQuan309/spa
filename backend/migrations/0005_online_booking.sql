-- Roadmap step 6: online booking for customers (OTP login, free slots,
-- reminders by SMS/Zalo).

-- Opening hours bound the times offered online; a branch can turn online
-- booking off.
ALTER TABLE branches
  ADD COLUMN open_time time NOT NULL DEFAULT '09:00',
  ADD COLUMN close_time time NOT NULL DEFAULT '20:00',
  ADD COLUMN online_booking boolean NOT NULL DEFAULT true,
  ADD CONSTRAINT branches_hours CHECK (close_time > open_time);

-- Which services customers may book, and which staff take online bookings
-- (receptionists, for instance, do not).
ALTER TABLE services ADD COLUMN online_booking boolean NOT NULL DEFAULT true;
ALTER TABLE staff ADD COLUMN online_booking boolean NOT NULL DEFAULT true;

-- OTP codes belong to a shop: the same phone may be a customer of several.
ALTER TABLE otp_codes
  ADD COLUMN tenant_id uuid REFERENCES tenants(id),
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX ON otp_codes (tenant_id, phone, created_at);

-- The SMS/Zalo reminder to the customer is sent once.
ALTER TABLE appointments ADD COLUMN customer_reminded_at timestamptz;
