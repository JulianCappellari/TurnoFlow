import { afterAll, beforeAll, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { SchedulingService } from '@turnoflow/db';
import { book, createWorld, makePool, MONDAY_09, NOW } from '../../../packages/db/test/fixtures.ts';
import { buildApp, signSessionToken } from '../src/index.ts';

const secret = 'demo-and-tests-only-secret-for-growth-tests';
const v1 = '/api/v1';
let pool: Pool;
let app: FastifyInstance;
beforeAll(() => { pool = makePool(5); app = buildApp({ pool, authSecret: secret, now: () => NOW }); });
afterAll(async () => { await app.close(); await pool.end(); });
const auth = (tenantId: string, role: 'owner' | 'receptionist' | 'practitioner' = 'owner') => ({
  authorization: `Bearer ${signSessionToken(secret, { tenantId, userId: 'growth-test', role })}`,
});

it('configures reminders, waitlist, notes, tags, templates and metrics through the API with role checks', async () => {
  const w = await createWorld(pool);
  const p = w.patientIds[0]!;
  const h = auth(w.tenantId);
  const clinic = `${v1}/clinics/${w.clinicId}`;
  expect((await app.inject({ method: 'PUT', url: `${clinic}/reminders`, headers: h, payload: { enabled: true, leadMin: 1440 } })).statusCode).toBe(200);
  expect((await app.inject({ method: 'PUT', url: `${clinic}/reminders`, headers: auth(w.tenantId, 'receptionist'), payload: { enabled: true, leadMin: 1440 } })).statusCode).toBe(403);
  expect((await app.inject({ url: `${clinic}/reminders`, headers: h })).json()).toEqual({ enabled: true, leadMin: 1440 });
  expect((await app.inject({ method: 'PUT', url: `${clinic}/reminders`, headers: h, payload: { enabled: true, leadMin: 5 } })).statusCode).toBe(422);

  const wait = await app.inject({ method: 'POST', url: `${clinic}/waitlist`, headers: auth(w.tenantId, 'receptionist'), payload: { patientId: p, serviceId: w.serviceId, priority: 5 } });
  expect(wait.statusCode).toBe(201);
  expect((await app.inject({ url: `${clinic}/waitlist`, headers: h })).json().entries).toHaveLength(1);
  expect((await app.inject({ method: 'DELETE', url: `${v1}/waitlist/${wait.json().id}`, headers: h })).statusCode).toBe(200);
  expect((await app.inject({ method: 'POST', url: `${clinic}/waitlist`, headers: auth(w.tenantId, 'practitioner'), payload: { patientId: p, serviceId: w.serviceId } })).statusCode).toBe(403);

  expect((await app.inject({ method: 'POST', url: `${v1}/patients/${p}/notes`, headers: h, payload: { body: 'Llamar después de las 18' } })).statusCode).toBe(201);
  expect((await app.inject({ method: 'PUT', url: `${v1}/patients/${p}/tags`, headers: h, payload: { tags: ['VIP'] } })).json()).toEqual({ tags: ['vip'] });
  const profile = (await app.inject({ url: `${v1}/patients/${p}/profile`, headers: h })).json();
  expect(profile.notes).toHaveLength(1);
  expect(profile.tags).toEqual(['vip']);

  expect((await app.inject({ method: 'PUT', url: `${v1}/reply-templates`, headers: h, payload: { shortcut: 'gracias', body: 'Gracias por escribirnos' } })).statusCode).toBe(200);
  expect((await app.inject({ url: `${v1}/reply-templates`, headers: auth(w.tenantId, 'receptionist') })).json().templates).toHaveLength(1);

  await book(new SchedulingService(pool), w, p, MONDAY_09);
  const m = await app.inject({ url: `${clinic}/metrics?from=2030-01-01T00:00:00Z&to=2030-02-01T00:00:00Z`, headers: h });
  expect(m.json().booked).toBe(1);
});

it('imports patients and keeps other tenants out', async () => {
  const a = await createWorld(pool, { patients: 0 });
  const b = await createWorld(pool, { patients: 1 });
  const r = await app.inject({ method: 'POST', url: `${v1}/patients/import`, headers: auth(a.tenantId),
    payload: { csv: 'nombre,telefono\nLaura Prueba,+5491100001111\nMal,abc\n' } });
  expect(r.json()).toMatchObject({ total: 2, created: 1, invalid: [{ line: 3 }] });
  expect((await app.inject({ method: 'POST', url: `${v1}/patients/import`, headers: auth(a.tenantId, 'receptionist'), payload: { csv: 'nombre,telefono\n' } })).statusCode).toBe(403);
  expect((await app.inject({ url: `${v1}/patients/${b.patientIds[0]}/profile`, headers: auth(a.tenantId) })).statusCode).toBe(404);
});

it('reschedules over HTTP', async () => {
  const w = await createWorld(pool);
  const svc = new SchedulingService(pool);
  const appt = await book(svc, w, w.patientIds[0]!, MONDAY_09);
  const hold = await app.inject({ method: 'POST', url: `${v1}/booking-holds`, headers: auth(w.tenantId),
    payload: { professionalId: w.professionalId, serviceId: w.serviceId, startsAt: new Date(MONDAY_09.getTime() + 3_600_000).toISOString() } });
  expect(hold.statusCode).toBe(201);
  const r = await app.inject({ method: 'POST', url: `${v1}/appointments/${appt.appointmentId}/reschedule`, headers: auth(w.tenantId),
    payload: { holdId: hold.json().holdId, confirmationToken: hold.json().confirmationToken } });
  expect(r.statusCode).toBe(200);
});

it('public form: disabled by default, creates a request only, reception approves into a real appointment', async () => {
  const w = await createWorld(pool, { patients: 0 });
  const base = `${v1}/public/clinics/${w.clinicId}`;
  const q = `serviceId=${w.serviceId}&from=2030-01-07T00:00:00Z&to=2030-01-08T00:00:00Z`;
  expect((await app.inject({ url: `${base}/catalog` })).statusCode).toBe(404); // off by default
  expect((await app.inject({ method: 'PUT', url: `${v1}/clinics/${w.clinicId}/public-booking`, headers: auth(w.tenantId), payload: { enabled: true } })).statusCode).toBe(200);
  expect((await app.inject({ url: `${base}/catalog` })).json().services).toHaveLength(1);
  const slots = (await app.inject({ url: `${base}/availability?${q}` })).json().slots;
  expect(slots.length).toBeGreaterThan(0);
  const body = { serviceId: w.serviceId, professionalId: slots[0].professionalId, startsAt: slots[0].startsAt, fullName: 'Visita Web', phone: '+5491100002222' };
  expect((await app.inject({ method: 'POST', url: `${base}/requests`, payload: { ...body, extra: 1 } })).statusCode).toBe(422);
  expect((await app.inject({ method: 'POST', url: `${base}/requests`, payload: { ...body, startsAt: '2030-01-07T03:00:00.000Z' } })).statusCode).toBe(422); // not an offered slot
  const created = await app.inject({ method: 'POST', url: `${base}/requests`, payload: body });
  expect(created.statusCode).toBe(201);
  expect((await app.inject({ method: 'POST', url: `${base}/requests`, payload: body })).statusCode).toBe(409);
  expect((await pool.query('SELECT 1 FROM appointments WHERE tenant_id = $1', [w.tenantId])).rowCount).toBe(0); // nothing booked yet
  expect((await app.inject({ url: `${v1}/clinics/${w.clinicId}/booking-requests` })).statusCode).toBe(401);
  const pending = (await app.inject({ url: `${v1}/clinics/${w.clinicId}/booking-requests`, headers: auth(w.tenantId, 'receptionist') })).json().requests;
  expect(pending).toHaveLength(1);
  const other = await createWorld(pool);
  const approval = { contactVerified: true };
  expect((await app.inject({ method: 'POST', url: `${v1}/booking-requests/${created.json().id}/approve`, headers: auth(other.tenantId), payload: approval })).statusCode).toBe(404);
  expect((await app.inject({ method: 'POST', url: `${v1}/booking-requests/${created.json().id}/approve`, headers: auth(w.tenantId), payload: {} })).statusCode).toBe(422);
  const ok = await app.inject({ method: 'POST', url: `${v1}/booking-requests/${created.json().id}/approve`, headers: auth(w.tenantId, 'receptionist'), payload: approval });
  expect(ok.statusCode).toBe(200);
  expect((await pool.query(`SELECT 1 FROM appointments WHERE tenant_id = $1 AND status = 'CONFIRMED'`, [w.tenantId])).rowCount).toBe(1);
  expect((await app.inject({ method: 'POST', url: `${v1}/booking-requests/${created.json().id}/reject`, headers: auth(w.tenantId) })).statusCode).toBe(404);
});

it('expires public requests and lets only one concurrent resolution commit', async () => {
  const w = await createWorld(pool, { patients: 0 });
  const headers = auth(w.tenantId);
  const base = `${v1}/public/clinics/${w.clinicId}`;
  expect((await app.inject({ method: 'PUT', url: `${v1}/clinics/${w.clinicId}/public-booking`, headers, payload: { enabled: true } })).statusCode).toBe(200);
  const body = { serviceId: w.serviceId, professionalId: w.professionalId, startsAt: MONDAY_09.toISOString(), fullName: 'Paciente sintético', phone: '+5491100002230' };
  const post = () => app.inject({ method: 'POST', url: `${base}/requests`, payload: body });
  const first = await post();
  expect(first.statusCode).toBe(201);
  await pool.query('UPDATE booking_requests SET expires_at = $3 WHERE tenant_id = $1 AND id = $2', [w.tenantId, first.json().id, NOW]);
  const replacement = await post();
  expect(replacement.statusCode).toBe(201);
  const url = `${v1}/booking-requests/${replacement.json().id}`;
  const [approved, rejected] = await Promise.all([
    app.inject({ method: 'POST', url: `${url}/approve`, headers, payload: { contactVerified: true } }),
    app.inject({ method: 'POST', url: `${url}/reject`, headers }),
  ]);
  expect([approved.statusCode, rejected.statusCode].sort()).toEqual([200, 404]);
  expect((await pool.query('SELECT 1 FROM appointments WHERE tenant_id = $1', [w.tenantId])).rowCount).toBe(approved.statusCode === 200 ? 1 : 0);
  await pool.query("UPDATE tenants SET status = 'SUSPENDED' WHERE id = $1", [w.tenantId]);
  expect((await app.inject({ url: `${base}/catalog` })).statusCode).toBe(404);
});

it('verifies the audit chain and toggles surveys over HTTP', async () => {
  const w = await createWorld(pool);
  const h = auth(w.tenantId);
  expect((await app.inject({ method: 'PUT', url: `${v1}/clinics/${w.clinicId}/surveys`, headers: h, payload: { enabled: true } })).statusCode).toBe(200);
  expect((await app.inject({ url: `${v1}/clinics/${w.clinicId}/surveys`, headers: h })).json()).toEqual({ enabled: true });
  const chain = (await app.inject({ url: `${v1}/audit/integrity`, headers: h })).json();
  expect(chain.checked).toBeGreaterThan(0);
  expect(chain.firstBroken).toBeNull();
});
