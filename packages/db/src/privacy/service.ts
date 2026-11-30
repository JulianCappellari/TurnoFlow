import { DomainError } from '@turnoflow/domain';
import type { Pool, PoolClient } from 'pg';
import { audit, type Ctx } from '../scheduling/service.ts';
import { one, rows, withTx } from '../tx.ts';

export type RequestType = 'ACCESS' | 'RECTIFICATION' | 'ERASURE' | 'EXPORT';
const noErasure = () => new DomainError('CONFLICT', 'La supresión requiere una política de retención y un procedimiento aprobados.');
export const WHATSAPP_CONSENT_SOURCES = ['IN_PERSON', 'WRITTEN', 'INBOUND_WHATSAPP'] as const;
export type WhatsAppConsentSource = typeof WHATSAPP_CONSENT_SOURCES[number];
const whatsappPolicyVersion = 'd04-design-v1';

async function recordWhatsAppConsent(c: PoolClient, ctx: Ctx, patientId: string, granted: boolean, source: WhatsAppConsentSource | 'STAFF_OPT_OUT') {
  await c.query(`INSERT INTO consent_records (tenant_id, patient_id, purpose, version, source, granted, recorded_at)
    VALUES ($1, $2, 'whatsapp_outreach', $3, $4, $5, clock_timestamp())`, [ctx.tenantId, patientId, whatsappPolicyVersion, source, granted]);
  await audit(c, ctx, { action: 'patient.whatsapp_consent_recorded', objectType: 'patient', objectId: patientId,
    metadata: { granted, source, version: whatsappPolicyVersion } });
}

export class PrivacyService {
  constructor(private readonly pool: Pool) {}

  async request(ctx: Ctx, patientId: string, type: RequestType) {
    return withTx(this.pool, async (c) => {
      const request = await one<{ id: string }>(c, `INSERT INTO privacy_requests (tenant_id, subject_ref, type)
        SELECT tenant_id, id::text, $3 FROM patients WHERE tenant_id = $1 AND id = $2 RETURNING id`, [ctx.tenantId, patientId, type]);
      if (!request) throw new DomainError('NOT_FOUND', 'No se encontró el paciente.');
      await audit(c, ctx, { action: 'privacy.requested', objectType: 'privacy_request', objectId: request.id, metadata: { type } });
      return request;
    });
  }

  async list(ctx: Ctx) {
    return rows<{ id: string; type: RequestType; status: string; patientName: string | null; createdAt: Date }>(this.pool,
      `SELECT r.id, r.type, r.status, p.full_name AS "patientName", r.created_at AS "createdAt" FROM privacy_requests r
       LEFT JOIN patients p ON p.tenant_id = r.tenant_id AND p.id::text = r.subject_ref
       WHERE r.tenant_id = $1 AND r.status IN ('OPEN', 'IN_REVIEW') ORDER BY r.created_at, r.id LIMIT 100`, [ctx.tenantId]);
  }

  async startReview(ctx: Ctx, id: string): Promise<void> {
    await withTx(this.pool, async (c) => {
      const request = await one(c, `UPDATE privacy_requests SET status = 'IN_REVIEW' WHERE tenant_id = $1 AND id = $2 AND status = 'OPEN' RETURNING id`, [ctx.tenantId, id]);
      if (!request) throw new DomainError('NOT_FOUND', 'No se encontró una solicitud abierta.');
      await audit(c, ctx, { action: 'privacy.review_started', objectType: 'privacy_request', objectId: id });
    });
  }

  async completeReview(ctx: Ctx, id: string): Promise<void> {
    await withTx(this.pool, async (c) => {
      const request = await one<{ type: RequestType; status: string }>(c,
        "SELECT type, status FROM privacy_requests WHERE tenant_id = $1 AND id = $2 AND status IN ('IN_REVIEW', 'COMPLETED') FOR UPDATE", [ctx.tenantId, id]);
      if (!request) throw new DomainError('NOT_FOUND', 'No se encontró una solicitud en revisión.');
      if (request.type === 'ERASURE') throw noErasure();
      if (request.status === 'COMPLETED') return;
      if (request.type !== 'RECTIFICATION' && !await one(c,
        "SELECT 1 FROM audit_events WHERE tenant_id = $1 AND action = 'privacy.subject_export_prepared' AND object_type = 'privacy_request' AND object_id = $2", [ctx.tenantId, id])) {
        throw new DomainError('CONFLICT', 'Prepará la exportación del paciente antes de cerrar la solicitud.');
      }
      await c.query("UPDATE privacy_requests SET status = 'COMPLETED' WHERE tenant_id = $1 AND id = $2", [ctx.tenantId, id]);
      await audit(c, ctx, { action: 'privacy.review_completed', objectType: 'privacy_request', objectId: id, metadata: { type: request.type } });
    });
  }

  async prepareSubjectExport(ctx: Ctx, id: string) {
    return withTx(this.pool, async (c) => {
      const data = await one<{ patient: object; appointments: object[]; consents: object[] }>(c,
        `SELECT jsonb_build_object('id', p.id, 'full_name', p.full_name, 'phone_e164', p.phone_e164,
                  'privacy_status', p.privacy_status, 'opt_out', p.opt_out) AS patient,
                COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.start_at, a.id) FROM (
                  SELECT id, clinic_id, professional_id, service_id, status, start_at, end_at, created_at, cancelled_at
                    FROM appointments WHERE tenant_id = p.tenant_id AND patient_id = p.id) a), '[]'::jsonb) AS appointments,
                COALESCE((SELECT jsonb_agg(to_jsonb(g) - 'id' ORDER BY g.recorded_at, g.id) FROM (
                  SELECT purpose, version, source, granted, recorded_at, id
                    FROM consent_records WHERE tenant_id = p.tenant_id AND patient_id = p.id) g), '[]'::jsonb) AS consents
           FROM privacy_requests r JOIN patients p ON p.tenant_id = r.tenant_id AND p.id::text = r.subject_ref
          WHERE r.tenant_id = $1 AND r.id = $2 AND r.status = 'IN_REVIEW' AND r.type IN ('ACCESS', 'EXPORT') FOR SHARE OF r`, [ctx.tenantId, id]);
      if (!data) throw new DomainError('NOT_FOUND', 'No se encontró una solicitud de acceso o exportación en revisión.');
      await audit(c, ctx, { action: 'privacy.subject_export_prepared', objectType: 'privacy_request', objectId: id });
      return { schemaVersion: 1, requestId: id, ...data };
    });
  }

  async optOut(ctx: Ctx, patientId: string) {
    const patient = await one<{ optOut: boolean }>(this.pool,
      'SELECT opt_out AS "optOut" FROM patients WHERE tenant_id = $1 AND id = $2', [ctx.tenantId, patientId]);
    if (!patient) throw new DomainError('NOT_FOUND', 'No se encontró el paciente.');
    return patient;
  }

  async setOptOut(ctx: Ctx, patientId: string, optOut: boolean): Promise<void> {
    await withTx(this.pool, async (c) => {
      const patient = await one<{ opt_out: boolean }>(c, 'SELECT opt_out FROM patients WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [ctx.tenantId, patientId]);
      if (!patient) throw new DomainError('NOT_FOUND', 'No se encontró el paciente.');
      if (patient.opt_out === optOut) return;
      await c.query('UPDATE patients SET opt_out = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2', [ctx.tenantId, patientId, optOut]);
      if (optOut) await recordWhatsAppConsent(c, ctx, patientId, false, 'STAFF_OPT_OUT');
      await audit(c, ctx, { action: 'patient.automation_preference_updated', objectType: 'patient', objectId: patientId, metadata: { optOut } });
    });
  }

  async whatsappConsent(ctx: Ctx, patientId: string) {
    const preference = await one<{ granted: boolean; source: string | null; version: string | null; recordedAt: Date | null; optOut: boolean }>(this.pool,
      `SELECT COALESCE(g.granted AND NOT p.opt_out, false) AS granted, g.source, g.version, g.recorded_at AS "recordedAt", p.opt_out AS "optOut"
         FROM patients p LEFT JOIN current_whatsapp_consents g ON (g.tenant_id, g.patient_id) = (p.tenant_id, p.id)
        WHERE p.tenant_id = $1 AND p.id = $2`, [ctx.tenantId, patientId]);
    if (!preference) throw new DomainError('NOT_FOUND', 'No se encontró el paciente.');
    return preference;
  }

  async setWhatsAppConsent(ctx: Ctx, patientId: string, source: WhatsAppConsentSource): Promise<void> {
    await withTx(this.pool, async (c) => {
      const patient = await one<{ opt_out: boolean }>(c, 'SELECT opt_out FROM patients WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [ctx.tenantId, patientId]);
      if (!patient) throw new DomainError('NOT_FOUND', 'No se encontró el paciente.');
      const latest = await one<{ granted: boolean; source: string; version: string }>(c,
        'SELECT granted, source, version FROM current_whatsapp_consents WHERE tenant_id = $1 AND patient_id = $2', [ctx.tenantId, patientId]);
      if (!patient.opt_out && latest?.granted && latest.source === source && latest.version === whatsappPolicyVersion) return;
      if (patient.opt_out) await c.query('UPDATE patients SET opt_out = false, updated_at = now() WHERE tenant_id = $1 AND id = $2', [ctx.tenantId, patientId]);
      await recordWhatsAppConsent(c, ctx, patientId, true, source);
    });
  }

  /** Purges processed webhook payloads in bounded batches, keeping the event keys for deduplication. */
  async purgeProcessedWebhookPayloads(tenantId?: string) {
    const result = await this.pool.query(`UPDATE inbox_events SET payload = '{}'::jsonb WHERE id IN (
      SELECT id FROM inbox_events WHERE status = 'DONE' AND processed_at <= now() - interval '7 days' AND payload <> '{}'::jsonb
        AND ($1::uuid IS NULL OR tenant_id = $1)
      ORDER BY processed_at LIMIT 500 FOR UPDATE SKIP LOCKED
    )`, [tenantId ?? null]);
    return result.rowCount ?? 0;
  }
}
