// Background worker: applies stored webhook events and delivers queued outbound messages.
// Safe to run in several copies: both steps claim rows with FOR UPDATE SKIP LOCKED.
import { Pool } from 'pg';
import { RuleBasedMockLlm, runAgentJobs } from '@turnoflow/ai-policy';
import { GrowthService, PortalService, PublicBookingService, IntegrationService, pinnedHttpsTransport, IdentityService, OperationsService, SchedulingService, MockWhatsAppSender, createUnsealer, dispatchOutbox, processInboxEvents, validatePostgresUrl, type OutboundText, type WorkerTrace } from '@turnoflow/db';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required');
const provider = process.env.WHATSAPP_PROVIDER ?? 'mock';
if (provider !== 'mock') throw new Error('WHATSAPP_PROVIDER must be mock');
const deliveryPolicy = process.env.WHATSAPP_DELIVERY_POLICY ?? 'mock';
if (deliveryPolicy !== 'mock' && deliveryPolicy !== 'window') throw new Error('WHATSAPP_DELIVERY_POLICY must be mock or window');

class BoundedMock extends MockWhatsAppSender {
  override async sendText(msg: OutboundText) {
    const r = await super.sendText(msg);
    this.sent.length = 0; // do not grow forever
    return r;
  }
}

const llmKind = process.env.AGENT_LLM ?? 'mock';
if (llmKind !== 'mock') throw new Error('AGENT_LLM must be mock');
const llm = new RuleBasedMockLlm();

const poolMax = Number(process.env.DB_POOL_MAX ?? 5);
if (!Number.isInteger(poolMax) || poolMax < 2 || poolMax > 100) throw new Error('DB_POOL_MAX must be an integer from 2 to 100');
const every = Number(process.env.WORKER_INTERVAL_MS ?? 1000);
if (!Number.isInteger(every) || every < 100 || every > 60_000) throw new Error('WORKER_INTERVAL_MS must be an integer from 100 to 60000');
const database = validatePostgresUrl(url, process.env.NODE_ENV === 'production');
const pool = new Pool({ connectionString: url, max: poolMax });
const sender = new BoundedMock();
const trace: WorkerTrace = (event) => console.log(JSON.stringify(event));
const scheduling = new SchedulingService(pool);
const identity = new IdentityService(pool);
const operations = new OperationsService(pool);
const growth = new GrowthService(pool);
const portal = new PortalService(pool);
const publicBooking = new PublicBookingService(pool);
const deliveryPrivateKeys = [process.env.TURNOFLOW_DELIVERY_PRIVATE_KEY, process.env.TURNOFLOW_DELIVERY_PREVIOUS_PRIVATE_KEY].filter((value): value is string => !!value);
const unseal = deliveryPrivateKeys.length ? createUnsealer(deliveryPrivateKeys) : undefined;
const integrations = new IntegrationService(pool, { unseal });
const webhookMode = process.env.WEBHOOK_DELIVERY ?? 'off';
if (webhookMode !== 'off' && webhookMode !== 'http') throw new Error('WEBHOOK_DELIVERY must be off or http');
const allowedHosts = new Set((process.env.WEBHOOK_ALLOWED_HOSTS ?? '').split(',').map((host) => host.trim().toLowerCase().replace(/\.$/, '')).filter(Boolean));
if (webhookMode === 'http' && (!unseal || !allowedHosts.size)) throw new Error('El despacho HTTP requiere clave privada y destinos autorizados.');
const keepSyntheticCopy = process.env.NODE_ENV === 'development' && !!process.env.TURNOFLOW_DEMO_ORIGIN
  && database.hostname === '127.0.0.1' && database.pathname === '/turnoflow_demo';
let nextCleanup = 0;
let busy = false;

async function tick() {
  if (busy) return;
  busy = true;
  try {
    const i = await processInboxEvents(pool, { trace });
    const expired = await scheduling.expireHolds(); // RF-051: idempotent and cheap (partial index), safe from many workers
    const reminders = await growth.enqueueDueReminders();
    const offers = await growth.offerFreedSlots();
    const surveys = await growth.enqueueSurveys();
    const hooks = webhookMode === 'http' ? await integrations.deliverWebhooks(pinnedHttpsTransport, { allowedHosts }) : { sent: 0, retried: 0, dead: 0 };
    const portalCodes = unseal ? await portal.dispatchCodes(sender, unseal, { enforceWhatsAppWindow: deliveryPolicy === 'window', keepSyntheticCopy }) : 0;
    const a = await runAgentJobs({ pool, llm, meterMock: true }, { trace });
    const o = await dispatchOutbox(pool, sender, { enforceWhatsAppWindow: deliveryPolicy === 'window', trace });
    if (Date.now() >= nextCleanup) {
      await identity.purgeExpiredSessions();
      await portal.purgeExpired();
      await publicBooking.expirePending();
      await operations.refreshAlerts();
      nextCleanup = Date.now() + 60_000;
    }
    if (hooks.sent || hooks.dead || portalCodes || reminders || offers || surveys || expired || i.done || i.retried || i.dead || a.done || a.retried || a.failed || o.sent || o.failed || o.suppressed) {
      console.log(JSON.stringify({ stage: 'worker.tick', expired, reminders, offers, surveys, hooks, portalCodes, inbox: i, agent: a, outbox: o }));
    }
  } catch {
    console.error(JSON.stringify({ stage: 'worker.tick', outcome: 'failed' }));
  } finally { busy = false; }
}

const timer = setInterval(() => void tick(), every);
const stop = async () => { clearInterval(timer); while (busy) await new Promise((r) => setTimeout(r, 50)); await pool.end(); process.exit(0); };
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
console.log(JSON.stringify({ stage: 'worker.start', provider, deliveryPolicy, intervalMs: every }));
