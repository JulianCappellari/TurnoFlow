import { afterAll, beforeAll, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { SchedulingService } from '@turnoflow/db';
import { book, createWorld, makePool, MONDAY_09, NOW } from '../../../packages/db/test/fixtures.ts';
import { buildApp, signSessionToken } from '../src/index.ts';

const secret = 'demo-and-tests-only-secret-for-external-tests';
const v1 = '/api/v1';
let pool: Pool;
let app: FastifyInstance;
beforeAll(() => { pool = makePool(5); app = buildApp({ pool, authSecret: secret, now: () => NOW }); });
afterAll(async () => { await app.close(); await pool.end(); });
const auth = (tenantId: string, role: 'owner' | 'receptionist' = 'owner') => ({
  authorization: `Bearer ${signSessionToken(secret, { tenantId, userId: 'external-test', role })}`,
});

it('external API: key-only, read-only, tenant from the key, no personal data', async () => {
  const w = await createWorld(pool);
  const other = await createWorld(pool);
  const created = await app.inject({ method: 'POST', url: `${v1}/integrations/keys`, headers: auth(w.tenantId), payload: { name: 'Prueba' } });
  expect(created.statusCode).toBe(201);
  expect((await app.inject({ method: 'POST', url: `${v1}/integrations/keys`, headers: auth(w.tenantId, 'receptionist'), payload: { name: 'x' } })).statusCode).toBe(403);
  const key = created.json().key as string;
  await book(new SchedulingService(pool), w, w.patientIds[0]!, MONDAY_09);
  const q = `clinicId=${w.clinicId}&from=2030-01-07T00:00:00Z&to=2030-01-08T00:00:00Z`;
  expect((await app.inject({ url: `${v1}/ext/appointments?${q}` })).statusCode).toBe(401);
  expect((await app.inject({ url: `${v1}/ext/appointments?${q}`, headers: auth(w.tenantId) })).statusCode).toBe(401); // a staff session is not an API key
  const ok = await app.inject({ url: `${v1}/ext/appointments?${q}`, headers: { authorization: `Bearer ${key}` } });
  expect(ok.statusCode).toBe(200);
  expect(ok.json().appointments).toHaveLength(1);
  expect(ok.body).not.toMatch(/Paciente|\+549/);
  const foreign = await app.inject({ url: `${v1}/ext/appointments?clinicId=${other.clinicId}&from=2030-01-07T00:00:00Z&to=2030-01-08T00:00:00Z`, headers: { authorization: `Bearer ${key}` } });
  expect(foreign.json().appointments).toHaveLength(0); // another tenant's clinic yields nothing
  expect((await app.inject({ method: 'POST', url: `${v1}/ext/appointments`, headers: { authorization: `Bearer ${key}` }, payload: {} })).statusCode).toBe(404); // read-only
  const av = await app.inject({ url: `${v1}/ext/availability?${q}&serviceId=${w.serviceId}`, headers: { authorization: `Bearer ${key}` } });
  expect(av.statusCode).toBe(200);
  expect((await app.inject({ method: 'POST', url: `${v1}/integrations/webhooks`, headers: auth(w.tenantId), payload: { url: 'https://127.0.0.1/hook' } })).statusCode).toBe(422);
});
