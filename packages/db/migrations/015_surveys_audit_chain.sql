-- TurnoFlow 015: post-attendance surveys and a tamper-evident chain over audit_events (new rows only).

ALTER TABLE clinics ADD COLUMN surveys_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE appointments
  ADD COLUMN survey_sent_at timestamptz,
  ADD COLUMN survey_score smallint CHECK (survey_score BETWEEN 1 AND 5),
  ADD COLUMN survey_answered_at timestamptz;
CREATE INDEX appointments_survey_due ON appointments (updated_at) WHERE status = 'COMPLETED' AND survey_sent_at IS NULL;

-- Audit chain: each new row stores the hash of the previous row of the same tenant (chain_no is assigned under a lock,
-- so the order is deterministic). Rows written before this migration stay outside the chain.
ALTER TABLE audit_events ADD COLUMN chain_no bigint, ADD COLUMN prev_hash text, ADD COLUMN row_hash text;
CREATE UNIQUE INDEX audit_events_chain_uq ON audit_events (COALESCE(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid), chain_no) WHERE chain_no IS NOT NULL;

CREATE FUNCTION audit_events_row_hash(e audit_events) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT encode(sha256(convert_to(concat_ws('|', COALESCE(e.tenant_id::text, ''), e.chain_no::text, COALESCE(e.prev_hash, ''), e.actor_type,
    COALESCE(e.actor_id, ''), e.action, e.object_type, COALESCE(e.object_id, ''), e.happened_at::text, e.metadata::text), 'UTF8')), 'hex')
$$;

CREATE FUNCTION audit_events_chain() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE tip record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('audit-chain:' || COALESCE(NEW.tenant_id::text, 'none'), 0));
  SELECT chain_no, row_hash INTO tip FROM audit_events
   WHERE tenant_id IS NOT DISTINCT FROM NEW.tenant_id AND chain_no IS NOT NULL ORDER BY chain_no DESC LIMIT 1;
  NEW.chain_no := COALESCE(tip.chain_no, 0) + 1;
  NEW.prev_hash := tip.row_hash;
  NEW.row_hash := audit_events_row_hash(NEW);
  RETURN NEW;
END $$;
CREATE TRIGGER audit_events_chain_insert BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION audit_events_chain();

/** Returns the number of chained rows checked and the first broken chain_no (NULL when intact). */
CREATE FUNCTION verify_audit_chain(p_tenant uuid, OUT checked bigint, OUT first_broken bigint) LANGUAGE plpgsql STABLE AS $$
DECLARE r audit_events; prev text := NULL; expected bigint := 1;
BEGIN
  checked := 0; first_broken := NULL;
  FOR r IN SELECT * FROM audit_events WHERE tenant_id IS NOT DISTINCT FROM p_tenant AND chain_no IS NOT NULL ORDER BY chain_no LOOP
    checked := checked + 1;
    IF r.chain_no <> expected OR r.prev_hash IS DISTINCT FROM prev OR r.row_hash IS DISTINCT FROM audit_events_row_hash(r) THEN
      first_broken := r.chain_no; RETURN;
    END IF;
    prev := r.row_hash; expected := expected + 1;
  END LOOP;
END $$;
