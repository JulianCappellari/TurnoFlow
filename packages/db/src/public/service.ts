import { randomUUID } from 'node:crypto';
import { DomainError } from '@turnoflow/domain';
import type { Pool } from 'pg';
import { normalizePhoneE164 } from '../directory/service.ts';
import { audit, SchedulingService, type Ctx } from '../scheduling/service.ts';
import { isUuid, one, pgCode, rows, withTx } from '../tx.ts';

const MAX_PENDING_PER_CLINIC = 200;
const MAX_PENDING_PER_PHONE = 3;
const MAX_RECENT_PER_ORIGIN = 10;
const need = (id: unknown, what: string): string => { if (!isUuid(id)) throw new DomainError('NOT_FOUND', `No se encontró ${what}.`); return id; };

export interface BookingRequestRow { id: string; serviceName: string; professionalName: string; startsAt: Date; fullName: string; phone: string; createdAt: Date }

/**
 * Public "Pedí tu turno": the tenant is derived from the clinic, never from the caller. Availability is the same engine as the
 * panel. A submission stores a pending request only. Reception verifies the contact before accepting a request.
 */
export class PublicBookingService {
  private readonly scheduling: SchedulingService;
  constructor(private readonly pool: Pool) { this.scheduling = new SchedulingService(pool); }

  private async open(clinicIdRaw: string): Promise<{ tenantId: string; clinicId: string; name: string; timezone: string }> {
    const c = await one<{ tenant_id: string; id: string; name: string; timezone: string }>(this.pool,
      `SELECT k.tenant_id, k.id, k.name, k.timezone FROM clinics k JOIN tenants t ON t.id = k.tenant_id
        WHERE k.id = $1 AND k.status = 'ACTIVE' AND t.status = 'ACTIVE' AND k.public_booking_enabled`, [need(clinicIdRaw, 'la sede')]);
    if (!c) throw new DomainError('NOT_FOUND', 'No se encontró la sede.');
    return { tenantId: c.tenant_id, clinicId: c.id, name: c.name, timezone: c.timezone };
  }
  private ctx(tenantId: string, now?: Date): Ctx { return { tenantId, actor: { type: 'system', id: 'public-form' }, correlationId: randomUUID(), ...(now ? { now } : {}) }; }

  async configure(ctx: Ctx, clinicId: string, enabled: boolean): Promise<void> {
    const r = await this.pool.query('UPDATE clinics SET public_booking_enabled = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2', [ctx.tenantId, need(clinicId, 'la sede'), enabled]);
    if (!r.rowCount) throw new DomainError('NOT_FOUND', 'No se encontró la sede.');
    await audit(this.pool, ctx, { action: 'public_booking.configured', objectType: 'clinic', objectId: clinicId, metadata: { enabled } });
  }

  async enabled(ctx: Ctx, clinicId: string): Promise<boolean> {
    const r = await one<{ public_booking_enabled: boolean }>(this.pool, 'SELECT public_booking_enabled FROM clinics WHERE tenant_id = $1 AND id = $2', [ctx.tenantId, need(clinicId, 'la sede')]);
    if (!r) throw new DomainError('NOT_FOUND', 'No se encontró la sede.');
    return r.public_booking_enabled;
  }

  /** Public catalog: practices and professionals only. */
  async catalog(clinicId: string, now?: Date) {
    const c = await this.open(clinicId);
    const services = await rows<{ id: string; name: string; duration_min: number }>(this.pool,
      `SELECT DISTINCT s.id, s.name, s.duration_min FROM services s JOIN professional_services ps ON ps.tenant_id = s.tenant_id AND ps.service_id = s.id
         JOIN professionals p ON p.tenant_id = ps.tenant_id AND p.id = ps.professional_id AND p.active AND p.clinic_id = $2
        WHERE s.tenant_id = $1 AND s.active ORDER BY s.name`, [c.tenantId, c.clinicId]);
    void now;
    return { clinic: { name: c.name, timezone: c.timezone }, services: services.map((s) => ({ id: s.id, name: s.name, durationMin: s.duration_min })) };
  }

  async availability(clinicId: string, serviceId: string, from: Date, to: Date, now?: Date) {
    const c = await this.open(clinicId);
    const r = await this.scheduling.searchAvailability(this.ctx(c.tenantId, now), { clinicId: c.clinicId, serviceId, from, to });
    return { timezone: r.timezone, slots: r.slots.slice(0, 60).map((s) => ({ professionalId: s.professionalId, startsAt: s.startsAt.toISOString(), endsAt: s.endsAt.toISOString() })) };
  }

  async submit(clinicId: string, input: { serviceId: string; professionalId: string; startsAt: Date; fullName: string; phone: string }, now?: Date, origin?: string): Promise<{ id: string }> {
    const c = await this.open(clinicId);
    const ctx = this.ctx(c.tenantId, now);
    const fullName = input.fullName.trim().replace(/\s+/g, ' ');
    if (fullName.length < 2 || fullName.length > 120) throw new DomainError('VALIDATION', 'Ingresá tu nombre.');
    const phone = normalizePhoneE164(input.phone);
    const wanted = input.startsAt.getTime();
    const found = await this.scheduling.searchAvailability(ctx, { clinicId: c.clinicId, serviceId: input.serviceId, professionalId: input.professionalId,
      from: new Date(wanted - 60_000), to: new Date(wanted + 60_000) });
    if (!found.slots.some((s) => s.startsAt.getTime() === wanted && s.professionalId === input.professionalId)) {
      throw new DomainError('SLOT_NOT_OFFERED', 'Ese horario ya no está disponible.');
    }
    return withTx(this.pool, async (cl) => {
      await cl.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [`public-booking:${c.tenantId}:${c.clinicId}`]);
      const active = await one(cl, `SELECT 1 FROM clinics k JOIN tenants t ON t.id = k.tenant_id
        WHERE k.tenant_id = $1 AND k.id = $2 AND k.status = 'ACTIVE' AND k.public_booking_enabled AND t.status = 'ACTIVE' FOR SHARE OF k, t`, [c.tenantId, c.clinicId]);
      if (!active) throw new DomainError('NOT_FOUND', 'No se encontró la sede.');
      await cl.query(`UPDATE booking_requests SET status = 'EXPIRED', resolved_at = COALESCE($3::timestamptz, now())
        WHERE tenant_id = $1 AND clinic_id = $2 AND status = 'PENDING' AND expires_at <= COALESCE($3::timestamptz, now())`, [c.tenantId, c.clinicId, now ?? null]);
      if (origin) {
        const recent = await one<{ total: string }>(cl, `SELECT count(*) AS total FROM booking_requests
          WHERE tenant_id = $1 AND clinic_id = $2 AND source_fingerprint = $3 AND created_at > COALESCE($4::timestamptz, now()) - interval '1 hour'`,
        [c.tenantId, c.clinicId, origin, now ?? null]);
        if (Number(recent?.total) >= MAX_RECENT_PER_ORIGIN) throw new DomainError('RATE_LIMITED', 'Alcanzaste el límite de solicitudes. Intentá más tarde.');
      }
      const counts = (await one<{ clinic: string; phone: string }>(cl,
        `SELECT count(*) AS clinic, count(*) FILTER (WHERE phone_e164 = $3) AS phone FROM booking_requests WHERE tenant_id = $1 AND clinic_id = $2 AND status = 'PENDING'`,
        [c.tenantId, c.clinicId, phone]))!;
      if (Number(counts.clinic) >= MAX_PENDING_PER_CLINIC || Number(counts.phone) >= MAX_PENDING_PER_PHONE) {
        throw new DomainError('RATE_LIMITED', 'Hay demasiadas solicitudes pendientes. Llamá a la clínica.');
      }
      try {
        const r = await cl.query<{ id: string }>(
          `INSERT INTO booking_requests (tenant_id, clinic_id, service_id, professional_id, starts_at, full_name, phone_e164, source_fingerprint, created_at, expires_at)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,COALESCE($9::timestamptz, now()), LEAST($5, COALESCE($9::timestamptz, now()) + interval '24 hours')) RETURNING id`,
          [c.tenantId, c.clinicId, input.serviceId, input.professionalId, input.startsAt, fullName, phone, origin ?? null, now ?? null]);
        await audit(cl, ctx, { action: 'booking_request.created', objectType: 'booking_request', objectId: r.rows[0]!.id });
        return { id: r.rows[0]!.id };
      } catch (e) {
        if (pgCode(e) === '23505') throw new DomainError('CONFLICT', 'Ya recibimos tu solicitud para ese horario.');
        throw e;
      }
    });
  }

  async list(ctx: Ctx, clinicId: string): Promise<BookingRequestRow[]> {
    return (await rows<{ id: string; svc: string; prof: string; starts_at: Date; full_name: string; phone_e164: string; created_at: Date }>(this.pool,
      `SELECT r.id, s.name AS svc, p.name AS prof, r.starts_at, r.full_name, r.phone_e164, r.created_at FROM booking_requests r
         JOIN services s ON s.tenant_id = r.tenant_id AND s.id = r.service_id JOIN professionals p ON p.tenant_id = r.tenant_id AND p.id = r.professional_id
        WHERE r.tenant_id = $1 AND r.clinic_id = $2 AND r.status = 'PENDING' AND r.expires_at > COALESCE($3::timestamptz, now()) ORDER BY r.created_at LIMIT 200`,
      [ctx.tenantId, need(clinicId, 'la sede'), ctx.now ?? null]))
      .map((r) => ({ id: r.id, serviceName: r.svc, professionalName: r.prof, startsAt: r.starts_at, fullName: r.full_name, phone: r.phone_e164, createdAt: r.created_at }));
  }

  /** Reception approves: finds or creates the patient by phone, then runs the normal hold + confirmation. */
  async approve(ctx: Ctx, id: string, contactVerified: boolean): Promise<{ appointmentId: string }> {
    if (!contactVerified) throw new DomainError('VALIDATION', 'Verificá el teléfono de contacto antes de aprobar.');
    return withTx(this.pool, async (c) => {
      const req = await one<{ clinic_id: string; service_id: string; professional_id: string; starts_at: Date; full_name: string; phone_e164: string; appointment_id: string | null }>(c,
        `SELECT r.clinic_id, r.service_id, r.professional_id, r.starts_at, r.full_name, r.phone_e164, r.appointment_id
          FROM booking_requests r JOIN clinics k ON (k.tenant_id, k.id) = (r.tenant_id, r.clinic_id)
          JOIN tenants t ON t.id = k.tenant_id AND t.status = 'ACTIVE'
         WHERE r.tenant_id = $1 AND r.id = $2 AND k.status = 'ACTIVE'
           AND (r.status = 'APPROVED' OR (r.status = 'PENDING' AND r.expires_at > COALESCE($3::timestamptz, now())))
         FOR UPDATE OF r FOR SHARE OF k, t`, [ctx.tenantId, need(id, 'la solicitud'), ctx.now ?? null]);
      if (!req) throw new DomainError('NOT_FOUND', 'No se encontró la solicitud.');
      if (req.appointment_id) return { appointmentId: req.appointment_id };
      const scoped = { ...ctx, clinicId: req.clinic_id };
      const patient = await one<{ id: string }>(c,
        `INSERT INTO patients (tenant_id, full_name, phone_e164) VALUES ($1,$2,$3) ON CONFLICT (tenant_id, phone_e164) DO NOTHING RETURNING id`,
        [ctx.tenantId, req.full_name, req.phone_e164]) ?? await one<{ id: string }>(c, 'SELECT id FROM patients WHERE tenant_id = $1 AND phone_e164 = $2', [ctx.tenantId, req.phone_e164]);
      if (!patient) throw new DomainError('CONFLICT', 'No se pudo vincular el paciente.');
      const hold = await this.scheduling.createHold(scoped, { professionalId: req.professional_id, serviceId: req.service_id, startsAt: req.starts_at }, c);
      const done = await this.scheduling.confirmAppointment(scoped, { holdId: hold.holdId, patientId: patient.id, token: hold.token, idempotencyKey: `request-${id}` }, c);
      await c.query(`UPDATE booking_requests SET status = 'APPROVED', appointment_id = $3, resolved_at = now(), resolved_by = $4 WHERE tenant_id = $1 AND id = $2`,
        [ctx.tenantId, id, done.appointmentId, `${ctx.actor.type}:${ctx.actor.id ?? 'n/a'}`]);
      await audit(c, ctx, { action: 'booking_request.approved', objectType: 'booking_request', objectId: id, metadata: { contactVerified: true } });
      return { appointmentId: done.appointmentId };
    });
  }

  async reject(ctx: Ctx, id: string): Promise<void> {
    const r = await this.pool.query(`UPDATE booking_requests SET status = 'REJECTED', resolved_at = now(), resolved_by = $3
      WHERE tenant_id = $1 AND id = $2 AND status = 'PENDING' AND expires_at > COALESCE($4::timestamptz, now())`,
    [ctx.tenantId, need(id, 'la solicitud'), `${ctx.actor.type}:${ctx.actor.id ?? 'n/a'}`, ctx.now ?? null]);
    if (!r.rowCount) throw new DomainError('NOT_FOUND', 'No se encontró la solicitud.');
    await audit(this.pool, ctx, { action: 'booking_request.rejected', objectType: 'booking_request', objectId: id });
  }

  async expirePending(): Promise<number> {
    const result = await this.pool.query(`UPDATE booking_requests SET status = 'EXPIRED', resolved_at = now()
      WHERE id IN (SELECT id FROM booking_requests WHERE status = 'PENDING' AND expires_at <= now()
        ORDER BY expires_at LIMIT 200 FOR UPDATE SKIP LOCKED)`);
    return result.rowCount ?? 0;
  }
}
