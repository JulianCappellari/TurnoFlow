import { afterAll, describe, expect, it } from 'vitest';
import { GrowthService, PrivacyService, SchedulingService, dispatchOutbox, MockWhatsAppSender, parseCsv } from '../src/index.ts';
import { MONDAY_09, NOW, addPatient, book, createWorld, ctxFor, makePool } from './fixtures.ts';

const pool = makePool(10);
afterAll(() => pool.end());
const growth = new GrowthService(pool);
const sched = new SchedulingService(pool);
const privacy = new PrivacyService(pool);

const msgs = async (tenantId: string) => (await pool.query<{ body: string; sender_kind: string }>(
  'SELECT body, sender_kind FROM messages WHERE tenant_id = $1 ORDER BY created_at', [tenantId])).rows;

describe('reminders', () => {
  it('queues one reminder inside the lead window, once, and records the reply', async () => {
    const w = await createWorld(pool);
    const patient = w.patientIds[0]!;
    const appt = await book(sched, w, patient, MONDAY_09);
    const ctx = ctxFor(w);
    expect(await growth.enqueueDueReminders({ now: NOW, tenantId: w.tenantId })).toBe(0); // reminders off
    await growth.configureReminders(ctx, w.clinicId, true, 1440);
    expect(await growth.enqueueDueReminders({ now: NOW, tenantId: w.tenantId })).toBe(0); // 6 days away
    const near = new Date(MONDAY_09.getTime() - 20 * 3_600_000);
    expect(await growth.enqueueDueReminders({ now: near, tenantId: w.tenantId })).toBe(0);
    expect(await growth.recordReminderReply({ ...ctx, now: near }, patient, 'CONFIRMED')).toBeNull();
    await privacy.setWhatsAppConsent(ctx, patient, 'WRITTEN');
    expect(await growth.enqueueDueReminders({ now: near, tenantId: w.tenantId })).toBe(1);
    expect(await growth.enqueueDueReminders({ now: near, tenantId: w.tenantId })).toBe(0); // idempotent
    const m = await msgs(w.tenantId);
    expect(m).toHaveLength(1);
    expect(m[0]!.sender_kind).toBe('SYSTEM');
    expect(m[0]!.body).toContain('CONFIRMO');
    const r = await growth.recordReminderReply({ ...ctx, now: near }, patient, 'CONFIRMED');
    expect(r?.appointmentId).toBe(appt.appointmentId);
    expect(await growth.recordReminderReply({ ...ctx, now: near }, patient, 'CONFIRMED')).toBeNull(); // already answered
    const metrics = await growth.metrics(ctx, w.clinicId, new Date('2030-01-01'), new Date('2030-02-01'));
    expect(metrics.remindersSent).toBe(1);
    expect(metrics.remindersConfirmed).toBe(1);
  });

  it('never queues for an opted-out patient and delivery respects opt-out', async () => {
    const w = await createWorld(pool);
    await book(sched, w, w.patientIds[0]!, MONDAY_09);
    await privacy.setWhatsAppConsent(ctxFor(w), w.patientIds[0]!, 'WRITTEN');
    await privacy.setOptOut(ctxFor(w), w.patientIds[0]!, true);
    await growth.configureReminders(ctxFor(w), w.clinicId, true, 1440);
    expect(await growth.enqueueDueReminders({ now: new Date(MONDAY_09.getTime() - 3_600_000), tenantId: w.tenantId })).toBe(0);
    expect(await msgs(w.tenantId)).toHaveLength(0);
  });

  it('delivers through the dispatcher when the clinic has a channel account', async () => {
    const w = await createWorld(pool);
    await pool.query(`INSERT INTO channel_accounts (tenant_id, clinic_id, provider, external_account_ref) VALUES ($1,$2,'whatsapp',$3)`, [w.tenantId, w.clinicId, `pn-${w.tenantId}`]);
    await book(sched, w, w.patientIds[0]!, MONDAY_09);
    await privacy.setWhatsAppConsent(ctxFor(w), w.patientIds[0]!, 'WRITTEN');
    await growth.configureReminders(ctxFor(w), w.clinicId, true, 1440);
    await growth.enqueueDueReminders({ now: new Date(MONDAY_09.getTime() - 3_600_000), tenantId: w.tenantId });
    const sender = new MockWhatsAppSender();
    const r = await dispatchOutbox(pool, sender, { tenantId: w.tenantId });
    expect(r.sent).toBe(1);
  });

  it.each([false, true])('suppresses queued outreach after withdrawal, even if new consent is recorded (%s)', async (regrant) => {
    const w = await createWorld(pool);
    const ctx = ctxFor(w);
    const patient = w.patientIds[0]!;
    await privacy.setWhatsAppConsent(ctx, patient, 'IN_PERSON');
    await book(sched, w, patient, MONDAY_09);
    await growth.configureReminders(ctx, w.clinicId, true, 1440);
    expect(await growth.enqueueDueReminders({ now: new Date(MONDAY_09.getTime() - 3_600_000), tenantId: w.tenantId })).toBe(1);
    await privacy.setOptOut(ctx, patient, true);
    if (regrant) await privacy.setWhatsAppConsent(ctx, patient, 'IN_PERSON');
    const sender = new MockWhatsAppSender();
    expect(await dispatchOutbox(pool, sender, { tenantId: w.tenantId })).toMatchObject({ sent: 0, suppressed: 1 });
    expect(sender.sent).toEqual([]);
    const event = await pool.query<{ last_error: string }>("SELECT last_error FROM outbox_events WHERE tenant_id = $1 AND type = 'message.send_requested'", [w.tenantId]);
    expect(event.rows[0]!.last_error).toBe(regrant ? 'WHATSAPP_CONSENT_REQUIRED' : 'PATIENT_OPT_OUT');
  });
});

describe('waitlist', () => {
  it('offers a free slot to the highest priority entry only, expires it, and marks booked', async () => {
    const w = await createWorld(pool, { patients: 3 });
    const ctx = ctxFor(w);
    const [low, high] = [w.patientIds[0]!, w.patientIds[1]!];
    await growth.addToWaitlist(ctx, { clinicId: w.clinicId, patientId: low, serviceId: w.serviceId, priority: 1 });
    await growth.addToWaitlist(ctx, { clinicId: w.clinicId, patientId: high, serviceId: w.serviceId, priority: 50 });
    await expect(growth.addToWaitlist(ctx, { clinicId: w.clinicId, patientId: low, serviceId: w.serviceId })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await growth.listWaitlist(ctx, w.clinicId)).map((e) => e.patientId)).toEqual([high, low]);
    expect(await growth.offerFreedSlots({ now: NOW, tenantId: w.tenantId })).toBe(0);
    await privacy.setWhatsAppConsent(ctx, low, 'WRITTEN');
    await privacy.setWhatsAppConsent(ctx, high, 'WRITTEN');
    expect(await growth.offerFreedSlots({ now: NOW, tenantId: w.tenantId })).toBe(2); // same slot never offered twice: second gets the next
    const offered = await pool.query<{ offered_slot_start: Date }>(`SELECT offered_slot_start FROM waitlist_entries WHERE tenant_id = $1 AND status = 'OFFERED'`, [w.tenantId]);
    expect(new Set(offered.rows.map((r) => r.offered_slot_start.getTime())).size).toBe(2);
    expect(await growth.offerFreedSlots({ now: NOW, tenantId: w.tenantId })).toBe(0);
    await growth.offerFreedSlots({ now: new Date(NOW.getTime() + 3 * 3_600_000), tenantId: w.tenantId }); // offers expired, re-offered
    await book(sched, w, high, MONDAY_09);
    const status = await pool.query<{ status: string }>('SELECT status FROM waitlist_entries WHERE tenant_id = $1 AND patient_id = $2', [w.tenantId, high]);
    expect(status.rows[0]!.status).toBe('BOOKED');
  });

  it('is tenant isolated', async () => {
    const a = await createWorld(pool);
    const b = await createWorld(pool);
    const e = await growth.addToWaitlist(ctxFor(a), { clinicId: a.clinicId, patientId: a.patientIds[0]!, serviceId: a.serviceId });
    await expect(growth.removeFromWaitlist(ctxFor(b), e.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(growth.addToWaitlist(ctxFor(b), { clinicId: b.clinicId, patientId: a.patientIds[0]!, serviceId: b.serviceId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('patient profile, templates, import', () => {
  it('keeps administrative notes and tags per tenant', async () => {
    const a = await createWorld(pool);
    const b = await createWorld(pool);
    const p = a.patientIds[0]!;
    await growth.addNote(ctxFor(a), p, 'Prefiere turnos a la tarde');
    expect(await growth.setTags(ctxFor(a), p, ['VIP', ' vip ', 'ortodoncia'])).toEqual(['vip', 'ortodoncia']);
    await expect(growth.setTags(ctxFor(a), p, ['<script>'])).rejects.toMatchObject({ code: 'VALIDATION' });
    const prof = await growth.profile(ctxFor(a), p);
    expect(prof.notes[0]!.body).toBe('Prefiere turnos a la tarde');
    await expect(growth.profile(ctxFor(b), p)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(growth.addNote(ctxFor(b), p, 'x')).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const audit = await pool.query(`SELECT metadata::text AS m FROM audit_events WHERE tenant_id = $1 AND action = 'patient.note_added'`, [a.tenantId]);
    expect(audit.rows[0]!.m).not.toContain('tarde');
  });

  it('manages reply templates', async () => {
    const w = await createWorld(pool);
    await growth.saveTemplate(ctxFor(w), '/Hola', 'Hola, ¿en qué te ayudamos?');
    await growth.saveTemplate(ctxFor(w), 'hola', 'Hola de nuevo');
    const list = await growth.listTemplates(ctxFor(w));
    expect(list).toHaveLength(1);
    expect(list[0]!.body).toBe('Hola de nuevo');
    await expect(growth.saveTemplate(ctxFor(w), 'a', 'x')).rejects.toMatchObject({ code: 'VALIDATION' });
    await growth.deleteTemplate(ctxFor(w), list[0]!.id);
    expect(await growth.listTemplates(ctxFor(w))).toHaveLength(0);
  });

  it('imports a CSV with dry run, duplicates and invalid rows', async () => {
    const w = await createWorld(pool, { patients: 0 });
    const csv = '﻿nombre;telefono\r\n"Ana Test";+5491100000001\nBeto Test;+54 9 11 0000-0002\nBeto Dos;+5491100000002\nX;+5491100000003\nCarla;12\n';
    const dry = await growth.importPatients(ctxFor(w), csv, true);
    expect(dry).toMatchObject({ total: 5, created: 2, duplicates: 1 });
    expect(dry.invalid.map((i) => i.line)).toEqual([5, 6]);
    expect((await pool.query('SELECT 1 FROM patients WHERE tenant_id = $1', [w.tenantId])).rowCount).toBe(0);
    expect((await growth.importPatients(ctxFor(w), csv)).created).toBe(2);
    expect((await growth.importPatients(ctxFor(w), csv)).created).toBe(0);
    await expect(growth.importPatients(ctxFor(w), 'a,b\n1,2')).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('parses quoted CSV', () => {
    expect(parseCsv('a,b\n"x,1","he said ""hi"""\n')).toEqual([['a', 'b'], ['x,1', 'he said "hi"']]);
  });
});

describe('reschedule and metrics', () => {
  it('moves an appointment atomically and refuses a taken or foreign hold', async () => {
    const w = await createWorld(pool);
    const ctx = ctxFor(w);
    const appt = await book(sched, w, w.patientIds[0]!, MONDAY_09);
    const later = new Date(MONDAY_09.getTime() + 3_600_000);
    const hold = await sched.createHold(ctx, { professionalId: w.professionalId, serviceId: w.serviceId, startsAt: later });
    await expect(growth.reschedule(ctx, { appointmentId: appt.appointmentId, holdId: hold.holdId, token: 'bad' })).rejects.toMatchObject({ code: 'INVALID_TOKEN' });
    const moved = await growth.reschedule(ctx, { appointmentId: appt.appointmentId, holdId: hold.holdId, token: hold.token });
    expect(moved.startsAt.getTime()).toBe(later.getTime());
    const rows = await pool.query<{ status: string }>('SELECT status FROM appointments WHERE tenant_id = $1 ORDER BY start_at', [w.tenantId]);
    expect(rows.rows.map((r) => r.status)).toEqual(['CANCELLED', 'CONFIRMED']);
    await expect(growth.reschedule(ctx, { appointmentId: appt.appointmentId, holdId: hold.holdId, token: hold.token })).rejects.toBeTruthy(); // already cancelled
    const other = await createWorld(pool);
    await expect(growth.reschedule(ctxFor(other), { appointmentId: moved.appointmentId, holdId: hold.holdId, token: hold.token })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('computes clinic metrics', async () => {
    const w = await createWorld(pool, { patients: 3 });
    for (const [i, p] of w.patientIds.entries()) await book(sched, w, p, new Date(MONDAY_09.getTime() + i * 3_600_000));
    const m = await growth.metrics(ctxFor(w), w.clinicId, new Date('2030-01-01'), new Date('2030-02-01'));
    expect(m.booked).toBe(3);
    expect(m.noShowRate).toBeNull();
    await expect(growth.metrics(ctxFor(w), w.clinicId, new Date('2030-02-01'), new Date('2030-01-01'))).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(addPatient).toBeTypeOf('function');
  });
});

describe('surveys and audit chain', () => {
  it('sends one survey after attendance, records the 1-5 answer and averages it', async () => {
    const w = await createWorld(pool);
    const ctx = ctxFor(w);
    const appt = await book(sched, w, w.patientIds[0]!, MONDAY_09);
    await growth.configureSurveys(ctx, w.clinicId, true);
    expect(await growth.enqueueSurveys({ now: NOW, tenantId: w.tenantId })).toBe(0); // not attended yet
    const after = new Date(MONDAY_09.getTime() + 2 * 3_600_000);
    await sched.recordAttendance({ ...ctx, now: after }, appt.appointmentId, 'COMPLETED');
    expect(await growth.enqueueSurveys({ now: after, tenantId: w.tenantId })).toBe(0);
    await privacy.setWhatsAppConsent(ctx, w.patientIds[0]!, 'WRITTEN');
    expect(await growth.enqueueSurveys({ now: after, tenantId: w.tenantId })).toBe(1);
    expect(await growth.enqueueSurveys({ now: after, tenantId: w.tenantId })).toBe(0);
    expect((await msgs(w.tenantId)).at(-1)!.body).toContain('1 (mala) al 5');
    expect(await growth.recordSurveyAnswer(ctx, w.patientIds[0]!, 9)).toBe(false);
    expect(await growth.recordSurveyAnswer(ctx, w.patientIds[0]!, 4)).toBe(true);
    expect(await growth.recordSurveyAnswer(ctx, w.patientIds[0]!, 5)).toBe(false); // already answered
    const m = await growth.metrics(ctx, w.clinicId, new Date('2030-01-01'), new Date('2030-02-01'));
    expect(m).toMatchObject({ surveyAnswers: 1, surveyAverage: 4 });
  });

  it('detects tampering with an audit row and keeps the chain intact otherwise', async () => {
    const w = await createWorld(pool);
    await book(sched, w, w.patientIds[0]!, MONDAY_09);
    await growth.addNote(ctxFor(w), w.patientIds[0]!, 'nota');
    const ok = await growth.verifyAuditChain(ctxFor(w));
    expect(ok.checked).toBeGreaterThanOrEqual(3);
    expect(ok.firstBroken).toBeNull();
    const client = await pool.connect();
    try {
      await client.query("SET session_replication_role = replica"); // privileged bypass of the append-only trigger, as an attacker with DB access would
      await client.query(`UPDATE audit_events SET action = 'x.forged' WHERE tenant_id = $1 AND chain_no = 2`, [w.tenantId]);
      await client.query("SET session_replication_role = DEFAULT");
    } finally { client.release(); }
    expect((await growth.verifyAuditChain(ctxFor(w))).firstBroken).toBe(2);
    expect((await growth.verifyAuditChain(ctxFor(await createWorld(pool)))).firstBroken).toBeNull(); // other tenant unaffected
  });
});

describe('per professional duration', () => {
  it('uses the override for slots and holds, keeps it when the professional is saved again', async () => {
    const w = await createWorld(pool, { durationMin: 30, stepMin: 30 });
    const { AdminService } = await import('../src/index.ts');
    const admin = new AdminService(pool);
    const ctx = ctxFor(w);
    const from = new Date('2030-01-07T12:00:00Z'), to = new Date('2030-01-07T17:00:00Z');
    const before = await sched.searchAvailability(ctx, { clinicId: w.clinicId, serviceId: w.serviceId, from, to });
    expect(before.slots[0]!.endsAt.getTime() - before.slots[0]!.startsAt.getTime()).toBe(30 * 60_000);
    await admin.setServiceOverride(ctx, w.professionalId, w.serviceId, 60, 0);
    const after = await sched.searchAvailability(ctx, { clinicId: w.clinicId, serviceId: w.serviceId, from, to });
    expect(after.slots[0]!.endsAt.getTime() - after.slots[0]!.startsAt.getTime()).toBe(60 * 60_000);
    const appt = await book(sched, w, w.patientIds[0]!, from);
    const row = await pool.query<{ mins: number }>(`SELECT extract(epoch FROM end_at - start_at)/60 AS mins FROM appointments WHERE id = $1`, [appt.appointmentId]);
    expect(Number(row.rows[0]!.mins)).toBe(60);
    await admin.saveProfessional(ctx, w.clinicId, w.professionalId, { name: 'Dra. Test', specialty: null, active: true, serviceIds: [w.serviceId] });
    const kept = await pool.query('SELECT duration_min FROM professional_services WHERE tenant_id = $1', [w.tenantId]);
    expect(kept.rows[0].duration_min).toBe(60);
    expect((await admin.settings(ctx, w.clinicId)).overrides).toEqual([{ professionalId: w.professionalId, serviceId: w.serviceId, durationMin: 60, bufferMin: 0 }]);
    await expect(admin.setServiceOverride(ctx, w.professionalId, w.serviceId, 0, null)).rejects.toMatchObject({ code: 'VALIDATION' });
    const other = await createWorld(pool);
    await expect(admin.setServiceOverride(ctxFor(other), w.professionalId, w.serviceId, 20, null)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
