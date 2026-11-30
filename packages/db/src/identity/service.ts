import { DomainError } from '@turnoflow/domain';
import type { Pool } from 'pg';
import { audit, type Ctx } from '../scheduling/service.ts';
import { newToken, one, pgCode, rows, sha256, withTx, type Queryable } from '../tx.ts';
import { hasSupportGrant } from './support.ts';

export type StaffRole = 'owner' | 'admin_clinic' | 'receptionist' | 'practitioner' | 'support_limited';
export type InvitedRole = Exclude<StaffRole, 'owner' | 'support_limited'>;
export interface StaffIdentity { subject: string; email: string; mfa: boolean; expiresAt: Date }
export interface StaffSession { userId: string; tenantId: string; role: StaffRole; professionalId: string | null }

export class IdentityService {
  constructor(private readonly pool: Pool) {}

  async memberships(subject: string, mfa = false) {
    return rows<{ tenantId: string; name: string }>(this.pool,
      `SELECT m.tenant_id AS "tenantId", t.name FROM memberships m
       JOIN users u ON u.id = m.user_id JOIN tenants t ON t.id = m.tenant_id
       WHERE u.external_auth_id = $1 AND u.status = 'ACTIVE' AND t.status = 'ACTIVE'
         AND m.status = 'ACTIVE' AND (m.role <> 'support_limited' OR ($2 AND ${hasSupportGrant}))
       ORDER BY t.name, t.id`, [subject, mfa]);
  }

  async openSession(identity: StaffIdentity, tenantId: string): Promise<{ token: string; expiresAt: Date }> {
    const token = newToken();
    const row = await one<{ expiresAt: Date }>(this.pool,
      `INSERT INTO staff_sessions (token_hash, tenant_id, user_id, session_epoch, mfa, expires_at)
       SELECT $1, m.tenant_id, m.user_id, m.session_epoch, $4, LEAST($5, now() + interval '1 hour')
       FROM memberships m JOIN users u ON u.id = m.user_id JOIN tenants t ON t.id = m.tenant_id
       WHERE m.tenant_id = $2 AND u.external_auth_id = $3 AND m.status = 'ACTIVE'
         AND t.status = 'ACTIVE' AND u.status = 'ACTIVE'
         AND (m.role NOT IN ('owner', 'admin_clinic', 'support_limited') OR $4) AND $5 > now()
         AND (m.role <> 'support_limited' OR ${hasSupportGrant})
       RETURNING expires_at AS "expiresAt"`, [sha256(token), tenantId, identity.subject, identity.mfa, identity.expiresAt]);
    if (!row) throw new DomainError('FORBIDDEN', 'Acceso no habilitado. Verificá tu clínica y el segundo factor.');
    return { token, expiresAt: row.expiresAt };
  }

  async resolve(token: string): Promise<StaffSession | undefined> {
    return one<StaffSession>(this.pool,
      `SELECT s.user_id AS "userId", s.tenant_id AS "tenantId", m.role, p.id AS "professionalId"
       FROM staff_sessions s
       JOIN memberships m ON (m.tenant_id, m.user_id) = (s.tenant_id, s.user_id)
       JOIN users u ON u.id = s.user_id JOIN tenants t ON t.id = s.tenant_id
       LEFT JOIN professionals p ON p.tenant_id = s.tenant_id AND p.user_id = s.user_id AND p.active
       WHERE s.token_hash = $1 AND s.expires_at > now() AND m.session_epoch = s.session_epoch
         AND m.status = 'ACTIVE' AND u.status = 'ACTIVE' AND t.status = 'ACTIVE'
         AND (m.role NOT IN ('owner', 'admin_clinic', 'support_limited') OR s.mfa)
         AND (m.role <> 'support_limited' OR ${hasSupportGrant})`, [sha256(token)]);
  }

  async close(token: string): Promise<void> {
    await this.pool.query('DELETE FROM staff_sessions WHERE token_hash = $1', [sha256(token)]);
  }

  async purgeExpiredSessions(): Promise<void> {
    await this.pool.query('DELETE FROM staff_sessions WHERE expires_at <= now()');
  }

  async invite(ctx: Ctx, actorRole: StaffRole, email: string, role: InvitedRole) {
    if ((actorRole !== 'owner' && actorRole !== 'admin_clinic') || (role === 'admin_clinic' && actorRole !== 'owner')) {
      throw new DomainError('FORBIDDEN', 'Tu rol no puede invitar a esa persona.');
    }
    return withTx(this.pool, async (c) => {
      const actor = await one(c, `SELECT 1 FROM memberships WHERE tenant_id = $1 AND user_id = $2
        AND role = $3 AND status = 'ACTIVE' FOR SHARE`, [ctx.tenantId, ctx.actor.id, actorRole]);
      if (!actor) throw new DomainError('FORBIDDEN', 'Tu acceso ya no permite invitar a otras personas.');
      const token = newToken();
      const invite = (await one<{ id: string; expiresAt: Date }>(c,
        `INSERT INTO staff_invitations (tenant_id, email, role, token_hash, created_by)
         VALUES ($1,$2,$3,$4,$5) RETURNING id, expires_at AS "expiresAt"`,
        [ctx.tenantId, email.toLowerCase(), role, sha256(token), ctx.actor.id]))!;
      await audit(c, ctx, { action: 'staff.invited', objectType: 'invitation', objectId: invite.id });
      return { ...invite, token };
    });
  }

  async accept(identity: StaffIdentity, token: string): Promise<void> {
    await withTx(this.pool, async (c) => {
      const invite = await one<{ id: string; tenant_id: string; role: InvitedRole }>(c,
        `UPDATE staff_invitations i SET used_at = now()
         FROM tenants t, memberships creator
         WHERE i.token_hash = $1 AND i.email = $2 AND i.used_at IS NULL AND i.expires_at > now()
           AND t.id = i.tenant_id AND t.status = 'ACTIVE'
           AND creator.tenant_id = i.tenant_id AND creator.user_id = i.created_by AND creator.status = 'ACTIVE'
           AND (creator.role = 'owner' OR (creator.role = 'admin_clinic' AND i.role <> 'admin_clinic'))
           AND (i.role <> 'admin_clinic' OR $3)
         RETURNING i.id, i.tenant_id, i.role`, [sha256(token), identity.email.toLowerCase(), identity.mfa]);
      if (!invite) throw new DomainError('VALIDATION', 'La invitación venció, ya se usó o no corresponde a esta cuenta y su nivel de acceso.');
      await c.query(`INSERT INTO users (external_auth_id, email) VALUES ($1,$2) ON CONFLICT DO NOTHING`,
        [identity.subject, identity.email.toLowerCase()]);
      const user = await one<{ id: string }>(c,
        `SELECT id FROM users WHERE external_auth_id = $1 AND lower(email) = $2 AND status = 'ACTIVE'`,
        [identity.subject, identity.email.toLowerCase()]);
      if (!user) throw new DomainError('CONFLICT', 'La identidad no coincide con la cuenta existente.');
      const member = await one(c,
        `INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1,$2,$3)
         ON CONFLICT (tenant_id, user_id) DO UPDATE SET role = EXCLUDED.role, status = 'ACTIVE',
         session_epoch = memberships.session_epoch + 1 WHERE memberships.status = 'REVOKED' AND memberships.role <> 'owner'
         RETURNING user_id`, [invite.tenant_id, user.id, invite.role]);
      if (!member) throw new DomainError('CONFLICT', 'La cuenta ya tiene acceso a esta clínica.');
      await audit(c, { tenantId: invite.tenant_id, actor: { type: 'user', id: user.id } },
        { action: 'staff.joined', objectType: 'invitation', objectId: invite.id });
    });
  }

  async revoke(ctx: Ctx, actorRole: StaffRole, userId: string): Promise<void> {
    if (actorRole !== 'owner' && actorRole !== 'admin_clinic') throw new DomainError('FORBIDDEN', 'Tu rol no puede revocar accesos.');
    await withTx(this.pool, async (c) => {
      const member = await one(c, `UPDATE memberships SET status = 'REVOKED', session_epoch = session_epoch + 1
        WHERE tenant_id = $1 AND user_id = $2 AND role <> 'owner' AND user_id <> $3
          AND ($4 = 'owner' OR role NOT IN ('admin_clinic', 'support_limited')) AND status = 'ACTIVE' RETURNING user_id`,
      [ctx.tenantId, userId, ctx.actor.id, actorRole]);
      if (!member) throw new DomainError('NOT_FOUND', 'No se encontró un acceso que puedas revocar.');
      await c.query('UPDATE professionals SET user_id = NULL WHERE tenant_id = $1 AND user_id = $2', [ctx.tenantId, userId]);
      await c.query('DELETE FROM staff_sessions WHERE tenant_id = $1 AND user_id = $2', [ctx.tenantId, userId]);
      await c.query('UPDATE access_grants SET revoked_at = now() WHERE tenant_id = $1 AND user_id = $2 AND revoked_at IS NULL', [ctx.tenantId, userId]);
      await audit(c, ctx, { action: 'staff.revoked', objectType: 'membership', objectId: userId });
    });
  }

  async list(ctx: Ctx) {
    return rows<{ userId: string; email: string; role: StaffRole; status: string }>(this.pool,
      `SELECT m.user_id AS "userId", u.email, m.role, m.status FROM memberships m
       JOIN users u ON u.id = m.user_id WHERE m.tenant_id = $1 ORDER BY u.email`, [ctx.tenantId]);
  }

  async linkProfessional(ctx: Ctx, professionalId: string, userId: string | null): Promise<void> {
    await withTx(this.pool, async (c) => {
      const result = await c.query(`UPDATE professionals p SET user_id = $3
        WHERE p.tenant_id = $1 AND p.id = $2 AND ($3::uuid IS NULL OR EXISTS (
          SELECT 1 FROM memberships m WHERE m.tenant_id = $1 AND m.user_id = $3
          AND m.role = 'practitioner' AND m.status = 'ACTIVE'))`, [ctx.tenantId, professionalId, userId]);
      if (!result.rowCount) throw new DomainError('NOT_FOUND', 'No se encontró el profesional o el acceso en esta clínica.');
      await audit(c, ctx, { action: 'staff.professional_linked', objectType: 'professional', objectId: professionalId });
    }).catch((e: unknown) => {
      if ((e as { code?: string }).code === '23505') throw new DomainError('CONFLICT', 'La cuenta ya está vinculada a otro profesional.');
      throw e;
    });
  }

  async bootstrapOwner(tenantId: string, subject: string, email: string): Promise<void> {
    await withTx(this.pool, async (c) => {
      const tenant = await one(c, `SELECT id FROM tenants WHERE id = $1 AND status = 'ACTIVE' FOR UPDATE`, [tenantId]);
      if (!tenant) throw new DomainError('NOT_FOUND', 'No se encontró una clínica activa.');
      const owner = await one(c, `SELECT 1 FROM memberships WHERE tenant_id = $1 AND role = 'owner'`, [tenantId]);
      if (owner) throw new DomainError('CONFLICT', 'La clínica ya tiene titular.');
      await this.addOwner(c, tenantId, subject, email);
    });
  }

  async bootstrapTenant(slug: string, name: string, subject: string, email: string): Promise<{ id: string }> {
    try {
      return await withTx(this.pool, async (c) => {
        const tenant = (await one<{ id: string }>(c, `INSERT INTO tenants (slug, name, status) VALUES ($1,$2,'ACTIVE') RETURNING id`, [slug, name]))!;
        await this.addOwner(c, tenant.id, subject, email);
        return tenant;
      });
    } catch (e) {
      if (pgCode(e) === '23505') throw new DomainError('CONFLICT', 'Ya existe una clínica con ese identificador.');
      throw e;
    }
  }

  private async addOwner(c: Queryable, tenantId: string, subject: string, email: string) {
    await c.query('INSERT INTO users (external_auth_id, email) VALUES ($1, $2) ON CONFLICT DO NOTHING', [subject, email.toLowerCase()]);
    const user = await one<{ id: string }>(c, `SELECT id FROM users WHERE external_auth_id = $1 AND lower(email) = $2 AND status = 'ACTIVE'`,
      [subject, email.toLowerCase()]);
    if (!user) throw new DomainError('CONFLICT', 'La identidad no coincide con la cuenta existente.');
    await c.query(`INSERT INTO memberships (tenant_id, user_id, role) VALUES ($1,$2,'owner')`, [tenantId, user.id]);
    await audit(c, { tenantId, actor: { type: 'system' } }, { action: 'staff.owner_bootstrapped', objectType: 'membership', objectId: user.id });
  }
}
