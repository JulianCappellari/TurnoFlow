ALTER TABLE clinics ADD COLUMN agent_paused boolean NOT NULL DEFAULT false;
ALTER TABLE clinics ADD CONSTRAINT clinics_agent_pause_ck CHECK (NOT (agent_enabled AND agent_paused));
