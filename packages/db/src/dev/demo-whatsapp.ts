import type { ConversationMode } from '@turnoflow/domain';
import type { Pool } from 'pg';
import { InboxService } from '../inbox/service.ts';
import { portalDeliveryContext, type Unseal } from '../security/credentials.ts';
import { one } from '../tx.ts';

export function demoChannel(pool: Pool, accountRef: string) {
  return one<{ tenantId: string; clinicId: string; agentEnabled: boolean; agentPaused: boolean; timezone: string; databaseNow: Date }>(pool,
    `SELECT a.tenant_id AS "tenantId", a.clinic_id AS "clinicId", c.agent_enabled AS "agentEnabled",
            c.agent_paused AS "agentPaused", c.timezone, now() AS "databaseNow"
       FROM channel_accounts a JOIN tenants t ON t.id = a.tenant_id
       JOIN clinics c ON (c.tenant_id, c.id) = (a.tenant_id, a.clinic_id)
      WHERE a.provider = 'whatsapp' AND a.external_account_ref = $1 AND a.status = 'ACTIVE'
        AND t.slug = 'demo-clinica' AND t.status = 'ACTIVE' AND c.status = 'ACTIVE'`, [accountRef]);
}

type Stage = 'queued' | 'processing' | 'sending' | 'sent' | 'handled' | 'suppressed' | 'failed';
type DemoChannel = NonNullable<Awaited<ReturnType<typeof demoChannel>>>;

async function receivedStage(pool: Pool, tenantId: string, phone: string, providerMessageId: string): Promise<Stage | null> {
  const event = await one<{
    status: string; agentPending: boolean; agentFailed: boolean; deliveryStatus: string | null;
  }>(pool, `SELECT e.status, j.id IS NOT NULL AND j.dispatched_at IS NULL AS "agentPending",
      j.dispatched_at IS NOT NULL AND j.last_error IS NOT NULL AS "agentFailed",
      (SELECT sent.delivery_status FROM outbox_events o
       JOIN messages sent ON (sent.tenant_id, sent.id) = (o.tenant_id, o.aggregate_id)
       WHERE o.tenant_id = e.tenant_id AND o.correlation_id = e.correlation_id AND o.type = 'message.send_requested'
       ORDER BY o.created_at DESC, o.id DESC LIMIT 1) AS "deliveryStatus"
    FROM inbox_events e LEFT JOIN messages incoming ON incoming.tenant_id = e.tenant_id
      AND incoming.provider_message_id = $3 AND incoming.direction = 'IN'
    LEFT JOIN outbox_events j ON j.tenant_id = e.tenant_id AND j.aggregate_id = incoming.id AND j.type = 'agent.inbound'
    WHERE e.tenant_id = $1 AND e.provider = 'whatsapp' AND e.event_id = 'msg:' || $3 AND e.payload ->> 'waId' = $2`,
  [tenantId, phone, providerMessageId]);
  if (!event) return null;
  if (event.status === 'DEAD' || event.agentFailed || event.deliveryStatus === 'FAILED') return 'failed';
  if (event.status === 'PENDING') return 'queued';
  if (event.agentPending) return 'processing';
  if (event.deliveryStatus === 'PENDING') return 'sending';
  if (event.deliveryStatus === 'SUPPRESSED') return 'suppressed';
  if (event.deliveryStatus) return 'sent';
  return 'handled';
}

export async function demoWhatsappTranscript(pool: Pool, channel: DemoChannel, phone: string, providerMessageId?: string, unseal?: Unseal) {
  const { tenantId, clinicId, agentEnabled, agentPaused, timezone } = channel;
  const conversation = await one<{ id: string; mode: ConversationMode }>(pool, `SELECT id, mode FROM conversations
    WHERE tenant_id = $1 AND clinic_id = $2 AND channel = 'WHATSAPP' AND external_ref = $3`, [tenantId, clinicId, phone]);
  const stage = providerMessageId ? await receivedStage(pool, tenantId, phone, providerMessageId) : null;
  const messages = conversation
    ? await new InboxService(pool).messages({ tenantId, actor: { type: 'system' } }, conversation.id, 100)
    : [];
  if (unseal) {
    const delivery = await one<{ id: string; delivered_at: Date; delivery_ciphertext: string }>(pool,
      `SELECT o.id, o.delivered_at, o.delivery_ciphertext FROM portal_otps o JOIN patients p ON (p.tenant_id, p.id) = (o.tenant_id, o.patient_id)
        WHERE o.tenant_id = $1 AND o.clinic_id = $2 AND p.phone_e164 = $3 AND o.delivered_at IS NOT NULL
          AND o.delivery_ciphertext IS NOT NULL AND o.expires_at > now() ORDER BY o.delivered_at DESC LIMIT 1`,
      [tenantId, clinicId, `+${phone}`]);
    if (delivery) {
      try {
        const data = JSON.parse(unseal(delivery.delivery_ciphertext, portalDeliveryContext(tenantId, clinicId, delivery.id))) as { to: string; text: string };
        if (data.to === `+${phone}`) messages.push({ id: delivery.id, direction: 'OUT', senderKind: 'SYSTEM', body: data.text,
          deliveryStatus: 'SENT', createdAt: delivery.delivered_at, conversationVersion: 1 });
      } catch { /* A restarted synthetic demo may have replaced the key. */ }
    }
  }
  return {
    mode: conversation?.mode ?? null, agentEnabled, agentPaused, timezone,
    messages: messages.filter((m) => m.direction === 'IN' || ['SENT', 'DELIVERED', 'READ'].includes(m.deliveryStatus)).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()),
    stage,
  };
}
