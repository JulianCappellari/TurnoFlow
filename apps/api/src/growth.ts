import { GrowthService, IntegrationService, PublicBookingService, SchedulingService, type Ctx } from '@turnoflow/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Permission } from './auth.ts';
import { documented } from './openapi.ts';

const uuid = z.string().uuid();
const idParams = z.object({ id: uuid });
const clinicParams = z.object({ clinicId: uuid });
const isoDate = z.string().datetime({ offset: true }).transform((s) => new Date(s));
const okResponse = z.object({ ok: z.literal(true) });

type Guard = (permission?: Permission) => (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

/** P1/P2 routes: reminders, waitlist, patient profile, reply templates, CSV import, metrics and rescheduling. */
export function registerGrowthRoutes(app: FastifyInstance, svc: GrowthService, publicBooking: PublicBookingService, integrations: IntegrationService, scheduling: SchedulingService, guard: Guard, ctxOf: (req: FastifyRequest) => Ctx, fingerprintOrigin: (ip: string) => string, now?: () => Date) {
  const v1 = '/api/v1';
  const manage = { preHandler: guard('clinic.manage') };
  const write = { preHandler: guard('patient.write') };
  const read = { preHandler: guard('patient.read') };
  const clinic = `${v1}/clinics/:clinicId`;

  const remindersBody = z.object({ enabled: z.boolean(), leadMin: z.int().min(60).max(10080) }).strict();
  app.get(`${clinic}/reminders`, documented(manage, 'Consultar los recordatorios de turnos'), async (req) =>
    svc.reminderSettings(ctxOf(req), clinicParams.parse(req.params).clinicId));
  app.put(`${clinic}/reminders`, documented(manage, 'Configurar los recordatorios de turnos', { body: remindersBody, response: okResponse }), async (req) => {
    const b = remindersBody.parse(req.body);
    await svc.configureReminders(ctxOf(req), clinicParams.parse(req.params).clinicId, b.enabled, b.leadMin);
    return { ok: true };
  });

  // ---- public "Pedí tu turno": unauthenticated, tenant derived from the clinic, requests only (reception approves)
  const publicLimit = { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };
  const submitLimit = { config: { rateLimit: { max: 5, timeWindow: '10 minutes' } } };
  const publicQuery = z.object({ serviceId: uuid, from: isoDate, to: isoDate }).strict();
  const publicBody = z.object({ serviceId: uuid, professionalId: uuid, startsAt: isoDate, fullName: z.string().min(2).max(120), phone: z.string().min(7).max(30) }).strict();
  const publicBase = `${v1}/public/clinics/:clinicId`;
  app.get(`${publicBase}/catalog`, documented(publicLimit, 'Consultar prácticas de la sede (público)', { public: true }), async (req) =>
    publicBooking.catalog(clinicParams.parse(req.params).clinicId));
  app.get(`${publicBase}/availability`, documented(publicLimit, 'Consultar horarios libres (público)', { public: true, query: publicQuery }), async (req) => {
    const q = publicQuery.parse(req.query);
    return publicBooking.availability(clinicParams.parse(req.params).clinicId, q.serviceId, q.from, q.to, now?.());
  });
  app.post(`${publicBase}/requests`, documented(submitLimit, 'Pedir un turno desde el sitio (público)', { public: true, body: publicBody, status: 201 }), async (req, reply) =>
    reply.status(201).send(await publicBooking.submit(clinicParams.parse(req.params).clinicId, publicBody.parse(req.body), now?.(), fingerprintOrigin(req.ip))));
  const publicSwitch = z.object({ enabled: z.boolean() }).strict();
  app.get(`${clinic}/public-booking`, documented(manage, 'Consultar el formulario público'), async (req) =>
    ({ enabled: await publicBooking.enabled(ctxOf(req), clinicParams.parse(req.params).clinicId) }));
  app.put(`${clinic}/public-booking`, documented(manage, 'Activar o pausar el formulario público', { body: publicSwitch, response: okResponse }), async (req) => {
    await publicBooking.configure(ctxOf(req), clinicParams.parse(req.params).clinicId, publicSwitch.parse(req.body).enabled);
    return { ok: true };
  });
  app.get(`${clinic}/booking-requests`, documented({ preHandler: guard('appointment.create') }, 'Listar solicitudes del formulario público'), async (req) =>
    ({ requests: (await publicBooking.list(ctxOf(req), clinicParams.parse(req.params).clinicId)).map((r) => ({ ...r, startsAt: r.startsAt.toISOString(), createdAt: r.createdAt.toISOString() })) }));
  const approveBody = z.object({ contactVerified: z.literal(true) }).strict();
  app.post(`${v1}/booking-requests/:id/approve`, documented({ preHandler: guard('appointment.create') }, 'Aprobar una solicitud y reservar el turno', { body: approveBody }), async (req) =>
    publicBooking.approve(ctxOf(req), idParams.parse(req.params).id, approveBody.parse(req.body).contactVerified));
  app.post(`${v1}/booking-requests/:id/reject`, documented({ preHandler: guard('appointment.create') }, 'Rechazar una solicitud', { response: okResponse }), async (req) => {
    await publicBooking.reject(ctxOf(req), idParams.parse(req.params).id);
    return { ok: true };
  });

  // ---- integrations: read-only API keys (shown once) and signed webhooks
  const owner = { preHandler: guard('clinic.manage'), config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };
  const keyBody = z.object({ name: z.string().min(1).max(80) }).strict();
  app.get(`${v1}/integrations/keys`, documented(manage, 'Listar claves de API'), async (req) =>
    ({ keys: (await integrations.listKeys(ctxOf(req))).map((k) => ({ ...k, createdAt: k.createdAt.toISOString(), lastUsedAt: k.lastUsedAt?.toISOString() ?? null })) }));
  app.post(`${v1}/integrations/keys`, documented(owner, 'Crear una clave de API de solo lectura', { body: keyBody, status: 201 }), async (req, reply) =>
    reply.status(201).send(await integrations.createKey(ctxOf(req), keyBody.parse(req.body).name)));
  app.delete(`${v1}/integrations/keys/:id`, documented(owner, 'Revocar una clave de API', { response: okResponse }), async (req) => {
    await integrations.revokeKey(ctxOf(req), idParams.parse(req.params).id);
    return { ok: true };
  });
  const hookBody = z.object({ url: z.string().url().max(500) }).strict();
  app.get(`${v1}/integrations/webhooks`, documented(manage, 'Listar destinos de webhooks'), async (req) =>
    ({ endpoints: (await integrations.listEndpoints(ctxOf(req))).map((e) => ({ ...e, createdAt: e.createdAt.toISOString() })) }));
  app.post(`${v1}/integrations/webhooks`, documented(owner, 'Registrar un destino de webhooks', { body: hookBody, status: 201 }), async (req, reply) =>
    reply.status(201).send(await integrations.createEndpoint(ctxOf(req), hookBody.parse(req.body).url)));
  app.post(`${v1}/integrations/webhooks/:id/rotate`, documented(owner, 'Rotar la clave de firma de un webhook'), async (req) =>
    integrations.rotateEndpointSecret(ctxOf(req), idParams.parse(req.params).id));
  app.delete(`${v1}/integrations/webhooks/:id`, documented(owner, 'Quitar un destino de webhooks', { response: okResponse }), async (req) => {
    await integrations.deleteEndpoint(ctxOf(req), idParams.parse(req.params).id);
    return { ok: true };
  });

  // External read-only API, authenticated with an API key (never a staff session). Tenant comes from the key.
  const extGuard = async (req: FastifyRequest, reply: FastifyReply) => {
    const header = req.headers.authorization;
    const found = header?.startsWith('Bearer ') ? await integrations.authenticate(header.slice(7)) : null;
    if (!found) return reply.status(401).header('content-type', 'application/problem+json').send({ title: 'UNAUTHENTICATED', status: 401, detail: 'Missing or invalid API key' });
    (req as FastifyRequest & { extTenant?: string }).extTenant = found.tenantId;
  };
  const ext = { preHandler: extGuard, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };
  const extCtx = (req: FastifyRequest): Ctx => ({ tenantId: (req as FastifyRequest & { extTenant: string }).extTenant, actor: { type: 'system', id: 'api-key' }, correlationId: req.correlationId });
  const extAppointments = z.object({ clinicId: uuid, from: isoDate, to: isoDate }).strict();
  app.get(`${v1}/ext/appointments`, documented(ext, 'API externa: turnos (solo identificadores)', { public: true, query: extAppointments }), async (req) => {
    const q = extAppointments.parse(req.query);
    return { appointments: await integrations.listAppointments(extCtx(req).tenantId, q.clinicId, q.from, q.to) };
  });
  const extAvailability = z.object({ clinicId: uuid, serviceId: uuid, from: isoDate, to: isoDate }).strict();
  app.get(`${v1}/ext/availability`, documented(ext, 'API externa: horarios libres', { public: true, query: extAvailability }), async (req) => {
    const q = extAvailability.parse(req.query);
    const r = await scheduling.searchAvailability(extCtx(req), q);
    return { timezone: r.timezone, slots: r.slots.map((s) => ({ professionalId: s.professionalId, startsAt: s.startsAt.toISOString(), endsAt: s.endsAt.toISOString() })) };
  });

  const surveysBody = z.object({ enabled: z.boolean() }).strict();
  app.get(`${clinic}/surveys`, documented(manage, 'Consultar las encuestas de satisfacción'), async (req) =>
    ({ enabled: await svc.surveysEnabled(ctxOf(req), clinicParams.parse(req.params).clinicId) }));
  app.put(`${clinic}/surveys`, documented(manage, 'Activar o pausar las encuestas de satisfacción', { body: surveysBody, response: okResponse }), async (req) => {
    await svc.configureSurveys(ctxOf(req), clinicParams.parse(req.params).clinicId, surveysBody.parse(req.body).enabled);
    return { ok: true };
  });
  app.get(`${v1}/audit/integrity`, documented(manage, 'Verificar la cadena de integridad de la auditoría'), async (req) => svc.verifyAuditChain(ctxOf(req)));

  const waitBody = z.object({ patientId: uuid, serviceId: uuid, professionalId: uuid.optional(), priority: z.int().min(0).max(100).optional() }).strict();
  app.get(`${clinic}/waitlist`, documented(read, 'Listar la lista de espera'), async (req) => ({ entries: (await svc.listWaitlist(ctxOf(req), clinicParams.parse(req.params).clinicId))
    .map((e) => ({ ...e, createdAt: e.createdAt.toISOString() })) }));
  app.post(`${clinic}/waitlist`, documented(write, 'Anotar a un paciente en la lista de espera', { body: waitBody, status: 201 }), async (req, reply) =>
    reply.status(201).send(await svc.addToWaitlist(ctxOf(req), { clinicId: clinicParams.parse(req.params).clinicId, ...waitBody.parse(req.body) })));
  app.delete(`${v1}/waitlist/:id`, documented(write, 'Quitar a un paciente de la lista de espera', { response: okResponse }), async (req) => {
    await svc.removeFromWaitlist(ctxOf(req), idParams.parse(req.params).id);
    return { ok: true };
  });

  const noteBody = z.object({ body: z.string().min(1).max(500) }).strict();
  const tagsBody = z.object({ tags: z.array(z.string().min(1).max(24)).max(10) }).strict();
  app.get(`${v1}/patients/:id/profile`, documented(read, 'Consultar la ficha administrativa del paciente'), async (req) => {
    const p = await svc.profile(ctxOf(req), idParams.parse(req.params).id);
    return { ...p, appointments: p.appointments.map((a) => ({ ...a, startsAt: a.startsAt.toISOString() })),
      notes: p.notes.map((n) => ({ ...n, createdAt: n.createdAt.toISOString() })), conversations: p.conversations.map((c) => ({ ...c, lastActivityAt: c.lastActivityAt.toISOString() })) };
  });
  app.post(`${v1}/patients/:id/notes`, documented(write, 'Agregar una nota administrativa (nunca clínica)', { body: noteBody, status: 201 }), async (req, reply) =>
    reply.status(201).send(await svc.addNote(ctxOf(req), idParams.parse(req.params).id, noteBody.parse(req.body).body)));
  app.put(`${v1}/patients/:id/tags`, documented(write, 'Reemplazar las etiquetas del paciente', { body: tagsBody }), async (req) =>
    ({ tags: await svc.setTags(ctxOf(req), idParams.parse(req.params).id, tagsBody.parse(req.body).tags) }));

  const templateBody = z.object({ shortcut: z.string().min(2).max(21), body: z.string().min(1).max(1000) }).strict();
  app.get(`${v1}/reply-templates`, documented({ preHandler: guard('inbox.read') }, 'Listar plantillas de respuesta'), async (req) => ({ templates: await svc.listTemplates(ctxOf(req)) }));
  app.put(`${v1}/reply-templates`, documented(manage, 'Guardar una plantilla de respuesta', { body: templateBody }), async (req) => {
    const b = templateBody.parse(req.body);
    return svc.saveTemplate(ctxOf(req), b.shortcut, b.body);
  });
  app.delete(`${v1}/reply-templates/:id`, documented(manage, 'Borrar una plantilla de respuesta', { response: okResponse }), async (req) => {
    await svc.deleteTemplate(ctxOf(req), idParams.parse(req.params).id);
    return { ok: true };
  });

  const importBody = z.object({ csv: z.string().min(1).max(500_000), dryRun: z.boolean().default(false) }).strict();
  app.post(`${v1}/patients/import`, documented({ ...manage, bodyLimit: 600_000, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    'Importar pacientes desde un CSV (nombre, telefono)', { body: importBody }), async (req) => {
    const b = importBody.parse(req.body);
    return svc.importPatients(ctxOf(req), b.csv, b.dryRun);
  });

  const rescheduleBody = z.object({ holdId: uuid, confirmationToken: z.string().min(10).max(200) }).strict();
  app.post(`${v1}/appointments/:id/reschedule`, documented({ preHandler: guard('appointment.cancel') }, 'Reprogramar un turno a un horario reservado provisoriamente', { body: rescheduleBody }), async (req) => {
    const b = rescheduleBody.parse(req.body);
    const r = await svc.reschedule(ctxOf(req), { appointmentId: idParams.parse(req.params).id, holdId: b.holdId, token: b.confirmationToken });
    return { appointmentId: r.appointmentId, startsAt: r.startsAt.toISOString() };
  });

  const metricsQuery = z.object({ from: isoDate, to: isoDate }).strict();
  app.get(`${clinic}/metrics`, documented(manage, 'Consultar métricas de la sede', { query: metricsQuery }), async (req) => {
    const q = metricsQuery.parse(req.query);
    const m = await svc.metrics(ctxOf(req), clinicParams.parse(req.params).clinicId, q.from, q.to);
    return { ...m, from: m.from.toISOString(), to: m.to.toISOString() };
  });
}
