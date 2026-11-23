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
export interface PrivacyRequest { id: string; type: PrivacyRequestType; status: string; patientName: string | null; createdAt: string }
export interface ClinicSettings {
  name: string; timezone: string; bookingMinNoticeMin: number; cancellationNoticeMin: number;
  holdTtlMin: number; slotStepMin: number; maxBookingHorizonDays: number;
}
export interface ProfessionalSettings { name: string; specialty: string | null; active: boolean; serviceIds: string[] }
export interface ServiceSettings { name: string; durationMin: number; bufferMin: number; active: boolean }
export interface WeeklyRule { weekday: number; startMinute: number; endMinute: number }
export type BlockKind = 'HOLIDAY' | 'ABSENCE' | 'BLOCK';
export interface AdminSettings {
  clinic: ClinicSettings;
  professionals: (ProfessionalSettings & { id: string })[];
  services: (ServiceSettings & { id: string })[];
  exceptions: { id: string; kind: BlockKind; startsAt: string; endsAt: string; professionalId: string | null }[];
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
  patientOptOut: (id: string, signal: AbortSignal) => request<{ optOut: boolean }>(token, `/api/v1/patients/${id}/opt-out`, { signal }),
  updateOptOut: (id: string, optOut: boolean) => request<{ ok: true }>(token, `/api/v1/patients/${id}/opt-out`, { method: 'PUT', body: { optOut } }),
  requestPrivacy: (patientId: string, type: PrivacyRequestType) => request<{ id: string }>(token, '/api/v1/privacy/requests', { method: 'POST', body: { patientId, type } }),
  privacyRequests: () => request<{ requests: PrivacyRequest[] }>(token, '/api/v1/privacy/requests'),
  reviewPrivacy: (id: string) => request<{ ok: true }>(token, `/api/v1/privacy/requests/${id}/review`, { method: 'POST' }),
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
  saveAgentAddress: (clinicId: string, address: string) => request<{ id: string }>(token,
    `/api/v1/clinics/${clinicId}/agent-address`, { method: 'PUT', body: { address } }),
  publishAgentAddress: (clinicId: string, id: string) => request<{ ok: true }>(token, `/api/v1/clinics/${clinicId}/agent-address/${id}/publish`, { method: 'POST' }),
  withdrawAgentAddress: (clinicId: string, id: string) => request<{ ok: true }>(token, `/api/v1/clinics/${clinicId}/agent-address/${id}`, { method: 'DELETE' }),
});
export type Api = ReturnType<typeof api>;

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
