import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { availabilityQuery, availabilityResponse, confirmBody, confirmResponse, holdBody, holdResponse } from '@turnoflow/contracts';
import { DomainError, isDomainError } from '@turnoflow/domain';
import { AdminService, ClinicFactsService, DirectoryService, GrowthService, IntegrationService, PortalService, PublicBookingService, IdentityService, InboxService, OperationsService, PrivacyService, SchedulingService, SupportService, TenantExportService, WHATSAPP_CONSENT_SOURCES, isUuid, schemaReady, type Ctx } from '@turnoflow/db';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import Fastify, { LogController, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { Pool } from 'pg';
import { z, ZodError } from 'zod';
import { registerWhatsAppWebhook, type WhatsAppConfig } from './whatsapp.ts';
import { can, verifySessionToken, type Permission, type Session } from './auth.ts';
import type { IdentityConfig } from './identity.ts';
import { documented, registerOpenApi } from './openapi.ts';
import { registerGrowthRoutes } from './growth.ts';
import { registerPortalRoutes } from './portal.ts';
import type { PortalCredentials, Seal } from '@turnoflow/db';

export interface AppOptions {
  pool: Pool;
  /** HMAC secret for interim session tokens (min 32 chars). */
  authSecret?: string;
  identity?: IdentityConfig;
  hardening?: boolean;
  /** Enables the signed WhatsApp webhook. Omit to keep the route off. */
  whatsapp?: WhatsAppConfig;
  /** Test hook for a fixed clock. */
  now?: () => Date;
  logger?: boolean;
  trustProxyHops?: 1;
  deliverySeal?: Seal;
  portalCredentials?: PortalCredentials;
  publicBookingRateKey?: Buffer;
}

declare module 'fastify' {
  interface FastifyRequest { session?: Session & { professionalId?: string | null }; correlationId: string }
}

const uuid = z.string().uuid();
const isoDate = z.string().datetime({ offset: true }).transform((s) => new Date(s));

const cancelBody = z.object({ reason: z.string().max(500).optional() }).strict().default({});
const idParams = z.object({ id: uuid });
const catalogQuery = z.object({ clinicId: uuid }).strict();
const agendaQuery = z.object({ clinicId: uuid, from: isoDate, to: isoDate, professionalId: uuid.optional() }).strict();
const modeEnum = z.enum(['BOT', 'HUMAN_PENDING', 'HUMAN_ACTIVE', 'CLOSED']);
const inboxQuery = z.object({ mode: modeEnum.optional(), before: isoDate.optional(), limit: z.coerce.number().int().min(1).max(100).optional() }).strict();
const messageBody = z.object({ body: z.string().min(1).max(4000) }).strict();
const patientSearch = z.object({ q: z.string().max(80) }).strict();
const patientBody = z.object({ fullName: z.string().min(2).max(120), phone: z.string().min(7).max(30) }).strict();
const clinicParams = z.object({ clinicId: uuid });
const shortName = z.string().trim().min(2).max(120);
const settingsBody = z.object({ name: shortName, timezone: z.string().trim().min(1).max(80),
  bookingMinNoticeMin: z.int().min(0).max(43_200), cancellationNoticeMin: z.int().min(0).max(43_200),
  holdTtlMin: z.int().min(1).max(120), slotStepMin: z.literal([5, 10, 15, 20, 30, 60]), maxBookingHorizonDays: z.int().min(1).max(365),
}).strict();
const professionalBody = z.object({ name: shortName, specialty: z.string().trim().max(120).nullable(),
  active: z.boolean(), serviceIds: z.array(uuid).max(100) }).strict();
const serviceBody = z.object({ name: shortName, active: z.boolean(), durationMin: z.int().min(1).max(1440), bufferMin: z.int().min(0).max(1440) }).strict();
const weeklyRules = z.array(z.object({ weekday: z.int().min(1).max(7), startMinute: z.int().min(0).max(1439), endMinute: z.int().min(1).max(1440) })
  .strict().refine((r) => r.startMinute < r.endMinute)).max(100);
const weeklyBody = z.object({ rules: weeklyRules }).strict();
const receptionBody = z.object({ hours: weeklyRules.nullable(), emergencyPhone: z.string().trim().min(3).max(30).nullable(),
  emergencyPhoneVerified: z.boolean() }).strict();
const localMinute = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
const exceptionBody = z.object({ professionalId: uuid.optional(), kind: z.enum(['HOLIDAY', 'ABSENCE', 'BLOCK']), startsLocal: localMinute, endsLocal: localMinute }).strict();
const createClinicBody = z.object({ name: shortName, timezone: z.string().trim().min(1).max(80) }).strict();
const addressBody = z.object({ address: z.string().trim().min(2).max(240).regex(/^[\p{L}\p{N} .º°,'’/-]+$/u)
  .refine((s) => !/www\.|https?:|\b\d{7,}\b/i.test(s)) }).strict();
const metricsQuery = z.object({ hours: z.coerce.number().int().min(1).max(168).default(24) }).strict();
const agentBody = z.object({ enabled: z.boolean() }).strict();
const attendanceBody = z.object({ status: z.enum(['IN_PROGRESS', 'COMPLETED', 'NO_SHOW']) }).strict();
const nameBody = z.object({ fullName: shortName }).strict();
const privacyBody = z.object({ patientId: uuid, type: z.enum(['ACCESS', 'RECTIFICATION', 'ERASURE', 'EXPORT']) }).strict();
const privacyExportBody = z.object({ identityVerified: z.literal(true) }).strict();
const privacyCompleteBody = z.object({ fulfilled: z.literal(true) }).strict();
const optOutBody = z.object({ optOut: z.boolean() }).strict();
const whatsappConsentBody = z.object({ source: z.enum(WHATSAPP_CONSENT_SOURCES), expresslyGranted: z.literal(true) }).strict();
const whatsappConsentResponse = z.object({ granted: z.boolean(), optOut: z.boolean(), recordedAt: z.iso.datetime().nullable(),
  source: z.enum([...WHATSAPP_CONSENT_SOURCES, 'STAFF_OPT_OUT']).nullable(), version: z.string().nullable() });
const budgetBody = z.object({ budgetUsdMicros: z.int().min(1).max(1_000_000_000_000).nullable() }).strict();
const okResponse = z.object({ ok: z.literal(true) });

const TYPE_BASE = 'https://turnoflow.dev/problems/';

function problem(reply: FastifyReply, req: FastifyRequest, status: number, code: string, detail: string, extra: object = {}) {
  return reply.status(status).header('content-type', 'application/problem+json').send({
    type: `${TYPE_BASE}${code.toLowerCase().replace(/_/g, '-')}`, title: code, status, detail,
    instance: req.url.split('?')[0], correlationId: req.correlationId, ...extra,
  });
}

export function buildApp(opts: AppOptions): FastifyInstance {
  if (!opts.identity && (!opts.authSecret || opts.authSecret.length < 32)) throw new Error('authSecret must be at least 32 characters');
  const app = Fastify({ logger: opts.logger ?? false, logController: new LogController({ disableRequestLogging: true }), bodyLimit: 16 * 1024,
    genReqId: () => randomUUID(), trustProxy: opts.trustProxyHops ? (_address, hop) => hop === 0 : false });
  const svc = new SchedulingService(opts.pool);
  const dir = new DirectoryService(opts.pool);
  const inbox = new InboxService(opts.pool);
  const identity = new IdentityService(opts.pool);
  const clinicAdmin = new AdminService(opts.pool);
  const operations = new OperationsService(opts.pool);
  const privacy = new PrivacyService(opts.pool);
  const tenantExport = new TenantExportService(opts.pool);
  const facts = new ClinicFactsService(opts.pool);
  const staffCookie = opts.identity?.secureCookies ? '__Host-turnoflow' : 'turnoflow-staff';
  const identityPath = '/api/v1/auth';
  registerOpenApi(app, opts.identity ? staffCookie : undefined);
  if (opts.identity) void app.register(cookie);
  if (opts.hardening || opts.identity) {
    void app.register(helmet, { strictTransportSecurity: opts.identity?.secureCookies ? undefined : false });
    void app.register(rateLimit, { max: 300, timeWindow: '1 minute' });
  }

  app.decorateRequest('correlationId', '');
  app.addHook('onRequest', async (req, reply) => {
    const supplied = req.headers['x-correlation-id'];
    req.correlationId = isUuid(supplied) ? supplied.toLowerCase() : randomUUID();
    reply.header('x-correlation-id', req.correlationId);
    if (req.url.startsWith('/api/')) reply.header('cache-control', 'no-store');
  });

  app.setErrorHandler((err, req, reply) => {
    if (isDomainError(err)) return problem(reply, req, err.status, err.code, err.message);
    if (err instanceof ZodError) {
      return problem(reply, req, 422, 'VALIDATION', 'Invalid request', {
        errors: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    const fe = err as { statusCode?: number; code?: string };
    if (fe.statusCode && fe.statusCode >= 400 && fe.statusCode < 500) {
      return problem(reply, req, fe.statusCode, fe.code ?? 'BAD_REQUEST', 'Bad request');
    }
    req.log.error({ errorType: (err as Error).name, correlationId: req.correlationId }, 'unhandled');
    return problem(reply, req, 500, 'INTERNAL', 'Unexpected error'); // never leak internals
  });
  app.setNotFoundHandler((req, reply) => problem(reply, req, 404, 'NOT_FOUND', 'Route not found'));

  const checkOrigin = (req: FastifyRequest) => {
    if (req.headers.origin !== opts.identity?.origin || req.headers['x-turnoflow-request'] !== '1') {
      throw new DomainError('FORBIDDEN', 'Solicitud de origen no permitido.');
    }
  };
  const resolveSession = async (req: FastifyRequest) => {
    if (opts.identity) {
      const token = req.cookies[staffCookie];
      if (!token || !/^[\w-]{43}$/.test(token)) return null;
      if (req.method !== 'GET' && req.method !== 'HEAD') checkOrigin(req);
      return await identity.resolve(token) ?? null;
    }
    const header = req.headers.authorization;
    const token = header?.startsWith('Bearer ') ? header.slice(7) : undefined;
    return token && opts.authSecret ? verifySessionToken(opts.authSecret, token) : null;
  };
  const guard = (permission?: Permission, allowSupport = false) => async (req: FastifyRequest, reply: FastifyReply) => {
    const session = await resolveSession(req);
    if (!session) return problem(reply, req, 401, 'UNAUTHENTICATED', 'Missing or invalid credentials');
    if (session.role === 'support_limited' && !allowSupport) return problem(reply, req, 403, 'FORBIDDEN', 'Not allowed');
    if (permission && !can(session.role, permission)) return problem(reply, req, 403, 'FORBIDDEN', 'Not allowed');
    req.session = session;
  };

  /** Tenant and actor come ONLY from the verified session (spec 12). */
  const ctxOf = (req: FastifyRequest): Ctx => ({
    tenantId: req.session!.tenantId,
    actor: { type: 'user', id: req.session!.userId },
    correlationId: req.correlationId,
    ...(opts.now ? { now: opts.now() } : {}),
  });

  const v1 = '/api/v1';
  const professionalScope = (req: FastifyRequest) => {
    if (!opts.identity || req.session!.role !== 'practitioner') return undefined;
    const id = req.session!.professionalId;
    if (!id) throw new DomainError('FORBIDDEN', 'Pedile a un administrador que vincule tu acceso con tu agenda.');
    return id;
  };
  app.get(`${identityPath}/config`, documented({}, 'Consultar la configuración de acceso', { public: true }), async () => ({ supabase: opts.identity?.publicConfig ?? null }));
  if (opts.identity) {
    const cfg = opts.identity;
    const support = new SupportService(opts.pool);
    const tokenSchema = z.string().min(1).max(8192);
    const invitationSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
    const accessBody = z.object({ accessToken: tokenSchema }).strict();
    const sessionBody = accessBody.extend({ tenantId: uuid });
    const inviteBody = z.object({ email: z.email().max(254), role: z.enum(['admin_clinic', 'receptionist', 'practitioner']) }).strict();
    const acceptBody = accessBody.extend({ invitation: invitationSchema });
    const linkBody = z.object({ userId: uuid.nullable() }).strict();
    const sensitive = { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };
    const verify = async (accessToken: string) => {
      const verified = await cfg.provider.verify(accessToken);
      if (!verified || verified.expiresAt.getTime() <= Date.now()) throw new DomainError('UNAUTHENTICATED', 'Volvé a iniciar sesión.');
      return verified;
    };
    const admin = (req: FastifyRequest) => {
      const role = req.session!.role;
      if (role !== 'owner' && role !== 'admin_clinic') throw new DomainError('FORBIDDEN', 'Tu rol no puede administrar accesos.');
      return role;
    };
    const options = { path: '/', httpOnly: true, sameSite: 'lax' as const, secure: cfg.secureCookies };
    app.post(`${identityPath}/memberships`, documented(sensitive, 'Listar clínicas para un token de identidad', { body: accessBody, public: true }), async (req) => {
      checkOrigin(req);
      const user = await verify(accessBody.parse(req.body).accessToken);
      return { memberships: await identity.memberships(user.subject, user.mfa) };
    });
    app.post(`${identityPath}/session`, documented(sensitive, 'Abrir sesión de TurnoFlow', { body: sessionBody, response: okResponse, public: true }), async (req, reply) => {
      checkOrigin(req);
      const { accessToken, tenantId } = sessionBody.parse(req.body);
      const result = await identity.openSession(await verify(accessToken), tenantId);
      const previous = req.cookies[staffCookie];
      if (previous) await identity.close(previous);
      return reply.setCookie(staffCookie, result.token, { ...options, expires: result.expiresAt }).send({ ok: true });
    });
    app.get(`${identityPath}/session`, documented({ preHandler: guard(undefined, true) }, 'Consultar sesión actual'), async (req) => ({ role: req.session!.role }));
    app.post(`${identityPath}/logout`, documented({}, 'Cerrar sesión', { response: okResponse, public: true }), async (req, reply) => {
      checkOrigin(req);
      const token = req.cookies[staffCookie];
      if (token) await identity.close(token);
      return reply.clearCookie(staffCookie, options).send({ ok: true });
    });
    app.post(`${identityPath}/invitations`, documented({ ...sensitive, preHandler: guard() }, 'Generar invitación de un uso', { body: inviteBody, status: 201 }), async (req, reply) => {
      const { email, role } = inviteBody.parse(req.body);
      return reply.status(201).send(await identity.invite(ctxOf(req), admin(req), email, role));
    });
    app.post(`${identityPath}/invitations/accept`, documented(sensitive, 'Aceptar invitación con identidad verificada', { body: acceptBody, response: okResponse, public: true }), async (req) => {
      checkOrigin(req);
      const { accessToken, invitation } = acceptBody.parse(req.body);
      await identity.accept(await verify(accessToken), invitation);
      return { ok: true };
    });
    app.get(`${identityPath}/staff`, documented({ preHandler: guard() }, 'Listar integrantes del equipo'), async (req) => {
      admin(req);
      return { staff: await identity.list(ctxOf(req)) };
    });
    app.delete(`${identityPath}/memberships/:id`, documented({ preHandler: guard() }, 'Revocar una membresía', { response: okResponse }), async (req) => {
      await identity.revoke(ctxOf(req), admin(req), idParams.parse(req.params).id);
      return { ok: true };
    });
    app.put(`${identityPath}/professionals/:id`, documented({ preHandler: guard() }, 'Vincular una cuenta con la agenda de un profesional', { body: linkBody, response: okResponse }), async (req) => {
      admin(req);
      const { userId } = linkBody.parse(req.body);
      await identity.linkProfessional(ctxOf(req), idParams.parse(req.params).id, userId);
      return { ok: true };
    });
    const grants = `${identityPath}/support-grants`;
    const grantBody = z.object({ minutes: z.int().min(5).max(60) }).strict();
    const owner = (req: FastifyRequest) => {
      if (req.session!.role !== 'owner') throw new DomainError('FORBIDDEN', 'Solo la persona titular puede administrar el acceso de soporte.');
      return ctxOf(req);
    };
    app.get(grants, documented({ preHandler: guard() }, 'Listar accesos temporales de soporte'), async (req) =>
      ({ operators: await support.list(owner(req)) }));
    app.put(`${grants}/:id`, documented({ ...sensitive, preHandler: guard() }, 'Conceder acceso temporal de soporte', { body: grantBody }), async (req) =>
      support.grant(owner(req), idParams.parse(req.params).id, grantBody.parse(req.body).minutes));
    app.delete(`${grants}/:id`, documented({ ...sensitive, preHandler: guard() }, 'Revocar acceso temporal de soporte', { response: okResponse }), async (req) => {
      await support.revoke(owner(req), idParams.parse(req.params).id);
      return { ok: true };
    });
    app.get(`${v1}/support/health`, documented({ ...sensitive, preHandler: guard(undefined, true) }, 'Consultar el estado de colas como soporte', {
      response: z.object({ inboxPending: z.int(), inboxDead: z.int(), outgoingPending: z.int() }),
    }), async (req) => {
      if (req.session!.role !== 'support_limited') throw new DomainError('FORBIDDEN', 'Esta vista corresponde a soporte.');
      return support.health(ctxOf(req));
    });
  }

  if (opts.whatsapp) {
    if (opts.whatsapp.appSecret.length < 16 || opts.whatsapp.verifyToken.length < 16) throw new Error('WhatsApp secrets must be at least 16 characters');
    registerWhatsAppWebhook(app, opts.pool, opts.whatsapp, opts.hardening ? (opts.now ?? (() => new Date())) : undefined);
  }

  app.get('/healthz', documented({}, 'Comprobar el estado de la API', { public: true }), async () => ({ status: 'ok' }));
  let checkingSchema: Promise<boolean> | undefined;
  app.get('/readyz', documented({}, 'Comprobar la conexión y las migraciones requeridas', {
    public: true, response: z.object({ status: z.literal('ready') }),
  }), async (req, reply) => {
    reply.header('cache-control', 'no-store');
    checkingSchema ??= schemaReady(opts.pool).catch(() => false).finally(() => { checkingSchema = undefined; });
    if (!await checkingSchema) return problem(reply, req, 503, 'NOT_READY', 'La API todavía no puede atender solicitudes.');
    return { status: 'ready' };
  });
  const manage = { preHandler: guard('clinic.manage') };
  const clinicPath = `${v1}/clinics/:clinicId`;
  const receptionPath = `${clinicPath}/reception`;
  app.get(receptionPath, documented(manage, 'Consultar el horario de recepción y el teléfono de guardia', { response: receptionBody }), async (req) =>
    clinicAdmin.reception(ctxOf(req), clinicParams.parse(req.params).clinicId));
  app.put(receptionPath, documented(manage, 'Guardar el horario de recepción y verificar el teléfono de guardia', {
    body: receptionBody, response: receptionBody,
  }), async (req) => clinicAdmin.saveReception(ctxOf(req), clinicParams.parse(req.params).clinicId, receptionBody.parse(req.body)));
  app.post(`${v1}/clinics`, documented(manage, 'Crear una sede', { body: createClinicBody, status: 201 }), async (req, reply) => {
    const { name, timezone } = createClinicBody.parse(req.body);
    return reply.status(201).send(await clinicAdmin.createClinic(ctxOf(req), name, timezone));
  });
  const addressPath = `${clinicPath}/agent-address`;
  app.get(addressPath, documented(manage, 'Consultar dirección pública y borrador'), async (req) => facts.address(ctxOf(req), clinicParams.parse(req.params).clinicId));
  app.put(addressPath, documented(manage, 'Guardar borrador de dirección', { body: addressBody }), async (req) => {
    const { address } = addressBody.parse(req.body);
    return facts.saveAddress(ctxOf(req), clinicParams.parse(req.params).clinicId, address);
  });
  app.post(`${addressPath}/:id/publish`, documented(manage, 'Publicar dirección', { response: okResponse }), async (req) => {
    await facts.publishAddress(ctxOf(req), clinicParams.parse(req.params).clinicId, idParams.parse(req.params).id);
    return { ok: true };
  });
  app.delete(`${addressPath}/:id`, documented(manage, 'Retirar dirección pública', { response: okResponse }), async (req) => {
    await facts.withdrawAddress(ctxOf(req), clinicParams.parse(req.params).clinicId, idParams.parse(req.params).id);
    return { ok: true };
  });
  app.get(`${v1}/metrics/operations`, documented(manage, 'Consultar métricas e incidentes', { query: metricsQuery }), async (req) => {
    const { hours } = metricsQuery.parse(req.query);
    const ctx = ctxOf(req);
    const [summary, clinics, incidents, alerts, budget] = await Promise.all([
      operations.summary(ctx, hours), operations.status(ctx), operations.incidents(ctx), operations.alerts(ctx), operations.budget(ctx),
    ]);
    return { summary, clinics, incidents, alerts, budget: budget ?? null };
  });
  app.put(`${v1}/operations/budget`, documented({ preHandler: guard() }, 'Configurar presupuesto mensual como titular', {
    body: budgetBody, response: okResponse,
  }), async (req) => {
    if (req.session!.role !== 'owner') throw new DomainError('FORBIDDEN', 'Solo la persona titular puede actualizar el presupuesto.');
    await operations.setBudget(ctxOf(req), budgetBody.parse(req.body).budgetUsdMicros);
    return { ok: true };
  });
  app.put(`${clinicPath}/agent`, documented(manage, 'Activar o pausar el asistente', { body: agentBody, response: okResponse }), async (req) => {
    const { enabled } = agentBody.parse(req.body);
    await operations.setAgent(ctxOf(req), clinicParams.parse(req.params).clinicId, enabled);
    return { ok: true };
  });
  app.post(`${v1}/incidents/inbox/:id/retry`, documented(manage, 'Reintentar un evento entrante', { response: okResponse }), async (req) => {
    await operations.retryInbox(ctxOf(req), idParams.parse(req.params).id);
    return { ok: true };
  });
  app.get(`${clinicPath}/settings`, documented(manage, 'Consultar configuración de sede'), async (req) => clinicAdmin.settings(ctxOf(req), clinicParams.parse(req.params).clinicId));
  app.put(`${clinicPath}/settings`, documented(manage, 'Actualizar configuración de sede', { body: settingsBody, response: okResponse }), async (req) => {
    await clinicAdmin.updateClinic(ctxOf(req), clinicParams.parse(req.params).clinicId, settingsBody.parse(req.body));
    return { ok: true };
  });
  app.post(`${clinicPath}/professionals`, documented(manage, 'Crear profesional', { body: professionalBody, status: 201 }), async (req, reply) => reply.status(201).send(
    await clinicAdmin.saveProfessional(ctxOf(req), clinicParams.parse(req.params).clinicId, null, professionalBody.parse(req.body))));
  app.put(`${clinicPath}/professionals/:id`, documented(manage, 'Actualizar profesional', { body: professionalBody }), async (req) => clinicAdmin.saveProfessional(ctxOf(req), clinicParams.parse(req.params).clinicId,
    idParams.parse(req.params).id, professionalBody.parse(req.body)));
  app.post(`${v1}/services`, documented(manage, 'Crear prestación', { body: serviceBody, status: 201 }), async (req, reply) => reply.status(201).send(await clinicAdmin.saveService(ctxOf(req), null, serviceBody.parse(req.body))));
  app.put(`${v1}/services/:id`, documented(manage, 'Actualizar prestación', { body: serviceBody }), async (req) => clinicAdmin.saveService(ctxOf(req), idParams.parse(req.params).id, serviceBody.parse(req.body)));
  const overrideBody = z.object({ durationMin: z.int().min(1).max(1440).nullable(), bufferMin: z.int().min(0).max(1440).nullable() }).strict();
  app.put(`${v1}/professionals/:id/services/:serviceId`, documented(manage, 'Ajustar duración y pausa de una práctica para un profesional', { body: overrideBody, response: okResponse }), async (req) => {
    const p = z.object({ id: uuid, serviceId: uuid }).parse(req.params);
    const b = overrideBody.parse(req.body);
    await clinicAdmin.setServiceOverride(ctxOf(req), p.id, p.serviceId, b.durationMin, b.bufferMin);
    return { ok: true };
  });
  app.get(`${v1}/professionals/:id/schedule`, documented(manage, 'Consultar horario semanal'), async (req) => ({ rules: await clinicAdmin.weekly(ctxOf(req), idParams.parse(req.params).id) }));
  app.put(`${v1}/professionals/:id/schedule`, documented(manage, 'Reemplazar horario semanal', { body: weeklyBody }), async (req) => clinicAdmin.replaceWeekly(ctxOf(req), idParams.parse(req.params).id, weeklyBody.parse(req.body).rules));
  app.post(`${clinicPath}/schedule-exceptions`, documented(manage, 'Crear bloqueo o feriado', { body: exceptionBody, status: 201 }), async (req, reply) => {
    const ctx = ctxOf(req);
    const { clinicId } = clinicParams.parse(req.params);
    const { startsLocal, endsLocal, ...body } = exceptionBody.parse(req.body);
    const times = await clinicAdmin.exceptionTimes(ctx, clinicId, startsLocal, endsLocal);
    return reply.status(201).send(await svc.createScheduleException(ctx, { clinicId, ...body, ...times }));
  });
  app.delete(`${clinicPath}/schedule-exceptions/:id`, documented(manage, 'Retirar bloqueo o feriado', { response: okResponse }), async (req) => {
    await clinicAdmin.removeException(ctxOf(req), clinicParams.parse(req.params).clinicId, idParams.parse(req.params).id);
    return { ok: true };
  });

  app.get(`${v1}/availability`, documented({ preHandler: guard('schedule.read') }, 'Consultar horarios disponibles', {
    query: availabilityQuery, response: availabilityResponse,
  }), async (req) => {
    const q = availabilityQuery.parse(req.query);
    const owned = professionalScope(req);
    if (owned && q.professionalId && q.professionalId !== owned) throw new DomainError('NOT_FOUND', 'No se encontró el profesional.');
    q.professionalId = owned ?? q.professionalId;
    const r = await svc.searchAvailability(ctxOf(req), q);
    return {
      timezone: r.timezone,
      slots: r.slots.map((s) => ({ professionalId: s.professionalId, startsAt: s.startsAt.toISOString(), endsAt: s.endsAt.toISOString() })),
    };
  });

  app.post(`${v1}/booking-holds`, documented({ preHandler: guard('appointment.create') }, 'Reservar provisoriamente un horario', {
    body: holdBody, status: 201, response: holdResponse,
  }), async (req, reply) => {
    const b = holdBody.parse(req.body);
    const h = await svc.createHold(ctxOf(req), b);
    return reply.status(201).send({
      holdId: h.holdId, confirmationToken: h.token, expiresAt: h.expiresAt.toISOString(),
      startsAt: h.startsAt.toISOString(), endsAt: h.endsAt.toISOString(), timezone: h.timezone,
    });
  });

  app.post(`${v1}/appointments/confirm`, documented({ preHandler: guard('appointment.create') }, 'Confirmar una cita', {
    body: confirmBody, status: 201, idempotency: true, response: confirmResponse,
  }), async (req, reply) => {
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string') throw new DomainError('VALIDATION', 'Idempotency-Key header is required');
    const b = confirmBody.parse(req.body);
    const r = await svc.confirmAppointment(ctxOf(req), { holdId: b.holdId, patientId: b.patientId, token: b.confirmationToken, idempotencyKey: key });
    const { replayed, ...body } = r;
    if (replayed) reply.header('idempotent-replayed', 'true');
    return reply.status(201).send(body);
  });

  app.post(`${v1}/appointments/:id/cancel`, documented({ preHandler: guard('appointment.cancel') }, 'Cancelar cita', { body: cancelBody, optionalBody: true }), async (req) => {
    const { id } = idParams.parse(req.params);
    const b = cancelBody.parse(req.body ?? {});
    return svc.cancelAppointment(ctxOf(req), { appointmentId: id, reason: b.reason });
  });
  app.post(`${v1}/appointments/:id/attendance`, documented({ preHandler: guard('appointment.cancel') }, 'Registrar asistencia', { body: attendanceBody }), async (req) => {
    const { status } = attendanceBody.parse(req.body);
    return svc.recordAttendance(ctxOf(req), idParams.parse(req.params).id, status);
  });

  // ---- read models for the reception panel
  app.get(`${v1}/clinics`, documented({ preHandler: guard('schedule.read') }, 'Listar sedes'), async (req) => ({ clinics: await dir.listClinics(ctxOf(req), professionalScope(req)) }));

  app.get(`${v1}/catalog`, documented({ preHandler: guard('schedule.read') }, 'Consultar catálogo de una sede', { query: catalogQuery }), async (req) => dir.getCatalog(ctxOf(req), catalogQuery.parse(req.query).clinicId, professionalScope(req)));

  app.get(`${v1}/agenda`, documented({ preHandler: guard('schedule.read') }, 'Consultar la agenda', { query: agendaQuery }), async (req) => {
    const q = agendaQuery.parse(req.query);
    const owned = professionalScope(req);
    if (!owned && !can(req.session!.role, 'appointment.read')) throw new DomainError('FORBIDDEN', 'Tu rol no puede ver la agenda.');
    if (owned && q.professionalId && q.professionalId !== owned) throw new DomainError('NOT_FOUND', 'No se encontró el profesional.');
    q.professionalId = owned ?? q.professionalId;
    const items = await dir.listAgenda(ctxOf(req), q);
    return { items: items.map((i) => ({ ...i, startsAt: i.startsAt.toISOString(), endsAt: i.endsAt.toISOString() })) };
  });

  app.get(`${v1}/patients`, documented({ preHandler: guard('patient.read') }, 'Buscar pacientes', { query: patientSearch }), async (req) => ({
    patients: await dir.searchPatients(ctxOf(req), patientSearch.parse(req.query).q),
  }));

  app.post(`${v1}/patients`, documented({ preHandler: guard('patient.write') }, 'Dar de alta un paciente', { body: patientBody, status: 201 }), async (req, reply) =>
    reply.status(201).send(await dir.createPatient(ctxOf(req), patientBody.parse(req.body))));
  app.patch(`${v1}/patients/:id`, documented({ preHandler: guard('patient.write') }, 'Rectificar el nombre de un paciente', { body: nameBody }), async (req) => {
    const { fullName } = nameBody.parse(req.body);
    return dir.updatePatientName(ctxOf(req), idParams.parse(req.params).id, fullName);
  });
  app.post(`${v1}/privacy/requests`, documented({ preHandler: guard('patient.write') }, 'Registrar una solicitud de privacidad', { body: privacyBody, status: 201 }), async (req, reply) => {
    const { patientId, type } = privacyBody.parse(req.body);
    return reply.status(201).send(await privacy.request(ctxOf(req), patientId, type));
  });
  app.get(`${v1}/patients/:id/opt-out`, documented(manage, 'Consultar preferencia de envíos automáticos', { response: optOutBody }), async (req) =>
    privacy.optOut(ctxOf(req), idParams.parse(req.params).id));
  app.put(`${v1}/patients/:id/opt-out`, documented(manage, 'Registrar preferencia de envíos automáticos', { body: optOutBody, response: okResponse }), async (req) => {
    await privacy.setOptOut(ctxOf(req), idParams.parse(req.params).id, optOutBody.parse(req.body).optOut);
    return { ok: true };
  });
  app.get(`${v1}/patients/:id/whatsapp-consent`, documented(manage, 'Consultar autorización de contacto por WhatsApp', { response: whatsappConsentResponse }), async (req) =>
    privacy.whatsappConsent(ctxOf(req), idParams.parse(req.params).id));
  app.put(`${v1}/patients/:id/whatsapp-consent`, documented(manage, 'Registrar autorización expresa de contacto por WhatsApp', { body: whatsappConsentBody, response: okResponse }), async (req) => {
    await privacy.setWhatsAppConsent(ctxOf(req), idParams.parse(req.params).id, whatsappConsentBody.parse(req.body).source);
    return { ok: true };
  });
  app.get(`${v1}/privacy/requests`, documented(manage, 'Listar solicitudes de privacidad'), async (req) => ({ requests: await privacy.list(ctxOf(req)) }));
  app.post(`${v1}/privacy/requests/:id/review`, documented(manage, 'Iniciar revisión de una solicitud', { response: okResponse }), async (req) => {
    await privacy.startReview(ctxOf(req), idParams.parse(req.params).id);
    return { ok: true };
  });
  app.post(`${v1}/privacy/requests/:id/export`, documented({ ...manage, config: { rateLimit: { max: 6, timeWindow: '1 minute' } } },
    'Descargar datos administrativos del paciente tras verificar su identidad', { attachment: true, body: privacyExportBody }), async (req, reply) => {
    privacyExportBody.parse(req.body);
    const data = await privacy.prepareSubjectExport(ctxOf(req), idParams.parse(req.params).id);
    return reply.header('content-disposition', 'attachment; filename="turnoflow-paciente.json"').send(data);
  });
  app.post(`${v1}/privacy/requests/:id/complete`, documented(manage, 'Cerrar una solicitud de privacidad atendida', { response: okResponse,
    body: privacyCompleteBody }), async (req) => {
    privacyCompleteBody.parse(req.body);
    await privacy.completeReview(ctxOf(req), idParams.parse(req.params).id);
    return { ok: true };
  });
  app.get(`${v1}/exports/tenant`, documented({ preHandler: guard() }, 'Descargar exportación administrativa como titular', { attachment: true }), async (req, reply) => {
    z.object({}).strict().parse(req.query);
    const ctx = ctxOf(req);
    const deliberate = !opts.identity || req.headers['x-turnoflow-request'] === '1';
    await tenantExport.authorize(ctx, req.session!.role === 'owner' && deliberate);
    return reply.type('application/json; charset=utf-8')
      .header('content-disposition', 'attachment; filename="turnoflow-export.json"')
      .send(Readable.from(tenantExport.stream(ctx), { objectMode: false }));
  });

  // ---- inbox and human handoff (RF-020..022)
  /** Administrators may free a conversation held by someone else. */
  const isAdmin = (req: FastifyRequest) => req.session!.role === 'owner' || req.session!.role === 'admin_clinic';
  const wire = (c: Awaited<ReturnType<InboxService['get']>>) => ({ ...c, lastActivityAt: c.lastActivityAt.toISOString() });

  app.get(`${v1}/inbox/conversations`, documented({ preHandler: guard('inbox.read') }, 'Listar conversaciones de la bandeja', { query: inboxQuery }), async (req) => {
    const q = inboxQuery.parse(req.query);
    const items = await inbox.list(ctxOf(req), q);
    return { me: `user:${req.session!.userId}`, items: items.map(wire) };
  });

  app.get(`${v1}/inbox/conversations/:id/messages`, documented({ preHandler: guard('inbox.read') }, 'Leer mensajes de una conversación'), async (req) => {
    const { id } = idParams.parse(req.params);
    const ctx = ctxOf(req);
    const [conversation, messages] = [await inbox.get(ctx, id), await inbox.messages(ctx, id)];
    return {
      me: `user:${req.session!.userId}`, conversation: wire(conversation),
      messages: messages.map((m) => ({ ...m, createdAt: m.createdAt.toISOString() })),
    };
  });

  app.post(`${v1}/inbox/conversations/:id/takeover`, documented({ preHandler: guard('inbox.takeover') }, 'Tomar conversación'), async (req) =>
    inbox.takeover(ctxOf(req), { conversationId: idParams.parse(req.params).id }));

  app.post(`${v1}/inbox/conversations/:id/release`, documented({ preHandler: guard('inbox.takeover') }, 'Soltar conversación'), async (req) =>
    inbox.release(ctxOf(req), { conversationId: idParams.parse(req.params).id, override: isAdmin(req) }));

  app.post(`${v1}/inbox/conversations/:id/close`, documented({ preHandler: guard('inbox.takeover') }, 'Cerrar conversación'), async (req) =>
    inbox.close(ctxOf(req), { conversationId: idParams.parse(req.params).id, override: isAdmin(req) }));

  app.post(`${v1}/inbox/conversations/:id/messages`, documented({ preHandler: guard('inbox.takeover') }, 'Enviar una respuesta humana', { body: messageBody, status: 201 }), async (req, reply) =>
    reply.status(201).send(await inbox.sendHumanMessage(ctxOf(req), { conversationId: idParams.parse(req.params).id, body: messageBody.parse(req.body).body })));

  const originKey = opts.publicBookingRateKey ?? randomBytes(32);
  const fingerprintOrigin = (ip: string) => createHmac('sha256', originKey).update(`public-booking:${ip}`).digest('hex');
  registerGrowthRoutes(app, new GrowthService(opts.pool), new PublicBookingService(opts.pool), new IntegrationService(opts.pool, { seal: opts.deliverySeal }), svc, guard, ctxOf, fingerprintOrigin, opts.now);

  registerPortalRoutes(app, new PortalService(opts.pool, opts.portalCredentials), guard, ctxOf, opts.now);

  return app;
}
