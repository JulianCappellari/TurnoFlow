import { DomainError } from '@turnoflow/domain';
import type { Ctx, PortalService, PortalSession } from '@turnoflow/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Permission } from './auth.ts';
import { documented } from './openapi.ts';

const uuid = z.string().uuid();
const isoDate = z.string().datetime({ offset: true }).transform((s) => new Date(s));
const okResponse = z.object({ ok: z.literal(true) });
type Guard = (permission?: Permission) => (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

/** Patient portal. Public routes derive the tenant from the clinic; authenticated ones from the portal session only. */
export function registerPortalRoutes(app: FastifyInstance, portal: PortalService, guard: Guard, ctxOf: (req: FastifyRequest) => Ctx, now?: () => Date) {
  const v1 = '/api/v1';
  const clinicParams = z.object({ clinicId: uuid });
  const manage = { preHandler: guard('clinic.manage') };
  const codeLimit = { config: { rateLimit: { max: 5, timeWindow: '10 minutes' } } };
  const verifyLimit = { config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } };

  const switchBody = z.object({ enabled: z.boolean() }).strict();
  app.get(`${v1}/clinics/:clinicId/portal`, documented(manage, 'Consultar el portal del paciente'), async (req) =>
    ({ enabled: await portal.enabled(ctxOf(req), clinicParams.parse(req.params).clinicId) }));
  app.put(`${v1}/clinics/:clinicId/portal`, documented(manage, 'Activar o pausar el portal del paciente', { body: switchBody, response: okResponse }), async (req) => {
    await portal.configure(ctxOf(req), clinicParams.parse(req.params).clinicId, switchBody.parse(req.body).enabled);
    return { ok: true };
  });

  const phoneBody = z.object({ phone: z.string().min(7).max(30) }).strict();
  const verifyBody = phoneBody.extend({ code: z.string().regex(/^\d{6}$/) }).strict();
  const base = `${v1}/portal/:clinicId`;
  app.post(`${base}/code`, documented(codeLimit, 'Pedir un código de acceso por WhatsApp (público)', { public: true, body: phoneBody }), async (req, reply) => {
    await portal.requestCode(clinicParams.parse(req.params).clinicId, phoneBody.parse(req.body).phone, now?.());
    return reply.status(202).send({ ok: true }); // identical whether or not the number belongs to a patient
  });
  app.post(`${base}/session`, documented(verifyLimit, 'Ingresar al portal con el código (público)', { public: true, body: verifyBody }), async (req) => {
    const b = verifyBody.parse(req.body);
    const r = await portal.verifyCode(clinicParams.parse(req.params).clinicId, b.phone, b.code, now?.());
    return { token: r.token, expiresAt: r.expiresAt.toISOString() };
  });

  type Authed = FastifyRequest & { portalSession?: PortalSession };
  const portalGuard = async (req: FastifyRequest, reply: FastifyReply) => {
    const header = req.headers.authorization;
    const session = header?.startsWith('Bearer ') ? await portal.resolve(header.slice(7), now?.()) : null;
    if (!session) return reply.status(401).header('content-type', 'application/problem+json').send({ title: 'UNAUTHENTICATED', status: 401, detail: 'Ingresá de nuevo.' });
    (req as Authed).portalSession = session;
  };
  const authed = { preHandler: portalGuard, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };
  const sessionOf = (req: FastifyRequest): PortalSession => {
    const s = (req as Authed).portalSession;
    if (!s) throw new DomainError('UNAUTHENTICATED', 'Ingresá de nuevo.');
    return s;
  };
  const me = `${v1}/portal/me`;
  app.get(me, documented(authed, 'Datos básicos del paciente en el portal', { public: true }), async (req) => portal.me(sessionOf(req)));
  app.post(`${me}/logout`, documented(authed, 'Salir del portal', { public: true, response: okResponse }), async (req) => {
    await portal.logout(req.headers.authorization!.slice(7));
    return { ok: true };
  });
  app.get(`${me}/appointments`, documented(authed, 'Mis turnos próximos', { public: true }), async (req) =>
    ({ appointments: (await portal.appointments(sessionOf(req), now?.())).map((a) => ({ ...a, startsAt: a.startsAt.toISOString() })) }));
  app.post(`${me}/appointments/:id/cancel`, documented(authed, 'Cancelar mi turno', { public: true }), async (req) =>
    portal.cancel(sessionOf(req), z.object({ id: uuid }).parse(req.params).id, now?.()));
  app.post(`${me}/attendance`, documented(authed, 'Confirmar mi asistencia', { public: true }), async (req) =>
    ({ confirmed: await portal.confirmAttendance(sessionOf(req), now?.()) }));
  app.get(`${me}/services`, documented(authed, 'Prácticas disponibles', { public: true }), async (req) => ({ services: await portal.services(sessionOf(req)) }));
  const availability = z.object({ serviceId: uuid, from: isoDate, to: isoDate }).strict();
  app.get(`${me}/availability`, documented(authed, 'Horarios libres', { public: true, query: availability }), async (req) => {
    const q = availability.parse(req.query);
    return portal.availability(sessionOf(req), q.serviceId, q.from, q.to, now?.());
  });
  const bookBody = z.object({ professionalId: uuid, serviceId: uuid, startsAt: isoDate }).strict();
  app.post(`${me}/appointments`, documented(authed, 'Reservar un turno propio', { public: true, body: bookBody, status: 201, idempotency: true }), async (req, reply) => {
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string') throw new DomainError('VALIDATION', 'Idempotency-Key header is required');
    return reply.status(201).send(await portal.book(sessionOf(req), bookBody.parse(req.body), key, now?.()));
  });
}
