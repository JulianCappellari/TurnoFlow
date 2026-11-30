import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { DomainError } from '@turnoflow/domain';
import type { Pool } from 'pg';
import { audit, type Ctx } from '../scheduling/service.ts';
import { webhookSigningContext, type Seal, type Unseal } from '../security/credentials.ts';
import { isUuid, newToken, one, rows, sha256, withTx } from '../tx.ts';

const need = (id: unknown, what: string): string => { if (!isUuid(id)) throw new DomainError('NOT_FOUND', `No se encontró ${what}.`); return id; };
const actorRef = (ctx: Ctx) => `${ctx.actor.type}:${ctx.actor.id ?? 'n/a'}`;

export type Resolver = (host: string) => Promise<string[]>;
export const dnsResolver: Resolver = async (host) => (await lookup(host, { all: true })).map((a) => a.address);

const specialAddresses = new BlockList();
for (const [subnet, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) specialAddresses.addSubnet(subnet, prefix, 'ipv4');
for (const [subnet, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) {
  specialAddresses.addSubnet(subnet, prefix, 'ipv6');
}
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

/** Rejects invalid, special-use and non-global addresses, including mapped and transition addresses. */
export function isPrivateAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return specialAddresses.check(ip, 'ipv4');
  return family !== 6 || !globalV6.check(ip, 'ipv6') || specialAddresses.check(ip, 'ipv6');
}

/** SSRF guard: https only, no credentials, standard port, and every resolved address must be public. */
export async function assertSafeWebhookUrl(raw: string, resolve: Resolver = dnsResolver, allowedHosts?: ReadonlySet<string>): Promise<{ url: URL; address: string }> {
  const bad = (m: string) => new DomainError('VALIDATION', m);
  const url = URL.parse(raw);
  if (!url || url.protocol !== 'https:') throw bad('La URL debe usar https.');
  if (url.username || url.password || url.search || url.hash) throw bad('La URL de destino admite una ruta sin credenciales ni parámetros.');
  if (url.port && url.port !== '443') throw bad('Usá el puerto 443.');
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (allowedHosts && !allowedHosts.has(host)) throw bad('Destino no autorizado para este worker.');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) throw bad('Destino no permitido.');
  const addresses = isIP(host) ? [host] : await resolve(host).catch(() => []);
  if (addresses.length === 0 || addresses.some(isPrivateAddress)) throw bad('Destino no permitido.');
  return { url, address: addresses[0]! };
}

export type WebhookTransport = (req: { url: string; address: string; headers: Record<string, string>; body: string; timeoutMs: number }) => Promise<{ status: number }>;

export const sign = (secret: string, timestamp: string, body: string): string => `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;

export interface ApiKeyRow { id: string; name: string; prefix: string; createdAt: Date; lastUsedAt: Date | null }
export interface EndpointRow { id: string; url: string; active: boolean; createdAt: Date }

/** Read-only API keys and signed outbound webhooks. Keys and secrets are shown once, on creation. */
export class IntegrationService {
  constructor(private readonly pool: Pool, private readonly credentials: { seal?: Seal; unseal?: Unseal } = {}) {}

  private newSecret(tenantId: string, endpointId: string) {
    if (!this.credentials.seal) throw new DomainError('CONFLICT', 'Configurá la clave pública de entrega para registrar webhooks.');
    const secret = `whsec_${randomBytes(24).toString('base64url')}`;
    return { secret, sealed: this.credentials.seal(secret, webhookSigningContext(tenantId, endpointId)) };
  }

  async createKey(ctx: Ctx, name: string): Promise<{ id: string; key: string }> {
    const clean = name.trim();
    if (clean.length < 1 || clean.length > 80) throw new DomainError('VALIDATION', 'El nombre admite de 1 a 80 caracteres.');
    const key = `tf_${newToken()}`;
    const r = await this.pool.query<{ id: string }>('INSERT INTO api_keys (tenant_id, name, key_hash, prefix, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id',
      [ctx.tenantId, clean, sha256(key), key.slice(0, 7), actorRef(ctx)]);
    await audit(this.pool, ctx, { action: 'api_key.created', objectType: 'api_key', objectId: r.rows[0]!.id });
    return { id: r.rows[0]!.id, key };
  }

  async listKeys(ctx: Ctx): Promise<ApiKeyRow[]> {
    return (await rows<{ id: string; name: string; prefix: string; created_at: Date; last_used_at: Date | null }>(this.pool,
      'SELECT id, name, prefix, created_at, last_used_at FROM api_keys WHERE tenant_id = $1 AND revoked_at IS NULL ORDER BY created_at', [ctx.tenantId]))
      .map((k) => ({ id: k.id, name: k.name, prefix: k.prefix, createdAt: k.created_at, lastUsedAt: k.last_used_at }));
  }

  async revokeKey(ctx: Ctx, id: string): Promise<void> {
    const r = await this.pool.query('UPDATE api_keys SET revoked_at = now() WHERE tenant_id = $1 AND id = $2 AND revoked_at IS NULL', [ctx.tenantId, need(id, 'la clave')]);
    if (!r.rowCount) throw new DomainError('NOT_FOUND', 'No se encontró la clave.');
    await audit(this.pool, ctx, { action: 'api_key.revoked', objectType: 'api_key', objectId: id });
  }

  /** Resolves a presented key to its tenant. The tenant never comes from the request. */
  async authenticate(presented: string): Promise<{ tenantId: string; keyId: string } | null> {
    if (!/^tf_[A-Za-z0-9_-]{43}$/.test(presented)) return null;
    const r = await one<{ id: string; tenant_id: string }>(this.pool,
      `UPDATE api_keys k SET last_used_at = now() FROM tenants t
        WHERE k.key_hash = $1 AND k.revoked_at IS NULL AND t.id = k.tenant_id AND t.status = 'ACTIVE' RETURNING k.id, k.tenant_id`, [sha256(presented)]);
    return r ? { tenantId: r.tenant_id, keyId: r.id } : null;
  }

  async createEndpoint(ctx: Ctx, url: string, resolve: Resolver = dnsResolver): Promise<{ id: string; secret: string }> {
    const safe = await assertSafeWebhookUrl(url, resolve);
    const id = randomUUID();
    const { secret, sealed } = this.newSecret(ctx.tenantId, id);
    await withTx(this.pool, async (c) => {
      await c.query('INSERT INTO webhook_endpoints (id, tenant_id, url, signing_ciphertext, created_by) VALUES ($1,$2,$3,$4,$5)',
        [id, ctx.tenantId, safe.url.toString(), sealed, actorRef(ctx)]);
      await audit(c, ctx, { action: 'webhook_endpoint.created', objectType: 'webhook_endpoint', objectId: id });
    });
    return { id, secret };
  }

  async rotateEndpointSecret(ctx: Ctx, id: string): Promise<{ id: string; secret: string }> {
    need(id, 'el destino');
    const { secret, sealed } = this.newSecret(ctx.tenantId, id);
    await withTx(this.pool, async (c) => {
      const updated = await c.query('UPDATE webhook_endpoints SET signing_ciphertext = $3 WHERE tenant_id = $1 AND id = $2 AND active', [ctx.tenantId, id, sealed]);
      if (!updated.rowCount) throw new DomainError('NOT_FOUND', 'No se encontró el destino.');
      await audit(c, ctx, { action: 'webhook_endpoint.secret_rotated', objectType: 'webhook_endpoint', objectId: id });
    });
    return { id, secret };
  }

  async listEndpoints(ctx: Ctx): Promise<EndpointRow[]> {
    return (await rows<{ id: string; url: string; active: boolean; created_at: Date }>(this.pool,
      'SELECT id, url, active, created_at FROM webhook_endpoints WHERE tenant_id = $1 ORDER BY created_at', [ctx.tenantId]))
      .map((e) => ({ id: e.id, url: e.url, active: e.active, createdAt: e.created_at }));
  }

  async deleteEndpoint(ctx: Ctx, id: string): Promise<void> {
    const r = await this.pool.query('UPDATE webhook_endpoints SET active = false, signing_ciphertext = NULL WHERE tenant_id = $1 AND id = $2 AND active', [ctx.tenantId, need(id, 'el destino')]);
    if (!r.rowCount) throw new DomainError('NOT_FOUND', 'No se encontró el destino.');
    await this.pool.query(`UPDATE webhook_deliveries SET status = 'DEAD', last_error = 'ENDPOINT_REMOVED' WHERE tenant_id = $1 AND endpoint_id = $2 AND status = 'PENDING'`, [ctx.tenantId, id]);
    await audit(this.pool, ctx, { action: 'webhook_endpoint.removed', objectType: 'webhook_endpoint', objectId: id });
  }

  /** Read model for integrations: opaque ids and times only, no names or phone numbers. */
  async listAppointments(tenantId: string, clinicId: string, from: Date, to: Date) {
    if (!(from < to) || to.getTime() - from.getTime() > 8 * 86_400_000) throw new DomainError('VALIDATION', 'El rango no puede superar 8 días.');
    return (await rows<{ id: string; professional_id: string; service_id: string; patient_id: string; start_at: Date; end_at: Date; status: string }>(this.pool,
      `SELECT a.id, a.professional_id, a.service_id, a.patient_id, a.start_at, a.end_at, a.status FROM appointments a
        JOIN clinics k ON (k.tenant_id, k.id) = (a.tenant_id, a.clinic_id) AND k.status = 'ACTIVE'
        JOIN tenants t ON t.id = a.tenant_id AND t.status = 'ACTIVE'
        WHERE a.tenant_id = $1 AND a.clinic_id = $2 AND a.start_at >= $3 AND a.start_at < $4 AND a.status NOT IN ('EXPIRED','REQUESTED','HELD','PENDING_PAYMENT')
        ORDER BY a.start_at, a.id LIMIT 500`, [tenantId, need(clinicId, 'la sede'), from, to]))
      .map((a) => ({ id: a.id, professionalId: a.professional_id, serviceId: a.service_id, patientId: a.patient_id, startsAt: a.start_at.toISOString(), endsAt: a.end_at.toISOString(), status: a.status }));
  }

  /** Worker step: claims due deliveries (visibility timeout, safe with many workers) and posts the signed payload. */
  async deliverWebhooks(transport: WebhookTransport, opts: { now?: Date; tenantId?: string; limit?: number; maxAttempts?: number; resolve?: Resolver; allowedHosts?: ReadonlySet<string> } = {}): Promise<{ sent: number; retried: number; dead: number }> {
    const { unseal } = this.credentials;
    if (!unseal) throw new Error('Falta configurar la clave privada de entrega.');
    const now = opts.now ?? null;
    const maxAttempts = opts.maxAttempts ?? 6;
    const claimed = await rows<{ id: string; tenant_id: string; endpoint_id: string; event_id: string; type: string; object_id: string; occurred_at: Date; attempts: number }>(this.pool,
      `UPDATE webhook_deliveries SET attempts = attempts + 1, next_attempt_at = COALESCE($1::timestamptz, now()) + interval '60 seconds'
        WHERE id IN (SELECT id FROM webhook_deliveries WHERE status = 'PENDING' AND next_attempt_at <= COALESCE($1::timestamptz, now())
                      AND ($3::uuid IS NULL OR tenant_id = $3) ORDER BY next_attempt_at LIMIT $2 FOR UPDATE SKIP LOCKED)
        RETURNING id, tenant_id, endpoint_id, event_id, type, object_id, occurred_at, attempts`, [now, opts.limit ?? 20, opts.tenantId ?? null]);
    const out = { sent: 0, retried: 0, dead: 0 };
    for (const d of claimed) {
      const ep = await one<{ url: string; signing_ciphertext: string | null }>(this.pool, `SELECT e.url, e.signing_ciphertext FROM webhook_endpoints e
        JOIN tenants t ON t.id = e.tenant_id AND t.status = 'ACTIVE' WHERE e.tenant_id = $1 AND e.id = $2 AND e.active`, [d.tenant_id, d.endpoint_id]);
      const dead = async (reason: string) => { await this.pool.query(`UPDATE webhook_deliveries SET status = 'DEAD', last_error = $2 WHERE id = $1`, [d.id, reason]); out.dead += 1; };
      if (!ep?.signing_ciphertext) { await dead('ENDPOINT_UNAVAILABLE'); continue; }
      try {
        const destination = await assertSafeWebhookUrl(ep.url, opts.resolve, opts.allowedHosts);
        const secret = unseal(ep.signing_ciphertext, webhookSigningContext(d.tenant_id, d.endpoint_id));
        const body = JSON.stringify({ id: d.event_id, type: d.type, occurredAt: d.occurred_at.toISOString(), data: { appointmentId: d.object_id } });
        const timestamp = String(Math.floor((opts.now ?? new Date()).getTime() / 1000));
        const res = await transport({ url: destination.url.toString(), address: destination.address, body, timeoutMs: 5000, headers: {
          'content-type': 'application/json', 'x-turnoflow-timestamp': timestamp, 'x-turnoflow-signature': sign(secret, timestamp, body), 'x-turnoflow-event-id': d.event_id } });
        if (res.status >= 200 && res.status < 300) {
          await this.pool.query(`UPDATE webhook_deliveries SET status = 'DONE', last_error = NULL WHERE id = $1`, [d.id]);
          out.sent += 1;
        } else if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) await dead(`HTTP_${res.status}`);
        else throw new Error(`HTTP_${res.status}`);
      } catch (e) {
        if (e instanceof DomainError) { await dead('UNSAFE_DESTINATION'); continue; }
        if (d.attempts >= maxAttempts) { await dead('RETRIES_EXHAUSTED'); continue; }
        await this.pool.query('UPDATE webhook_deliveries SET last_error = $2, next_attempt_at = COALESCE($3::timestamptz, now()) + make_interval(secs => $4) WHERE id = $1',
          [d.id, 'DISPATCH_FAILED', now, Math.min(10 * 2 ** d.attempts, 3600)]);
        out.retried += 1;
      }
    }
    return out;
  }
}

/** Real transport: no redirects, short timeout. Used only when the worker is explicitly configured for it. */
export const pinnedHttpsTransport: WebhookTransport = ({ url, address, headers, body, timeoutMs }) => new Promise((resolve, reject) => {
  const family = isIP(address);
  const target = URL.parse(url);
  const host = target?.hostname.replace(/^\[|\]$/g, '');
  if (target?.protocol !== 'https:' || !host || isPrivateAddress(address) || (isIP(host) && host !== address)) {
    reject(new DomainError('VALIDATION', 'Destino no permitido.'));
    return;
  }
  const req = request(url, {
    method: 'POST', headers: { ...headers, 'content-length': Buffer.byteLength(body) },
    agent: false, family, rejectUnauthorized: true, signal: AbortSignal.timeout(timeoutMs),
    // Preserve the original hostname for HTTP Host and TLS certificate verification. Do not resolve DNS again.
    lookup: (_hostname, _options, callback) => callback(null, address, family),
  }, (response) => {
    resolve({ status: response.statusCode ?? 502 });
    response.destroy();
  });
  req.on('error', reject);
  req.end(body);
});
