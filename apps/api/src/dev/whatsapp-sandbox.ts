import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { Unseal } from '@turnoflow/db';
import { demoChannel, demoWhatsappTranscript } from '../../../../packages/db/src/dev/demo-whatsapp.ts';
import { signBody, WEBHOOK_PATH } from '../whatsapp.ts';
import { DEMO_NUMBER_ID, demoContacts, demoWebhookBody } from './whatsapp-fixtures.ts';

const contact = z.enum(['valentina', 'joaquin', 'camila', 'nuevo']);
const incoming = z.object({ contact, text: z.string().trim().min(1).max(4000) }).strict();
const query = z.object({ contact, receipt: z.uuid().optional() }).strict();
const contacts = Object.entries(demoContacts).map(([id, value]) => ({ id, name: value.name }));
const providerId = (id: string) => `wamid.demo.${id}`;
export const DEMO_WHATSAPP_PATH = '/api/demo/whatsapp';

export function registerWhatsAppSandbox(app: FastifyInstance, pool: Pool, config: {
  webOrigin: string; apiOrigin: string; appSecret: string; now?: () => Date; unseal?: Unseal;
}) {
  const origins = new Set([config.webOrigin, config.apiOrigin]);
  const hosts = new Set([...origins].map((origin) => new URL(origin).host));
  const local = new Set(['127.0.0.1', '::ffff:127.0.0.1']);
  const onlyLocal = async (req: FastifyRequest, reply: FastifyReply) => {
    reply.header('cache-control', 'no-store');
    if (!local.has(req.raw.socket.remoteAddress ?? '') || !hosts.has(req.headers.host ?? '')
        || req.headers['x-turnoflow-demo'] !== '1'
        || (req.headers.origin && !origins.has(req.headers.origin))) {
      return reply.code(403).send({ detail: 'Este simulador solo admite solicitudes locales de la demo.' });
    }
  };
  const unavailable = (reply: FastifyReply) => reply.code(503).send({ detail: 'El canal de la clínica de prueba no está disponible.' });

  app.get(DEMO_WHATSAPP_PATH, { preHandler: onlyLocal }, async (req, reply) => {
    const { contact: selected, receipt } = query.parse(req.query);
    const channel = await demoChannel(pool, DEMO_NUMBER_ID);
    if (!channel) return unavailable(reply);
    const { stage, ...data } = await demoWhatsappTranscript(pool, channel, demoContacts[selected].phone, receipt ? providerId(receipt) : undefined, config.unseal);
    return { ...data, contacts, receipt: stage ? { id: receipt, stage } : null };
  });

  app.post(DEMO_WHATSAPP_PATH, { preHandler: onlyLocal, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { contact: selected, text } = incoming.parse(req.body);
    const channel = await demoChannel(pool, DEMO_NUMBER_ID);
    if (!channel) return unavailable(reply);
    const id = randomUUID();
    const body = demoWebhookBody({ phoneNumberId: DEMO_NUMBER_ID, phone: demoContacts[selected].phone, messageId: providerId(id),
      text, type: 'text', now: config.now?.() ?? channel.databaseNow });
    const result = await app.inject({ method: 'POST', url: WEBHOOK_PATH, payload: body, headers: {
      'content-type': 'application/json', 'x-hub-signature-256': signBody(config.appSecret, body),
    } });
    if (result.statusCode === 429) return reply.code(429).send({ detail: 'Llegaste al límite de envíos de prueba. Esperá un minuto.' });
    if (result.statusCode !== 200 || result.json<{ stored: number }>().stored !== 1) {
      return reply.code(503).send({ detail: 'El webhook no pudo aceptar el mensaje de prueba.' });
    }
    return reply.code(202).send({ receipt: id });
  });
}
