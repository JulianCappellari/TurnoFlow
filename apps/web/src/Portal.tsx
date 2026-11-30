import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowRight, BadgeCheck, CalendarCheck2, CalendarHeart, ShieldCheck } from 'lucide-react';
import { EmptyState, Logo } from './ui.tsx';

interface Appointment { id: string; startsAt: string; service: string; professional: string; attendanceResponse: string | null; cancellable: boolean }
interface Slot { professionalId: string; professionalName: string; startsAt: string }

class PortalError extends Error { constructor(readonly status: number, message: string) { super(message); } }

async function call<T>(path: string, token: string | null, init: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: init.method ?? 'GET', body: init.body ? JSON.stringify(init.body) : undefined,
      headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...init.headers },
    });
  } catch { throw new PortalError(0, 'No se pudo conectar. Revisá tu conexión.'); }
  if (!res.ok) {
    const p = (await res.json().catch(() => ({}))) as { detail?: string };
    throw new PortalError(res.status, p.detail ?? 'Ocurrió un error. Probá de nuevo.');
  }
  return (await res.json()) as T;
}

const when = (iso: string, tz: string) => new Intl.DateTimeFormat('es-AR', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
const sentence = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** Patient-facing page, reached at /portal?clinic=<id>. The session token lives in memory only: closing the tab logs out. */
export function Portal() {
  const clinicId = new URLSearchParams(location.search).get('clinic') ?? '';
  const [token, setToken] = useState<string | null>(null);
  const [phone, setPhone] = useState('');
  const [step, setStep] = useState<'phone' | 'code'>('phone');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [me, setMe] = useState<{ firstName: string; clinic: string; timezone: string } | null>(null);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [services, setServices] = useState<{ id: string; name: string }[]>([]);
  const [serviceId, setServiceId] = useState('');
  const [day, setDay] = useState(() => ymd(new Date(Date.now() + 86_400_000)));
  const [slots, setSlots] = useState<Slot[] | null>(null);

  const fail = useCallback((e: unknown) => {
    const err = e as PortalError;
    if (err.status === 401 && token) { setToken(null); setStep('phone'); setError('Tu sesión venció. Ingresá de nuevo.'); return; }
    setError(err.message);
  }, [token]);

  const reload = useCallback(async (t: string) => {
    const [m, a, s] = await Promise.all([
      call<{ firstName: string; clinic: string; timezone: string }>('/api/v1/portal/me', t),
      call<{ appointments: Appointment[] }>('/api/v1/portal/me/appointments', t),
      call<{ services: { id: string; name: string }[] }>('/api/v1/portal/me/services', t),
    ]);
    setMe(m); setAppointments(a.appointments); setServices(s.services); setServiceId((cur) => cur || s.services[0]?.id || '');
  }, []);
  useEffect(() => { if (token) reload(token).catch(fail); }, [token, reload, fail]);

  useEffect(() => {
    if (!token || !serviceId || !me) return;
    let active = true;
    const from = new Date(`${day}T00:00:00`); const to = new Date(from.getTime() + 86_400_000);
    setSlots(null);
    call<{ slots: Slot[] }>(`/api/v1/portal/me/availability?serviceId=${serviceId}&from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}`, token)
      .then((r) => { if (active) setSlots(r.slots); }, (e) => { if (active) { fail(e); setSlots([]); } });
    return () => { active = false; };
  }, [token, serviceId, day, me, fail]);

  const act = async (event: FormEvent | null, action: () => Promise<void>) => {
    event?.preventDefault();
    setBusy(true); setError(''); setNotice('');
    try { await action(); } catch (e) { fail(e); } finally { setBusy(false); }
  };

  if (!clinicId) return <PortalShell><section className="portal-card"><p role="alert" className="alert">Este enlace no es válido. Pedí uno nuevo a la clínica.</p></section></PortalShell>;
  const tz = me?.timezone ?? 'America/Argentina/Buenos_Aires';
  return (
    <PortalShell clinic={me?.clinic}>
      {error && <p className="alert" role="alert">{error}</p>}
      {notice && <p role="status" className="toast-inline">{notice}</p>}
      {!token ? (
        <section className="portal-card" aria-labelledby="portal-title">
          <span className="portal-glyph" aria-hidden="true"><CalendarHeart className="icon" /></span>
          {step === 'phone' ? (
            <form onSubmit={(e) => void act(e, async () => {
              await call(`/api/v1/portal/${clinicId}/code`, null, { method: 'POST', body: { phone } });
              setStep('code'); setNotice('Si el número está registrado, te enviamos un código por WhatsApp.');
            })} className="stack">
              <div className="portal-intro"><h1 id="portal-title">Mis turnos</h1><p className="muted">Ingresá tu teléfono y te enviamos un código por WhatsApp para entrar.</p></div>
              <label>Tu teléfono con código de país
                <input type="tel" inputMode="tel" autoComplete="tel" value={phone} maxLength={30} required placeholder="+54 9 11 2233 4455" onChange={(e) => setPhone(e.target.value)} />
              </label>
              <button className="btn primary lg" type="submit" disabled={busy}>{busy ? 'Enviando…' : 'Recibir código'}<ArrowRight className="icon" aria-hidden="true" /></button>
            </form>
          ) : (
            <form onSubmit={(e) => void act(e, async () => {
              const r = await call<{ token: string }>(`/api/v1/portal/${clinicId}/session`, null, { method: 'POST', body: { phone, code } });
              setToken(r.token); setCode(''); setNotice('');
            })} className="stack">
              <div className="portal-intro"><h1 id="portal-title">Ingresá el código</h1><p className="muted">Lo enviamos por WhatsApp al {phone}. Vence en 10 minutos.</p></div>
              <label>Código de 6 dígitos
                <input className="code-input" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} value={code} required autoFocus placeholder="······" onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
              </label>
              <button className="btn primary lg" type="submit" disabled={busy || code.length !== 6}>{busy ? 'Verificando…' : 'Ingresar'}</button>
              <button className="btn ghost" type="button" onClick={() => { setStep('phone'); setError(''); setNotice(''); }}>Cambiar teléfono</button>
            </form>
          )}
          <p className="portal-fine"><ShieldCheck className="icon" aria-hidden="true" />Tu código es personal y se usa una sola vez. No lo compartas.</p>
        </section>
      ) : !me ? <div className="skeleton-block" role="status" aria-label="Cargando tus turnos" /> : (
        <>
          <section className="portal-hello" aria-labelledby="portal-title">
            <h1 id="portal-title">Hola, {me.firstName}</h1>
            <p className="muted">Estos son tus próximos turnos en {me.clinic}.</p>
          </section>
          <section aria-label="Próximos turnos" className="portal-list">
            {appointments.length === 0 && <div className="portal-card"><EmptyState icon={CalendarCheck2} title="No tenés turnos próximos">Pedí uno nuevo abajo.</EmptyState></div>}
            {appointments.map((a) => {
              const d = new Date(a.startsAt);
              return (
                <article key={a.id} className="appt-card">
                  <div className="appt-date" aria-hidden="true">
                    <strong>{new Intl.DateTimeFormat('es-AR', { timeZone: tz, day: 'numeric' }).format(d)}</strong>
                    <span>{new Intl.DateTimeFormat('es-AR', { timeZone: tz, month: 'short' }).format(d).replace('.', '')}</span>
                  </div>
                  <div className="appt-info">
                    <strong>{a.service}</strong>
                    <span className="muted">{sentence(when(a.startsAt, tz))}</span>
                    <span className="muted">con {a.professional}</span>
                    {a.attendanceResponse === 'CONFIRMED' && <span className="tag ok">Asistencia confirmada</span>}
                  </div>
                  <div className="appt-actions">
                    {a.cancellable
                      ? <button type="button" className="btn danger-outline sm" disabled={busy} onClick={() => void act(null, async () => {
                        if (!window.confirm('¿Cancelar este turno?')) return;
                        await call(`/api/v1/portal/me/appointments/${a.id}/cancel`, token, { method: 'POST', body: {} });
                        setNotice('Cancelaste el turno.'); await reload(token);
                      })}>Cancelar</button>
                      : <span className="muted small">Para cambiarlo, comunicate con la clínica.</span>}
                  </div>
                </article>
              );
            })}
            {appointments.length > 0 && <button type="button" className="btn" disabled={busy} onClick={() => void act(null, async () => {
              const r = await call<{ confirmed: boolean }>('/api/v1/portal/me/attendance', token, { method: 'POST', body: {} });
              setNotice(r.confirmed ? 'Gracias, confirmaste tu asistencia.' : 'No hay un recordatorio pendiente de confirmar.');
              await reload(token);
            })}><BadgeCheck className="icon" aria-hidden="true" />Confirmo que voy</button>}
          </section>

          <section className="portal-card" aria-labelledby="portal-new">
            <h2 id="portal-new">Pedir un turno</h2>
            <div className="fields">
              <label>Práctica <select value={serviceId} onChange={(e) => setServiceId(e.target.value)}>{services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
              <label>Día <input type="date" value={day} min={ymd(new Date())} onChange={(e) => setDay(e.target.value)} /></label>
            </div>
            {slots === null ? <div className="skeleton-block short" role="status" aria-label="Buscando horarios" /> : slots.length === 0 ? <p className="muted">No hay horarios libres ese día. Probá con otro.</p> : (
              <div className="slot-groups">
                {[...new Set(slots.map((s) => s.professionalId))].map((pid) => (
                  <div key={pid} className="slot-group" role="group" aria-label={`Horarios con ${slots.find((s) => s.professionalId === pid)!.professionalName}`}>
                    <h3>{slots.find((s) => s.professionalId === pid)!.professionalName}</h3>
                    <div className="slot-grid">
                      {slots.filter((s) => s.professionalId === pid).map((s) => (
                        <button key={s.startsAt} type="button" className="slot" disabled={busy} onClick={() => void act(null, async () => {
                          await call('/api/v1/portal/me/appointments', token, { method: 'POST', body: { professionalId: s.professionalId, serviceId, startsAt: s.startsAt },
                            headers: { 'idempotency-key': `portal-${crypto.randomUUID()}` } });
                          setNotice('Tu turno quedó confirmado.'); await reload(token);
                        })}>{new Intl.DateTimeFormat('es-AR', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(s.startsAt))}</button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
          <button type="button" className="btn ghost" onClick={() => void act(null, async () => { await call('/api/v1/portal/me/logout', token, { method: 'POST', body: {} }); setToken(null); setMe(null); setStep('phone'); })}>Salir</button>
        </>
      )}
    </PortalShell>
  );
}

function PortalShell({ clinic, children }: { clinic?: string; children: ReactNode }) {
  return (
    <div className="portal-page">
      <header className="portal-top"><Logo />{clinic && <span className="muted">{clinic}</span>}</header>
      <main className="portal-main">{children}</main>
      <footer className="portal-foot muted">Este portal solo permite gestionar turnos. Para consultas de salud, comunicate con la clínica.</footer>
    </div>
  );
}
