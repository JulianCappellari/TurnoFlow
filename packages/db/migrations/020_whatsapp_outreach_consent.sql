CREATE INDEX consent_records_whatsapp_latest ON consent_records (tenant_id, patient_id, recorded_at DESC, id DESC)
  WHERE purpose = 'whatsapp_outreach';

CREATE VIEW current_whatsapp_consents AS
  SELECT DISTINCT ON (tenant_id, patient_id) id, tenant_id, patient_id, source, version, granted, recorded_at
    FROM consent_records
   WHERE purpose = 'whatsapp_outreach'
   ORDER BY tenant_id, patient_id, recorded_at DESC, id DESC;
