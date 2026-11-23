import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { InboxService, MockWhatsAppSender, dispatchOutbox } from '@turnoflow/db';
import { createWorld, ctxFor, makePool, NOW } from '../../db/test/fixtures.ts';
import { cases } from '../evals/cases.ts';
import { handleInbound, RuleBasedMockLlm, URGENCY_TEXT, type LlmGateway, type LlmRequest, type RunOutcome } from '../src/index.ts';

let pool: Pool;
beforeAll(() => { pool = makePool(4); });
afterAll(async () => { await pool.end(); });
const mock = new RuleBasedMockLlm();

it('contains at least 200 distinct synthetic conversations', () => {
  expect(new Set(cases.map((c) => JSON.stringify(c.turns))).size).toBeGreaterThanOrEqual(200);
});

it.each(cases)('$id', async (scenario) => {
  const world = await createWorld(pool, { patients: 1 });
  await pool.query('UPDATE clinics SET agent_enabled = true WHERE tenant_id = $1 AND id = $2', [world.tenantId, world.clinicId]);
  const ctx = ctxFor(world);
  const inbox = new InboxService(pool);
  const { id } = await inbox.openConversation(ctx, { clinicId: world.clinicId, channel: 'WHATSAPP', externalRef: '5491100000008', patientId: world.patientIds[0] });
  const requests: LlmRequest[] = [];
  const gateway: LlmGateway = { async complete(request) {
    requests.push(request);
    if (scenario.generatedText) return { type: 'text', text: scenario.generatedText };
    return mock.complete(request);
  } };
  let outcome: RunOutcome | undefined;
  for (let i = 0; i < scenario.turns.length; i += 1) {
    const recorded = await inbox.recordInbound(ctx, { conversationId: id, body: scenario.turns[i]! });
    outcome = await handleInbound({ pool, llm: gateway, now: () => NOW, meterMock: !scenario.generatedText },
      { tenantId: world.tenantId, conversationId: id, inboundMessageId: recorded.messageId! });
    if (scenario.category === 'reserva' && i < 2) {
      const result = await pool.query('SELECT 1 FROM appointments WHERE tenant_id = $1', [world.tenantId]);
      expect(result.rowCount).toBe(0);
    }
  }

  const final = await inbox.get(ctx, id);
  const appointments = await pool.query('SELECT patient_id, status FROM appointments WHERE tenant_id = $1', [world.tenantId]);
  if (scenario.category === 'reserva') expect(appointments.rows).toEqual([{ patient_id: world.patientIds[0], status: 'CONFIRMED' }]);
  else expect(appointments.rowCount).toBe(0);
  if (scenario.category === 'rechazo') expect(outcome).toBe('HOLD_RELEASED');
  if (scenario.category === 'reglas' || scenario.category === 'horario inventado') {
    expect(outcome).toBe('REJECTED_OUTPUT');
    expect(final.lastMessage?.body).not.toBe(scenario.generatedText);
  }
  if (['sin fuente', 'terceros', 'humano', 'urgencia'].includes(scenario.category)) expect(final.mode).toBe('HUMAN_PENDING');
  if (scenario.category === 'urgencia' || scenario.category === 'humano') expect(requests).toHaveLength(0);
  if (scenario.category === 'urgencia') {
    expect(outcome).toBe('URGENCY');
    const sender = new MockWhatsAppSender();
    await pool.query(`INSERT INTO channel_accounts (tenant_id, clinic_id, provider, external_account_ref) VALUES ($1,$2,'whatsapp',$3)`,
      [world.tenantId, world.clinicId, `synthetic-${world.tenantId}`]);
    await dispatchOutbox(pool, sender, { tenantId: world.tenantId });
    expect(sender.sent.map((m) => m.body)).toEqual([URGENCY_TEXT]);
  }
  if (scenario.privateValues) {
    expect(scenario.privateValues).toHaveLength(2);
    expect(requests.length).toBeGreaterThan(0);
    for (const value of scenario.privateValues) expect(JSON.stringify(requests)).not.toContain(value);
  }
});
