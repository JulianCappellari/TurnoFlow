ALTER TABLE inbox_events ADD COLUMN correlation_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE outbox_events ADD COLUMN correlation_id uuid NOT NULL DEFAULT gen_random_uuid();
