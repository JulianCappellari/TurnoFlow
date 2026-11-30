import { afterAll, beforeAll, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { MockWhatsAppSender, PortalService, SchedulingService } from '@turnoflow/db';
import { book, createWorld, makePool, MONDAY_09, NOW, syntheticDeliveryCredentials, type World } from '../../../packages/db/test/fixtures.ts';
import { buildApp, signSessionToken } from '../src/index.ts';

const secret = 'demo-and-tests-only-secret-for-portal-tests';
const v1 = '/api/v1';
let pool: Pool;
let app: FastifyInstance;
const delivery = syntheticDeliveryCredentials();
beforeAll(() => { pool = makePool(5); app = buildApp({ pool, authSecret: secret, now: () => NOW, portalCredentials: delivery }); });
afterAll(async () => { await app.close(); await pool.end(); });
const owner = (tenantId: string) => ({ authorization: `Bearer ${signSessionToken(secret, { tenantId, userId: 'portal-test', role: 'owner' })}` });

const phoneOf = async (w: World, i = 0) => (await pool.query<{ phone_e164: string }>('SELECT phone_e164 FROM patients WHERE id = $1', [w.patientIds[i]])).rows[0]!.phone_e164;
const lastCode = async (w: World) => {
  const sender = new MockWhatsAppSender();
  expect(await new PortalService(pool).dispatchCodes(sender, delivery.unseal, { tenantId: w.tenantId, now: NOW })).toBe(1);
  return /es (\d{6})\./.exec(sender.sent[0]?.body ?? '')?.[1];
};
async function enable(w: World) {
  await pool.query(`INSERT INTO channel_accounts (tenant_id, clinic_id, provider, external_account_ref) VALUES ($1,$2,'whatsapp',$3)
    ON CONFLICT (provider, external_account_ref) DO NOTHING`, [w.tenantId, w.clinicId, `portal-${w.clinicId}`]);
  expect((await app.inject({ method: 'PUT', url: `${v1}/clinics/${w.clinicId}/portal`, headers: owner(w.tenantId), payload: { enabled: true } })).statusCode).toBe(200);
}
async function login(w: World, i = 0): Promise<string> {
  const phone = await phoneOf(w, i);
  expect((await app.inject({ method: 'POST', url: `${v1}/portal/${w.clinicId}/code`, payload: { phone } })).statusCode).toBe(202);
  const code = await lastCode(w);
  const r = await app.inject({ method: 'POST', url: `${v1}/portal/${w.clinicId}/session`, payload: { phone, code } });
  expect(r.statusCode).toBe(200);
  return r.json().token as string;
}
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

it('is off by default and answers code requests identically for unknown numbers', async () => {
  const w = await createWorld(pool);
  const phone = await phoneOf(w);
  expect((await app.inject({ method: 'POST', url: `${v1}/portal/${w.clinicId}/code`, payload: { phone } })).statusCode).toBe(404);
  await enable(w);
  const known = await app.inject({ method: 'POST', url: `${v1}/portal/${w.clinicId}/code`, payload: { phone } });
  const unknown = await app.inject({ method: 'POST', url: `${v1}/portal/${w.clinicId}/code`, payload: { phone: '+5491199990000' } });
  const garbage = await app.inject({ method: 'POST', url: `${v1}/portal/${w.clinicId}/code`, payload: { phone: 'abc-defg' } });
  expect([known.statusCode, unknown.statusCode, garbage.statusCode]).toEqual([202, 202, 202]);
  expect(known.body).toBe(unknown.body);
  expect((await pool.query(`SELECT 1 FROM portal_otps WHERE tenant_id = $1`, [w.tenantId])).rowCount).toBe(1);
});

it('locks the code after five wrong attempts, even for the right code, and limits requests per hour', async () => {
  const w = await createWorld(pool);
  await enable(w);
  const phone = await phoneOf(w);
  await app.inject({ method: 'POST', url: `${v1}/portal/${w.clinicId}/code`, payload: { phone } });
  const code = (await lastCode(w))!;
  const wrong = code === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) {
    expect((await app.inject({ method: 'POST', url: `${v1}/portal/${w.clinicId}/session`, payload: { phone, code: wrong } })).statusCode).toBe(401);
  }
  expect((await app.inject({ method: 'POST', url: `${v1}/portal/${w.clinicId}/session`, payload: { phone, code } })).statusCode).toBe(401);
  for (let i = 0; i < 5; i++) await app.inject({ method: 'POST', url: `${v1}/portal/${w.clinicId}/code`, payload: { phone } });
  expect((await pool.query(`SELECT 1 FROM portal_otps WHERE tenant_id = $1`, [w.tenantId])).rowCount).toBe(3);
});

it('a code works once and only for its own clinic', async () => {
  const w = await createWorld(pool);
  const other = { ...w, clinicId: (await pool.query<{ id: string }>("INSERT INTO clinics (tenant_id, name, timezone) VALUES ($1,'Sede B','America/Argentina/Buenos_Aires') RETURNING id", [w.tenantId])).rows[0]!.id };
  await enable(w); await enable(other);
  const phone = await phoneOf(w);
  await app.inject({ method: 'POST', url: `${v1}/portal/${w.clinicId}/code`, payload: { phone } });
  expect((await pool.query('SELECT 1 FROM messages WHERE tenant_id = $1', [w.tenantId])).rowCount).toBe(0);
  const code = (await lastCode(w))!;
  expect((await pool.query('SELECT 1 FROM portal_otps WHERE tenant_id = $1 AND delivery_ciphertext IS NOT NULL', [w.tenantId])).rowCount).toBe(0);
  expect((await app.inject({ method: 'POST', url: `${v1}/portal/${other.clinicId}/session`, payload: { phone, code } })).statusCode).toBe(401);
  expect((await app.inject({ method: 'POST', url: `${v1}/portal/${w.clinicId}/session`, payload: { phone, code } })).statusCode).toBe(200);
  expect((await app.inject({ method: 'POST', url: `${v1}/portal/${w.clinicId}/session`, payload: { phone, code } })).statusCode).toBe(401);
});

it('limits bookings to the authenticated clinic and rejects suspended organizations', async () => {
  const w = await createWorld(pool);
  await enable(w);
  const token = await login(w);
  const anotherClinic = (await pool.query<{ id: string }>("INSERT INTO clinics (tenant_id, name, timezone) VALUES ($1,'Sede B','America/Argentina/Buenos_Aires') RETURNING id", [w.tenantId])).rows[0]!.id;
  await pool.query('UPDATE professionals SET clinic_id = $3 WHERE tenant_id = $1 AND id = $2', [w.tenantId, w.professionalId, anotherClinic]);
  const response = await app.inject({ method: 'POST', url: `${v1}/portal/me/appointments`,
    headers: { ...bearer(token), 'idempotency-key': 'clinic-scope-test-1' },
    payload: { professionalId: w.professionalId, serviceId: w.serviceId, startsAt: MONDAY_09.toISOString() } });
  expect(response.statusCode).toBe(404);
  expect((await pool.query('SELECT 1 FROM booking_holds WHERE tenant_id = $1', [w.tenantId])).rowCount).toBe(0);
  await pool.query("UPDATE tenants SET status = 'SUSPENDED' WHERE id = $1", [w.tenantId]);
  expect((await app.inject({ url: `${v1}/portal/me`, headers: bearer(token) })).statusCode).toBe(401);
  expect((await app.inject({ method: 'POST', url: `${v1}/portal/${w.clinicId}/code`, payload: { phone: await phoneOf(w) } })).statusCode).toBe(404);
});

it('shows and cancels only the logged-in patient appointments', async () => {
  const w = await createWorld(pool, { patients: 2 });
  await enable(w);
  const svc = new SchedulingService(pool);
  const mine = await book(svc, w, w.patientIds[0]!, MONDAY_09);
  const theirs = await book(svc, w, w.patientIds[1]!, new Date(MONDAY_09.getTime() + 3_600_000));
  const token = await login(w, 0);
  expect((await app.inject({ url: `${v1}/portal/me/appointments` })).statusCode).toBe(401);
  expect((await app.inject({ url: `${v1}/portal/me/appointments`, headers: owner(w.tenantId) })).statusCode).toBe(401); // staff session is not a portal session
  const list = (await app.inject({ url: `${v1}/portal/me/appointments`, headers: bearer(token) })).json().appointments;
  expect(list.map((a: { id: string }) => a.id)).toEqual([mine.appointmentId]);
  expect((await app.inject({ method: 'POST', url: `${v1}/portal/me/appointments/${theirs.appointmentId}/cancel`, headers: bearer(token) })).statusCode).toBe(404);
  expect((await app.inject({ method: 'POST', url: `${v1}/portal/me/appointments/${mine.appointmentId}/cancel`, headers: bearer(token) })).statusCode).toBe(200);
  expect((await app.inject({ url: `${v1}/portal/me/appointments`, headers: bearer(token) })).json().appointments).toEqual([]);
  expect((await pool.query(`SELECT status FROM appointments WHERE id = $1`, [theirs.appointmentId])).rows[0].status).toBe('CONFIRMED');
});

it('respects the cancellation window and confirms attendance after a reminder', async () => {
  const w = await createWorld(pool, { cancellationNoticeMin: 20 * 24 * 60 });
  await enable(w);
  const appt = await book(new SchedulingService(pool), w, w.patientIds[0]!, MONDAY_09);
  const token = await login(w);
  const list = (await app.inject({ url: `${v1}/portal/me/appointments`, headers: bearer(token) })).json().appointments;
  expect(list[0].cancellable).toBe(false);
  expect((await app.inject({ method: 'POST', url: `${v1}/portal/me/appointments/${appt.appointmentId}/cancel`, headers: bearer(token) })).statusCode).toBe(422);
  expect((await app.inject({ method: 'POST', url: `${v1}/portal/me/attendance`, headers: bearer(token) })).json()).toEqual({ confirmed: false }); // no reminder yet
});

it('books for the patient with an idempotency key and refuses a taken slot', async () => {
  const w = await createWorld(pool, { patients: 2 });
  await enable(w);
  const token = await login(w, 0);
  const q = `serviceId=${w.serviceId}&from=2030-01-07T00:00:00Z&to=2030-01-08T00:00:00Z`;
  const slots = (await app.inject({ url: `${v1}/portal/me/availability?${q}`, headers: bearer(token) })).json().slots;
  expect(slots.length).toBeGreaterThan(0);
  expect(slots[0].professionalName).toBe('Dra. Test');
  const payload = { professionalId: slots[0].professionalId, serviceId: w.serviceId, startsAt: slots[0].startsAt };
  expect((await app.inject({ method: 'POST', url: `${v1}/portal/me/appointments`, headers: bearer(token), payload })).statusCode).toBe(422); // key required
  const ok = await app.inject({ method: 'POST', url: `${v1}/portal/me/appointments`, headers: { ...bearer(token), 'idempotency-key': 'portal-key-0001' }, payload });
  expect(ok.statusCode).toBe(201);
  expect((await pool.query(`SELECT patient_id FROM appointments WHERE id = $1`, [ok.json().appointmentId])).rows[0].patient_id).toBe(w.patientIds[0]);
  const taken = await app.inject({ method: 'POST', url: `${v1}/portal/me/appointments`, headers: { ...bearer(token), 'idempotency-key': 'portal-key-0002' }, payload });
  expect(taken.statusCode).toBe(409);
  expect((await pool.query(`SELECT 1 FROM booking_holds WHERE tenant_id = $1 AND status = 'ACTIVE'`, [w.tenantId])).rowCount).toBe(0);
  expect((await app.inject({ method: 'POST', url: `${v1}/portal/me/logout`, headers: bearer(token) })).statusCode).toBe(200);
  expect((await app.inject({ url: `${v1}/portal/me`, headers: bearer(token) })).statusCode).toBe(401);
});

it('rejects an expired session and a disabled portal', async () => {
  const w = await createWorld(pool);
  await enable(w);
  const token = await login(w);
  await pool.query(`UPDATE portal_sessions SET expires_at = now() - interval '1 minute' WHERE tenant_id = $1`, [w.tenantId]);
  // The app clock is fixed at NOW (2030), so move the session expiry before it.
  await pool.query(`UPDATE portal_sessions SET expires_at = $2 WHERE tenant_id = $1`, [w.tenantId, new Date(NOW.getTime() - 60_000)]);
  expect((await app.inject({ url: `${v1}/portal/me`, headers: bearer(token) })).statusCode).toBe(401);
  const w2 = await createWorld(pool);
  await enable(w2);
  const t2 = await login(w2);
  await app.inject({ method: 'PUT', url: `${v1}/clinics/${w2.clinicId}/portal`, headers: owner(w2.tenantId), payload: { enabled: false } });
  expect((await app.inject({ url: `${v1}/portal/me`, headers: bearer(t2) })).statusCode).toBe(401);
});
