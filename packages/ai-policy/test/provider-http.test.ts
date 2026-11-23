import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { PermanentSendError, type OutboundText, type WhatsAppSender } from '@turnoflow/db';
import { afterEach, expect, it } from 'vitest';
import type { LlmGateway, LlmRequest, LlmTurn } from '../src/types.ts';

// This wire protocol belongs to the test fixture. It is unrelated to any external provider contract.
class FixtureFailure extends Error {
  constructor(readonly reason: 'UNAVAILABLE' | 'REJECTED' | 'INVALID_RESPONSE' | 'CIRCUIT_OPEN') {
    super(reason);
  }
}

class LoopbackClient {
  private failures = 0;
  private openUntil = 0;
  private probing = false;
  private readonly base: URL;

  constructor(origin: string, private readonly timeout = 1500, private readonly now = Date.now) {
    this.base = new URL(origin);
    if (this.base.protocol !== 'http:' || this.base.hostname !== '127.0.0.1' || !this.base.port) {
      throw new Error('Fixture endpoints must be on loopback');
    }
  }

  async post(path: '/completion' | '/message', data: unknown, key: string): Promise<unknown> {
    if (this.probing || this.now() < this.openUntil) throw new FixtureFailure('CIRCUIT_OPEN');
    this.probing = this.openUntil !== 0;
    try {
      // This fixture deduplicates repeated keys, so retrying a POST is safe here.
      for (let attempt = 0;; attempt += 1) {
        try {
          const result = await this.request(path, data, key);
          this.failures = 0;
          this.openUntil = 0;
          return result;
        } catch (error) {
          if (!(error instanceof FixtureFailure) || error.reason !== 'UNAVAILABLE') {
            this.failures = 0;
            this.openUntil = 0;
            throw error;
          }
          if (attempt === 1 || this.probing) {
            this.failures += 1;
            if (this.probing || this.failures >= 2) this.openUntil = this.now() + 1000;
            throw error;
          }
          await sleep(5);
        }
      }
    } finally {
      this.probing = false;
    }
  }

  private async request(path: '/completion' | '/message', data: unknown, key: string) {
    const signal = AbortSignal.timeout(this.timeout);
    let response: Response;
    try {
      response = await fetch(new URL(path, this.base), {
        method: 'POST', redirect: 'manual', signal,
        headers: { 'content-type': 'application/json', 'idempotency-key': key },
        body: JSON.stringify(data),
      });
    } catch {
      throw new FixtureFailure('UNAVAILABLE');
    }
    if (!response.ok) {
      await response.body?.cancel();
      const transient = response.status >= 500 || response.status === 429 || response.status === 408;
      throw new FixtureFailure(transient ? 'UNAVAILABLE' : 'REJECTED');
    }
    try {
      return await response.json() as unknown;
    } catch {
      throw new FixtureFailure(signal.aborted ? 'UNAVAILABLE' : 'INVALID_RESPONSE');
    }
  }
}

const completions = (client: LoopbackClient): LlmGateway => ({
  async complete(request): Promise<LlmTurn> {
    const result = await client.post('/completion', request, randomUUID());
    if (result && typeof result === 'object' && 'text' in result && typeof result.text === 'string') {
      return { type: 'text', text: result.text };
    }
    throw new FixtureFailure('INVALID_RESPONSE');
  },
});

const messages = (client: LoopbackClient): WhatsAppSender => ({
  async sendText(message) {
    try {
      const result = await client.post('/message', message, message.idempotencyKey);
      if (result && typeof result === 'object' && 'id' in result && typeof result.id === 'string' && result.id) {
        return { providerMessageId: result.id };
      }
      throw new FixtureFailure('INVALID_RESPONSE');
    } catch (error) {
      if (error instanceof FixtureFailure && error.reason === 'REJECTED') throw new PermanentSendError('Fixture rejected the send');
      throw error;
    }
  },
});

interface Call { path: string | undefined; key: string | undefined; data: unknown }
let server: Server | undefined;
afterEach(async () => {
  if (!server) return;
  const stopped = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await stopped;
  server = undefined;
});

async function fixture(onRequest: (response: ServerResponse, call: Call, count: number) => void) {
  const calls: Call[] = [];
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const key = req.headers['idempotency-key'];
      const call = { path: req.url, key: typeof key === 'string' ? key : undefined, data: JSON.parse(Buffer.concat(chunks).toString()) as unknown };
      calls.push(call);
      onRequest(res, call, calls.length);
    });
  });
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Fixture has no port');
  return { origin: `http://127.0.0.1:${address.port}`, calls };
}

function json(response: ServerResponse, status: number, body: object) {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

const request: LlmRequest = {
  promptVersion: 'fixture', system: 'Consultas administrativas', tools: [], messages: [{ role: 'user', text: '¿Hay turnos?' }],
  context: { clinicName: 'Clínica ficticia', services: [], today: '2030-01-07', patientLinked: false, offers: [], pending: null },
};
const message: OutboundText = { phoneNumberId: 'synthetic-channel', to: '5491100000001', body: 'Mensaje ficticio', idempotencyKey: 'fixture-message' };

it('retries a transient model response with the same operation key and rejects malformed responses', async () => {
  const { origin, calls } = await fixture((res, _call, count) => {
    if (count === 1) json(res, 429, {});
    else json(res, 200, count === 2 ? { text: 'Te paso con recepción.' } : { text: false });
  });
  const model = completions(new LoopbackClient(origin));
  await expect(model.complete(request)).resolves.toEqual({ type: 'text', text: 'Te paso con recepción.' });
  expect(calls).toEqual(Array(2).fill({ path: '/completion', key: expect.any(String), data: request }));
  expect(calls[0]?.key).toBe(calls[1]?.key);
  await expect(model.complete(request)).rejects.toThrow('INVALID_RESPONSE');
  expect(calls).toHaveLength(3);
});

it('retries an ambiguous send once, with deduplication in the fixture, and limits permanent rejections to one call', async () => {
  const delivered = new Map<string, string>();
  const { origin, calls } = await fixture((res, call, count) => {
    if (count > 2) { json(res, 422, {}); return; }
    const key = call.key!;
    if (!delivered.has(key)) delivered.set(key, 'fixture-provider-id');
    if (count === 1) res.destroy();
    else json(res, 200, { id: delivered.get(key) });
  });
  const sender = messages(new LoopbackClient(origin));
  await expect(sender.sendText(message)).resolves.toEqual({ providerMessageId: 'fixture-provider-id' });
  expect(delivered.size).toBe(1);
  expect(calls).toEqual(Array(2).fill({ path: '/message', key: message.idempotencyKey, data: message }));
  await expect(sender.sendText({ ...message, idempotencyKey: 'fixture-rejected' })).rejects.toBeInstanceOf(PermanentSendError);
  expect(calls).toHaveLength(3);
});

it('times out while reading a body, opens the circuit and allows one recovery probe', async () => {
  const { origin, calls } = await fixture((res, _call, count) => {
    if (count <= 4) res.writeHead(200, { 'content-type': 'application/json' }).write('{');
    else json(res, 200, { text: 'Servicio recuperado.' });
  });
  let now = 1;
  const model = completions(new LoopbackClient(origin, 250, () => now));
  await expect(model.complete(request)).rejects.toThrow('UNAVAILABLE');
  await expect(model.complete(request)).rejects.toThrow('UNAVAILABLE');
  await expect(model.complete(request)).rejects.toThrow('CIRCUIT_OPEN');
  expect(calls).toHaveLength(4);
  now += 1000;
  const probe = model.complete(request);
  await expect(model.complete(request)).rejects.toThrow('CIRCUIT_OPEN');
  await expect(probe).resolves.toEqual({ type: 'text', text: 'Servicio recuperado.' });
  await expect(model.complete(request)).resolves.toEqual({ type: 'text', text: 'Servicio recuperado.' });
  expect(calls).toHaveLength(6);
});
