-- TurnoFlow 016: public "Pedí tu turno" form. A submission is a REQUEST that reception approves; it never books by itself.
ALTER TABLE clinics ADD COLUMN public_booking_enabled boolean NOT NULL DEFAULT false;

CREATE TABLE booking_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL,
  clinic_id       uuid NOT NULL,
  service_id      uuid NOT NULL,
  professional_id uuid NOT NULL,
  starts_at       timestamptz NOT NULL,
  full_name       text NOT NULL CHECK (length(full_name) BETWEEN 2 AND 120),
  phone_e164      text NOT NULL CHECK (phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  status          text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  appointment_id  uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  resolved_at     timestamptz,
  resolved_by     text,
  FOREIGN KEY (tenant_id, clinic_id) REFERENCES clinics (tenant_id, id),
  FOREIGN KEY (tenant_id, service_id) REFERENCES services (tenant_id, id),
  FOREIGN KEY (tenant_id, professional_id) REFERENCES professionals (tenant_id, id),
  FOREIGN KEY (tenant_id, appointment_id) REFERENCES appointments (tenant_id, id)
);
CREATE UNIQUE INDEX booking_requests_pending_uq ON booking_requests (tenant_id, phone_e164, professional_id, starts_at) WHERE status = 'PENDING';
CREATE INDEX booking_requests_queue ON booking_requests (tenant_id, clinic_id, created_at) WHERE status = 'PENDING';
