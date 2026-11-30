import type { Pool, PoolClient, QueryResult } from 'pg';
import { DomainError } from '@turnoflow/domain';
import { audit, type Ctx } from '../scheduling/service.ts';
import { one, withTx } from '../tx.ts';

// Explicit administrative fields. Session material, free-form conversation content and internal queues are excluded.
const entities = [
  ['clinics', 'id, name, timezone, status, slot_step_min, booking_min_notice_min, cancellation_notice_min, max_booking_horizon_days, hold_ttl_min, created_at'],
  ['professionals', 'id, clinic_id, name, specialty, active, created_at'],
  ['services', 'id, name, duration_min, buffer_min, active'],
  ['schedules', 'id, professional_id, weekday, start_minute, end_minute'],
  ['schedule_exceptions', 'id, clinic_id, professional_id, kind, starts_at, ends_at'],
  ['patients', 'id, full_name, phone_e164, privacy_status, created_at'],
  ['appointments', 'id, clinic_id, patient_id, professional_id, service_id, status, start_at, end_at, occupied_until, created_at, cancelled_at'],
] as const;

export class TenantExportService {
  constructor(private readonly pool: Pool) {}

  async authorize(ctx: Ctx, allowed: boolean): Promise<void> {
    if (!allowed) {
      await audit(this.pool, ctx, { action: 'tenant_export.denied', objectType: 'tenant', objectId: ctx.tenantId });
      throw new DomainError('FORBIDDEN', 'Solo la persona titular puede descargar la exportación de la clínica.');
    }
    const granted = await withTx(this.pool, async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`tenant-export:${ctx.tenantId}`]);
      const count = await one<{ total: number }>(c, `SELECT count(*)::int AS total FROM audit_events
        WHERE tenant_id = $1 AND action = 'tenant_export.started' AND happened_at > now() - interval '1 hour'`, [ctx.tenantId]);
      const permitted = (count?.total ?? 0) < 3;
      await audit(c, ctx, { action: permitted ? 'tenant_export.started' : 'tenant_export.throttled', objectType: 'tenant', objectId: ctx.tenantId });
      return permitted;
    });
    if (!granted) throw new DomainError('RATE_LIMITED', 'Alcanzaste el máximo de exportaciones. Volvé a intentar en una hora.');
  }

  async *stream(ctx: Ctx): AsyncGenerator<string> {
    const c = await this.pool.connect();
    let failed = false;
    try {
      await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await c.query("SET LOCAL idle_in_transaction_session_timeout = '15s'");
      await c.query("SET LOCAL statement_timeout = '10s'");
      const header = await one<{ id: string; name: string; timezone: string; exported_at: Date }>(c,
        'SELECT id, name, timezone, now() AS exported_at FROM tenants WHERE id = $1', [ctx.tenantId]);
      if (!header) throw new DomainError('NOT_FOUND', 'No se encontró la clínica.');
      yield `{"schemaVersion":1,"tenant":${JSON.stringify(header)}`;
      for (const [entity, columns] of entities) {
        yield `,"${entity}":[`;
        let after: string | null = null;
        for (;;) {
          const batch: QueryResult<{ id: string }> = await c.query(`SELECT ${columns} FROM ${entity} WHERE tenant_id = $1
            AND ($2::uuid IS NULL OR id > $2) ORDER BY id LIMIT 250`, [ctx.tenantId, after]);
          if (!batch.rows.length) break;
          yield `${after ? ',' : ''}${batch.rows.map((row) => JSON.stringify(row)).join(',')}`;
          after = batch.rows.at(-1)!.id;
          if (batch.rows.length < 250) break;
        }
        yield ']';
      }
      yield ',"professional_services":[';
      yield* this.links(c, ctx.tenantId);
      await c.query('COMMIT');
      yield ']}';
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      await c.query('ROLLBACK').catch(() => { failed = true; });
      c.release(failed);
    }
  }

  private async *links(c: PoolClient, tenantId: string) {
    let cursor: { professional_id: string; service_id: string } | undefined;
    for (;;) {
      const batch = await c.query<{ professional_id: string; service_id: string }>(`SELECT professional_id, service_id
        FROM professional_services WHERE tenant_id = $1 AND ($2::uuid IS NULL OR (professional_id, service_id) > ($2, $3::uuid))
        ORDER BY professional_id, service_id LIMIT 250`, [tenantId, cursor?.professional_id ?? null, cursor?.service_id ?? null]);
      if (!batch.rows.length) return;
      yield `${cursor ? ',' : ''}${batch.rows.map((row) => JSON.stringify(row)).join(',')}`;
      cursor = batch.rows.at(-1)!;
      if (batch.rows.length < 250) return;
    }
  }
}
