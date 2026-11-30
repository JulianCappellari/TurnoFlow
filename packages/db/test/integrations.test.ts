import { afterAll, describe, expect, it } from 'vitest';
import { IntegrationService, SchedulingService, assertSafeWebhookUrl, isPrivateAddress, sign } from '../src/index.ts';
import { MONDAY_09, NOW, book, createWorld, ctxFor, makePool, syntheticDeliveryCredentials } from './fixtures.ts';

const pool = makePool(8);
afterAll(() => pool.end());
const svc = new IntegrationService(pool, syntheticDeliveryCredentials());
const sched = new SchedulingService(pool);
const publicDns = async () => ['93.184.216.34'];

describe('SSRF guard', () => {
  it('rejects non-https, credentials, odd ports, internal names and private addresses', async () => {
    for (const bad of ['http://example.com/h', 'https://user:pw@example.com/h', 'https://example.com:8443/h', 'https://localhost/h', 'https://db.internal/h',
      'https://127.0.0.1/h', 'https://[::1]/h', 'https://169.254.169.254/latest', 'https://10.0.0.5/h', 'ftp://example.com']) {
      await expect(assertSafeWebhookUrl(bad, publicDns), bad).rejects.toMatchObject({ code: 'VALIDATION' });
    }
    await expect(assertSafeWebhookUrl('https://rebind.example.com/h', async () => ['93.184.216.34', '192.168.1.10'])).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(assertSafeWebhookUrl('https://nx.example.com/h', async () => { throw new Error('nx'); })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(assertSafeWebhookUrl('https://example.com/h', publicDns)).resolves.toMatchObject({ address: '93.184.216.34' });
    expect(['::ffff:127.0.0.1', 'fd00::1', 'fe80::1', '100.64.0.1', '172.20.0.1'].every(isPrivateAddress)).toBe(true);
    expect(isPrivateAddress('8.8.8.8')).toBe(false);
  });
});

describe('API keys', () => {
  it('authenticates a key once shown, scopes it to its tenant and stops after revocation', async () => {
    const a = await createWorld(pool);
    const b = await createWorld(pool);
    const { id, key } = await svc.createKey(ctxFor(a), 'Historia clínica');
    expect(await svc.authenticate(key)).toMatchObject({ tenantId: a.tenantId });
    await pool.query("UPDATE tenants SET status = 'SUSPENDED' WHERE id = $1", [a.tenantId]);
    expect(await svc.authenticate(key)).toBeNull();
    await pool.query("UPDATE tenants SET status = 'ACTIVE' WHERE id = $1", [a.tenantId]);
    expect(await svc.authenticate(key + 'x')).toBeNull();
    expect(await svc.authenticate('tf_' + 'A'.repeat(43))).toBeNull();
    expect(JSON.stringify(await svc.listKeys(ctxFor(a)))).not.toContain(key);
    expect(await svc.listKeys(ctxFor(b))).toHaveLength(0);
    await expect(svc.revokeKey(ctxFor(b), id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await svc.revokeKey(ctxFor(a), id);
    expect(await svc.authenticate(key)).toBeNull();
    expect(await svc.listAppointments(a.tenantId, a.clinicId, new Date('2030-01-07T00:00:00Z'), new Date('2030-01-08T00:00:00Z'))).toEqual([]);
  });
});

describe('webhooks', () => {
  it('fans out appointment events, signs the payload, retries 5xx, drops 4xx and never leaks personal data', async () => {
    const w = await createWorld(pool);
    const ep = await svc.createEndpoint(ctxFor(w), 'https://hooks.example.com/turnoflow', publicDns);
    const other = await createWorld(pool);
    await svc.createEndpoint(ctxFor(other), 'https://hooks.example.com/other', publicDns);
    const appt = await book(sched, w, w.patientIds[0]!, MONDAY_09);
    expect((await pool.query('SELECT status FROM webhook_deliveries WHERE tenant_id = $1', [w.tenantId])).rows).toHaveLength(1);

    const calls: { url: string; address: string; headers: Record<string, string>; body: string }[] = [];
    let status = 503;
    const transport = async (r: typeof calls[number]) => { calls.push(r); return { status }; };
    expect(await svc.deliverWebhooks(transport, { now: NOW, tenantId: w.tenantId, resolve: publicDns })).toMatchObject({ retried: 1, sent: 0 });
    expect(await svc.deliverWebhooks(transport, { now: NOW, tenantId: w.tenantId, resolve: publicDns })).toMatchObject({ sent: 0, retried: 0 }); // backoff
    status = 200;
    const later = new Date(NOW.getTime() + 3_600_000);
    expect(await svc.deliverWebhooks(transport, { now: later, tenantId: w.tenantId, resolve: publicDns })).toMatchObject({ sent: 1 });
    const last = calls.at(-1)!;
    expect(last.url).toBe('https://hooks.example.com/turnoflow');
    expect(last.address).toBe('93.184.216.34');
    expect(last.headers['x-turnoflow-signature']).toBe(sign(ep.secret, last.headers['x-turnoflow-timestamp']!, last.body));
    expect(JSON.parse(last.body)).toMatchObject({ type: 'appointment.confirmed', data: { appointmentId: appt.appointmentId } });
    expect(last.body).not.toMatch(/Paciente|\+549/);
    expect(calls.every((c) => !c.url.includes('other'))).toBe(true);

    const rotated = await svc.rotateEndpointSecret(ctxFor(w), ep.id);
    const stored = await pool.query<{ signing_ciphertext: string }>('SELECT signing_ciphertext FROM webhook_endpoints WHERE tenant_id = $1 AND id = $2', [w.tenantId, ep.id]);
    expect(stored.rows[0]!.signing_ciphertext).not.toContain(rotated.secret);
    await sched.cancelAppointment(ctxFor(w), { appointmentId: appt.appointmentId });
    status = 404;
    expect(await svc.deliverWebhooks(transport, { now: later, tenantId: w.tenantId, resolve: publicDns })).toMatchObject({ dead: 1 });
    const latest = calls.at(-1)!;
    expect(latest.headers['x-turnoflow-signature']).toBe(sign(rotated.secret, latest.headers['x-turnoflow-timestamp']!, latest.body));
  });

  it('refuses to deliver when the destination later resolves to a private address, and stops after removal', async () => {
    const w = await createWorld(pool);
    const ep = await svc.createEndpoint(ctxFor(w), 'https://hooks.example.com/x', publicDns);
    await book(sched, w, w.patientIds[0]!, MONDAY_09);
    let called = 0;
    const transport = async () => { called += 1; return { status: 200 }; };
    expect(await svc.deliverWebhooks(transport, { now: NOW, tenantId: w.tenantId, resolve: async () => ['10.0.0.9'] })).toMatchObject({ dead: 1 });
    expect(called).toBe(0);
    await expect(svc.deleteEndpoint(ctxFor(await createWorld(pool)), ep.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await svc.deleteEndpoint(ctxFor(w), ep.id);
    expect(await svc.listEndpoints(ctxFor(w))).toEqual([expect.objectContaining({ active: false })]);
  });
});
