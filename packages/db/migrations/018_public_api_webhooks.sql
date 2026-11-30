-- TurnoFlow 018: read-only API keys and signed outbound webhooks (identifiers only, never personal data in payloads).
CREATE TABLE api_keys (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES tenants (id),
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  key_hash     text NOT NULL UNIQUE,
  prefix       text NOT NULL,
  created_by   text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at   timestamptz
);
CREATE INDEX api_keys_tenant ON api_keys (tenant_id) WHERE revoked_at IS NULL;

CREATE TABLE webhook_endpoints (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants (id),
  url        text NOT NULL CHECK (url ~ '^https://[^/\s]+') ,
  secret     text NOT NULL,
  active     boolean NOT NULL DEFAULT true,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX webhook_endpoints_tenant ON webhook_endpoints (tenant_id) WHERE active;

CREATE TABLE webhook_deliveries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants (id),
  endpoint_id     uuid NOT NULL REFERENCES webhook_endpoints (id),
  event_id        uuid NOT NULL,
  type            text NOT NULL,
  object_id       uuid NOT NULL,
  occurred_at     timestamptz NOT NULL,
  status          text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'DONE', 'DEAD')),
  attempts        int NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error      text,
  UNIQUE (endpoint_id, event_id)
);
CREATE INDEX webhook_deliveries_pending ON webhook_deliveries (next_attempt_at) WHERE status = 'PENDING';

-- Fan-out in the same transaction as the business event.
CREATE FUNCTION webhook_fanout() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO webhook_deliveries (tenant_id, endpoint_id, event_id, type, object_id, occurred_at)
  SELECT NEW.tenant_id, e.id, NEW.id, NEW.type, NEW.aggregate_id, NEW.created_at FROM webhook_endpoints e
   WHERE e.tenant_id = NEW.tenant_id AND e.active;
  RETURN NEW;
END $$;
CREATE TRIGGER outbox_webhook_fanout AFTER INSERT ON outbox_events FOR EACH ROW
  WHEN (NEW.type IN ('appointment.confirmed', 'appointment.cancelled')) EXECUTE FUNCTION webhook_fanout();
