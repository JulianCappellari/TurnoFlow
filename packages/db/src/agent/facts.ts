import type { Pool } from 'pg';
import { DomainError } from '@turnoflow/domain';
import { audit, type Ctx } from '../scheduling/service.ts';
import { one, rows, withTx, type Queryable } from '../tx.ts';

export async function approvedAddress(pool: Pool, tenantId: string, clinicId: string, now: Date) {
  const fact = await one<{ body: string }>(pool, `SELECT body FROM clinic_facts WHERE tenant_id = $1 AND clinic_id = $2
    AND topic = 'direccion' AND approved_at <= $3 AND (valid_to IS NULL OR valid_to > $3) ORDER BY approved_at DESC LIMIT 1`, [tenantId, clinicId, now]);
  return fact?.body;
}

export class ClinicFactsService {
  constructor(private readonly pool: Pool) {}

  private async lockClinic(c: Queryable, ctx: Ctx, clinicId: string) {
    if (!await one(c, 'SELECT id FROM clinics WHERE tenant_id = $1 AND id = $2 AND status = \'ACTIVE\' FOR UPDATE', [ctx.tenantId, clinicId])) {
      throw new DomainError('NOT_FOUND', 'No se encontró la sede.');
    }
  }

  async address(ctx: Ctx, clinicId: string) {
    const result = await rows<{ id: string; body: string; published: boolean }>(this.pool,
      `SELECT id, body, approved_at IS NOT NULL AS published FROM clinic_facts WHERE tenant_id = $1 AND clinic_id = $2
       AND topic = 'direccion' AND (approved_at IS NULL OR valid_to IS NULL)`, [ctx.tenantId, clinicId]);
    return { draft: result.find((r) => !r.published) ?? null, published: result.find((r) => r.published) ?? null };
  }

  async saveAddress(ctx: Ctx, clinicId: string, body: string) {
    return withTx(this.pool, async (c) => {
      await this.lockClinic(c, ctx, clinicId);
      // Give each saved draft a fresh ID. A stale tab cannot approve a replacement it has never seen.
      await c.query(`DELETE FROM clinic_facts WHERE tenant_id = $1 AND clinic_id = $2 AND topic = 'direccion' AND approved_at IS NULL`, [ctx.tenantId, clinicId]);
      const fact = (await one<{ id: string }>(c, `INSERT INTO clinic_facts (tenant_id, clinic_id, topic, body)
        VALUES ($1,$2,'direccion',$3) RETURNING id`, [ctx.tenantId, clinicId, body]))!;
      await audit(c, ctx, { action: 'clinic_fact.drafted', objectType: 'clinic_fact', objectId: fact.id });
      return fact;
    });
  }

  async publishAddress(ctx: Ctx, clinicId: string, draftId: string) {
    await withTx(this.pool, async (c) => {
      await this.lockClinic(c, ctx, clinicId);
      const { at } = (await one<{ at: Date }>(c, 'SELECT clock_timestamp() AS at'))!;
      await c.query(`UPDATE clinic_facts SET valid_to = $3 WHERE tenant_id = $1 AND clinic_id = $2 AND topic = 'direccion'
        AND approved_at IS NOT NULL AND valid_to IS NULL`, [ctx.tenantId, clinicId, at]);
      const fact = await one(c, `UPDATE clinic_facts SET approved_by = $4, approved_at = $5
        WHERE tenant_id = $1 AND clinic_id = $2 AND id = $3 AND topic = 'direccion' AND approved_at IS NULL RETURNING id`,
      [ctx.tenantId, clinicId, draftId, ctx.actor.id, at]);
      if (!fact) throw new DomainError('NOT_FOUND', 'El borrador cambió. Revisá la versión actual antes de publicar.');
      await audit(c, ctx, { action: 'clinic_fact.published', objectType: 'clinic_fact', objectId: draftId });
    });
  }

  async withdrawAddress(ctx: Ctx, clinicId: string, id: string) {
    await withTx(this.pool, async (c) => {
      await this.lockClinic(c, ctx, clinicId);
      const fact = await one(c, `UPDATE clinic_facts SET valid_to = clock_timestamp() WHERE tenant_id = $1 AND clinic_id = $2
        AND id = $3 AND topic = 'direccion' AND approved_at IS NOT NULL AND valid_to IS NULL RETURNING id`, [ctx.tenantId, clinicId, id]);
      if (!fact) throw new DomainError('NOT_FOUND', 'La dirección publicada cambió.');
      await audit(c, ctx, { action: 'clinic_fact.withdrawn', objectType: 'clinic_fact', objectId: id });
    });
  }
}
