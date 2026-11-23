import type { FastifyContextConfig, FastifyInstance, RouteShorthandOptions } from 'fastify';
import { z } from 'zod';

interface Contract {
  summary: string;
  public?: boolean;
  query?: z.ZodType;
  body?: z.ZodType;
  optionalBody?: boolean;
  response?: z.ZodType;
  status?: 200 | 201;
  idempotency?: boolean;
  attachment?: boolean;
  plainText?: boolean;
  signature?: boolean;
}

declare module 'fastify' {
  interface FastifyContextConfig { apiContract?: Contract }
}

/** Keeps documentation beside each route and uses the same Zod request schemas as the handler. */
export function documented<T extends RouteShorthandOptions>(options: T, summary: string, contract: Omit<Contract, 'summary'> = {}) {
  return { ...options, config: { ...options.config, apiContract: { summary, ...contract } } satisfies FastifyContextConfig };
}

function schema(shape: z.ZodType) {
  const { $schema: _dialect, ...input } = z.toJSONSchema(shape, { io: 'input', unrepresentable: 'any' });
  return input;
}

export function registerOpenApi(app: FastifyInstance, cookieName?: string) {
  const paths: Record<string, Record<string, unknown>> = {};
  const problem = { description: 'Error de la API', content: { 'application/problem+json': { schema: {
    type: 'object', required: ['title', 'status', 'detail'], properties: {
      title: { type: 'string' }, status: { type: 'integer' }, detail: { type: 'string' }, correlationId: { type: 'string' },
    },
  } } } };
  app.addHook('onRoute', (route) => {
    if (route.method === 'HEAD' || (!['/healthz', '/readyz'].includes(route.url) && !route.url.startsWith('/api/v1/'))) return;
    const c = route.config?.apiContract;
    if (!c) throw new Error(`Missing API contract for ${route.method} ${route.url}`);
    const parameters: Record<string, unknown>[] = [];
    const path = route.url.replace(/:([\w]+)/g, (_, name: string) => {
      parameters.push({ in: 'path', name, required: true, schema: { type: 'string', format: 'uuid' } });
      return `{${name}}`;
    });
    if (c.query) {
      const query = schema(c.query) as { properties?: Record<string, unknown>; required?: string[] };
      for (const [name, spec] of Object.entries(query.properties ?? {})) {
        parameters.push({ in: 'query', name, required: query.required?.includes(name) ?? false, schema: spec });
      }
    }
    if (cookieName && (route.method !== 'GET' || c.attachment) && path !== '/api/v1/webhooks/whatsapp') {
      parameters.push({ in: 'header', name: 'X-Turnoflow-Request', required: true, schema: { const: '1' } });
    }
    if (c.idempotency) parameters.push({ in: 'header', name: 'Idempotency-Key', required: true, schema: { type: 'string', minLength: 1 } });
    if (c.signature) parameters.push({ in: 'header', name: 'X-Hub-Signature-256', required: true, schema: { type: 'string', pattern: '^sha256=[0-9a-f]{64}$' } });
    const success = { description: c.attachment ? 'Descarga de exportación administrativa' : 'Operación exitosa',
      content: { [c.plainText ? 'text/plain' : 'application/json']: { schema: c.response ? schema(c.response) : { type: c.plainText ? 'string' : 'object' } } } };
    (paths[path] ??= {})[String(route.method).toLowerCase()] = {
      summary: c.summary,
      security: c.public ? [] : [{ staffSession: [] }],
      ...(parameters.length ? { parameters } : {}),
      ...(c.body ? { requestBody: { required: !c.optionalBody, content: { 'application/json': { schema: schema(c.body) } } } } : {}),
      responses: { [c.status ?? 200]: success, default: problem },
    };
  });
  app.get('/api/v1/openapi.json', documented({}, 'Consultar el contrato de la API', { public: true }), async () => ({
    openapi: '3.1.0', info: { title: 'TurnoFlow', version: '1.0.0' }, paths,
    components: { securitySchemes: { staffSession: cookieName
      ? { type: 'apiKey', in: 'cookie', name: cookieName }
      : { type: 'http', scheme: 'bearer', bearerFormat: 'Dev JWT' },
    } },
  }));
}
