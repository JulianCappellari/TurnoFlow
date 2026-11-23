import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { IdentityService, SupportService, type StaffIdentity } from '@turnoflow/db';
import { createWorld, makePool } from '../../../packages/db/test/fixtures.ts';
import { buildApp } from '../src/app.ts';
import { signSessionToken } from '../src/auth.ts';

const origin = 'https://turnoflow.test';
const headers = { origin, 'x-turnoflow-request': '1' };
const auth = '/api/v1/auth';
const identities = new Map<string, StaffIdentity>();
let pool: Pool;
let service: IdentityService;
let app: FastifyInstance;

beforeAll(() => {
  pool = makePool(5);
  service = new IdentityService(pool);
  app = buildApp({ pool, identity: {
    origin, secureCookies: true, publicConfig: { url: 'https://auth.test', publishableKey: 'sb_publishable_fake' },
    provider: { verify: async (token) => identities.get(token) ?? null },
  } });
});
afterAll(async () => { await app.close(); await pool.end(); });

function fakeIdentity(mfa = true) {
  const subject = randomUUID();
  const token = randomUUID();
  const identity = { subject, email: `${subject}@test.invalid`, mfa, expiresAt: new Date(Date.now() + 60_000) };
  identities.set(token, identity);
  return { token, identity };
}

const open = (accessToken: string, tenantId: string) => app.inject({ method: 'POST', url: `${auth}/session`, headers, payload: { accessToken, tenantId } });
const authCookie = (response: Awaited<ReturnType<typeof open>>) => {
  expect(response.statusCode).toBe(200);
  return String(response.headers['set-cookie']).split(';')[0]!;
};

it('limits support to MFA and live owner-granted access to audited queue counters', async () => {
  const world = await createWorld(pool);
  const other = await createWorld(pool);
  const owner = fakeIdentity();
  const otherOwner = fakeIdentity();
  const operator = fakeIdentity(false);
  await service.bootstrapOwner(world.tenantId, owner.identity.subject, owner.identity.email);
  await service.bootstrapOwner(other.tenantId, otherOwner.identity.subject, otherOwner.identity.email);
  await new SupportService(pool).provision(world.tenantId, operator.identity.subject, operator.identity.email);
  const cookie = authCookie(await open(owner.token, world.tenantId));
  const otherCookie = authCookie(await open(otherOwner.token, other.tenantId));
  const grants = `${auth}/support-grants`;
  const ops = (await app.inject({ url: grants, headers: { cookie } })).json();
  expect(ops.operators).toEqual([{ userId: expect.any(String), email: operator.identity.email, expiresAt: null }]);
  const url = `${grants}/${ops.operators[0].userId}`;
  const grant = (cookieHeader: string, minutes = 15) => app.inject({ method: 'PUT', url,
    headers: { ...headers, cookie: cookieHeader }, payload: { minutes } });
  const health = (cookieHeader: string) => app.inject({ url: '/api/v1/support/health', headers: { cookie: cookieHeader } });
  expect((await open(operator.token, world.tenantId)).statusCode).toBe(403);
  expect((await grant(otherCookie)).statusCode).toBe(404);
  expect((await grant(cookie, 61)).statusCode).toBe(422);
  expect((await grant(cookie)).statusCode).toBe(200);
  expect((await open(operator.token, world.tenantId)).statusCode).toBe(403);
  operator.identity.mfa = true;
  expect((await open(operator.token, other.tenantId)).statusCode).toBe(403);
  let access = authCookie(await open(operator.token, world.tenantId));
  expect((await health(access)).json()).toEqual({ inboxPending: 0, inboxDead: 0, outgoingPending: 0 });
  for (const privateRoute of ['/api/v1/clinics', '/api/v1/patients?q=123', '/api/v1/metrics/operations',
    '/api/v1/inbox/conversations', '/api/v1/exports/tenant', grants]) {
    expect((await app.inject({ url: privateRoute, headers: { cookie: access } })).statusCode).toBe(403);
  }
  await pool.query(`UPDATE access_grants SET created_at = now() - interval '30 minutes', expires_at = now() - interval '1 minute'
    WHERE tenant_id = $1 AND revoked_at IS NULL`, [world.tenantId]);
  expect((await health(access)).statusCode).toBe(401);
  expect((await grant(cookie)).statusCode).toBe(200);
  expect((await health(access)).statusCode).toBe(401);
  access = authCookie(await open(operator.token, world.tenantId));
  expect((await app.inject({ method: 'DELETE', url, headers: { ...headers, cookie } })).statusCode).toBe(200);
  expect((await health(access)).statusCode).toBe(401);
  const audit = await pool.query("SELECT action FROM audit_events WHERE tenant_id = $1 AND action LIKE 'support.%' ORDER BY id", [world.tenantId]);
  expect(audit.rows.map((row) => row.action).sort()).toEqual([
    'support.granted', 'support.granted', 'support.health_viewed', 'support.provisioned', 'support.revoked',
  ]);
});

describe('staff identity and P0 tenant boundary', () => {
  it('requires MFA for an owner, verifies provider credentials and binds a secure cookie to a local membership', async () => {
    const owner = fakeIdentity(false);
    const a = await service.bootstrapTenant(`owner-${randomUUID()}`, 'Clínica sintética', owner.identity.subject, owner.identity.email);
    const b = await createWorld(pool);
    expect((await open(owner.token, a.id)).statusCode).toBe(403);
    expect((await open('unknown-token', a.id)).statusCode).toBe(401);
    owner.identity.mfa = true;
    expect((await open(owner.token, b.tenantId)).statusCode).toBe(403);
    const session = await open(owner.token, a.id);
    expect(session.headers['set-cookie']).toMatch(/__Host-turnoflow=.*;.*HttpOnly; Secure; SameSite=Lax/i);
    const cookie = authCookie(session);
    const create = await app.inject({ method: 'POST', url: '/api/v1/clinics', headers: { ...headers, cookie },
      payload: { name: 'Nueva sede sintética', timezone: 'America/Argentina/Buenos_Aires' } });
    expect(create.statusCode).toBe(201);
    expect((await app.inject({ url: '/api/v1/clinics', headers: { cookie } })).json().clinics).toEqual([expect.objectContaining({ id: create.json().id })]);
    const legacy = signSessionToken('test-only-secret-'.repeat(3), { userId: 'legacy', tenantId: a.id, role: 'owner' });
    expect((await app.inject({ url: '/api/v1/clinics', headers: { authorization: `Bearer ${legacy}` } })).statusCode).toBe(401);
    const logout = await app.inject({ method: 'POST', url: `${auth}/logout`, headers: { ...headers, cookie } });
    expect(logout.statusCode).toBe(200);
    expect((await app.inject({ url: `${auth}/session`, headers: { cookie } })).statusCode).toBe(401);
  });

  it('binds invitations to the intended account, consumes once and revokes existing sessions immediately', async () => {
    const world = await createWorld(pool);
    const owner = fakeIdentity();
    const worker = fakeIdentity(false);
    const other = fakeIdentity();
    await service.bootstrapOwner(world.tenantId, owner.identity.subject, owner.identity.email);
    const cookie = authCookie(await open(owner.token, world.tenantId));
    const invite = (originHeader: string) => app.inject({ method: 'POST', url: `${auth}/invitations`, headers: { ...headers, cookie, origin: originHeader },
      payload: { email: worker.identity.email, role: 'receptionist' } });
    expect((await invite('https://unrelated.test')).statusCode).toBe(403);
    const invited = await invite(origin);
    expect(invited.statusCode).toBe(201);
    const { token, id } = invited.json<{ token: string; id: string }>();
    const accept = (accessToken: string) => app.inject({ method: 'POST', url: `${auth}/invitations/accept`, headers, payload: { accessToken, invitation: token } });
    expect((await accept(other.token)).statusCode).toBe(422);
    const results = await Promise.all([accept(worker.token), accept(worker.token)]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([200, 422]);
    const memberCookie = authCookie(await open(worker.token, world.tenantId));
    const member = (await pool.query<{ id: string }>('SELECT id FROM users WHERE external_auth_id = $1', [worker.identity.subject])).rows[0]!;
    expect((await app.inject({ method: 'DELETE', url: `${auth}/memberships/${member.id}`, headers: { ...headers, cookie } })).statusCode).toBe(200);
    expect((await app.inject({ url: `${auth}/session`, headers: { cookie: memberCookie } })).statusCode).toBe(401);
    expect((await open(worker.token, world.tenantId)).statusCode).toBe(403);
    const stored = (await pool.query<{ token_hash: string }>('SELECT token_hash FROM staff_invitations WHERE id = $1', [id])).rows[0]!;
    expect(stored.token_hash).toMatch(/^[a-f0-9]{64}$/);
    expect(stored.token_hash).not.toBe(token);
  });

  it('blocks a practitioner until linked and rejects requesting a different professional', async () => {
    const world = await createWorld(pool);
    const owner = fakeIdentity();
    const practitioner = fakeIdentity(false);
    await service.bootstrapOwner(world.tenantId, owner.identity.subject, owner.identity.email);
    const cookie = authCookie(await open(owner.token, world.tenantId));
    const invite = await app.inject({ method: 'POST', url: `${auth}/invitations`, headers: { ...headers, cookie },
      payload: { email: practitioner.identity.email, role: 'practitioner' } });
    expect(invite.statusCode).toBe(201);
    const token = invite.json().token;
    expect((await app.inject({ method: 'POST', url: `${auth}/invitations/accept`, headers,
      payload: { accessToken: practitioner.token, invitation: token } })).statusCode).toBe(200);
    const staffCookie = authCookie(await open(practitioner.token, world.tenantId));
    expect((await app.inject({ url: '/api/v1/clinics', headers: { cookie: staffCookie } })).statusCode).toBe(403);
    const member = (await pool.query<{ id: string }>('SELECT id FROM users WHERE external_auth_id = $1', [practitioner.identity.subject])).rows[0]!;
    expect((await app.inject({ method: 'PUT', url: `${auth}/professionals/${world.professionalId}`, headers: { ...headers, cookie },
      payload: { userId: member.id } })).statusCode).toBe(200);
    const query = new URLSearchParams({ clinicId: world.clinicId, from: '2030-01-07T00:00:00Z', to: '2030-01-08T00:00:00Z' });
    const agenda = () => app.inject({ url: `/api/v1/agenda?${query}`, headers: { cookie: staffCookie } });
    expect((await agenda()).statusCode).toBe(200);
    query.set('professionalId', randomUUID());
    expect((await agenda()).statusCode).toBe(404);
  });
});
