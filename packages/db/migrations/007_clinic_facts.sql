CREATE TABLE clinic_facts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  clinic_id uuid NOT NULL,
  topic text NOT NULL CHECK (topic = 'direccion'),
  body text NOT NULL CHECK (length(body) BETWEEN 2 AND 240),
  created_at timestamptz NOT NULL DEFAULT now(),
  approved_by text,
  approved_at timestamptz,
  valid_to timestamptz,
  FOREIGN KEY (tenant_id, clinic_id) REFERENCES clinics (tenant_id, id),
  CHECK ((approved_at IS NULL) = (approved_by IS NULL))
);
CREATE UNIQUE INDEX clinic_facts_current_idx ON clinic_facts (tenant_id, clinic_id, topic)
  WHERE approved_at IS NOT NULL AND valid_to IS NULL;
CREATE UNIQUE INDEX clinic_facts_draft_idx ON clinic_facts (tenant_id, clinic_id, topic) WHERE approved_at IS NULL;
