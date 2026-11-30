ALTER TABLE memberships ADD COLUMN session_epoch integer NOT NULL DEFAULT 1;

ALTER TABLE professionals ADD COLUMN user_id uuid;
ALTER TABLE professionals ADD FOREIGN KEY (tenant_id, user_id) REFERENCES memberships (tenant_id, user_id);
CREATE UNIQUE INDEX professionals_member_uq ON professionals (tenant_id, user_id) WHERE user_id IS NOT NULL;

CREATE TABLE staff_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants (id),
  email text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin_clinic', 'receptionist', 'practitioner')),
  token_hash text NOT NULL UNIQUE,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  used_at timestamptz,
  FOREIGN KEY (tenant_id, created_by) REFERENCES memberships (tenant_id, user_id)
);

CREATE TABLE staff_sessions (
  token_hash text PRIMARY KEY,
  tenant_id uuid NOT NULL,
  user_id uuid NOT NULL,
  session_epoch integer NOT NULL,
  mfa boolean NOT NULL,
  expires_at timestamptz NOT NULL,
  FOREIGN KEY (tenant_id, user_id) REFERENCES memberships (tenant_id, user_id)
);
CREATE INDEX staff_sessions_expiry_idx ON staff_sessions (expires_at);
CREATE INDEX staff_sessions_member_idx ON staff_sessions (tenant_id, user_id);
