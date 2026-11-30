import { createHmac, randomInt, randomUUID } from 'node:crypto';
import { DomainError } from '@turnoflow/domain';
import type { Pool, PoolClient } from 'pg';
import { normalizePhoneE164 } from '../directory/service.ts';
import { GrowthService } from '../growth/service.ts';
import type { WhatsAppSender } from '../messaging/provider.ts';
import { audit, SchedulingService, type Ctx } from '../scheduling/service.ts';
import { portalDeliveryContext, type PortalCredentials, type Unseal } from '../security/credentials.ts';
import { isUuid, newToken, one, rows, safeEqualHex, sha256, withTx } from '../tx.ts';

const OTP_TTL_MIN = 10;
const OTP_MAX_ATTEMPTS = 5;
const OTP_PER_HOUR = 3;
const SESSION_TTL_MIN = 30;
const need = (id: unknown, what: string): string => { if (!isUuid(id)) throw new DomainError('NOT_FOUND', `No se encontró ${what}.`); return id; };

export interface PortalSession { tenantId: string; patientId: string; clinicId: string }

/**
 * Patient portal: the patient proves control of the WhatsApp number with a one-time code, then manages ONLY their own
 * appointments. The tenant comes from the clinic in the URL, the patient from the verified session. Requests for a code
 * always answer the same way, so the form cannot be used to discover who is a patient.
 */
export class PortalService {
  private readonly scheduling: SchedulingService;
  private readonly growth: GrowthService;
  constructor(private readonly pool: Pool, private readonly credentials?: PortalCredentials) {
    this.scheduling = new SchedulingService(pool); this.growth = new GrowthService(pool);
  }

  private requireCredentials(): PortalCredentials {
    if (!this.credentials || this.credentials.verifierKey.length !== 32) throw new DomainError('CONFLICT', 'El portal necesita claves de entrega configuradas.');
    return this.credentials;
  }

  async configure(ctx: Ctx, clinicId: string, enabled: boolean): Promise<void> {
    if (enabled) this.requireCredentials();
    await withTx(this.pool, async (c) => {
      const r = await c.query('UPDATE clinics SET portal_enabled = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2', [ctx.tenantId, need(clinicId, 'la sede'), enabled]);
      if (!r.rowCount) throw new DomainError('NOT_FOUND', 'No se encontró la sede.');
      if (!enabled) {
        await c.query('DELETE FROM portal_sessions WHERE tenant_id = $1 AND clinic_id = $2', [ctx.tenantId, clinicId]);
        await c.query('UPDATE portal_otps SET consumed_at = now(), delivery_ciphertext = NULL WHERE tenant_id = $1 AND clinic_id = $2 AND consumed_at IS NULL', [ctx.tenantId, clinicId]);
      }
      await audit(c, ctx, { action: 'portal.configured', objectType: 'clinic', objectId: clinicId, metadata: { enabled } });
    });
  }

  async enabled(ctx: Ctx, clinicId: string): Promise<boolean> {
    const r = await one<{ portal_enabled: boolean }>(this.pool, 'SELECT portal_enabled FROM clinics WHERE tenant_id = $1 AND id = $2', [ctx.tenantId, need(clinicId, 'la sede')]);
    if (!r) throw new DomainError('NOT_FOUND', 'No se encontró la sede.');
    return r.portal_enabled;
  }

  private async clinic(client: PoolClient, clinicId: string) {
    const c = await one<{ tenant_id: string; id: string; name: string }>(client,
      `SELECT k.tenant_id, k.id, k.name FROM clinics k JOIN tenants t ON t.id = k.tenant_id
        WHERE k.id = $1 AND k.status = 'ACTIVE' AND t.status = 'ACTIVE' AND k.portal_enabled FOR SHARE OF k, t`, [need(clinicId, 'la sede')]);
    if (!c) throw new DomainError('NOT_FOUND', 'No se encontró la sede.');
    return { tenantId: c.tenant_id, clinicId: c.id, name: c.name };
  }

  /** Always resolves without revealing whether the phone belongs to a patient. */
  async requestCode(clinicId: string, phoneRaw: string, now?: Date): Promise<void> {
    await withTx(this.pool, async (cl) => {
      const c = await this.clinic(cl, clinicId);
      const credentials = this.requireCredentials();
      let phone: string;
      try { phone = normalizePhoneE164(phoneRaw); } catch { return; }
      const ctx: Ctx = { tenantId: c.tenantId, actor: { type: 'system', id: 'portal' }, correlationId: randomUUID(), ...(now ? { now } : {}) };
      const patient = await one<{ id: string }>(cl, 'SELECT id FROM patients WHERE tenant_id = $1 AND phone_e164 = $2 FOR UPDATE', [c.tenantId, phone]);
      if (!patient) return;
      const recent = await one<{ n: string }>(cl, `SELECT count(*) AS n FROM portal_otps WHERE tenant_id = $1 AND patient_id = $2 AND created_at > COALESCE($3::timestamptz, now()) - interval '1 hour'`,
        [c.tenantId, patient.id, now ?? null]);
      if (Number(recent!.n) >= OTP_PER_HOUR) return;
      const id = randomUUID();
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      const binding = portalDeliveryContext(c.tenantId, c.clinicId, id);
      const hash = createHmac('sha256', credentials.verifierKey).update(`${binding}:${code}`).digest('hex');
      const ciphertext = credentials.seal(JSON.stringify({ to: phone, text: `Tu código para ingresar al portal de ${c.name} es ${code}. Vence en ${OTP_TTL_MIN} minutos. Si no lo pediste, ignorá este mensaje.` }), binding);
      await cl.query(`UPDATE portal_otps SET consumed_at = COALESCE($4::timestamptz, now()), delivery_ciphertext = NULL
        WHERE tenant_id = $1 AND patient_id = $2 AND clinic_id = $3 AND consumed_at IS NULL`, [c.tenantId, patient.id, c.clinicId, now ?? null]);
      await cl.query(`INSERT INTO portal_otps (id, tenant_id, patient_id, clinic_id, code_hash, delivery_ciphertext, expires_at, created_at, next_delivery_at)
        VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7::timestamptz, now()) + make_interval(mins => $8),COALESCE($7::timestamptz, now()),COALESCE($7::timestamptz, now()))`,
        [id, c.tenantId, patient.id, c.clinicId, hash, ciphertext, now ?? null, OTP_TTL_MIN]);
      await audit(cl, ctx, { action: 'portal.code_requested', objectType: 'patient', objectId: patient.id });
    });
  }

  /** Returns a session token (shown once) or throws the same generic error for any failure. */
  async verifyCode(clinicId: string, phoneRaw: string, code: string, now?: Date): Promise<{ token: string; expiresAt: Date }> {
    const fail = () => new DomainError('UNAUTHENTICATED', 'El código es incorrecto o venció. Pedí uno nuevo.');
    const result = await withTx(this.pool, async (cl) => {
      const c = await this.clinic(cl, clinicId);
      const credentials = this.requireCredentials();
      let phone: string;
      try { phone = normalizePhoneE164(phoneRaw); } catch { throw fail(); }
      if (!/^\d{6}$/.test(code)) throw fail();
      const patient = await one<{ id: string }>(cl, 'SELECT id FROM patients WHERE tenant_id = $1 AND phone_e164 = $2', [c.tenantId, phone]);
      if (!patient) throw fail();
      const otp = await one<{ id: string; code_hash: string; attempts: number }>(cl,
        `SELECT id, code_hash, attempts FROM portal_otps WHERE tenant_id = $1 AND patient_id = $2 AND clinic_id = $3 AND consumed_at IS NULL
            AND expires_at > COALESCE($4::timestamptz, now()) ORDER BY created_at DESC LIMIT 1 FOR UPDATE`, [c.tenantId, patient.id, c.clinicId, now ?? null]);
      if (!otp || otp.attempts >= OTP_MAX_ATTEMPTS) throw fail();
      const binding = portalDeliveryContext(c.tenantId, c.clinicId, otp.id);
      const hash = createHmac('sha256', credentials.verifierKey).update(`${binding}:${code}`).digest('hex');
      if (!safeEqualHex(hash, otp.code_hash)) {
        await cl.query(`UPDATE portal_otps SET attempts = attempts + 1,
          delivery_ciphertext = CASE WHEN attempts + 1 >= $3 THEN NULL ELSE delivery_ciphertext END
          WHERE tenant_id = $1 AND id = $2`, [c.tenantId, otp.id, OTP_MAX_ATTEMPTS]);
        return null;
      }
      await cl.query(`UPDATE portal_otps SET consumed_at = COALESCE($3::timestamptz, now()), delivery_ciphertext = NULL
        WHERE tenant_id = $1 AND id = $2`, [c.tenantId, otp.id, now ?? null]);
      const token = `pt_${newToken()}`;
      const exp = await one<{ expires_at: Date }>(cl,
        `INSERT INTO portal_sessions (token_hash, tenant_id, patient_id, clinic_id, expires_at, created_at) VALUES ($1,$2,$3,$4,COALESCE($5::timestamptz, now()) + make_interval(mins => $6),COALESCE($5::timestamptz, now())) RETURNING expires_at`,
        [sha256(token), c.tenantId, patient.id, c.clinicId, now ?? null, SESSION_TTL_MIN]);
      await audit(cl, { tenantId: c.tenantId, actor: { type: 'patient', id: patient.id } }, { action: 'portal.session_opened', objectType: 'patient', objectId: patient.id });
      return { token, expiresAt: exp!.expires_at };
    });
    if (!result) throw fail();
    return result;
  }

  async resolve(token: string, now?: Date): Promise<PortalSession | null> {
    if (!/^pt_[A-Za-z0-9_-]{43}$/.test(token)) return null;
    const r = await one<{ tenant_id: string; patient_id: string; clinic_id: string }>(this.pool,
      `SELECT s.tenant_id, s.patient_id, s.clinic_id FROM portal_sessions s JOIN clinics k ON k.tenant_id = s.tenant_id AND k.id = s.clinic_id
         AND k.portal_enabled AND k.status = 'ACTIVE' JOIN tenants t ON t.id = s.tenant_id AND t.status = 'ACTIVE'
        WHERE s.token_hash = $1 AND s.expires_at > COALESCE($2::timestamptz, now())`, [sha256(token), now ?? null]);
    return r ? { tenantId: r.tenant_id, patientId: r.patient_id, clinicId: r.clinic_id } : null;
  }

  async logout(token: string): Promise<void> { await this.pool.query('DELETE FROM portal_sessions WHERE token_hash = $1', [sha256(token)]); }
  async purgeExpired(): Promise<number> {
    return ((await this.pool.query(`DELETE FROM portal_sessions WHERE expires_at < now()`)).rowCount ?? 0)
      + ((await this.pool.query(`UPDATE portal_otps SET delivery_ciphertext = NULL WHERE expires_at <= now() AND delivery_ciphertext IS NOT NULL`)).rowCount ?? 0)
      + ((await this.pool.query(`DELETE FROM portal_otps WHERE expires_at < now() - interval '1 day'`)).rowCount ?? 0);
  }

  /** Separate delivery queue. Its credential payload never becomes an inbox message or agent input. */
  async dispatchCodes(sender: WhatsAppSender, unseal: Unseal, opts: {
    tenantId?: string; now?: Date; enforceWhatsAppWindow?: boolean; keepSyntheticCopy?: boolean;
  } = {}): Promise<number> {
    const now = opts.now ?? null;
    const claimed = await rows<{ id: string; tenant_id: string }>(this.pool,
      `UPDATE portal_otps SET delivery_attempts = delivery_attempts + 1,
          next_delivery_at = COALESCE($1::timestamptz, now()) + interval '30 seconds'
        WHERE id IN (SELECT id FROM portal_otps WHERE delivery_ciphertext IS NOT NULL AND delivered_at IS NULL
          AND expires_at > COALESCE($1::timestamptz, now()) AND next_delivery_at <= COALESCE($1::timestamptz, now())
          AND ($2::uuid IS NULL OR tenant_id = $2) ORDER BY next_delivery_at LIMIT 20 FOR UPDATE SKIP LOCKED)
        RETURNING id, tenant_id`, [now, opts.tenantId ?? null]);
    let sent = 0;
    for (const job of claimed) {
      const message = await one<{ clinic_id: string; phone: string; delivery_ciphertext: string; delivery_attempts: number; account: string }>(this.pool,
        `SELECT o.clinic_id, p.phone_e164 AS phone, o.delivery_ciphertext, o.delivery_attempts, ca.external_account_ref AS account
          FROM portal_otps o JOIN tenants t ON t.id = o.tenant_id AND t.status = 'ACTIVE'
          JOIN clinics k ON (k.tenant_id, k.id) = (o.tenant_id, o.clinic_id) AND k.portal_enabled AND k.status = 'ACTIVE'
          JOIN patients p ON (p.tenant_id, p.id) = (o.tenant_id, o.patient_id)
          JOIN LATERAL (SELECT external_account_ref FROM channel_accounts WHERE tenant_id = o.tenant_id AND clinic_id = o.clinic_id
            AND provider = 'whatsapp' AND status = 'ACTIVE' ORDER BY created_at LIMIT 1) ca ON true
          WHERE o.tenant_id = $1 AND o.id = $2 AND o.delivery_ciphertext IS NOT NULL AND o.expires_at > COALESCE($3::timestamptz, now())
            AND (NOT $4 OR EXISTS (SELECT 1 FROM conversations c WHERE c.tenant_id = o.tenant_id AND c.clinic_id = o.clinic_id
              AND c.channel = 'WHATSAPP' AND c.external_ref = substring(p.phone_e164 FROM 2)
              AND c.last_inbound_at > COALESCE($3::timestamptz, now()) - interval '24 hours' AND c.last_inbound_at <= COALESCE($3::timestamptz, now())))`,
        [job.tenant_id, job.id, now, opts.enforceWhatsAppWindow ?? false]);
      let delivered = false;
      let retain = false;
      if (message) {
        try {
          const data = JSON.parse(unseal(message.delivery_ciphertext, portalDeliveryContext(job.tenant_id, message.clinic_id, job.id))) as { to: string; text: string };
          if (data.to === message.phone) {
            await sender.sendText({ phoneNumberId: message.account, to: data.to.slice(1), body: data.text, idempotencyKey: job.id });
            delivered = true;
            retain = opts.keepSyntheticCopy === true;
            sent += 1;
          }
        } catch {
          if (message.delivery_attempts < 3) continue;
        }
      }
      await this.pool.query(`UPDATE portal_otps SET delivered_at = CASE WHEN $3 THEN COALESCE($5::timestamptz, now()) END,
        delivery_ciphertext = CASE WHEN $4 THEN delivery_ciphertext END WHERE tenant_id = $1 AND id = $2`,
      [job.tenant_id, job.id, delivered, retain, now]);
    }
    return sent;
  }

  private ctx(s: PortalSession, now?: Date): Ctx { return { tenantId: s.tenantId, clinicId: s.clinicId, actor: { type: 'patient', id: s.patientId }, correlationId: randomUUID(), ...(now ? { now } : {}) }; }

  async me(s: PortalSession) {
    const r = await one<{ full_name: string; clinic: string; timezone: string }>(this.pool,
      `SELECT p.full_name, k.name AS clinic, k.timezone FROM patients p JOIN clinics k ON k.tenant_id = p.tenant_id AND k.id = $3 WHERE p.tenant_id = $1 AND p.id = $2`,
      [s.tenantId, s.patientId, s.clinicId]);
    if (!r) throw new DomainError('NOT_FOUND', 'No se encontró el paciente.');
    return { firstName: r.full_name.split(' ')[0]!, clinic: r.clinic, timezone: r.timezone };
  }

  /** The patient's own upcoming appointments only. */
  async appointments(s: PortalSession, now?: Date) {
    return (await rows<{ id: string; start_at: Date; status: string; svc: string; prof: string; attendance_response: string | null; cancellable: boolean }>(this.pool,
      `SELECT a.id, a.start_at, a.status, sv.name AS svc, pr.name AS prof, a.attendance_response,
              (a.start_at > COALESCE($3::timestamptz, now()) + make_interval(mins => k.cancellation_notice_min)) AS cancellable
         FROM appointments a JOIN services sv ON sv.tenant_id = a.tenant_id AND sv.id = a.service_id
         JOIN professionals pr ON pr.tenant_id = a.tenant_id AND pr.id = a.professional_id JOIN clinics k ON k.tenant_id = a.tenant_id AND k.id = a.clinic_id
        WHERE a.tenant_id = $1 AND a.patient_id = $2 AND a.clinic_id = $4 AND a.status = 'CONFIRMED'
          AND a.start_at > COALESCE($3::timestamptz, now()) ORDER BY a.start_at LIMIT 20`,
      [s.tenantId, s.patientId, now ?? null, s.clinicId]))
      .map((a) => ({ id: a.id, startsAt: a.start_at, status: a.status, service: a.svc, professional: a.prof, attendanceResponse: a.attendance_response, cancellable: a.cancellable }));
  }

  async cancel(s: PortalSession, appointmentId: string, now?: Date) {
    return this.scheduling.cancelAppointment(this.ctx(s, now), { appointmentId, reason: 'Cancelado por el paciente desde el portal' });
  }

  async confirmAttendance(s: PortalSession, now?: Date): Promise<boolean> {
    return (await this.growth.recordReminderReply(this.ctx(s, now), s.patientId, 'CONFIRMED')) !== null;
  }

  async services(s: PortalSession) {
    return rows<{ id: string; name: string }>(this.pool,
      `SELECT DISTINCT sv.id, sv.name FROM services sv JOIN professional_services ps ON ps.tenant_id = sv.tenant_id AND ps.service_id = sv.id
         JOIN professionals p ON p.tenant_id = ps.tenant_id AND p.id = ps.professional_id AND p.active AND p.clinic_id = $2
        WHERE sv.tenant_id = $1 AND sv.active ORDER BY sv.name`, [s.tenantId, s.clinicId]);
  }

  async availability(s: PortalSession, serviceId: string, from: Date, to: Date, now?: Date) {
    const r = await this.scheduling.searchAvailability(this.ctx(s, now), { clinicId: s.clinicId, serviceId, from, to });
    const names = new Map((await rows<{ id: string; name: string }>(this.pool, 'SELECT id, name FROM professionals WHERE tenant_id = $1 AND clinic_id = $2', [s.tenantId, s.clinicId])).map((p) => [p.id, p.name]));
    return { timezone: r.timezone, slots: r.slots.slice(0, 60).map((x) => ({ professionalId: x.professionalId, professionalName: names.get(x.professionalId) ?? '', startsAt: x.startsAt.toISOString(), endsAt: x.endsAt.toISOString() })) };
  }

  /** Hold and confirm in one step, for the logged-in patient only. The slot guarantees are the scheduling engine's. */
  async book(s: PortalSession, input: { professionalId: string; serviceId: string; startsAt: Date }, idempotencyKey: string, now?: Date) {
    const ctx = this.ctx(s, now);
    const hold = await this.scheduling.createHold(ctx, input);
    try {
      const r = await this.scheduling.confirmAppointment(ctx, { holdId: hold.holdId, patientId: s.patientId, token: hold.token, idempotencyKey });
      return { appointmentId: r.appointmentId, startsAt: r.startsAt };
    } catch (e) {
      await this.scheduling.releaseHold(ctx, { holdId: hold.holdId, token: hold.token }).catch(() => undefined);
      throw e;
    }
  }
}
