import { Pool } from 'pg';
import { z } from 'zod';
import { buildApp } from './app.ts';
import { supabaseIdentity } from './identity.ts';

const env = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  AUTH_SECRET: z.string().min(32).optional(),
  SUPABASE_URL: z.url({ protocol: /^https?$/ }).optional(),
  SUPABASE_PUBLISHABLE_KEY: z.string().regex(/^sb_publishable_[\w-]+$/).optional(),
  WEB_ORIGIN: z.url({ protocol: /^https?$/ }).optional(),
  WHATSAPP_APP_SECRET: z.string().min(16).optional(),
  WHATSAPP_VERIFY_TOKEN: z.string().min(16).optional(),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(20),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().min(1).default('127.0.0.1'),
  TRUST_PROXY_HOPS: z.literal('1').optional(),
  NODE_ENV: z.string().optional(),
}).parse(process.env);

const production = env.NODE_ENV === 'production';
const { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, WEB_ORIGIN, WHATSAPP_APP_SECRET, WHATSAPP_VERIFY_TOKEN } = env;
if ((production || SUPABASE_URL || SUPABASE_PUBLISHABLE_KEY || WEB_ORIGIN) && !(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY && WEB_ORIGIN)) {
  throw new Error('SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY and WEB_ORIGIN are required together');
}
if (production && (!SUPABASE_URL?.startsWith('https://') || !WEB_ORIGIN?.startsWith('https://'))) throw new Error('Production identity requires HTTPS');
if (Boolean(WHATSAPP_APP_SECRET) !== Boolean(WHATSAPP_VERIFY_TOKEN)) throw new Error('Configure both WhatsApp webhook secrets');
const origin = WEB_ORIGIN ? new URL(WEB_ORIGIN).origin : undefined;
if (origin && WEB_ORIGIN !== origin) throw new Error('WEB_ORIGIN must be an origin without a path or trailing slash');
for (const address of [origin, SUPABASE_URL]) {
  if (!address) continue;
  const parsed = new URL(address);
  if (parsed.protocol !== 'https:' && !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)) {
    throw new Error('HTTP identity is only supported on loopback during development');
  }
}
const url = SUPABASE_URL?.replace(/\/$/, '');
const pool = new Pool({ connectionString: env.DATABASE_URL, max: env.DB_POOL_MAX, connectionTimeoutMillis: 2_000 });
const app = buildApp({
  pool, authSecret: production ? undefined : env.AUTH_SECRET, hardening: true, logger: true,
  trustProxyHops: env.TRUST_PROXY_HOPS ? 1 : undefined,
  identity: url && SUPABASE_PUBLISHABLE_KEY && origin ? {
    provider: supabaseIdentity(url, SUPABASE_PUBLISHABLE_KEY),
    publicConfig: { url, publishableKey: SUPABASE_PUBLISHABLE_KEY }, origin,
    secureCookies: origin.startsWith('https://'),
  } : undefined,
  whatsapp: WHATSAPP_APP_SECRET && WHATSAPP_VERIFY_TOKEN ? { appSecret: WHATSAPP_APP_SECRET, verifyToken: WHATSAPP_VERIFY_TOKEN } : undefined,
});
pool.on('error', () => app.log.warn('Database idle connection interrupted'));
await app.listen({ port: env.PORT, host: env.HOST });
const shutdown = async () => { await app.close(); await pool.end(); };
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
