-- TurnoFlow 014: P1/P2 local features (synthetic data only): reminders, waitlist, patient notes/tags, reply templates.
-- No clinical data anywhere: notes are administrative by contract and capped in length.

ALTER TABLE clinics
  ADD COLUMN reminders_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN reminder_lead_min int NOT NULL DEFAULT 1440 CHECK (reminder_lead_min BETWEEN 60 AND 10080);

ALTER TABLE appointments
  ADD COLUMN reminder_sent_at timestamptz,
  ADD COLUMN attendance_response text CHECK (attendance_response IN ('CONFIRMED', 'CANCEL_REQUESTED')),
  ADD COLUMN attendance_response_at timestamptz,
  ADD COLUMN rescheduled_from uuid;
CREATE INDEX appointments_reminder_due ON appointments (start_at) WHERE status = 'CONFIRMED' AND reminder_sent_at IS NULL;

ALTER TABLE patients ADD COLUMN tags text[] NOT NULL DEFAULT '{}' CHECK (cardinality(tags) <= 10);

CREATE TABLE patient_notes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL,
  patient_id uuid NOT NULL,
  body       text NOT NULL CHECK (length(body) BETWEEN 1 AND 500),
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, patient_id) REFERENCES patients (tenant_id, id)
);
CREATE INDEX patient_notes_patient ON patient_notes (tenant_id, patient_id, created_at DESC);

CREATE TABLE reply_templates (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants (id),
  shortcut   text NOT NULL CHECK (shortcut ~ '^[a-z0-9_-]{2,20}$'),
  body       text NOT NULL CHECK (length(body) BETWEEN 1 AND 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, shortcut)
);

CREATE TABLE waitlist_entries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL,
  clinic_id       uuid NOT NULL,
  patient_id      uuid NOT NULL,
  service_id      uuid NOT NULL,
  professional_id uuid,
  priority        int NOT NULL DEFAULT 0 CHECK (priority BETWEEN 0 AND 100),
  status          text NOT NULL DEFAULT 'WAITING' CHECK (status IN ('WAITING', 'OFFERED', 'BOOKED', 'CANCELLED')),
  offered_at      timestamptz,
  offered_slot_start timestamptz,
  offer_expires_at timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, clinic_id) REFERENCES clinics (tenant_id, id),
  FOREIGN KEY (tenant_id, patient_id) REFERENCES patients (tenant_id, id),
  FOREIGN KEY (tenant_id, service_id) REFERENCES services (tenant_id, id),
  FOREIGN KEY (tenant_id, professional_id) REFERENCES professionals (tenant_id, id)
);
-- A patient waits at most once per practice and clinic.
CREATE UNIQUE INDEX waitlist_one_active ON waitlist_entries (tenant_id, clinic_id, patient_id, service_id) WHERE status IN ('WAITING', 'OFFERED');
CREATE INDEX waitlist_queue ON waitlist_entries (tenant_id, clinic_id, service_id, priority DESC, created_at) WHERE status = 'WAITING';
