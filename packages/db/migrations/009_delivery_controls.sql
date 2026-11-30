ALTER TABLE conversations ADD COLUMN last_inbound_at timestamptz;
ALTER TABLE patients ADD COLUMN opt_out boolean NOT NULL DEFAULT false;
