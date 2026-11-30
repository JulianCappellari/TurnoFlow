import { afterAll, beforeAll, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { InboxService, OperationsService, PrivacyService, SchedulingService } from '@turnoflow/db';
import { at, book, createWorld, ctxFor, makePool, MONDAY_09, NOW } from '../../../packages/db/test/fixtures.ts';
import { buildApp, signSessionToken } from '../src/index.ts';

const secret = 'demo-and-tests-only-secret-for-admin-tests';
const v1 = '/api/v1';
let pool: Pool;
let app: FastifyInstance;
beforeAll(() => { pool = makePool(5); app = buildApp({ pool, authSecret: secret, now: () => NOW }); });
afterAll(async () => { await app.close(); await pool.end(); });
const auth = (tenantId: string, role: 'owner' | 'receptionist' = 'owner') => ({
  authorization: `Bearer ${signSessionToken(secret, { tenantId, userId: 'test-admin', role })}`,
});

it('publishes the routes and validated request shapes in the OpenAPI document', async () => {
  const document = (await app.inject({ url: `${v1}/openapi.json` })).json();
  expect(document.openapi).toBe('3.1.0');
  expect(document.paths[`${v1}/appointments/confirm`].post).toMatchObject({
    security: [{ staffSession: [] }], parameters: [expect.objectContaining({ in: 'header', name: 'Idempotency-Key', required: true })],
    requestBody: { content: { 'application/json': { schema: { additionalProperties: false, required: ['holdId', 'patientId', 'confirmationToken'] } } } },
    responses: { '201': expect.any(Object) },
  });
  expect(document.paths[`${v1}/availability`].get.parameters).toContainEqual(expect.objectContaining({
    name: 'from', in: 'query', required: true, schema: expect.objectContaining({ type: 'string', format: 'date-time' }),
  }));
  expect(document.paths[`${v1}/clinics/{clinicId}/settings`].put.parameters).toContainEqual(expect.objectContaining({ name: 'clinicId', in: 'path', required: true }));
  expect(document.paths[`${v1}/auth/session`]).toBeUndefined();
  expect(document.paths[`${v1}/webhooks/whatsapp`]).toBeUndefined();
  expect(document.paths[`${v1}/exports/tenant`].get.security).toEqual([{ staffSession: [] }]);
});

it('requires explicit, tenant-scoped WhatsApp consent and does not restore it by clearing a withdrawal', async () => {
  const clinic = await createWorld(pool);
  const other = await createWorld(pool);
  const patient = clinic.patientIds[0]!;
  const url = `${v1}/patients/${patient}/whatsapp-consent`;
  const headers = auth(clinic.tenantId);
  const payload = { source: 'WRITTEN', expresslyGranted: true };
  expect((await app.inject({ url, headers })).json()).toEqual({ granted: false, optOut: false, source: null, version: null, recordedAt: null });
  expect((await app.inject({ method: 'PUT', url, headers, payload: { ...payload, expresslyGranted: false } })).statusCode).toBe(422);
  expect((await app.inject({ method: 'PUT', url, headers: auth(other.tenantId), payload })).statusCode).toBe(404);
  expect((await app.inject({ method: 'PUT', url, headers: auth(clinic.tenantId, 'receptionist'), payload })).statusCode).toBe(403);
  for (const _ of [1, 2]) expect((await app.inject({ method: 'PUT', url, headers, payload })).statusCode).toBe(200);
  expect((await app.inject({ url, headers })).json()).toMatchObject({ granted: true, optOut: false, source: 'WRITTEN', version: 'd04-design-v1', recordedAt: expect.any(String) });
  for (const optOut of [true, false]) {
    expect((await app.inject({ method: 'PUT', url: `${v1}/patients/${patient}/opt-out`, headers, payload: { optOut } })).statusCode).toBe(200);
    expect((await app.inject({ url, headers })).json()).toMatchObject({ granted: false, optOut, source: 'STAFF_OPT_OUT' });
  }
  const entries = await pool.query<{ granted: boolean; source: string }>("SELECT granted, source FROM consent_records WHERE tenant_id = $1 AND patient_id = $2 ORDER BY recorded_at", [clinic.tenantId, patient]);
  expect(entries.rows).toEqual([{ granted: true, source: 'WRITTEN' }, { granted: false, source: 'STAFF_OPT_OUT' }]);
});

it('exports only the reviewed patient, audits the file and closes only supported requests', async () => {
  const w = await createWorld(pool);
  const other = await createWorld(pool);
  const [patient, unrelated] = w.patientIds as [string, string];
  const sched = new SchedulingService(pool);
  const appointment = await book(sched, w, patient, MONDAY_09);
  await book(sched, w, unrelated, at('2030-01-07T13:00:00Z'));
  await new PrivacyService(pool).setWhatsAppConsent(ctxFor(w), patient, 'WRITTEN');
  const headers = auth(w.tenantId);
  const create = async (type: 'ACCESS' | 'ERASURE') => {
    const response = await app.inject({ method: 'POST', url: `${v1}/privacy/requests`, headers, payload: { patientId: patient, type } });
    expect(response.statusCode).toBe(201);
    return `${v1}/privacy/requests/${response.json<{ id: string }>().id}`;
  };
  const request = await create('ACCESS');
  const prepare = { method: 'POST' as const, url: `${request}/export`, headers, payload: { identityVerified: true } };
  const complete = { method: 'POST' as const, url: `${request}/complete`, headers, payload: { fulfilled: true } };
  expect((await app.inject(prepare)).statusCode).toBe(404);
  expect((await app.inject({ method: 'POST', url: `${request}/review`, headers })).statusCode).toBe(200);
  expect((await app.inject(complete)).statusCode).toBe(409);
  expect((await app.inject({ ...prepare, headers: auth(other.tenantId) })).statusCode).toBe(404);
  expect((await app.inject({ ...prepare, headers: auth(w.tenantId, 'receptionist') })).statusCode).toBe(403);
  expect((await app.inject({ ...prepare, payload: { identityVerified: false } })).statusCode).toBe(422);
  const file = await app.inject(prepare);
  expect(file.statusCode).toBe(200);
  expect(file.headers['content-disposition']).toContain('attachment');
  expect(file.headers['cache-control']).toBe('no-store');
  expect(file.json()).toMatchObject({ patient: { id: patient }, appointments: [{ id: appointment.appointmentId }],
    consents: [{ purpose: 'whatsapp_outreach', granted: true }] });
  expect(file.json().consents[0]).not.toHaveProperty('id');
  expect(file.body).not.toContain(unrelated);
  expect((await app.inject(complete)).statusCode).toBe(200);
  expect((await app.inject(complete)).statusCode).toBe(200);
  expect((await app.inject(prepare)).statusCode).toBe(404);
  const erasure = await create('ERASURE');
  expect((await app.inject({ method: 'POST', url: `${erasure}/review`, headers })).statusCode).toBe(200);
  expect((await app.inject({ ...complete, url: `${erasure}/complete` })).statusCode).toBe(409);
  expect((await app.inject({ url: `${v1}/privacy/requests`, headers })).json().requests).toEqual([expect.objectContaining({ type: 'ERASURE', status: 'IN_REVIEW' })]);
});

it('keeps the fully configured OpenAPI contract stable', async () => {
  const configured = buildApp({ pool, authSecret: secret, hardening: true,
    whatsapp: { appSecret: secret, verifyToken: secret },
    identity: { origin: 'http://127.0.0.1:35174', secureCookies: false, provider: { verify: async () => null },
      publicConfig: { url: 'https://identity.test', publishableKey: 'sb_publishable_demo' } },
  });
  try {
    const response = await configured.inject({ url: `${v1}/openapi.json` });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchSnapshot();
  } finally {
    await configured.close();
  }
});

it('persists budget alerts once per active condition and resolves them when budget is cleared', async () => {
  const world = await createWorld(pool);
  const other = await createWorld(pool);
  const operations = new OperationsService(pool);
  const ctx = ctxFor(world);
  const budgetUrl = `${v1}/operations/budget`;
  const headers = auth(world.tenantId);
  await pool.query(`INSERT INTO usage_ledger (tenant_id, provider, units, cost_usd_micros, period)
    VALUES ($1,'fixture',1,850,to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM'))`, [world.tenantId]);
  expect((await app.inject({ method: 'PUT', url: budgetUrl, headers: auth(world.tenantId, 'receptionist'), payload: { budgetUsdMicros: 1000 } })).statusCode).toBe(403);
  expect((await app.inject({ method: 'PUT', url: budgetUrl, headers, payload: { budgetUsdMicros: 1000 } })).statusCode).toBe(200);
  await operations.refreshAlerts(world.tenantId);
  const active = await operations.alerts(ctx);
  expect(active.map((a) => a.kind).sort()).toEqual(['BUDGET_50', 'BUDGET_80']);
  expect(await operations.budget(ctx)).toMatchObject({ budgetUsdMicros: '1000', spentUsdMicros: '850', modelCalls: '0' });
  await operations.refreshAlerts(world.tenantId);
  expect(await operations.alerts(ctx)).toEqual(active);
  expect(await operations.alerts(ctxFor(other))).toEqual([]);
  expect((await app.inject({ method: 'PUT', url: budgetUrl, headers, payload: { budgetUsdMicros: null } })).statusCode).toBe(200);
  await operations.refreshAlerts(world.tenantId);
  expect(await operations.alerts(ctx)).toEqual([]);
  const history = await pool.query('SELECT resolved_at FROM operation_alerts WHERE tenant_id = $1', [world.tenantId]);
  expect(history.rows).toEqual(Array(2).fill({ resolved_at: expect.any(Date) }));
});

it('scopes reception hours and emergency verification to clinic administrators and their own tenant', async () => {
  const clinic = await createWorld(pool);
  const other = await createWorld(pool);
  const headers = auth(clinic.tenantId);
  const path = `/api/v1/clinics/${clinic.clinicId}/reception`;
  const hours = [{ weekday: 1, startMinute: 540, endMinute: 720 }, { weekday: 1, startMinute: 840, endMinute: 1080 }];
  const phone = '+5491100009991';
  const payload = { hours, emergencyPhone: phone, emergencyPhoneVerified: true };
  const put = (value: object, selectedHeaders = headers) => app.inject({ method: 'PUT', url: path, headers: selectedHeaders, payload: value });
  expect((await app.inject({ url: path, headers })).json()).toEqual({ hours: null, emergencyPhone: null, emergencyPhoneVerified: false });
  expect((await put(payload, auth(clinic.tenantId, 'receptionist'))).statusCode).toBe(403);
  expect((await put(payload, auth(other.tenantId))).statusCode).toBe(404);
  expect((await put({ ...payload, emergencyPhone: null })).statusCode).toBe(422);
  expect((await put({ ...payload, emergencyPhone: 'https://invalid.test' })).statusCode).toBe(422);
  expect((await put({ ...payload, hours: [hours[0], { weekday: 1, startMinute: 600, endMinute: 750 }] })).statusCode).toBe(422);
  expect((await put({ ...payload, hours: [...hours].reverse() })).json()).toEqual(payload);
  const snapshot = await app.inject({ url: path, headers });
  expect(snapshot.json()).toEqual(payload);
  expect((await put({ ...payload, emergencyPhone: '107', emergencyPhoneVerified: false })).json())
    .toEqual({ hours, emergencyPhone: '107', emergencyPhoneVerified: false });
  const audit = await pool.query(`SELECT metadata FROM audit_events WHERE tenant_id = $1 AND action = 'clinic.reception_updated'`, [clinic.tenantId]);
  expect(audit.rowCount).toBe(2);
  expect(JSON.stringify(audit.rows)).not.toContain(phone);
  expect(JSON.stringify(audit.rows)).not.toContain('107');
});

it('keeps privacy requests and operational controls scoped to the authenticated tenant', async () => {
  const world = await createWorld(pool);
  const other = await createWorld(pool);
  const headers = auth(world.tenantId);
  const reception = auth(world.tenantId, 'receptionist');
  const privacy = `${v1}/privacy/requests`;
  expect((await app.inject({ method: 'POST', url: privacy, headers: reception,
    payload: { patientId: other.patientIds[0], type: 'ERASURE' } })).statusCode).toBe(404);
  const submitted = await app.inject({ method: 'POST', url: privacy, headers: reception,
    payload: { patientId: world.patientIds[0], type: 'ERASURE' } });
  expect(submitted.statusCode).toBe(201);
  const id = submitted.json().id;
  expect((await app.inject({ url: privacy, headers: reception })).statusCode).toBe(403);
  expect((await app.inject({ url: privacy, headers: auth(other.tenantId) })).json().requests).toEqual([]);
  expect((await app.inject({ method: 'POST', url: `${privacy}/${id}/review`, headers })).statusCode).toBe(200);
  expect((await app.inject({ url: privacy, headers })).json().requests).toEqual([expect.objectContaining({ id, status: 'IN_REVIEW' })]);

  const agent = `${v1}/clinics/${world.clinicId}/agent`;
  const enable = { enabled: true };
  expect((await app.inject({ method: 'PUT', url: agent, headers: reception, payload: enable })).statusCode).toBe(403);
  expect((await app.inject({ method: 'PUT', url: agent, headers: auth(other.tenantId), payload: enable })).statusCode).toBe(404);
  expect((await app.inject({ method: 'PUT', url: agent, headers, payload: enable })).statusCode).toBe(200);
  const metrics = (await app.inject({ url: `${v1}/metrics/operations`, headers })).json();
  expect(metrics.clinics).toEqual([expect.objectContaining({ id: world.clinicId, agentEnabled: true })]);
  expect(metrics.summary).toMatchObject({ inboxPending: 0, inboxDead: 0 });
});

it('purges only old processed webhook payloads and keeps deduplication keys', async () => {
  const world = await createWorld(pool);
  const ids = await Promise.all(['old-done', 'new-done', 'old-dead'].map(async (key) => {
    const record = await pool.query<{ id: string }>(`INSERT INTO inbox_events (tenant_id, provider, event_id, payload, status, processed_at)
      VALUES ($1,'whatsapp',$2,'{"kind":"message"}', $3, now() - make_interval(days => $4)) RETURNING id`,
    [world.tenantId, `${world.tenantId}:${key}`, key === 'old-dead' ? 'DEAD' : 'DONE', key === 'new-done' ? 1 : 8]);
    return record.rows[0]!.id;
  }));
  const service = new PrivacyService(pool);
  expect(await service.purgeProcessedWebhookPayloads(world.tenantId)).toBe(1);
  expect(await service.purgeProcessedWebhookPayloads(world.tenantId)).toBe(0);
  const { rows } = await pool.query('SELECT event_id, payload FROM inbox_events WHERE tenant_id = $1 AND id = ANY($2::uuid[]) ORDER BY event_id', [world.tenantId, ids]);
  expect(rows).toEqual(['new-done', 'old-dead', 'old-done'].map((key) => ({
    event_id: `${world.tenantId}:${key}`, payload: key === 'old-done' ? {} : { kind: 'message' },
  })));
});

it('records attendance through valid, tenant-scoped transitions without releasing a future booking', async () => {
  const world = await createWorld(pool, { bufferMin: 15 });
  const other = await createWorld(pool);
  const scheduling = new SchedulingService(pool);
  const { appointmentId } = await book(scheduling, world, world.patientIds[0]!, MONDAY_09);
  const route = `${v1}/appointments/${appointmentId}/attendance`;
  expect((await app.inject({ method: 'POST', url: route, headers: auth(other.tenantId), payload: { status: 'COMPLETED' } })).statusCode).toBe(404);
  expect((await app.inject({ method: 'POST', url: route, headers: auth(world.tenantId), payload: { status: 'COMPLETED' } })).statusCode).toBe(422);
  const started = ctxFor(world, { now: at('2030-01-07T12:05:00Z') });
  const ended = ctxFor(world, { now: at('2030-01-07T12:45:00Z') });
  await expect(scheduling.recordAttendance(started, appointmentId, 'IN_PROGRESS')).resolves.toMatchObject({ status: 'IN_PROGRESS' });
  await expect(scheduling.recordAttendance(started, appointmentId, 'COMPLETED')).rejects.toMatchObject({ code: 'RULE_VIOLATION' });
  await expect(scheduling.recordAttendance(ended, appointmentId, 'COMPLETED')).resolves.toMatchObject({ status: 'COMPLETED' });
  await expect(scheduling.recordAttendance(ended, appointmentId, 'COMPLETED')).resolves.toMatchObject({ status: 'COMPLETED' });
  await expect(scheduling.recordAttendance(ended, appointmentId, 'NO_SHOW')).rejects.toMatchObject({ code: 'INVALID_TRANSITION' });
  expect((await pool.query(`SELECT 1 FROM audit_events WHERE tenant_id = $1 AND object_id = $2 AND action = 'appointment.attendance_recorded'`,
    [world.tenantId, appointmentId])).rowCount).toBe(2);
});

it('exports only administrative fields for the authenticated tenant, auditing denial and throttling', async () => {
  const world = await createWorld(pool, { patients: 252 });
  const other = await createWorld(pool);
  const url = `${v1}/exports/tenant`;
  expect((await app.inject({ url, headers: auth(world.tenantId, 'receptionist') })).statusCode).toBe(403);
  const download = () => app.inject({ url, headers: auth(world.tenantId) });
  const responses = await Promise.all(Array.from({ length: 4 }, download));
  expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 200, 200, 429]);
  const file = responses.find((r) => r.statusCode === 200)!;
  expect(file.headers['content-disposition']).toBe('attachment; filename="turnoflow-export.json"');
  expect(file.headers['cache-control']).toBe('no-store');
  const exported = file.json();
  expect(exported.tenant.id).toBe(world.tenantId);
  expect(exported.patients).toHaveLength(252);
  expect(exported.patients.map((p: { id: string }) => p.id)).toEqual([...world.patientIds].sort());
  expect(exported.professional_services).toEqual([{ professional_id: world.professionalId, service_id: world.serviceId }]);
  expect(file.body).not.toContain(other.patientIds[0]);
  expect(file.body).not.toContain('token_hash');
  expect(exported).not.toHaveProperty('messages');
  const audit = await pool.query('SELECT action FROM audit_events WHERE tenant_id = $1 AND action LIKE $2', [world.tenantId, 'tenant_export.%']);
  expect(audit.rows.map((r) => r.action).sort()).toEqual(['tenant_export.denied', 'tenant_export.started', 'tenant_export.started', 'tenant_export.started', 'tenant_export.throttled']);
});

it('routes paused conversations to humans and allows only human confirmation of existing holds', async () => {
  const world = await createWorld(pool);
  const scheduling = new SchedulingService(pool);
  const inbox = new InboxService(pool);
  const ops = new OperationsService(pool);
  const ctx = ctxFor(world);
  await ops.setAgent(ctx, world.clinicId, true);
  const existing = await inbox.openConversation(ctx, { clinicId: world.clinicId, channel: 'WHATSAPP', externalRef: 'synthetic-open' });
  await inbox.recordInbound(ctx, { conversationId: existing.id, body: 'Hola' });
  const hold = await scheduling.createHold(ctx, { professionalId: world.professionalId, serviceId: world.serviceId, startsAt: MONDAY_09 });
  await ops.setAgent(ctx, world.clinicId, false);
  expect((await inbox.get(ctx, existing.id)).mode).toBe('HUMAN_PENDING');
  const opened = await inbox.openConversation(ctx, { clinicId: world.clinicId, channel: 'WHATSAPP', externalRef: 'synthetic-new' });
  const input = { conversationId: opened.id, body: 'Hola', providerMessageId: 'synthetic-message-id' };
  await inbox.recordInbound(ctx, input);
  expect((await inbox.get(ctx, opened.id)).mode).toBe('HUMAN_PENDING');
  await inbox.takeover(ctx, { conversationId: opened.id });
  expect((await inbox.release(ctx, { conversationId: opened.id })).mode).toBe('HUMAN_PENDING');
  await inbox.close(ctx, { conversationId: opened.id });
  expect((await inbox.recordInbound(ctx, input)).duplicate).toBe(true);
  expect((await inbox.get(ctx, opened.id)).mode).toBe('CLOSED');
  await inbox.recordInbound(ctx, { ...input, providerMessageId: 'synthetic-followup-id' });
  expect((await inbox.get(ctx, opened.id)).mode).toBe('HUMAN_PENDING');
  const bookInput = { holdId: hold.holdId, token: hold.token, patientId: world.patientIds[0]!, idempotencyKey: 'pause-confirmation-test' };
  await expect(scheduling.confirmAppointment({ ...ctx, actor: { type: 'agent', id: 'synthetic-agent' } }, bookInput)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(scheduling.confirmAppointment(ctx, bookInput)).resolves.toMatchObject({ status: 'CONFIRMED' });
  expect((await pool.query('SELECT id FROM outbox_events WHERE tenant_id = $1 AND type = $2', [world.tenantId, 'agent.inbound'])).rowCount).toBe(1);
});

it('creates and links a professional, edits weekly hours atomically, and exposes real availability', async () => {
  const world = await createWorld(pool);
  const other = await createWorld(pool);
  const headers = auth(world.tenantId);
  const settingsPath = `${v1}/clinics/${world.clinicId}/settings`;
  expect((await app.inject({ url: settingsPath, headers: auth(world.tenantId, 'receptionist') })).statusCode).toBe(403);
  expect((await app.inject({ url: settingsPath, headers: auth(other.tenantId) })).statusCode).toBe(404);
  const settings = (await app.inject({ url: settingsPath, headers })).json().clinic;
  expect((await app.inject({ method: 'PUT', url: settingsPath, headers, payload: { ...settings, timezone: 'Bogus/Timezone' } })).statusCode).toBe(422);

  const createService = await app.inject({ method: 'POST', url: `${v1}/services`, headers, payload: { name: 'Control sintético', durationMin: 30, bufferMin: 0, active: true } });
  expect(createService.statusCode).toBe(201);
  const serviceId = createService.json().id;
  const professionals = `${v1}/clinics/${world.clinicId}/professionals`;
  const professional = { name: 'Profesional sintético', specialty: null, active: true, serviceIds: [other.serviceId] };
  expect((await app.inject({ method: 'POST', url: professionals, headers, payload: professional })).statusCode).toBe(404);
  const created = await app.inject({ method: 'POST', url: professionals, headers, payload: { ...professional, serviceIds: [serviceId] } });
  expect(created.statusCode).toBe(201);
  const professionalId = created.json().id;
  const schedule = `${v1}/professionals/${professionalId}/schedule`;
  const rule = { weekday: 1, startMinute: 540, endMinute: 720 };
  expect((await app.inject({ method: 'PUT', url: schedule, headers, payload: { rules: [rule] } })).statusCode).toBe(200);
  expect((await app.inject({ method: 'PUT', url: schedule, headers, payload: { rules: [rule, { ...rule, startMinute: 600 }] } })).statusCode).toBe(422);
  expect((await app.inject({ url: schedule, headers })).json()).toEqual({ rules: [rule] });
  const query = new URLSearchParams({ clinicId: world.clinicId, professionalId, serviceId, from: '2030-01-07T00:00:00Z', to: '2030-01-08T00:00:00Z' });
  const avail = () => app.inject({ url: `${v1}/availability?${query}`, headers });
  expect((await avail()).json().slots).toHaveLength(6);

  const block = await app.inject({ method: 'POST', url: `${v1}/clinics/${world.clinicId}/schedule-exceptions`, headers,
    payload: { professionalId, kind: 'BLOCK', startsLocal: '2030-01-07T09:00', endsLocal: '2030-01-07T12:00' } });
  expect(block.statusCode).toBe(201);
  expect((await avail()).json().slots).toHaveLength(0);
  const deletePath = `${v1}/clinics/${world.clinicId}/schedule-exceptions/${block.json().exceptionId}`;
  expect((await app.inject({ method: 'DELETE', url: deletePath, headers })).statusCode).toBe(200);
  expect((await avail()).json().slots).toHaveLength(6);

  const hold = (startsAt: string) => app.inject({ method: 'POST', url: `${v1}/booking-holds`, headers, payload: { professionalId, serviceId, startsAt } });
  const held = (await hold('2030-01-07T12:00:00Z')).json();
  const confirmed = await app.inject({ method: 'POST', url: `${v1}/appointments/confirm`, headers: { ...headers, 'idempotency-key': 'admin-regression-01' },
    payload: { holdId: held.holdId, confirmationToken: held.confirmationToken, patientId: world.patientIds[0] } });
  expect(confirmed.statusCode).toBe(201);
  expect((await hold('2030-01-07T12:30:00Z')).statusCode).toBe(201);
  const changed = await app.inject({ method: 'PUT', url: schedule, headers, payload: { rules: [{ ...rule, startMinute: 600 }] } });
  expect(changed.statusCode).toBe(200);
  expect(changed.json()).toMatchObject({ releasedHolds: 1, affectedAppointments: [{ id: confirmed.json().appointmentId }] });
  const agenda = await app.inject({ url: `${v1}/agenda?${query.toString().replace(`&serviceId=${serviceId}`, '')}`, headers });
  expect(agenda.json().items).toEqual([expect.objectContaining({ id: confirmed.json().appointmentId, status: 'CONFIRMED' })]);
});
