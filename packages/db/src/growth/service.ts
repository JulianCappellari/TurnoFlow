import { DomainError, assertAppointmentTransition } from '@turnoflow/domain';
import type { Pool, PoolClient } from 'pg';
import { normalizePhoneE164 } from '../directory/service.ts';
import { audit, SchedulingService, type Ctx } from '../scheduling/service.ts';
import { isUuid, lockProfessionalAgenda, one, pgCode, rows, safeEqualHex, sha256, withTx } from '../tx.ts';

const notFound = (what: string) => new DomainError('NOT_FOUND', `No se encontró ${what}.`);
const need = (id: unknown, what: string): string => { if (!isUuid(id)) throw notFound(what); return id; };
const actorRef = (ctx: Ctx) => `${ctx.actor.type}:${ctx.actor.id ?? 'n/a'}`;

const fmt = (d: Date, tz: string) => new Intl.DateTimeFormat('es-AR', {
  timeZone: tz, weekday: 'long', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
}).format(d);

/**
 * Queues outreach in the business transaction, tied to the exact authorization in effect when queued.
 */
async function queueSystemMessage(c: PoolClient, ctx: Ctx, input: {
  clinicId: string; phone: string; patientId: string; body: string;
}): Promise<string | null> {
  const consent = await one<{ id: string }>(c,
    `SELECT g.id FROM current_whatsapp_consents g JOIN patients p ON (p.tenant_id, p.id) = (g.tenant_id, g.patient_id)
      WHERE g.tenant_id = $1 AND g.patient_id = $2 AND g.granted AND NOT p.opt_out AND p.phone_e164 = $3`,
    [ctx.tenantId, input.patientId, input.phone]);
  if (!consent) return null;
  const ref = input.phone.replace(/^\+/, '');
  const ins = await c.query<{ id: string }>(
    `INSERT INTO conversations (tenant_id, clinic_id, patient_id, channel, external_ref) VALUES ($1,$2,$3,'WHATSAPP',$4)
     ON CONFLICT (tenant_id, channel, external_ref) WHERE external_ref IS NOT NULL DO NOTHING RETURNING id`,
    [ctx.tenantId, input.clinicId, input.patientId, ref]);
  const conv = ins.rows[0] ? { id: ins.rows[0].id, version: 1 }
    : (await one<{ id: string; version: number }>(c, `SELECT id, version FROM conversations WHERE tenant_id = $1 AND channel = 'WHATSAPP' AND external_ref = $2 FOR UPDATE`, [ctx.tenantId, ref]))!;
  const msg = await c.query<{ id: string }>(
    `INSERT INTO messages (tenant_id, conversation_id, direction, sender_kind, body, conversation_version)
     VALUES ($1,$2,'OUT','SYSTEM',$3,$4) RETURNING id`, [ctx.tenantId, conv.id, input.body, conv.version]);
  const id = msg.rows[0]!.id;
  await c.query(
    `INSERT INTO outbox_events (tenant_id, aggregate_type, aggregate_id, type, payload_min, correlation_id)
     VALUES ($1,'message',$2,'message.send_requested',$3,gen_random_uuid())`, [ctx.tenantId, id,
    JSON.stringify({ id, purpose: 'outreach', whatsappConsentId: consent.id })]);
  return id;
}

export interface WaitlistRow { id: string; patientId: string; patientName: string; serviceName: string; professionalId: string | null; priority: number; status: string; createdAt: Date }
export interface ImportReport { total: number; created: number; duplicates: number; invalid: { line: number; reason: string }[] }
export interface ClinicMetrics {
  from: Date; to: Date; booked: number; bookedByAgent: number; completed: number; noShow: number; cancelled: number;
  noShowRate: number | null; remindersSent: number; remindersConfirmed: number; cancelRequested: number;
  waitlistWaiting: number; waitlistOffered: number; waitlistBooked: number; handoffs: number; surveyAnswers: number; surveyAverage: number | null; medianReceptionResponseSec: number | null;
}

/** Growth features beyond the P0 core (reminders, waitlist, profile, templates, import, metrics, reschedule). All tenant-scoped. */
export class GrowthService {
  constructor(private readonly pool: Pool) {}

  // ------------------------------------------------------------------ reminders and attendance confirmation

  async configureReminders(ctx: Ctx, clinicId: string, enabled: boolean, leadMin: number): Promise<void> {
    if (!Number.isInteger(leadMin) || leadMin < 60 || leadMin > 10080) throw new DomainError('VALIDATION', 'La anticipación debe estar entre 1 hora y 7 días.');
    const r = await this.pool.query('UPDATE clinics SET reminders_enabled = $3, reminder_lead_min = $4, updated_at = now() WHERE tenant_id = $1 AND id = $2',
      [ctx.tenantId, need(clinicId, 'la sede'), enabled, leadMin]);
    if (!r.rowCount) throw notFound('la sede');
    await audit(this.pool, ctx, { action: 'reminders.configured', objectType: 'clinic', objectId: clinicId, metadata: { enabled, leadMin } });
  }

  async reminderSettings(ctx: Ctx, clinicId: string) {
    const r = await one<{ reminders_enabled: boolean; reminder_lead_min: number }>(this.pool,
      'SELECT reminders_enabled, reminder_lead_min FROM clinics WHERE tenant_id = $1 AND id = $2', [ctx.tenantId, need(clinicId, 'la sede')]);
    if (!r) throw notFound('la sede');
    return { enabled: r.reminders_enabled, leadMin: r.reminder_lead_min };
  }

  /** Idempotent worker step. Each appointment gets at most one reminder (claimed with FOR UPDATE SKIP LOCKED). */
  async enqueueDueReminders(opts: { now?: Date; tenantId?: string; limit?: number } = {}): Promise<number> {
    const now = opts.now ?? null;
    const due = await rows<{ id: string; tenant_id: string }>(this.pool,
      `SELECT a.id, a.tenant_id FROM appointments a JOIN clinics k ON k.tenant_id = a.tenant_id AND k.id = a.clinic_id
        JOIN patients p ON (p.tenant_id, p.id) = (a.tenant_id, a.patient_id)
        JOIN current_whatsapp_consents g ON (g.tenant_id, g.patient_id) = (p.tenant_id, p.id)
        WHERE a.status = 'CONFIRMED' AND a.reminder_sent_at IS NULL AND k.reminders_enabled
          AND g.granted AND NOT p.opt_out
          AND a.start_at > COALESCE($1::timestamptz, now())
          AND a.start_at <= COALESCE($1::timestamptz, now()) + make_interval(mins => k.reminder_lead_min)
          AND ($2::uuid IS NULL OR a.tenant_id = $2)
        ORDER BY a.start_at LIMIT $3`, [now, opts.tenantId ?? null, opts.limit ?? 50]);
    let sent = 0;
    for (const d of due) {
      const ok = await withTx(this.pool, async (c) => {
        const a = await one<{ clinic_id: string; patient_id: string; start_at: Date; tz: string; phone: string; name: string; svc: string }>(c,
          `SELECT a.clinic_id, a.patient_id, a.start_at, k.timezone AS tz, p.phone_e164 AS phone, k.name, s.name AS svc
             FROM appointments a JOIN clinics k ON k.tenant_id = a.tenant_id AND k.id = a.clinic_id
             JOIN patients p ON p.tenant_id = a.tenant_id AND p.id = a.patient_id
             JOIN services s ON s.tenant_id = a.tenant_id AND s.id = a.service_id
            WHERE a.tenant_id = $1 AND a.id = $2 AND a.status = 'CONFIRMED' AND a.reminder_sent_at IS NULL FOR UPDATE OF a SKIP LOCKED`, [d.tenant_id, d.id]);
        if (!a) return false;
        const ctx: Ctx = { tenantId: d.tenant_id, actor: { type: 'system', id: 'reminders' } };
        const message = await queueSystemMessage(c, ctx, {
          clinicId: a.clinic_id, patientId: a.patient_id, phone: a.phone,
          body: `Hola, te recordamos tu turno de ${a.svc} en ${a.name}: ${fmt(a.start_at, a.tz)}. Respondé CONFIRMO para confirmar o CANCELO si no podés venir.`,
        });
        if (!message) return false;
        await c.query('UPDATE appointments SET reminder_sent_at = COALESCE($3::timestamptz, now()) WHERE tenant_id = $1 AND id = $2', [d.tenant_id, d.id, now]);
        await audit(c, ctx, { action: 'reminder.queued', objectType: 'appointment', objectId: d.id });
        return true;
      });
      if (ok) sent += 1;
    }
    return sent;
  }

  /** Called by the agent for CONFIRMO / CANCELO. Never cancels: a cancel request goes to reception (D-06). */
  async recordReminderReply(ctx: Ctx, patientId: string, reply: 'CONFIRMED' | 'CANCEL_REQUESTED'): Promise<{ appointmentId: string; label: string } | null> {
    return withTx(this.pool, async (c) => {
      const a = await one<{ id: string; start_at: Date; tz: string }>(c,
        `SELECT a.id, a.start_at, k.timezone AS tz FROM appointments a JOIN clinics k ON k.tenant_id = a.tenant_id AND k.id = a.clinic_id
          WHERE a.tenant_id = $1 AND a.patient_id = $2 AND a.status = 'CONFIRMED' AND a.reminder_sent_at IS NOT NULL
            AND a.attendance_response IS NULL AND a.start_at > COALESCE($3::timestamptz, now())
            AND ($4::uuid IS NULL OR (a.clinic_id = $4 AND k.status = 'ACTIVE' AND k.portal_enabled
              AND EXISTS (SELECT 1 FROM tenants t WHERE t.id = a.tenant_id AND t.status = 'ACTIVE')))
          ORDER BY a.start_at LIMIT 1 FOR UPDATE OF a`, [ctx.tenantId, need(patientId, 'el paciente'), ctx.now ?? null, ctx.clinicId ?? null]);
      if (!a) return null;
      await c.query('UPDATE appointments SET attendance_response = $3, attendance_response_at = COALESCE($4::timestamptz, now()) WHERE tenant_id = $1 AND id = $2',
        [ctx.tenantId, a.id, reply, ctx.now ?? null]);
      await audit(c, ctx, { action: `attendance.${reply.toLowerCase()}`, objectType: 'appointment', objectId: a.id });
      return { appointmentId: a.id, label: fmt(a.start_at, a.tz) };
    });
  }

  // ------------------------------------------------------------------ waitlist

  async addToWaitlist(ctx: Ctx, input: { clinicId: string; patientId: string; serviceId: string; professionalId?: string; priority?: number }): Promise<{ id: string }> {
    const priority = input.priority ?? 0;
    if (!Number.isInteger(priority) || priority < 0 || priority > 100) throw new DomainError('VALIDATION', 'La prioridad va de 0 a 100.');
    try {
      const r = await this.pool.query<{ id: string }>(
        `INSERT INTO waitlist_entries (tenant_id, clinic_id, patient_id, service_id, professional_id, priority) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [ctx.tenantId, need(input.clinicId, 'la sede'), need(input.patientId, 'el paciente'), need(input.serviceId, 'la práctica'),
          input.professionalId ? need(input.professionalId, 'el profesional') : null, priority]);
      await audit(this.pool, ctx, { action: 'waitlist.added', objectType: 'waitlist_entry', objectId: r.rows[0]!.id });
      return { id: r.rows[0]!.id };
    } catch (e) {
      if (pgCode(e) === '23505') throw new DomainError('CONFLICT', 'El paciente ya está en la lista de espera para esa práctica.');
      if (pgCode(e) === '23503') throw notFound('alguno de los datos');
      throw e;
    }
  }

  async listWaitlist(ctx: Ctx, clinicId: string): Promise<WaitlistRow[]> {
    return (await rows<{ id: string; patient_id: string; full_name: string; svc: string; professional_id: string | null; priority: number; status: string; created_at: Date }>(this.pool,
      `SELECT w.id, w.patient_id, p.full_name, s.name AS svc, w.professional_id, w.priority, w.status, w.created_at
         FROM waitlist_entries w JOIN patients p ON p.tenant_id = w.tenant_id AND p.id = w.patient_id
         JOIN services s ON s.tenant_id = w.tenant_id AND s.id = w.service_id
        WHERE w.tenant_id = $1 AND w.clinic_id = $2 AND w.status IN ('WAITING','OFFERED') ORDER BY w.priority DESC, w.created_at LIMIT 200`,
      [ctx.tenantId, need(clinicId, 'la sede')]))
      .map((r) => ({ id: r.id, patientId: r.patient_id, patientName: r.full_name, serviceName: r.svc, professionalId: r.professional_id, priority: r.priority, status: r.status, createdAt: r.created_at }));
  }

  async removeFromWaitlist(ctx: Ctx, id: string): Promise<void> {
    const r = await this.pool.query(`UPDATE waitlist_entries SET status = 'CANCELLED' WHERE tenant_id = $1 AND id = $2 AND status IN ('WAITING','OFFERED')`, [ctx.tenantId, need(id, 'la entrada')]);
    if (!r.rowCount) throw notFound('la entrada');
    await audit(this.pool, ctx, { action: 'waitlist.removed', objectType: 'waitlist_entry', objectId: id });
  }

  /**
   * Worker step. Expired offers return to the queue; free slots are offered to the highest-priority waiting patient
   * (one offer per slot at a time). The offer is a notice: the booking itself still goes through hold + explicit confirmation.
   */
  async offerFreedSlots(opts: { now?: Date; tenantId?: string; offerTtlMin?: number } = {}): Promise<number> {
    const now = opts.now ?? null;
    const ttl = opts.offerTtlMin ?? 120;
    await this.pool.query(
      `UPDATE waitlist_entries SET status = 'WAITING' WHERE status = 'OFFERED' AND offer_expires_at <= COALESCE($1::timestamptz, now()) AND ($2::uuid IS NULL OR tenant_id = $2)`,
      [now, opts.tenantId ?? null]);
    const waiting = await rows<{ id: string; tenant_id: string; clinic_id: string; patient_id: string; service_id: string; professional_id: string | null }>(this.pool,
      `SELECT w.id, w.tenant_id, w.clinic_id, w.patient_id, w.service_id, w.professional_id FROM waitlist_entries w
        JOIN patients p ON (p.tenant_id, p.id) = (w.tenant_id, w.patient_id)
        JOIN current_whatsapp_consents g ON (g.tenant_id, g.patient_id) = (p.tenant_id, p.id)
        WHERE w.status = 'WAITING' AND g.granted AND NOT p.opt_out AND ($1::uuid IS NULL OR w.tenant_id = $1)
        ORDER BY w.priority DESC, w.created_at LIMIT 50`, [opts.tenantId ?? null]);
    const scheduling = new SchedulingService(this.pool);
    let offered = 0;
    for (const w of waiting) {
      const ctx: Ctx = { tenantId: w.tenant_id, actor: { type: 'system', id: 'waitlist' }, ...(now ? { now } : {}) };
      const at = now ?? new Date();
      const found = await scheduling.searchAvailability(ctx, {
        clinicId: w.clinic_id, serviceId: w.service_id, from: at, to: new Date(at.getTime() + 14 * 86_400_000), professionalId: w.professional_id ?? undefined,
      }).catch(() => ({ slots: [], timezone: 'UTC' }));
      for (const slot of found.slots.slice(0, 5)) {
        const done = await withTx(this.pool, async (c) => {
          const entry = await one<{ phone: string; tz: string; svc: string }>(c,
            `SELECT p.phone_e164 AS phone, k.timezone AS tz, s.name AS svc FROM waitlist_entries w
               JOIN patients p ON p.tenant_id = w.tenant_id AND p.id = w.patient_id JOIN clinics k ON k.tenant_id = w.tenant_id AND k.id = w.clinic_id
               JOIN services s ON s.tenant_id = w.tenant_id AND s.id = w.service_id
              WHERE w.tenant_id = $1 AND w.id = $2 AND w.status = 'WAITING' AND NOT p.opt_out FOR UPDATE OF w SKIP LOCKED`, [w.tenant_id, w.id]);
          if (!entry) return 'gone';
          const taken = await one(c, `SELECT 1 FROM waitlist_entries WHERE tenant_id = $1 AND clinic_id = $2 AND status = 'OFFERED' AND offered_slot_start = $3`, [w.tenant_id, w.clinic_id, slot.startsAt]);
          if (taken) return 'taken';
          const message = await queueSystemMessage(c, ctx, { clinicId: w.clinic_id, patientId: w.patient_id, phone: entry.phone,
            body: `Se liberó un turno de ${entry.svc}: ${fmt(slot.startsAt, entry.tz)}. Si lo querés, escribinos "turno" por acá y lo reservamos con confirmación.` });
          if (!message) return 'gone';
          await c.query(`UPDATE waitlist_entries SET status = 'OFFERED', offered_at = COALESCE($3::timestamptz, now()), offered_slot_start = $4,
              offer_expires_at = COALESCE($3::timestamptz, now()) + make_interval(mins => $5) WHERE tenant_id = $1 AND id = $2`, [w.tenant_id, w.id, now, slot.startsAt, ttl]);
          await audit(c, ctx, { action: 'waitlist.offered', objectType: 'waitlist_entry', objectId: w.id });
          return 'offered';
        });
        if (done === 'offered') { offered += 1; break; }
        if (done === 'gone') break;
      }
    }
    return offered;
  }

  // ------------------------------------------------------------------ patient profile: history, administrative notes, tags

  async addNote(ctx: Ctx, patientId: string, body: string): Promise<{ id: string }> {
    const text = body.trim();
    if (text.length < 1 || text.length > 500) throw new DomainError('VALIDATION', 'La nota admite de 1 a 500 caracteres.');
    try {
      const r = await this.pool.query<{ id: string }>('INSERT INTO patient_notes (tenant_id, patient_id, body, created_by) VALUES ($1,$2,$3,$4) RETURNING id',
        [ctx.tenantId, need(patientId, 'el paciente'), text, actorRef(ctx)]);
      await audit(this.pool, ctx, { action: 'patient.note_added', objectType: 'patient', objectId: patientId }); // never the note text
      return { id: r.rows[0]!.id };
    } catch (e) { if (pgCode(e) === '23503') throw notFound('el paciente'); throw e; }
  }

  async setTags(ctx: Ctx, patientId: string, tags: string[]): Promise<string[]> {
    const clean = [...new Set(tags.map((t) => t.trim().toLowerCase()))].filter(Boolean);
    if (clean.length > 10 || clean.some((t) => !/^[\p{L}\p{N}_ -]{1,24}$/u.test(t))) throw new DomainError('VALIDATION', 'Hasta 10 etiquetas de 1 a 24 caracteres.');
    const r = await this.pool.query('UPDATE patients SET tags = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2', [ctx.tenantId, need(patientId, 'el paciente'), clean]);
    if (!r.rowCount) throw notFound('el paciente');
    await audit(this.pool, ctx, { action: 'patient.tags_set', objectType: 'patient', objectId: patientId });
    return clean;
  }

  async profile(ctx: Ctx, patientId: string) {
    const id = need(patientId, 'el paciente');
    const p = await one<{ full_name: string; phone_e164: string; tags: string[]; opt_out: boolean }>(this.pool,
      'SELECT full_name, phone_e164, tags, opt_out FROM patients WHERE tenant_id = $1 AND id = $2', [ctx.tenantId, id]);
    if (!p) throw notFound('el paciente');
    const appointments = await rows<{ id: string; start_at: Date; status: string; svc: string; prof: string }>(this.pool,
      `SELECT a.id, a.start_at, a.status, s.name AS svc, pr.name AS prof FROM appointments a
         JOIN services s ON s.tenant_id = a.tenant_id AND s.id = a.service_id JOIN professionals pr ON pr.tenant_id = a.tenant_id AND pr.id = a.professional_id
        WHERE a.tenant_id = $1 AND a.patient_id = $2 AND a.status NOT IN ('EXPIRED','HELD','REQUESTED') ORDER BY a.start_at DESC LIMIT 50`, [ctx.tenantId, id]);
    const notes = await rows<{ id: string; body: string; created_by: string; created_at: Date }>(this.pool,
      'SELECT id, body, created_by, created_at FROM patient_notes WHERE tenant_id = $1 AND patient_id = $2 ORDER BY created_at DESC LIMIT 50', [ctx.tenantId, id]);
    const conversations = await rows<{ id: string; mode: string; last_activity_at: Date }>(this.pool,
      'SELECT id, mode, last_activity_at FROM conversations WHERE tenant_id = $1 AND patient_id = $2 ORDER BY last_activity_at DESC LIMIT 10', [ctx.tenantId, id]);
    return {
      id, fullName: p.full_name, phone: p.phone_e164, tags: p.tags, optOut: p.opt_out,
      appointments: appointments.map((a) => ({ id: a.id, startsAt: a.start_at, status: a.status, service: a.svc, professional: a.prof })),
      notes: notes.map((n) => ({ id: n.id, body: n.body, createdBy: n.created_by, createdAt: n.created_at })),
      conversations: conversations.map((c) => ({ id: c.id, mode: c.mode, lastActivityAt: c.last_activity_at })),
    };
  }

  // ------------------------------------------------------------------ reply templates for reception

  async listTemplates(ctx: Ctx) {
    return (await rows<{ id: string; shortcut: string; body: string }>(this.pool, 'SELECT id, shortcut, body FROM reply_templates WHERE tenant_id = $1 ORDER BY shortcut', [ctx.tenantId]));
  }

  async saveTemplate(ctx: Ctx, shortcut: string, body: string): Promise<{ id: string }> {
    const key = shortcut.trim().toLowerCase().replace(/^\//, '');
    if (!/^[a-z0-9_-]{2,20}$/.test(key)) throw new DomainError('VALIDATION', 'El atajo usa 2 a 20 letras, números, guion o guion bajo.');
    if (body.trim().length < 1 || body.length > 1000) throw new DomainError('VALIDATION', 'El mensaje admite de 1 a 1000 caracteres.');
    const r = await this.pool.query<{ id: string }>(
      `INSERT INTO reply_templates (tenant_id, shortcut, body) VALUES ($1,$2,$3) ON CONFLICT (tenant_id, shortcut) DO UPDATE SET body = EXCLUDED.body RETURNING id`, [ctx.tenantId, key, body.trim()]);
    await audit(this.pool, ctx, { action: 'template.saved', objectType: 'reply_template', objectId: r.rows[0]!.id });
    return { id: r.rows[0]!.id };
  }

  async deleteTemplate(ctx: Ctx, id: string): Promise<void> {
    const r = await this.pool.query('DELETE FROM reply_templates WHERE tenant_id = $1 AND id = $2', [ctx.tenantId, need(id, 'la plantilla')]);
    if (!r.rowCount) throw notFound('la plantilla');
  }

  // ------------------------------------------------------------------ initial import (CSV)

  /** CSV with header `nombre,telefono` (also `name,phone`). Reports line numbers only: no personal data in the report or the trail. */
  async importPatients(ctx: Ctx, csv: string, dryRun = false): Promise<ImportReport> {
    const lines = parseCsv(csv);
    if (lines.length === 0) throw new DomainError('VALIDATION', 'El archivo está vacío.');
    const header = lines[0]!.map((h) => h.trim().toLowerCase());
    const ni = header.findIndex((h) => h === 'nombre' || h === 'name');
    const pi = header.findIndex((h) => h === 'telefono' || h === 'teléfono' || h === 'phone');
    if (ni < 0 || pi < 0) throw new DomainError('VALIDATION', 'Faltan las columnas "nombre" y "telefono".');
    const body = lines.slice(1);
    if (body.length > 2000) throw new DomainError('VALIDATION', 'Se admiten hasta 2000 filas por importación.');
    const report: ImportReport = { total: body.length, created: 0, duplicates: 0, invalid: [] };
    const seen = new Set<string>();
    await withTx(this.pool, async (c) => {
      for (const [i, cells] of body.entries()) {
        const line = i + 2;
        const name = (cells[ni] ?? '').trim().replace(/\s+/g, ' ');
        let phone: string;
        try { phone = normalizePhoneE164(cells[pi] ?? ''); } catch { report.invalid.push({ line, reason: 'Teléfono inválido' }); continue; }
        if (name.length < 2 || name.length > 120) { report.invalid.push({ line, reason: 'Nombre inválido' }); continue; }
        if (seen.has(phone)) { report.duplicates += 1; continue; }
        seen.add(phone);
        const r = await c.query('INSERT INTO patients (tenant_id, full_name, phone_e164) VALUES ($1,$2,$3) ON CONFLICT (tenant_id, phone_e164) DO NOTHING', [ctx.tenantId, name, phone]);
        if (r.rowCount) report.created += 1; else report.duplicates += 1;
      }
      if (dryRun) throw new RollbackDryRun();
      await audit(c, ctx, { action: 'patients.imported', objectType: 'patient', metadata: { created: report.created, duplicates: report.duplicates, invalid: report.invalid.length } });
    }).catch((e) => { if (!(e instanceof RollbackDryRun)) throw e; });
    return report;
  }

  // ------------------------------------------------------------------ reschedule by reception (hold made with createHold)

  /** Atomically moves an appointment to a held slot: the old interval is released and the new one booked, or nothing changes. */
  async reschedule(ctx: Ctx, input: { appointmentId: string; holdId: string; token: string }): Promise<{ appointmentId: string; startsAt: Date }> {
    const apptId = need(input.appointmentId, 'el turno');
    const holdId = need(input.holdId, 'la reserva provisoria');
    const now = ctx.now ?? new Date();
    return withTx(this.pool, async (c) => {
      const old = await one<{ professional_id: string; patient_id: string; service_id: string; status: string; clinic_id: string }>(c,
        'SELECT professional_id, patient_id, service_id, status, clinic_id FROM appointments WHERE tenant_id = $1 AND id = $2', [ctx.tenantId, apptId]);
      if (!old) throw notFound('el turno');
      const hold0 = await one<{ professional_id: string }>(c, 'SELECT professional_id FROM booking_holds WHERE tenant_id = $1 AND id = $2', [ctx.tenantId, holdId]);
      if (!hold0) throw notFound('la reserva provisoria');
      for (const p of [...new Set([old.professional_id, hold0.professional_id])].sort()) await lockProfessionalAgenda(c, ctx.tenantId, p);
      const cur = await one<{ status: string }>(c, 'SELECT status FROM appointments WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [ctx.tenantId, apptId]);
      if (cur?.status !== 'CONFIRMED') throw new DomainError('RULE_VIOLATION', 'Solo se reprograman turnos confirmados.');
      assertAppointmentTransition('CONFIRMED', 'CANCELLED');
      const hold = await one<{ clinic_id: string; professional_id: string; service_id: string; start_at: Date; end_at: Date; occupied_until: Date; status: string; expires_at: Date; token_hash: string }>(c,
        'SELECT * FROM booking_holds WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [ctx.tenantId, holdId]);
      if (!hold || !safeEqualHex(sha256(input.token ?? ''), hold.token_hash)) throw new DomainError('INVALID_TOKEN', 'Invalid confirmation token');
      if (hold.status !== 'ACTIVE' || hold.expires_at.getTime() <= now.getTime()) throw new DomainError('HOLD_EXPIRED', 'The hold has expired');
      if (hold.clinic_id !== old.clinic_id || hold.service_id !== old.service_id) throw new DomainError('RULE_VIOLATION', 'La reprogramación debe ser de la misma sede y práctica.');
      await c.query(`UPDATE appointments SET status = 'CANCELLED', cancelled_at = $3, cancellation_reason = 'Reprogramado', cancelled_by = $4, version = version + 1, updated_at = $3
                      WHERE tenant_id = $1 AND id = $2`, [ctx.tenantId, apptId, now, actorRef(ctx)]);
      let id: string;
      try {
        const ins = await c.query<{ id: string }>(
          `INSERT INTO appointments (tenant_id, clinic_id, patient_id, professional_id, service_id, start_at, end_at, occupied_until, status, created_at, updated_at, rescheduled_from)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'CONFIRMED',$9,$9,$10) RETURNING id`,
          [ctx.tenantId, hold.clinic_id, old.patient_id, hold.professional_id, hold.service_id, hold.start_at, hold.end_at, hold.occupied_until, now, apptId]);
        id = ins.rows[0]!.id;
      } catch (e) {
        if (pgCode(e) === '23P01') throw new DomainError('SLOT_TAKEN', 'The slot is no longer available');
        throw e;
      }
      await c.query(`UPDATE booking_holds SET status = 'CONSUMED', appointment_id = $3 WHERE tenant_id = $1 AND id = $2`, [ctx.tenantId, holdId, id]);
      await audit(c, ctx, { action: 'appointment.rescheduled', objectType: 'appointment', objectId: id, metadata: { from: apptId } });
      await c.query(`INSERT INTO outbox_events (tenant_id, aggregate_type, aggregate_id, type, payload_min) VALUES ($1,'appointment',$2,'appointment.confirmed',$3)`,
        [ctx.tenantId, id, JSON.stringify({ id })]);
      return { appointmentId: id, startsAt: hold.start_at };
    });
  }

  // ------------------------------------------------------------------ post-attendance surveys

  async configureSurveys(ctx: Ctx, clinicId: string, enabled: boolean): Promise<void> {
    const r = await this.pool.query('UPDATE clinics SET surveys_enabled = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2', [ctx.tenantId, need(clinicId, 'la sede'), enabled]);
    if (!r.rowCount) throw notFound('la sede');
    await audit(this.pool, ctx, { action: 'surveys.configured', objectType: 'clinic', objectId: clinicId, metadata: { enabled } });
  }

  async surveysEnabled(ctx: Ctx, clinicId: string): Promise<boolean> {
    const r = await one<{ surveys_enabled: boolean }>(this.pool, 'SELECT surveys_enabled FROM clinics WHERE tenant_id = $1 AND id = $2', [ctx.tenantId, need(clinicId, 'la sede')]);
    if (!r) throw notFound('la sede');
    return r.surveys_enabled;
  }

  /** Worker step: one authorized survey per completed appointment within 48 h of the attendance record. */
  async enqueueSurveys(opts: { now?: Date; tenantId?: string; limit?: number } = {}): Promise<number> {
    const now = opts.now ?? null;
    const due = await rows<{ id: string; tenant_id: string }>(this.pool,
      `SELECT a.id, a.tenant_id FROM appointments a JOIN clinics k ON k.tenant_id = a.tenant_id AND k.id = a.clinic_id
        JOIN patients p ON (p.tenant_id, p.id) = (a.tenant_id, a.patient_id)
        JOIN current_whatsapp_consents g ON (g.tenant_id, g.patient_id) = (p.tenant_id, p.id)
        WHERE a.status = 'COMPLETED' AND a.survey_sent_at IS NULL AND k.surveys_enabled
          AND g.granted AND NOT p.opt_out
          AND a.updated_at > COALESCE($1::timestamptz, now()) - interval '48 hours' AND ($2::uuid IS NULL OR a.tenant_id = $2)
        ORDER BY a.updated_at LIMIT $3`, [now, opts.tenantId ?? null, opts.limit ?? 50]);
    let sent = 0;
    for (const d of due) {
      const ok = await withTx(this.pool, async (c) => {
        const a = await one<{ clinic_id: string; patient_id: string; phone: string; name: string }>(c,
          `SELECT a.clinic_id, a.patient_id, p.phone_e164 AS phone, k.name FROM appointments a
             JOIN patients p ON p.tenant_id = a.tenant_id AND p.id = a.patient_id JOIN clinics k ON k.tenant_id = a.tenant_id AND k.id = a.clinic_id
            WHERE a.tenant_id = $1 AND a.id = $2 AND a.status = 'COMPLETED' AND a.survey_sent_at IS NULL FOR UPDATE OF a SKIP LOCKED`, [d.tenant_id, d.id]);
        if (!a) return false;
        const ctx: Ctx = { tenantId: d.tenant_id, actor: { type: 'system', id: 'surveys' } };
        const message = await queueSystemMessage(c, ctx, { clinicId: a.clinic_id, patientId: a.patient_id, phone: a.phone,
          body: `Gracias por visitar ${a.name}. ¿Cómo fue tu atención? Respondé con un número del 1 (mala) al 5 (excelente).` });
        if (!message) return false;
        await c.query('UPDATE appointments SET survey_sent_at = COALESCE($3::timestamptz, now()) WHERE tenant_id = $1 AND id = $2', [d.tenant_id, d.id, now]);
        await audit(c, ctx, { action: 'survey.queued', objectType: 'appointment', objectId: d.id });
        return true;
      });
      if (ok) sent += 1;
    }
    return sent;
  }

  /** Stores a 1-5 answer on the latest surveyed appointment still unanswered. Returns false when there is nothing to answer. */
  async recordSurveyAnswer(ctx: Ctx, patientId: string, score: number): Promise<boolean> {
    if (!Number.isInteger(score) || score < 1 || score > 5) return false;
    const r = await this.pool.query(
      `UPDATE appointments SET survey_score = $3, survey_answered_at = COALESCE($4::timestamptz, now())
        WHERE id = (SELECT id FROM appointments WHERE tenant_id = $1 AND patient_id = $2 AND survey_sent_at IS NOT NULL AND survey_score IS NULL
                     ORDER BY survey_sent_at DESC LIMIT 1 FOR UPDATE SKIP LOCKED) AND tenant_id = $1`,
      [ctx.tenantId, need(patientId, 'el paciente'), score, ctx.now ?? null]);
    if (r.rowCount) await audit(this.pool, ctx, { action: 'survey.answered', objectType: 'patient', objectId: patientId, metadata: { score } });
    return (r.rowCount ?? 0) > 0;
  }

  // ------------------------------------------------------------------ audit integrity

  /** Verifies the tamper-evident chain of the caller's tenant. `firstBroken` is null when intact. */
  async verifyAuditChain(ctx: Ctx): Promise<{ checked: number; firstBroken: number | null }> {
    const r = await one<{ checked: string; first_broken: string | null }>(this.pool, 'SELECT checked, first_broken FROM verify_audit_chain($1)', [ctx.tenantId]);
    return { checked: Number(r!.checked), firstBroken: r!.first_broken === null ? null : Number(r!.first_broken) };
  }

  // ------------------------------------------------------------------ metrics

  async metrics(ctx: Ctx, clinicId: string, from: Date, to: Date): Promise<ClinicMetrics> {
    const id = need(clinicId, 'la sede');
    if (!(from < to) || to.getTime() - from.getTime() > 366 * 86_400_000) throw new DomainError('VALIDATION', 'Rango de fechas inválido (máximo un año).');
    const a = (await one<Record<string, string>>(this.pool,
      `SELECT count(*) FILTER (WHERE status IN ('CONFIRMED','IN_PROGRESS','COMPLETED','NO_SHOW')) AS booked,
              count(*) FILTER (WHERE status = 'COMPLETED') AS completed, count(*) FILTER (WHERE status = 'NO_SHOW') AS no_show,
              count(*) FILTER (WHERE status = 'CANCELLED') AS cancelled, count(*) FILTER (WHERE reminder_sent_at IS NOT NULL) AS reminders_sent,
              count(*) FILTER (WHERE attendance_response = 'CONFIRMED') AS reminders_confirmed,
              count(*) FILTER (WHERE attendance_response = 'CANCEL_REQUESTED') AS cancel_requested,
              count(survey_score) AS survey_answers, avg(survey_score)::float8 AS survey_avg
         FROM appointments WHERE tenant_id = $1 AND clinic_id = $2 AND start_at >= $3 AND start_at < $4`, [ctx.tenantId, id, from, to]))!;
    const byAgent = Number((await one<{ n: string }>(this.pool,
      `SELECT count(*) AS n FROM audit_events e JOIN appointments p ON p.tenant_id = e.tenant_id AND p.id::text = e.object_id
        WHERE e.tenant_id = $1 AND e.action = 'appointment.confirmed' AND e.actor_type = 'agent' AND p.clinic_id = $2 AND p.start_at >= $3 AND p.start_at < $4`,
      [ctx.tenantId, id, from, to]))!.n);
    const w = (await one<Record<string, string>>(this.pool,
      `SELECT count(*) FILTER (WHERE status = 'WAITING') AS waiting, count(*) FILTER (WHERE status = 'OFFERED') AS offered, count(*) FILTER (WHERE status = 'BOOKED') AS booked
         FROM waitlist_entries WHERE tenant_id = $1 AND clinic_id = $2`, [ctx.tenantId, id]))!;
    const h = (await one<{ n: string; med: string | null }>(this.pool,
      `WITH esc AS (SELECT c.id, c.tenant_id, (SELECT min(m.created_at) FROM messages m WHERE m.tenant_id = c.tenant_id AND m.conversation_id = c.id AND m.direction = 'OUT' AND m.sender_kind = 'BOT' AND m.conversation_version > 1) AS t0
                      FROM conversations c WHERE c.tenant_id = $1 AND c.clinic_id = $2 AND c.created_at >= $3 AND c.created_at < $4 AND c.version > 1),
            resp AS (SELECT e.id, extract(epoch FROM (min(m.created_at) - e.t0)) AS secs FROM esc e
                      JOIN messages m ON m.tenant_id = e.tenant_id AND m.conversation_id = e.id AND m.sender_kind = 'HUMAN' AND m.created_at >= e.t0 WHERE e.t0 IS NOT NULL GROUP BY e.id, e.t0)
       SELECT (SELECT count(*) FROM esc) AS n, (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY secs) FROM resp) AS med`, [ctx.tenantId, id, from, to]))!;
    const noShow = Number(a.no_show), completed = Number(a.completed);
    return {
      from, to, booked: Number(a.booked), bookedByAgent: byAgent, completed, noShow, cancelled: Number(a.cancelled),
      noShowRate: noShow + completed > 0 ? noShow / (noShow + completed) : null,
      remindersSent: Number(a.reminders_sent), remindersConfirmed: Number(a.reminders_confirmed), cancelRequested: Number(a.cancel_requested),
      waitlistWaiting: Number(w.waiting), waitlistOffered: Number(w.offered), waitlistBooked: Number(w.booked),
      surveyAnswers: Number(a.survey_answers), surveyAverage: a.survey_avg === null ? null : Math.round(Number(a.survey_avg) * 100) / 100,
      handoffs: Number(h.n), medianReceptionResponseSec: h.med === null ? null : Math.round(Number(h.med)),
    };
  }
}

class RollbackDryRun extends Error {}

/** Minimal RFC 4180 reader: quoted fields, escaped quotes, CRLF, `;` or `,` separator (Excel in Spanish exports with `;`). */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const sep = (src.split(/\r?\n/, 1)[0] ?? '').includes(';') ? ';' : ',';
  const out: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') { if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x.trim() !== '')) out.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== '')) out.push(row);
  return out;
}
