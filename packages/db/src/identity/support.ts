import { DomainError } from '@turnoflow/domain';
import type { Pool, PoolClient } from 'pg';
import { audit, type Ctx } from '../scheduling/service.ts';
import { one, rows, withTx } from '../tx.ts';

export const hasSupportGrant = `EXISTS (SELECT 1 FROM access_grants g WHERE g.tenant_id = m.tenant_id
  AND g.user_id = m.user_id AND g.revoked_at IS NULL AND g.expires_at > now())`;

export class SupportService {
  constructor(private readonly pool: Pool) {}

  async provision(tenantId: string, subject: string, email: string): Promise<void> {
    await withTx(this.pool, async (c) => {
      await c.query('INSERT INTO users (external_auth_id, email) VALUES ($1,$2) ON CONFLICT DO NOTHING', [subject, email.toLowerCase()]);
      const operator = await one<{ id: string }>(c, `SELECT id FROM users WHERE external_auth_id = $1 AND lower(email) = $2 AND status = 'ACTIVE'`, [subject, email.toLowerCase()]);
      if (!operator) throw new DomainError('CONFLICT', 'La identidad no coincide con la cuenta existente.');
      const membership = await one(c, `INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1,$2,'support_limited')
        ON CONFLICT (tenant_id, user_id) DO NOTHING RETURNING user_id`, [tenantId, operator.id]);
      if (!membership) throw new DomainError('CONFLICT', 'La cuenta ya tiene una membresía.');
      await audit(c, { tenantId, actor: { type: 'system' } }, { action: 'support.provisioned', objectType: 'membership', objectId: operator.id });
    });
  }

  private async lockOwner(c: PoolClient, ctx: Ctx) {
    const owner = await one(c, `SELECT 1 FROM memberships WHERE tenant_id = $1 AND user_id = $2
      AND role = 'owner' AND status = 'ACTIVE' FOR SHARE`, [ctx.tenantId, ctx.actor.id]);
    if (!owner) throw new DomainError('FORBIDDEN', 'Solo la persona titular puede conceder acceso a soporte.');
  }

  async list(ctx: Ctx) {
    return rows<{ userId: string; email: string; expiresAt: Date | null }>(this.pool,
      `SELECT u.id AS "userId", u.email, g.expires_at AS "expiresAt" FROM memberships m JOIN users u ON u.id = m.user_id
       LEFT JOIN access_grants g ON g.tenant_id = m.tenant_id AND g.user_id = m.user_id AND g.revoked_at IS NULL AND g.expires_at > now()
       WHERE m.tenant_id = $1 AND m.role = 'support_limited' AND m.status = 'ACTIVE' AND u.status = 'ACTIVE' ORDER BY u.email`, [ctx.tenantId]);
  }

  async grant(ctx: Ctx, userId: string, minutes: number) {
    return withTx(this.pool, async (c) => {
      await this.lockOwner(c, ctx);
      const member = await one(c, `UPDATE memberships SET session_epoch = session_epoch + 1
        WHERE tenant_id = $1 AND user_id = $2 AND role = 'support_limited' AND status = 'ACTIVE' RETURNING user_id`, [ctx.tenantId, userId]);
      if (!member) throw new DomainError('NOT_FOUND', 'No se encontró una cuenta habilitada de soporte.');
      await c.query(`UPDATE access_grants SET revoked_at = now() WHERE tenant_id = $1 AND user_id = $2 AND revoked_at IS NULL`, [ctx.tenantId, userId]);
      const grant = (await one<{ id: string; expiresAt: Date }>(c, `INSERT INTO access_grants (tenant_id, user_id, granted_by, expires_at)
        VALUES ($1,$2,$3,now() + make_interval(mins => $4)) RETURNING id, expires_at AS "expiresAt"`, [ctx.tenantId, userId, ctx.actor.id, minutes]))!;
      await audit(c, ctx, { action: 'support.granted', objectType: 'access_grant', objectId: grant.id, metadata: { minutes } });
      return grant;
    });
  }

  async revoke(ctx: Ctx, userId: string): Promise<void> {
    await withTx(this.pool, async (c) => {
      await this.lockOwner(c, ctx);
      const member = await one(c, `UPDATE memberships SET session_epoch = session_epoch + 1
        WHERE tenant_id = $1 AND user_id = $2 AND role = 'support_limited' AND status = 'ACTIVE' RETURNING user_id`, [ctx.tenantId, userId]);
      if (!member) throw new DomainError('NOT_FOUND', 'No se encontró una cuenta habilitada de soporte.');
      const grant = await one<{ id: string }>(c, `UPDATE access_grants SET revoked_at = now()
        WHERE tenant_id = $1 AND user_id = $2 AND revoked_at IS NULL AND expires_at > now() RETURNING id`, [ctx.tenantId, userId]);
      if (grant) await audit(c, ctx, { action: 'support.revoked', objectType: 'access_grant', objectId: grant.id });
    });
  }

  async health(ctx: Ctx) {
    return withTx(this.pool, async (c) => {
      const grant = await one<{ id: string }>(c, `SELECT g.id FROM access_grants g JOIN memberships m ON (m.tenant_id,m.user_id) = (g.tenant_id,g.user_id)
        WHERE g.tenant_id = $1 AND g.user_id = $2 AND g.revoked_at IS NULL AND g.expires_at > now()
          AND m.role = 'support_limited' AND m.status = 'ACTIVE' FOR SHARE OF m, g`, [ctx.tenantId, ctx.actor.id]);
      if (!grant) throw new DomainError('FORBIDDEN', 'El acceso temporal a soporte ya no está activo.');
      const metrics = await one<{ inboxPending: number; inboxDead: number; outgoingPending: number }>(c, `SELECT
        (SELECT count(*)::int FROM inbox_events WHERE tenant_id = $1 AND status = 'PENDING') AS "inboxPending",
        (SELECT count(*)::int FROM inbox_events WHERE tenant_id = $1 AND status = 'DEAD') AS "inboxDead",
        (SELECT count(*)::int FROM outbox_events WHERE tenant_id = $1 AND dispatched_at IS NULL
          AND type IN ('agent.inbound','message.send_requested')) AS "outgoingPending"`, [ctx.tenantId]);
      await audit(c, ctx, { action: 'support.health_viewed', objectType: 'access_grant', objectId: grant.id });
      return metrics!;
    });
  }
}
