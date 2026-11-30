import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { migrate, SchedulingService } from '@turnoflow/db';
import { Pool } from 'pg';
import { book, createWorld, MONDAY_09, NOW, type World } from '../../../../packages/db/test/fixtures.ts';
import { buildApp, signBody, signSessionToken, WEBHOOK_PATH } from '../index.ts';

if (process.env.NODE_ENV === 'production') throw new Error('Esta prueba usa datos sintéticos y PostgreSQL de Docker Compose local.');
const name = `turnoflow_load_test_${randomUUID().replaceAll('-', '')}`;
const host = 'postgres://postgres:postgres@127.0.0.1:54329/';
const admin = new Pool({ connectionString: host + 'postgres', max: 1 });
const pool = new Pool({ connectionString: host + name, max: 12 });
const secret = 'load-test-only-synthetic-key-0123456789';
const app = buildApp({ pool, hardening: true, now: () => NOW, authSecret: secret, whatsapp: { appSecret: secret, verifyToken: secret } });
let created = false;

type Request = () => Promise<void>;
const samples = 120;
const concurrency = 12;
async function measure(label: string, requests: Request[], thresholdMs: number) {
  await Promise.all(requests.slice(0, 8).map((request) => request()));
  const durations: number[] = [];
  for (let offset = 0; offset < requests.length; offset += concurrency) {
    await Promise.all(requests.slice(offset, offset + concurrency).map(async (request) => {
      const started = performance.now();
      await request();
      durations.push(performance.now() - started);
    }));
  }
  durations.sort((a, b) => a - b);
  const percentile = (p: number) => Number(durations[Math.ceil(p * durations.length) - 1]!.toFixed(1));
  const p95Ms = percentile(0.95);
  console.log(JSON.stringify({ route: label, samples, concurrency, p50Ms: percentile(0.5), p95Ms, maxMs: percentile(1), thresholdMs }));
  assert.ok(p95Ms < thresholdMs, `${label}: p95 debe ser menor que ${thresholdMs} ms`);
}

try {
  await admin.query(`CREATE DATABASE ${name}`);
  created = true;
  await migrate(pool);
  const scheduling = new SchedulingService(pool);
  const worlds: { fixture: World; account: string; token: string }[] = [];
  for (let i = 0; i < 4; i += 1) {
    const fixture = await createWorld(pool);
    await book(scheduling, fixture, fixture.patientIds[0]!, MONDAY_09);
    const account = `load-account-${i}`;
    await pool.query(`INSERT INTO channel_accounts (tenant_id, clinic_id, provider, external_account_ref) VALUES ($1,$2,'whatsapp',$3)`,
      [fixture.tenantId, fixture.clinicId, account]);
    const token = signSessionToken(secret, { tenantId: fixture.tenantId, userId: 'load-test', role: 'owner' });
    worlds.push({ fixture, account, token });
  }
  const base = await app.listen({ host: '127.0.0.1', port: 0 });
  await measure('GET /api/v1/availability', Array.from({ length: samples }, (_, i) => async () => {
    const { fixture, token } = worlds[i % worlds.length]!;
    const query = new URLSearchParams({ clinicId: fixture.clinicId, serviceId: fixture.serviceId,
      from: '2030-01-07T03:00:00Z', to: '2030-01-14T03:00:00Z' });
    const result = await fetch(`${base}/api/v1/availability?${query}`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(result.status, 200);
    const { slots } = await result.json() as { slots: unknown[] };
    assert.equal(slots.length, 39);
  }), 500);
  await measure(`POST ${WEBHOOK_PATH}`, Array.from({ length: samples }, (_, i) => async () => {
    const { account } = worlds[i % worlds.length]!;
    const body = JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: account },
      messages: [{ id: randomUUID(), from: '5491100000001', type: 'text', text: { body: 'Hola' }, timestamp: String(NOW.getTime() / 1000) }],
    } }] }] });
    const result = await fetch(base + WEBHOOK_PATH, { method: 'POST', body, headers: {
      'content-type': 'application/json', 'x-hub-signature-256': signBody(secret, body),
    } });
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { received: 1, stored: 1 });
  }), 1000);
} finally {
  await app.close();
  await pool.end();
  try {
    if (created) await admin.query(`DROP DATABASE ${name}`);
  } finally {
    await admin.end();
  }
}
