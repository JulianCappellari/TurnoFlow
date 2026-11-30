// Sends ONE signed, WhatsApp-style webhook to a local API, as the provider would. Development only (synthetic numbers).
// Usage: WHATSAPP_APP_SECRET=... tsx apps/api/src/dev/simulate-whatsapp.ts "texto" [waId] [type]
import { randomUUID } from 'node:crypto';
import { signBody } from '../whatsapp.ts';
import { DEMO_NUMBER_ID, demoContacts, demoWebhookBody } from './whatsapp-fixtures.ts';

const secret = process.env.WHATSAPP_APP_SECRET;
if (!secret) throw new Error('WHATSAPP_APP_SECRET is required');
const api = process.env.API_URL ?? 'http://127.0.0.1:3000';
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(api)) throw new Error('The simulator only talks to a local API');
const [text = 'Hola, quisiera un turno', waId = demoContacts.valentina.phone, type = 'text'] = process.argv.slice(2);

const body = demoWebhookBody({
  phoneNumberId: process.env.PHONE_NUMBER_ID ?? DEMO_NUMBER_ID,
  phone: waId, messageId: `wamid.sim.${randomUUID()}`, text, type, now: new Date(),
});
const res = await fetch(`${api}/api/v1/webhooks/whatsapp`, {
  method: 'POST', body, headers: { 'content-type': 'application/json', 'x-hub-signature-256': signBody(secret, body) },
});
console.log(res.status, await res.text());
