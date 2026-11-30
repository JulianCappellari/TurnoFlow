ALTER TABLE booking_requests ADD COLUMN expires_at timestamptz, ADD COLUMN source_fingerprint text;
UPDATE booking_requests SET expires_at = LEAST(starts_at, created_at + interval '24 hours');
ALTER TABLE booking_requests ALTER COLUMN expires_at SET NOT NULL;
ALTER TABLE booking_requests DROP CONSTRAINT booking_requests_status_check;
ALTER TABLE booking_requests ADD CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'EXPIRED'));
CREATE INDEX booking_requests_pending_expiry ON booking_requests (tenant_id, clinic_id, expires_at) WHERE status = 'PENDING';
CREATE INDEX booking_requests_origin_quota ON booking_requests (tenant_id, clinic_id, source_fingerprint, created_at) WHERE source_fingerprint IS NOT NULL;
