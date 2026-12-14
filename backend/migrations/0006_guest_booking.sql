-- Online booking without phone verification: the booker gets a random token
-- (stored hashed) to view and cancel that one appointment.
ALTER TABLE appointments ADD COLUMN manage_token_hash text;
CREATE INDEX ON appointments (manage_token_hash) WHERE manage_token_hash IS NOT NULL;
