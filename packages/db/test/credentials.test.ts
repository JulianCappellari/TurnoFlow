import { EventEmitter } from 'node:events';
import type { ClientRequest, IncomingMessage } from 'node:http';
import { request, type RequestOptions } from 'node:https';
import { expect, it, vi } from 'vitest';
import { validatePostgresUrl } from '../src/security/postgres.ts';
import { pinnedHttpsTransport } from '../src/webhooks/service.ts';
import { syntheticDeliveryCredentials } from './fixtures.ts';

vi.mock('node:https', () => ({ request: vi.fn() }));

it('binds encrypted delivery credentials to their purpose and target', () => {
  const credentials = syntheticDeliveryCredentials();
  const anotherWorker = syntheticDeliveryCredentials();
  const value = 'synthetic-verification-message';
  const first = credentials.seal(value, 'test-context');
  expect(first).not.toContain(value);
  expect(first).not.toBe(credentials.seal(value, 'test-context'));
  expect(credentials.unseal(first, 'test-context')).toBe(value);
  expect(() => credentials.unseal(first, 'different-context')).toThrow();
  expect(() => anotherWorker.unseal(first, 'test-context')).toThrow();
});

it('requires hostname verification in every production PostgreSQL connection', () => {
  const database = 'postgresql://db.example.test/turnoflow';
  expect(validatePostgresUrl(database).hostname).toBe('db.example.test');
  expect(() => validatePostgresUrl(database, true)).toThrow();
  expect(() => validatePostgresUrl(`${database}?sslmode=require`, true)).toThrow();
  expect(() => validatePostgresUrl(`${database}?sslmode=verify-full&sslmode=disable`, true)).toThrow();
  expect(() => validatePostgresUrl(`${database}?sslmode=verify-full&ssl=false`, true)).toThrow();
  expect(validatePostgresUrl(`${database}?sslmode=verify-full`, true).searchParams.get('sslmode')).toBe('verify-full');
});

it('keeps the verified TLS hostname and uses the already approved dial address', async () => {
  const done = { statusCode: 202, destroy: vi.fn() } as unknown as IncomingMessage;
  const stub = Object.assign(new EventEmitter(), { end: vi.fn() }) as unknown as ClientRequest;
  vi.mocked(request).mockImplementation(((url: string, options: RequestOptions, onResponse: (r: IncomingMessage) => void) => {
    expect(new URL(url).hostname).toBe('hooks.example.test');
    expect(options.rejectUnauthorized).toBe(true);
    const pinned = vi.fn();
    options.lookup?.('hooks.example.test', { family: 4 }, pinned);
    expect(pinned).toHaveBeenCalledWith(null, '93.184.216.34', 4);
    onResponse(done);
    return stub;
  }) as typeof request);
  await expect(pinnedHttpsTransport({ url: 'https://hooks.example.test/events', address: '93.184.216.34', body: '{}', headers: {}, timeoutMs: 500 })).resolves.toEqual({ status: 202 });
  expect(request).toHaveBeenCalledTimes(1);
});
