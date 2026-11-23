import { DomainError } from '@turnoflow/domain';
import type { Pool } from 'pg';
import { audit, type Ctx } from '../scheduling/service.ts';
import { one, rows, withTx } from '../tx.ts';

export type RequestType = 'ACCESS' | 'RECTIFICATION' | 'ERASURE' | 'EXPORT';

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
      await audit(c, ctx, { action: 'patient.automation_preference_updated', objectType: 'patient', objectId: patientId, metadata: { optOut } });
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
