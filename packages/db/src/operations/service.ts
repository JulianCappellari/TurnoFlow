import { DomainError } from '@turnoflow/domain';
import type { Pool } from 'pg';
import { audit, type Ctx } from '../scheduling/service.ts';
import { one, rows, withTx } from '../tx.ts';

export class OperationsService {
  constructor(private readonly pool: Pool) {}

  async summary(ctx: Ctx, hours: number) {
    return one(this.pool, `SELECT
      (SELECT COALESCE(jsonb_object_agg(status, total), '{}'::jsonb) FROM
        (SELECT status, count(*)::int AS total FROM appointments WHERE tenant_id = $1
          AND start_at >= now() - make_interval(hours => $2) AND start_at <= now() GROUP BY status) a) AS appointments,
      (SELECT COALESCE(jsonb_object_agg(mode, total), '{}'::jsonb) FROM
        (SELECT mode, count(*)::int AS total FROM conversations WHERE tenant_id = $1 GROUP BY mode) c) AS conversations,
      (SELECT count(*)::int FROM inbox_events WHERE tenant_id = $1 AND status = 'PENDING') AS "inboxPending",
      (SELECT count(*)::int FROM inbox_events WHERE tenant_id = $1 AND status = 'DEAD') AS "inboxDead",
      (SELECT count(*)::int FROM outbox_events WHERE tenant_id = $1 AND dispatched_at IS NULL
        AND type IN ('message.send_requested','agent.inbound')) AS "outboxPending",
      (SELECT min(created_at) FROM outbox_events WHERE tenant_id = $1 AND dispatched_at IS NULL
        AND type IN ('message.send_requested','agent.inbound')) AS "oldestOutgoing",
      (SELECT count(*)::int FROM messages WHERE tenant_id = $1 AND delivery_status = 'FAILED'
        AND created_at >= now() - make_interval(hours => $2)) AS "failedMessages",
      (SELECT count(*)::int FROM messages WHERE tenant_id = $1 AND delivery_status = 'SUPPRESSED'
        AND created_at >= now() - make_interval(hours => $2)) AS "suppressedMessages",
      (SELECT count(*)::int FROM agent_runs WHERE tenant_id = $1 AND status = 'FAILED'
        AND created_at >= now() - make_interval(hours => $2)) AS "failedAgentRuns",
      (SELECT count(*)::int FROM booking_holds WHERE tenant_id = $1 AND status = 'ACTIVE'
        AND expires_at <= now() - interval '1 minute') AS "overdueHolds"`, [ctx.tenantId, hours]);
  }

  async status(ctx: Ctx) {
    return rows<{ id: string; name: string; agentEnabled: boolean; agentPaused: boolean }>(this.pool,
      `SELECT id, name, agent_enabled AS "agentEnabled", agent_paused AS "agentPaused" FROM clinics WHERE tenant_id = $1 AND status = 'ACTIVE' ORDER BY name`, [ctx.tenantId]);
  }

  async setAgent(ctx: Ctx, clinicId: string, enabled: boolean): Promise<void> {
    await withTx(this.pool, async (c) => {
      const clinic = await one<{ agent_enabled: boolean; agent_paused: boolean }>(c,
        `SELECT agent_enabled, agent_paused FROM clinics WHERE tenant_id = $1 AND id = $2 AND status = 'ACTIVE' FOR UPDATE`, [ctx.tenantId, clinicId]);
      if (!clinic) throw new DomainError('NOT_FOUND', 'No se encontró la sede.');
      if (clinic.agent_enabled === enabled && clinic.agent_paused !== enabled) return;
      await c.query('UPDATE clinics SET agent_enabled = $3, agent_paused = NOT $3, updated_at = now() WHERE tenant_id = $1 AND id = $2', [ctx.tenantId, clinicId, enabled]);
      if (!enabled) {
        // A reply assembled against an older conversation version can no longer be written or delivered.
        await c.query(`UPDATE conversations SET mode = 'HUMAN_PENDING', escalation_reason = 'Asistente pausado',
          version = version + 1, updated_at = now() WHERE tenant_id = $1 AND clinic_id = $2 AND mode = 'BOT'`, [ctx.tenantId, clinicId]);
      }
      await audit(c, ctx, { action: 'clinic.agent_toggled', objectType: 'clinic', objectId: clinicId, metadata: { enabled } });
    });
  }

  async incidents(ctx: Ctx) {
    return rows<{ id: string; source: 'INBOX' | 'OUTBOX'; occurredAt: Date }>(this.pool,
      `SELECT * FROM (
        SELECT id, 'INBOX' AS source, processed_at AS "occurredAt" FROM inbox_events WHERE tenant_id = $1 AND status = 'DEAD'
        UNION ALL
        SELECT e.id, 'OUTBOX' AS source, e.dispatched_at AS "occurredAt" FROM outbox_events e
        JOIN messages m ON m.tenant_id = e.tenant_id AND m.id = e.aggregate_id AND m.delivery_status = 'FAILED'
        WHERE e.tenant_id = $1 AND e.type = 'message.send_requested' AND e.dispatched_at IS NOT NULL
      ) incidents ORDER BY "occurredAt" DESC NULLS LAST, id LIMIT 50`, [ctx.tenantId]);
  }

  async retryInbox(ctx: Ctx, id: string): Promise<void> {
    await withTx(this.pool, async (c) => {
      const event = await one(c, `UPDATE inbox_events SET status = 'PENDING', attempts = 0, next_attempt_at = now(), processed_at = NULL, last_error = NULL
        WHERE tenant_id = $1 AND id = $2 AND status = 'DEAD' AND payload ->> 'kind' IN ('message', 'status') RETURNING id`, [ctx.tenantId, id]);
      if (!event) throw new DomainError('NOT_FOUND', 'No se encontró un evento pendiente de reintento.');
      await audit(c, ctx, { action: 'inbox_event.retried', objectType: 'inbox_event', objectId: id });
    });
  }

  async budget(ctx: Ctx) {
    return one<{ budgetUsdMicros: string | null; spentUsdMicros: string; modelCalls: string; period: string }>(this.pool,
      `SELECT t.monthly_budget_usd_micros AS "budgetUsdMicros", COALESCE(sum(u.cost_usd_micros), 0)::text AS "spentUsdMicros",
        COALESCE(sum(u.units) FILTER (WHERE u.provider = 'mock'), 0)::text AS "modelCalls", to_char(now() AT TIME ZONE 'UTC','YYYY-MM') AS period
        FROM tenants t LEFT JOIN usage_ledger u ON t.id = u.tenant_id AND u.period = to_char(now() AT TIME ZONE 'UTC','YYYY-MM')
        WHERE t.id = $1 GROUP BY t.id`, [ctx.tenantId]);
  }

  async setBudget(ctx: Ctx, micros: number | null): Promise<void> {
    await withTx(this.pool, async (c) => {
      const result = await c.query('UPDATE tenants SET monthly_budget_usd_micros = $2, updated_at = now() WHERE id = $1', [ctx.tenantId, micros]);
      if (!result.rowCount) throw new DomainError('NOT_FOUND', 'No se encontró la clínica.');
      await audit(c, ctx, { action: 'tenant.budget_updated', objectType: 'tenant', objectId: ctx.tenantId });
    });
  }

  async alerts(ctx: Ctx) {
    return rows<{ id: string; kind: string; openedAt: Date }>(this.pool,
      'SELECT id, kind, opened_at AS "openedAt" FROM operation_alerts WHERE tenant_id = $1 AND resolved_at IS NULL ORDER BY opened_at, id', [ctx.tenantId]);
  }

  /** Persist each alert once until its condition clears. Multiple workers can run this safely. */
  async refreshAlerts(tenantId?: string): Promise<void> {
    await withTx(this.pool, async (c) => {
      const lock = await one<{ acquired: boolean }>(c, 'SELECT pg_try_advisory_xact_lock(727002) AS acquired');
      if (!lock?.acquired) return;
      await c.query(`WITH active AS (SELECT id, monthly_budget_usd_micros AS budget FROM tenants WHERE status = 'ACTIVE' AND ($1::uuid IS NULL OR id = $1)),
        spend AS (SELECT a.id, a.budget, COALESCE(sum(u.cost_usd_micros),0) AS spent FROM active a LEFT JOIN usage_ledger u
          ON u.tenant_id = a.id AND u.period = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM') WHERE a.budget IS NOT NULL GROUP BY a.id, a.budget),
        conditions(tenant_id, kind) AS (
          SELECT e.tenant_id, 'INBOX_DEAD' FROM inbox_events e JOIN active a ON a.id = e.tenant_id WHERE e.status = 'DEAD' GROUP BY e.tenant_id
          UNION ALL SELECT e.tenant_id, 'INBOX_BACKLOG' FROM inbox_events e JOIN active a ON a.id = e.tenant_id WHERE e.status = 'PENDING' GROUP BY e.tenant_id HAVING count(*) >= 50
          UNION ALL SELECT e.tenant_id, 'OUTBOX_STALLED' FROM outbox_events e JOIN active a ON a.id = e.tenant_id
            WHERE e.type IN ('agent.inbound','message.send_requested') AND e.dispatched_at IS NULL AND e.created_at <= now() - interval '5 minutes' GROUP BY e.tenant_id
          UNION ALL SELECT h.tenant_id, 'HOLDS_OVERDUE' FROM booking_holds h JOIN active a ON a.id = h.tenant_id
            WHERE h.status = 'ACTIVE' AND h.expires_at <= now() - interval '1 minute' GROUP BY h.tenant_id
          UNION ALL SELECT s.id, 'BUDGET_' || p.percent FROM spend s CROSS JOIN (VALUES (50),(80),(100)) p(percent)
            WHERE s.spent * 100 >= s.budget::numeric * p.percent
        ), closed AS (
          UPDATE operation_alerts o SET resolved_at = now() WHERE o.resolved_at IS NULL AND ($1::uuid IS NULL OR o.tenant_id = $1)
          AND NOT EXISTS (SELECT 1 FROM conditions c WHERE c.tenant_id = o.tenant_id AND c.kind = o.kind)
        ) INSERT INTO operation_alerts (tenant_id, kind) SELECT tenant_id, kind FROM conditions
          ON CONFLICT (tenant_id, kind) WHERE resolved_at IS NULL DO NOTHING`, [tenantId ?? null]);
    });
  }
}
