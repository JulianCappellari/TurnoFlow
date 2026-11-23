CREATE INDEX inbox_events_payload_retention_idx ON inbox_events (processed_at)
  WHERE status = 'DONE' AND payload <> '{}'::jsonb;
