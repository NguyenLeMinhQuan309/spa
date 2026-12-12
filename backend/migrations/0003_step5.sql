-- Roadmap step 5: staff app (accounts, shifts / check-in, Web Push).

-- One staff profile per login account.
CREATE UNIQUE INDEX staff_user_id_key ON staff (user_id) WHERE user_id IS NOT NULL;

-- Shifts: planned by a manager (scheduled) or opened by a walk-in check-in.
ALTER TABLE staff_shifts ADD COLUMN scheduled boolean NOT NULL DEFAULT true;
ALTER TABLE staff_shifts ADD COLUMN note text;
ALTER TABLE staff_shifts ADD CONSTRAINT staff_shifts_range CHECK (ends_at > starts_at);
CREATE INDEX ON staff_shifts (staff_id, starts_at);
-- At most one open (checked in, not out) shift per staff member.
CREATE UNIQUE INDEX staff_shifts_one_open ON staff_shifts (staff_id)
  WHERE checked_in_at IS NOT NULL AND checked_out_at IS NULL;

-- Push subscriptions are unique per endpoint (re-registering replaces).
CREATE UNIQUE INDEX devices_endpoint_key ON devices ((push_subscription->>'endpoint'));
CREATE INDEX ON devices (user_id);
CREATE INDEX ON notifications (user_id, created_at);

-- Reminder job: an open shift past its end gets one "check out" reminder.
ALTER TABLE staff_shifts ADD COLUMN checkout_reminded_at timestamptz;
CREATE INDEX ON notifications (user_id) WHERE read_at IS NULL;
