ALTER TABLE clinics
  ADD COLUMN reception_hours jsonb CHECK (reception_hours IS NULL OR jsonb_typeof(reception_hours) = 'array'),
  ADD COLUMN emergency_phone text CHECK (emergency_phone ~ '^([+][1-9][0-9]{6,14}|[0-9]{3})$'),
  ADD COLUMN emergency_phone_verified_at timestamptz,
  ADD CHECK (emergency_phone_verified_at IS NULL OR emergency_phone IS NOT NULL);
