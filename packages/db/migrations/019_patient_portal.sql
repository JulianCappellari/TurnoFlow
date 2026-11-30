-- TurnoFlow 019: patient portal. Access is a one-time code sent to the patient's own WhatsApp; off by default per clinic.
ALTER TABLE clinics ADD COLUMN portal_enabled boolean NOT NULL DEFAULT false;

CREATE TABLE portal_otps (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL,
  patient_id uuid NOT NULL,
  code_hash  text NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts   int NOT NULL DEFAULT 0,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, patient_id) REFERENCES patients (tenant_id, id)
);
CREATE INDEX portal_otps_patient ON portal_otps (tenant_id, patient_id, created_at DESC);

CREATE TABLE portal_sessions (
  token_hash text PRIMARY KEY,
  tenant_id  uuid NOT NULL,
  patient_id uuid NOT NULL,
  clinic_id  uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, patient_id) REFERENCES patients (tenant_id, id),
  FOREIGN KEY (tenant_id, clinic_id) REFERENCES clinics (tenant_id, id)
);
CREATE INDEX portal_sessions_expiry ON portal_sessions (expires_at);
