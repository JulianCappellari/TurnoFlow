import type { Availability, AvailabilityResult, ConfirmAppointment, ConfirmedAppointment, CreateHold, Hold } from '@turnoflow/contracts';
export type { Hold, Slot } from '@turnoflow/contracts';

export interface Clinic { id: string; name: string; timezone: string }
export interface Professional { id: string; name: string; specialty: string | null; serviceIds: string[] }
export interface Service { id: string; name: string; durationMin: number }
export interface Catalog { clinic: Clinic; professionals: Professional[]; services: Service[] }
export interface AgendaItem {
  id: string; professionalId: string; professionalName: string; serviceId: string; serviceName: string; patientId: string;
  patientName: string; patientPhone: string; startsAt: string; endsAt: string; status: string;
}
export interface Patient { id: string; fullName: string; phone: string }
export type PrivacyRequestType = 'ACCESS' | 'RECTIFICATION' | 'ERASURE' | 'EXPORT';
export interface WhatsAppConsent { granted: boolean; optOut: boolean; recordedAt: string | null; source: string | null; version: string | null }
export interface PrivacyRequest { id: string; type: PrivacyRequestType; status: string; patientName: string | null; createdAt: string }
export interface ClinicSettings {
  name: string; timezone: string; bookingMinNoticeMin: number; cancellationNoticeMin: number;
  holdTtlMin: number; slotStepMin: number; maxBookingHorizonDays: number;
}
export interface ProfessionalSettings { name: string; specialty: string | null; active: boolean; serviceIds: string[] }
export interface ServiceSettings { name: string; durationMin: number; bufferMin: number; active: boolean }
export interface WeeklyRule { weekday: number; startMinute: number; endMinute: number }
export interface ReceptionPolicy { hours: WeeklyRule[] | null; emergencyPhone: string | null; emergencyPhoneVerified: boolean }
export type BlockKind = 'HOLIDAY' | 'ABSENCE' | 'BLOCK';
export interface AdminSettings {
  clinic: ClinicSettings;
  professionals: (ProfessionalSettings & { id: string })[];
  services: (ServiceSettings & { id: string })[];
  exceptions: { id: string; kind: BlockKind; startsAt: string; endsAt: string; professionalId: string | null }[];
  overrides: { professionalId: string; serviceId: string; durationMin: number | null; bufferMin: number | null }[];
}
interface ScheduleChange { affectedAppointments: { id: string; startsAt: string }[]; releasedHolds: number }
export interface OperationsSummary {
  appointments: Record<string, number>; conversations: Record<string, number>; inboxPending: number; inboxDead: number;
  outboxPending: number; oldestOutgoing: string | null; failedMessages: number; suppressedMessages: number;
  failedAgentRuns: number; overdueHolds: number;
}
export interface OperationsData {
  summary: OperationsSummary;
  clinics: { id: string; name: string; agentEnabled: boolean; agentPaused: boolean }[];
  incidents: { id: string; source: 'INBOX' | 'OUTBOX'; occurredAt: string | null }[];
  alerts: { id: string; kind: string; openedAt: string }[];
  budget: { budgetUsdMicros: string | null; spentUsdMicros: string; modelCalls: string; period: string } | null;
}
interface AddressFact { id: string; body: string }

export type Mode = 'BOT' | 'HUMAN_PENDING' | 'HUMAN_ACTIVE' | 'CLOSED';
export interface Conversation {
  id: string; channel: string; mode: Mode; version: number; assignedTo: string | null; escalationReason: string | null;
  lastActivityAt: string; patientName: string | null; patientPhone: string | null; externalRef: string | null;
  lastMessage: { body: string; direction: string; senderKind: string } | null;
}
export interface Message { id: string; direction: 'IN' | 'OUT'; senderKind: string; body: string; deliveryStatus: string; createdAt: string }

const MESSAGES: Record<string, string> = {
  SLOT_TAKEN: 'Ese horario acaba de ser ocupado. Elegí otro.',
  SLOT_NOT_OFFERED: 'Ese horario ya no está disponible.',
  HOLD_EXPIRED: 'La reserva temporal venció. Volvé a elegir el horario.',
  HOLD_NOT_ACTIVE: 'La reserva temporal ya no está activa. Volvé a elegir el horario.',
  CONFLICT: 'La conversación cambió: otra persona la tomó o ya no está en ese estado. Actualizá la bandeja.',
  CANCELLATION_WINDOW_CLOSED: 'Ya pasó el plazo de cancelación.',
  FORBIDDEN: 'Tu rol no tiene permiso para esta acción.',
  UNAUTHENTICATED: 'Tu sesión venció. Ingresá de nuevo.',
  NOT_FOUND: 'No se encontró el recurso solicitado.',
  INVALID_TRANSITION: 'El turno ya no se puede modificar en su estado actual.',
};

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, detail: string) {
    super(MESSAGES[code] ?? detail);
  }
}

async function fetchApi(token: string, path: string, init: { method?: string; body?: unknown; headers?: Record<string, string>; signal?: AbortSignal } = {}): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: init.method ?? 'GET', signal: init.signal,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'x-turnoflow-request': '1',
        ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers },
      body: init.body ? JSON.stringify(init.body) : undefined,
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new ApiError(0, 'NETWORK', 'No se pudo conectar con el servidor. Revisá tu conexión.');
  }
  if (!res.ok) {
    const p = (await res.json().catch(() => ({}))) as { title?: string; detail?: string };
    throw new ApiError(res.status, p.title ?? 'ERROR', p.detail ?? 'Ocurrió un error inesperado.');
  }
  return res;
}

async function request<T>(token: string, path: string, init?: Parameters<typeof fetchApi>[2]): Promise<T> {
  return (await (await fetchApi(token, path, init)).json()) as T;
}

const qs = (o: Record<string, string | undefined>) =>
  new URLSearchParams(Object.entries(o).filter((e): e is [string, string] => e[1] !== undefined)).toString();

export const api = (token: string) => ({
  clinics: () => request<{ clinics: Clinic[] }>(token, '/api/v1/clinics'),
  catalog: (clinicId: string) => request<Catalog>(token, `/api/v1/catalog?${qs({ clinicId })}`),
  agenda: (clinicId: string, from: Date, to: Date, signal?: AbortSignal) =>
    request<{ items: AgendaItem[] }>(token, `/api/v1/agenda?${qs({ clinicId, from: from.toISOString(), to: to.toISOString() })}`, { signal }),
  availability: (clinicId: string, serviceId: string, from: Date, to: Date, professionalId?: string, signal?: AbortSignal) =>
    request<AvailabilityResult>(token, `/api/v1/availability?${qs({ clinicId, serviceId, from: from.toISOString(), to: to.toISOString(), professionalId } satisfies Availability)}`, { signal }),
  searchPatients: (q: string, signal?: AbortSignal) => request<{ patients: Patient[] }>(token, `/api/v1/patients?${qs({ q })}`, { signal }),
  createPatient: (fullName: string, phone: string) => request<Patient>(token, '/api/v1/patients', { method: 'POST', body: { fullName, phone } }),
  updatePatientName: (id: string, fullName: string) => request<Patient>(token, `/api/v1/patients/${id}`, { method: 'PATCH', body: { fullName } }),
  whatsappConsent: (id: string, signal?: AbortSignal) => request<WhatsAppConsent>(token, `/api/v1/patients/${id}/whatsapp-consent`, { signal }),
  grantWhatsAppConsent: (id: string, source: string) => request<{ ok: true }>(token, `/api/v1/patients/${id}/whatsapp-consent`, { method: 'PUT', body: { source, expresslyGranted: true } }),
  updateOptOut: (id: string, optOut: boolean) => request<{ ok: true }>(token, `/api/v1/patients/${id}/opt-out`, { method: 'PUT', body: { optOut } }),
  requestPrivacy: (patientId: string, type: PrivacyRequestType) => request<{ id: string }>(token, '/api/v1/privacy/requests', { method: 'POST', body: { patientId, type } }),
  privacyRequests: () => request<{ requests: PrivacyRequest[] }>(token, '/api/v1/privacy/requests'),
  reviewPrivacy: (id: string) => request<{ ok: true }>(token, `/api/v1/privacy/requests/${id}/review`, { method: 'POST' }),
  completePrivacy: (id: string) => request<{ ok: true }>(token, `/api/v1/privacy/requests/${id}/complete`, { method: 'POST', body: { fulfilled: true } }),
  downloadPatientExport: async (id: string) => (await fetchApi(token, `/api/v1/privacy/requests/${id}/export`, { method: 'POST', body: { identityVerified: true } })).blob(),
  downloadTenant: async () => (await fetchApi(token, '/api/v1/exports/tenant')).blob(),
  hold: (professionalId: string, serviceId: string, startsAt: string) =>
    request<Hold>(token, '/api/v1/booking-holds', { method: 'POST', body: { professionalId, serviceId, startsAt } satisfies CreateHold }),
  confirm: (holdId: string, patientId: string, confirmationToken: string, idempotencyKey: string) =>
    request<ConfirmedAppointment>(token, '/api/v1/appointments/confirm', {
      method: 'POST', body: { holdId, patientId, confirmationToken } satisfies ConfirmAppointment, headers: { 'idempotency-key': idempotencyKey },
    }),
  conversations: (mode?: Mode, signal?: AbortSignal) =>
    request<{ me: string; items: Conversation[] }>(token, `/api/v1/inbox/conversations?${qs({ mode })}`, { signal }),
  thread: (id: string, signal?: AbortSignal) =>
    request<{ me: string; conversation: Conversation; messages: Message[] }>(token, `/api/v1/inbox/conversations/${id}/messages`, { signal }),
  takeover: (id: string) => request<{ mode: Mode }>(token, `/api/v1/inbox/conversations/${id}/takeover`, { method: 'POST', body: {} }),
  release: (id: string) => request<{ mode: Mode }>(token, `/api/v1/inbox/conversations/${id}/release`, { method: 'POST', body: {} }),
  closeConversation: (id: string) => request<{ mode: Mode }>(token, `/api/v1/inbox/conversations/${id}/close`, { method: 'POST', body: {} }),
  reply: (id: string, body: string) => request<{ messageId: string }>(token, `/api/v1/inbox/conversations/${id}/messages`, { method: 'POST', body: { body } }),
  cancel: (id: string, reason?: string) =>
    request<{ alreadyCancelled: boolean }>(token, `/api/v1/appointments/${id}/cancel`, { method: 'POST', body: reason ? { reason } : {} }),
  attendance: (id: string, status: 'IN_PROGRESS' | 'COMPLETED' | 'NO_SHOW') =>
    request<{ appointmentId: string; status: string }>(token, `/api/v1/appointments/${id}/attendance`, { method: 'POST', body: { status } }),
  settings: (clinicId: string) => request<AdminSettings>(token, `/api/v1/clinics/${clinicId}/settings`),
  createClinic: (name: string, timezone: string) => request<{ id: string }>(token, '/api/v1/clinics', { method: 'POST', body: { name, timezone } }),
  saveSettings: (clinicId: string, body: ClinicSettings) => request<{ ok: true }>(token, `/api/v1/clinics/${clinicId}/settings`, { method: 'PUT', body }),
  saveProfessional: (clinicId: string, id: string, body: ProfessionalSettings) => request<{ id: string }>(token,
    `/api/v1/clinics/${clinicId}/professionals${id ? `/${id}` : ''}`, { method: id ? 'PUT' : 'POST', body }),
  saveService: (id: string, body: ServiceSettings) => request<{ id: string }>(token,
    `/api/v1/services${id ? `/${id}` : ''}`, { method: id ? 'PUT' : 'POST', body }),
  weekly: (id: string) => request<{ rules: WeeklyRule[] }>(token, `/api/v1/professionals/${id}/schedule`),
  replaceWeekly: (id: string, rules: WeeklyRule[]) => request<ScheduleChange>(token, `/api/v1/professionals/${id}/schedule`, { method: 'PUT', body: { rules } }),
  block: (clinicId: string, body: { kind: BlockKind; professionalId?: string; startsLocal: string; endsLocal: string }) =>
    request<ScheduleChange>(token, `/api/v1/clinics/${clinicId}/schedule-exceptions`, { method: 'POST', body }),
  removeBlock: (clinicId: string, id: string) => request<{ ok: true }>(token, `/api/v1/clinics/${clinicId}/schedule-exceptions/${id}`, { method: 'DELETE' }),
  operations: (hours: number) => request<OperationsData>(token, `/api/v1/metrics/operations?${qs({ hours: String(hours) })}`),
  setBudget: (budgetUsdMicros: number | null) => request<{ ok: true }>(token, '/api/v1/operations/budget', { method: 'PUT', body: { budgetUsdMicros } }),
  setAgent: (clinicId: string, enabled: boolean) => request<{ ok: true }>(token, `/api/v1/clinics/${clinicId}/agent`, { method: 'PUT', body: { enabled } }),
  retryIncident: (id: string) => request<{ ok: true }>(token, `/api/v1/incidents/inbox/${id}/retry`, { method: 'POST' }),
  agentAddress: (clinicId: string) => request<{ draft: AddressFact | null; published: AddressFact | null }>(token, `/api/v1/clinics/${clinicId}/agent-address`),
  reception: (clinicId: string) => request<ReceptionPolicy>(token, `/api/v1/clinics/${clinicId}/reception`),
  saveReception: (clinicId: string, body: ReceptionPolicy) => request<ReceptionPolicy>(token, `/api/v1/clinics/${clinicId}/reception`, { method: 'PUT', body }),
  saveAgentAddress: (clinicId: string, address: string) => request<{ id: string }>(token,
    `/api/v1/clinics/${clinicId}/agent-address`, { method: 'PUT', body: { address } }),
  publishAgentAddress: (clinicId: string, id: string) => request<{ ok: true }>(token, `/api/v1/clinics/${clinicId}/agent-address/${id}/publish`, { method: 'POST' }),
  metrics: (clinicId: string, from: Date, to: Date) =>
    request<ClinicMetrics>(token, `/api/v1/clinics/${clinicId}/metrics?${qs({ from: from.toISOString(), to: to.toISOString() })}`),
  reminders: (clinicId: string) => request<{ enabled: boolean; leadMin: number }>(token, `/api/v1/clinics/${clinicId}/reminders`),
  saveReminders: (clinicId: string, enabled: boolean, leadMin: number) =>
    request<{ ok: true }>(token, `/api/v1/clinics/${clinicId}/reminders`, { method: 'PUT', body: { enabled, leadMin } }),
  waitlist: (clinicId: string) => request<{ entries: WaitlistEntry[] }>(token, `/api/v1/clinics/${clinicId}/waitlist`),
  addWaitlist: (clinicId: string, patientId: string, serviceId: string, priority: number) =>
    request<{ id: string }>(token, `/api/v1/clinics/${clinicId}/waitlist`, { method: 'POST', body: { patientId, serviceId, priority } }),
  removeWaitlist: (id: string) => request<{ ok: true }>(token, `/api/v1/waitlist/${id}`, { method: 'DELETE' }),
  templates: () => request<{ templates: ReplyTemplate[] }>(token, '/api/v1/reply-templates'),
  saveTemplate: (shortcut: string, body: string) => request<{ id: string }>(token, '/api/v1/reply-templates', { method: 'PUT', body: { shortcut, body } }),
  deleteTemplate: (id: string) => request<{ ok: true }>(token, `/api/v1/reply-templates/${id}`, { method: 'DELETE' }),
  importPatients: (csv: string, dryRun: boolean) => request<ImportReport>(token, '/api/v1/patients/import', { method: 'POST', body: { csv, dryRun } }),
  profile: (id: string) => request<PatientProfileData>(token, `/api/v1/patients/${id}/profile`),
  addNote: (id: string, body: string) => request<{ id: string }>(token, `/api/v1/patients/${id}/notes`, { method: 'POST', body: { body } }),
  setTags: (id: string, tags: string[]) => request<{ tags: string[] }>(token, `/api/v1/patients/${id}/tags`, { method: 'PUT', body: { tags } }),
  reschedule: (id: string, holdId: string, confirmationToken: string) =>
    request<{ appointmentId: string; startsAt: string }>(token, `/api/v1/appointments/${id}/reschedule`, { method: 'POST', body: { holdId, confirmationToken } }),
  portal: (clinicId: string) => request<{ enabled: boolean }>(token, `/api/v1/clinics/${clinicId}/portal`),
  savePortal: (clinicId: string, enabled: boolean) => request<{ ok: true }>(token, `/api/v1/clinics/${clinicId}/portal`, { method: 'PUT', body: { enabled } }),
  setOverride: (professionalId: string, serviceId: string, durationMin: number | null, bufferMin: number | null) =>
    request<{ ok: true }>(token, `/api/v1/professionals/${professionalId}/services/${serviceId}`, { method: 'PUT', body: { durationMin, bufferMin } }),
  apiKeys: () => request<{ keys: ApiKey[] }>(token, '/api/v1/integrations/keys'),
  createApiKey: (name: string) => request<{ id: string; key: string }>(token, '/api/v1/integrations/keys', { method: 'POST', body: { name } }),
  revokeApiKey: (id: string) => request<{ ok: true }>(token, `/api/v1/integrations/keys/${id}`, { method: 'DELETE' }),
  webhooks: () => request<{ endpoints: WebhookEndpoint[] }>(token, '/api/v1/integrations/webhooks'),
  createWebhook: (url: string) => request<{ id: string; secret: string }>(token, '/api/v1/integrations/webhooks', { method: 'POST', body: { url } }),
  rotateWebhook: (id: string) => request<{ id: string; secret: string }>(token, `/api/v1/integrations/webhooks/${id}/rotate`, { method: 'POST', body: {} }),
  deleteWebhook: (id: string) => request<{ ok: true }>(token, `/api/v1/integrations/webhooks/${id}`, { method: 'DELETE' }),
  surveys: (clinicId: string) => request<{ enabled: boolean }>(token, `/api/v1/clinics/${clinicId}/surveys`),
  saveSurveys: (clinicId: string, enabled: boolean) => request<{ ok: true }>(token, `/api/v1/clinics/${clinicId}/surveys`, { method: 'PUT', body: { enabled } }),
  publicBooking: (clinicId: string) => request<{ enabled: boolean }>(token, `/api/v1/clinics/${clinicId}/public-booking`),
  savePublicBooking: (clinicId: string, enabled: boolean) => request<{ ok: true }>(token, `/api/v1/clinics/${clinicId}/public-booking`, { method: 'PUT', body: { enabled } }),
  bookingRequests: (clinicId: string) => request<{ requests: BookingRequest[] }>(token, `/api/v1/clinics/${clinicId}/booking-requests`),
  approveRequest: (id: string) => request<{ appointmentId: string }>(token, `/api/v1/booking-requests/${id}/approve`, { method: 'POST', body: { contactVerified: true } }),
  rejectRequest: (id: string) => request<{ ok: true }>(token, `/api/v1/booking-requests/${id}/reject`, { method: 'POST', body: {} }),
  auditIntegrity: () => request<{ checked: number; firstBroken: number | null }>(token, '/api/v1/audit/integrity'),
  withdrawAgentAddress: (clinicId: string, id: string) => request<{ ok: true }>(token, `/api/v1/clinics/${clinicId}/agent-address/${id}`, { method: 'DELETE' }),
});
export type Api = ReturnType<typeof api>;

export interface ClinicMetrics {
  booked: number; bookedByAgent: number; completed: number; noShow: number; cancelled: number; noShowRate: number | null;
  remindersSent: number; remindersConfirmed: number; cancelRequested: number; waitlistWaiting: number; waitlistOffered: number;
  waitlistBooked: number; handoffs: number; medianReceptionResponseSec: number | null; surveyAnswers: number; surveyAverage: number | null;
}
export interface WaitlistEntry { id: string; patientId: string; patientName: string; serviceName: string; priority: number; status: string }
export interface PatientProfileData {
  id: string; fullName: string; phone: string; tags: string[]; optOut: boolean;
  appointments: { id: string; startsAt: string; status: string; service: string; professional: string }[];
  notes: { id: string; body: string; createdBy: string; createdAt: string }[];
}
export interface ApiKey { id: string; name: string; prefix: string; createdAt: string; lastUsedAt: string | null }
export interface WebhookEndpoint { id: string; url: string; active: boolean; createdAt: string }
export interface BookingRequest { id: string; serviceName: string; professionalName: string; startsAt: string; fullName: string; phone: string }
export interface ReplyTemplate { id: string; shortcut: string; body: string }
export interface ImportReport { total: number; created: number; duplicates: number; invalid: { line: number; reason: string }[] }

export interface SupabaseConfig { url: string; publishableKey: string }
export interface MembershipChoice { tenantId: string; name: string }
export type InvitedRole = 'admin_clinic' | 'receptionist' | 'practitioner';
interface StaffMember { userId: string; email: string; role: string; status: string }

const authPath = '/api/v1/auth';
export const staffAuth = {
  config: () => request<{ supabase: SupabaseConfig | null }>('', `${authPath}/config`),
  session: () => request<{ role: string }>('', `${authPath}/session`),
  memberships: (accessToken: string) => request<{ memberships: MembershipChoice[] }>('', `${authPath}/memberships`, { method: 'POST', body: { accessToken } }),
  open: (accessToken: string, tenantId: string) => request<{ ok: true }>('', `${authPath}/session`, { method: 'POST', body: { accessToken, tenantId } }),
  logout: () => request<{ ok: true }>('', `${authPath}/logout`, { method: 'POST' }),
  accept: (accessToken: string, invitation: string) => request<{ ok: true }>('', `${authPath}/invitations/accept`, { method: 'POST', body: { accessToken, invitation } }),
  invite: (email: string, role: InvitedRole) => request<{ token: string; expiresAt: string }>('', `${authPath}/invitations`, { method: 'POST', body: { email, role } }),
  list: () => request<{ staff: StaffMember[] }>('', `${authPath}/staff`),
  revoke: (userId: string) => request<{ ok: true }>('', `${authPath}/memberships/${userId}`, { method: 'DELETE' }),
  supportGrants: () => request<{ operators: { userId: string; email: string; expiresAt: string | null }[] }>('', `${authPath}/support-grants`),
  grantSupport: (userId: string, minutes: number) =>
    request<{ expiresAt: string }>('', `${authPath}/support-grants/${userId}`, { method: 'PUT', body: { minutes } }),
  revokeSupport: (userId: string) => request<{ ok: true }>('', `${authPath}/support-grants/${userId}`, { method: 'DELETE' }),
  supportHealth: (signal: AbortSignal) => request<{ inboxPending: number; inboxDead: number; outgoingPending: number }>('', '/api/v1/support/health', { signal }),
  link: (professionalId: string, userId: string | null) => request<{ ok: true }>('', `${authPath}/professionals/${professionalId}`, { method: 'PUT', body: { userId } }),
};

/** Display-only decode (the server is the authority). Never used for authorization decisions. */
export function peekRole(token: string): string | null {
  try {
    return (JSON.parse(atob(token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/'))) as { role?: string }).role ?? null;
  } catch { return null; }
}
