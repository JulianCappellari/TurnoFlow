-- Invalidate challenges and sessions issued while OTPs were readable through the inbox.
UPDATE portal_sessions SET expires_at = LEAST(expires_at, now());
UPDATE portal_otps SET consumed_at = COALESCE(consumed_at, now());

ALTER TABLE portal_otps
  ADD COLUMN clinic_id uuid,
  ADD COLUMN delivery_ciphertext text,
  ADD COLUMN delivery_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN next_delivery_at timestamptz,
  ADD COLUMN delivered_at timestamptz,
  ADD FOREIGN KEY (tenant_id, clinic_id) REFERENCES clinics (tenant_id, id),
  ADD CHECK (delivery_ciphertext IS NULL OR (clinic_id IS NOT NULL AND consumed_at IS NULL));

CREATE INDEX portal_otps_due_delivery ON portal_otps (next_delivery_at)
  WHERE delivery_ciphertext IS NOT NULL AND delivered_at IS NULL;

UPDATE messages m SET body = 'Se solicitó un código de acceso al portal.',
  delivery_status = CASE WHEN m.delivery_status = 'PENDING' THEN 'SUPPRESSED' ELSE m.delivery_status END
WHERE m.direction = 'OUT' AND m.sender_kind = 'SYSTEM' AND (
  m.body LIKE 'Tu código para ingresar al portal de %' OR EXISTS (
    SELECT 1 FROM outbox_events o WHERE o.tenant_id = m.tenant_id AND o.aggregate_id = m.id
      AND o.type = 'message.send_requested' AND o.payload_min ->> 'purpose' = 'portal_code'
  )
);

ALTER TABLE webhook_endpoints DROP COLUMN secret;
ALTER TABLE webhook_endpoints ADD COLUMN signing_ciphertext text;
UPDATE webhook_endpoints SET active = false;
ALTER TABLE webhook_endpoints ADD CHECK (NOT active OR signing_ciphertext IS NOT NULL);
UPDATE webhook_deliveries SET status = 'DEAD', last_error = 'KEY_ROTATION_REQUIRED' WHERE status = 'PENDING';
