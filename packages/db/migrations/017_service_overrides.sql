-- TurnoFlow 017: per professional and practice duration/buffer overrides (NULL = use the practice default).
ALTER TABLE professional_services
  ADD COLUMN duration_min int CHECK (duration_min IS NULL OR duration_min BETWEEN 1 AND 1440),
  ADD COLUMN buffer_min int CHECK (buffer_min IS NULL OR buffer_min BETWEEN 0 AND 1440);
