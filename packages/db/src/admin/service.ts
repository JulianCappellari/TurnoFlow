import { assertValidTimezone, BLOCKING_APPOINTMENT_STATUSES, DomainError, type WeeklyRule } from '@turnoflow/domain';
import { DateTime } from 'luxon';
import type { Pool } from 'pg';
import { normalizePhoneE164 } from '../directory/service.ts';
import { audit, type Ctx } from '../scheduling/service.ts';
import { isUuid, lockProfessionalAgenda, one, pgCode, rows, withTx } from '../tx.ts';

export interface ClinicSettings {
  name: string;
  timezone: string;
  bookingMinNoticeMin: number;
  cancellationNoticeMin: number;
  holdTtlMin: number;
  slotStepMin: number;
  maxBookingHorizonDays: number;
}

interface ReceptionPolicy {
  hours: WeeklyRule[] | null;
  emergencyPhone: string | null;
  emergencyPhoneVerified: boolean;
}

const missing = () => new DomainError('NOT_FOUND', 'No se encontró el recurso en esta clínica.');

export class AdminService {
  constructor(private readonly pool: Pool) {}

  async reception(ctx: Ctx, clinicId: string): Promise<ReceptionPolicy> {
    const policy = await one<ReceptionPolicy>(this.pool, `SELECT reception_hours AS hours, emergency_phone AS "emergencyPhone",
      emergency_phone_verified_at IS NOT NULL AS "emergencyPhoneVerified"
      FROM clinics WHERE tenant_id = $1 AND id = $2`, [ctx.tenantId, clinicId]);
    if (!policy) throw missing();
    return policy;
  }

  async saveReception(ctx: Ctx, clinicId: string, input: ReceptionPolicy): Promise<ReceptionPolicy> {
    const hours = input.hours?.slice().sort((a, b) => a.weekday - b.weekday || a.startMinute - b.startMinute) ?? null;
    const phone = input.emergencyPhone?.trim() || null;
    let emergencyPhone = phone;
    if (phone && !/^\d{3}$/.test(phone)) {
      try { emergencyPhone = normalizePhoneE164(phone); }
      catch { throw new DomainError('VALIDATION', 'Ingresá un teléfono de guardia en formato internacional o un número de tres dígitos.'); }
    }
    if (input.emergencyPhoneVerified && !emergencyPhone) throw new DomainError('VALIDATION', 'Cargá un teléfono de guardia antes de marcarlo como verificado.');
    if (hours?.some((rule, i) => i > 0 && hours[i - 1]!.weekday === rule.weekday && hours[i - 1]!.endMinute > rule.startMinute)) {
      throw new DomainError('VALIDATION', 'Los tramos de recepción de un mismo día no pueden superponerse.');
    }
    return withTx(this.pool, async (c) => {
      const policy = await one<ReceptionPolicy>(c, `UPDATE clinics SET reception_hours = $3, emergency_phone = $4,
        emergency_phone_verified_at = CASE WHEN NOT $5::boolean THEN NULL WHEN emergency_phone = $4
          THEN COALESCE(emergency_phone_verified_at, now()) ELSE now() END, updated_at = now()
        WHERE tenant_id = $1 AND id = $2 RETURNING reception_hours AS hours, emergency_phone AS "emergencyPhone",
          emergency_phone_verified_at IS NOT NULL AS "emergencyPhoneVerified"`,
      [ctx.tenantId, clinicId, hours && JSON.stringify(hours), emergencyPhone, input.emergencyPhoneVerified]);
      if (!policy) throw missing();
      await audit(c, ctx, { action: 'clinic.reception_updated', objectType: 'clinic', objectId: clinicId,
        metadata: { configured: hours !== null, emergencyPhoneVerified: policy.emergencyPhoneVerified } });
      return policy;
    });
  }

  async settings(ctx: Ctx, clinicId: string) {
    const clinic = await one<ClinicSettings>(this.pool, `SELECT name, timezone, booking_min_notice_min AS "bookingMinNoticeMin",
      cancellation_notice_min AS "cancellationNoticeMin", hold_ttl_min AS "holdTtlMin", slot_step_min AS "slotStepMin",
      max_booking_horizon_days AS "maxBookingHorizonDays" FROM clinics WHERE tenant_id = $1 AND id = $2`, [ctx.tenantId, clinicId]);
    if (!clinic) throw missing();
    const professionals = await rows<{ id: string; name: string; specialty: string | null; active: boolean; serviceIds: string[] }>(this.pool,
      `SELECT p.id, p.name, p.specialty, p.active, ARRAY(SELECT ps.service_id FROM professional_services ps
         WHERE ps.tenant_id = p.tenant_id AND ps.professional_id = p.id ORDER BY ps.service_id) AS "serviceIds"
       FROM professionals p WHERE p.tenant_id = $1 AND p.clinic_id = $2 ORDER BY p.name, p.id`, [ctx.tenantId, clinicId]);
    const services = await rows<{ id: string; name: string; durationMin: number; bufferMin: number; active: boolean }>(this.pool,
      `SELECT id, name, duration_min AS "durationMin", buffer_min AS "bufferMin", active
       FROM services WHERE tenant_id = $1 ORDER BY name, id`, [ctx.tenantId]);
    const exceptions = await rows<{ id: string; kind: string; startsAt: Date; endsAt: Date; professionalId: string | null }>(this.pool,
      `SELECT id, kind, starts_at AS "startsAt", ends_at AS "endsAt", professional_id AS "professionalId" FROM schedule_exceptions
       WHERE tenant_id = $1 AND clinic_id = $2 AND ends_at > now() ORDER BY starts_at LIMIT 100`, [ctx.tenantId, clinicId]);
    const overrides = await rows<{ professionalId: string; serviceId: string; durationMin: number | null; bufferMin: number | null }>(this.pool,
      `SELECT ps.professional_id AS "professionalId", ps.service_id AS "serviceId", ps.duration_min AS "durationMin", ps.buffer_min AS "bufferMin"
         FROM professional_services ps JOIN professionals p ON p.tenant_id = ps.tenant_id AND p.id = ps.professional_id
        WHERE ps.tenant_id = $1 AND p.clinic_id = $2 AND (ps.duration_min IS NOT NULL OR ps.buffer_min IS NOT NULL)`, [ctx.tenantId, clinicId]);
    return { clinic, professionals, services, exceptions, overrides };
  }

  async updateClinic(ctx: Ctx, clinicId: string, input: ClinicSettings): Promise<void> {
    assertValidTimezone(input.timezone);
    await withTx(this.pool, async (c) => {
      const clinic = await one(c, `UPDATE clinics SET name = $3, timezone = $4, booking_min_notice_min = $5,
        cancellation_notice_min = $6, hold_ttl_min = $7, slot_step_min = $8, max_booking_horizon_days = $9, updated_at = now()
        WHERE tenant_id = $1 AND id = $2 RETURNING id`, [ctx.tenantId, clinicId, input.name, input.timezone,
        input.bookingMinNoticeMin, input.cancellationNoticeMin, input.holdTtlMin, input.slotStepMin, input.maxBookingHorizonDays]);
      if (!clinic) throw missing();
      await audit(c, ctx, { action: 'clinic.settings_updated', objectType: 'clinic', objectId: clinicId });
    });
  }

  async createClinic(ctx: Ctx, name: string, timezone: string) {
    assertValidTimezone(timezone);
    return withTx(this.pool, async (c) => {
      const clinic = await one<{ id: string }>(c, `INSERT INTO clinics (tenant_id, name, timezone)
        SELECT id, $2, $3 FROM tenants WHERE id = $1 AND status = 'ACTIVE' RETURNING id`, [ctx.tenantId, name, timezone]);
      if (!clinic) throw missing();
      await audit(c, ctx, { action: 'clinic.created', objectType: 'clinic', objectId: clinic.id });
      return clinic;
    });
  }

  async saveProfessional(ctx: Ctx, clinicId: string, id: string | null, p: { name: string; specialty: string | null; active: boolean; serviceIds: string[] }) {
    return withTx(this.pool, async (c) => {
      if (!await one(c, 'SELECT id FROM clinics WHERE tenant_id = $1 AND id = $2', [ctx.tenantId, clinicId])) throw missing();
      const serviceIds = [...new Set(p.serviceIds)];
      const services = await rows(c, 'SELECT id FROM services WHERE tenant_id = $1 AND id = ANY($2::uuid[])', [ctx.tenantId, serviceIds]);
      if (services.length !== serviceIds.length) throw missing();
      if (id) await lockProfessionalAgenda(c, ctx.tenantId, id);
      const values = [ctx.tenantId, clinicId, p.name, p.specialty, p.active];
      const result = id
        ? await one<{ id: string }>(c, `UPDATE professionals SET name = $3, specialty = $4, active = $5
            WHERE tenant_id = $1 AND clinic_id = $2 AND id = $6 RETURNING id`, [...values, id])
        : await one<{ id: string }>(c, `INSERT INTO professionals (tenant_id, clinic_id, name, specialty, active)
            VALUES ($1,$2,$3,$4,$5) RETURNING id`, values);
      if (!result) throw missing();
      // Keeps per-practice overrides of the assignments that stay.
      await c.query('DELETE FROM professional_services WHERE tenant_id = $1 AND professional_id = $2 AND NOT (service_id = ANY($3::uuid[]))', [ctx.tenantId, result.id, serviceIds]);
      await c.query(`INSERT INTO professional_services (tenant_id, professional_id, service_id)
        SELECT $1, $2, service_id FROM unnest($3::uuid[]) AS service_id ON CONFLICT DO NOTHING`, [ctx.tenantId, result.id, serviceIds]);
      await c.query(`UPDATE booking_holds SET status = 'RELEASED' WHERE tenant_id = $1 AND professional_id = $2
        AND status = 'ACTIVE' AND (NOT $3 OR NOT (service_id = ANY($4::uuid[])))`, [ctx.tenantId, result.id, p.active, serviceIds]);
      await audit(c, ctx, { action: id ? 'professional.updated' : 'professional.created', objectType: 'professional', objectId: result.id });
      return result;
    });
  }

  async saveService(ctx: Ctx, id: string | null, s: { name: string; durationMin: number; bufferMin: number; active: boolean }) {
    return withTx(this.pool, async (c) => {
      const params = [ctx.tenantId, s.name, s.durationMin, s.bufferMin, s.active];
      const result = id
        ? await one<{ id: string }>(c, `UPDATE services SET name = $2, duration_min = $3, buffer_min = $4, active = $5
            WHERE tenant_id = $1 AND id = $6 RETURNING id`, [...params, id])
        : await one<{ id: string }>(c, `INSERT INTO services (tenant_id, name, duration_min, buffer_min, active)
            VALUES ($1,$2,$3,$4,$5) RETURNING id`, params);
      if (!result) throw missing();
      await audit(c, ctx, { action: id ? 'service.updated' : 'service.created', objectType: 'service', objectId: result.id });
      return result;
    });
  }

  async weekly(ctx: Ctx, professionalId: string): Promise<WeeklyRule[]> {
    if (!await one(this.pool, 'SELECT id FROM professionals WHERE tenant_id = $1 AND id = $2', [ctx.tenantId, professionalId])) throw missing();
    return rows<WeeklyRule>(this.pool, `SELECT weekday, start_minute AS "startMinute", end_minute AS "endMinute"
      FROM schedules WHERE tenant_id = $1 AND professional_id = $2 ORDER BY weekday, start_minute`, [ctx.tenantId, professionalId]);
  }

  async replaceWeekly(ctx: Ctx, professionalId: string, rules: WeeklyRule[]) {
    try {
      return await withTx(this.pool, async (c) => {
        await lockProfessionalAgenda(c, ctx.tenantId, professionalId);
        const profile = await one<{ timezone: string }>(c, `SELECT cl.timezone FROM professionals p JOIN clinics cl
          ON cl.tenant_id = p.tenant_id AND cl.id = p.clinic_id WHERE p.tenant_id = $1 AND p.id = $2`, [ctx.tenantId, professionalId]);
        if (!profile) throw missing();
        await c.query('DELETE FROM schedules WHERE tenant_id = $1 AND professional_id = $2', [ctx.tenantId, professionalId]);
        await c.query(`INSERT INTO schedules (tenant_id, professional_id, weekday, start_minute, end_minute)
          SELECT $1, $2, weekday, start_minute, end_minute FROM unnest($3::int[], $4::int[], $5::int[]) AS r(weekday, start_minute, end_minute)`,
        [ctx.tenantId, professionalId, rules.map((r) => r.weekday), rules.map((r) => r.startMinute), rules.map((r) => r.endMinute)]);

        const fits = (startAt: Date, endAt: Date) => {
          const start = DateTime.fromJSDate(startAt, { zone: profile.timezone });
          const minute = start.hour * 60 + start.minute;
          return rules.some((rule) => rule.weekday === start.weekday && minute >= rule.startMinute &&
            endAt.getTime() <= (rule.endMinute === 1440 ? start.plus({ days: 1 }).startOf('day') : start.set({
              hour: Math.floor(rule.endMinute / 60), minute: rule.endMinute % 60, second: 0, millisecond: 0,
            })).toMillis());
        };
        const holds = await rows<{ id: string; startsAt: Date; endsAt: Date }>(c, `SELECT id, start_at AS "startsAt", end_at AS "endsAt"
          FROM booking_holds WHERE tenant_id = $1 AND professional_id = $2 AND status = 'ACTIVE' AND expires_at > COALESCE($3, now())`,
        [ctx.tenantId, professionalId, ctx.now ?? null]);
        const releaseIds = holds.filter((h) => !fits(h.startsAt, h.endsAt)).map((h) => h.id);
        if (releaseIds.length) await c.query(`UPDATE booking_holds SET status = 'RELEASED'
          WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND status = 'ACTIVE'`, [ctx.tenantId, releaseIds]);
        const appointments = await rows<{ id: string; startsAt: Date; endsAt: Date }>(c, `SELECT id, start_at AS "startsAt", end_at AS "endsAt"
          FROM appointments WHERE tenant_id = $1 AND professional_id = $2 AND status = ANY($3::text[])
            AND end_at > COALESCE($4, now()) ORDER BY start_at`, [ctx.tenantId, professionalId, BLOCKING_APPOINTMENT_STATUSES, ctx.now ?? null]);
        const affectedAppointments = appointments.filter((a) => !fits(a.startsAt, a.endsAt));
        await audit(c, ctx, { action: 'schedule.weekly_replaced', objectType: 'professional', objectId: professionalId,
          metadata: { affectedAppointments: affectedAppointments.length, releasedHolds: releaseIds.length } });
        return { affectedAppointments, releasedHolds: releaseIds.length };
      });
    } catch (e) {
      if (pgCode(e) === '23P01') throw new DomainError('VALIDATION', 'Los tramos del mismo día no pueden superponerse.');
      throw e;
    }
  }

  async removeException(ctx: Ctx, clinicId: string, id: string): Promise<void> {
    await withTx(this.pool, async (c) => {
      const removed = await one(c, 'DELETE FROM schedule_exceptions WHERE tenant_id = $1 AND clinic_id = $2 AND id = $3 RETURNING id', [ctx.tenantId, clinicId, id]);
      if (!removed) throw missing();
      await audit(c, ctx, { action: 'schedule_exception.removed', objectType: 'schedule_exception', objectId: id });
    });
  }

  async exceptionTimes(ctx: Ctx, clinicId: string, startsLocal: string, endsLocal: string) {
    const clinic = await one<{ timezone: string }>(this.pool, 'SELECT timezone FROM clinics WHERE tenant_id = $1 AND id = $2', [ctx.tenantId, clinicId]);
    if (!clinic) throw missing();
    const parse = (local: string) => {
      const time = DateTime.fromISO(local, { zone: clinic.timezone });
      if (!time.isValid || time.toFormat("yyyy-MM-dd'T'HH:mm") !== local || time.getPossibleOffsets().length !== 1) {
        throw new DomainError('VALIDATION', 'La hora no existe o es ambigua en la zona horaria de la sede. Elegí otra.');
      }
      return time.toJSDate();
    };
    return { startsAt: parse(startsLocal), endsAt: parse(endsLocal) };
  }

  /** Per professional duration/buffer for one practice. Existing appointments keep their stored interval. */
  async setServiceOverride(ctx: Ctx, professionalId: string, serviceId: string, durationMin: number | null, bufferMin: number | null): Promise<void> {
    if ((durationMin !== null && (!Number.isInteger(durationMin) || durationMin < 1 || durationMin > 1440)) || (bufferMin !== null && (!Number.isInteger(bufferMin) || bufferMin < 0 || bufferMin > 1440))) {
      throw new DomainError('VALIDATION', 'Duración o pausa fuera de rango.');
    }
    if (!isUuid(professionalId) || !isUuid(serviceId)) throw new DomainError('NOT_FOUND', 'No se encontró la asignación.');
    const r = await this.pool.query('UPDATE professional_services SET duration_min = $4, buffer_min = $5 WHERE tenant_id = $1 AND professional_id = $2 AND service_id = $3',
      [ctx.tenantId, professionalId, serviceId, durationMin, bufferMin]);
    if (!r.rowCount) throw new DomainError('NOT_FOUND', 'No se encontró la asignación.');
    await audit(this.pool, ctx, { action: 'service_override.set', objectType: 'professional', objectId: professionalId, metadata: { serviceId, durationMin, bufferMin } });
  }
}
