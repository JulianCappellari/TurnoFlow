import { useCallback, useEffect, useState } from 'react';
import { ApiError, type Api, type BookingRequest, type ClinicMetrics, type ImportReport, type Patient, type ReplyTemplate, type Service, type WaitlistEntry } from './api.ts';
import { BellRing, Bot, CalendarCheck2, Hourglass, Inbox, MessageSquareText, ShieldCheck, Upload } from 'lucide-react';
import { Alert, EmptyState, Stat, SwitchRow, initials } from './ui.tsx';

const pct = (n: number | null) => (n === null ? '—' : `${Math.round(n * 100)} %`);
const DAYS = 30;

/** Metrics, reminders, waitlist, reply templates and CSV import. Administrative data only. */
export function Growth({ client, clinicId, services, onUnauthorized }: { client: Api; clinicId: string; services: Service[]; onUnauthorized: () => void }) {
  const [metrics, setMetrics] = useState<ClinicMetrics | null>(null);
  const [reminders, setReminders] = useState<{ enabled: boolean; leadMin: number } | null>(null);
  const [waitlist, setWaitlist] = useState<WaitlistEntry[]>([]);
  const [templates, setTemplates] = useState<ReplyTemplate[]>([]);
  const [surveys, setSurveys] = useState(false);
  const [publicOn, setPublicOn] = useState(false);
  const [portalOn, setPortalOn] = useState(false);
  const [requests, setRequests] = useState<BookingRequest[]>([]);
  const [integrity, setIntegrity] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [revision, setRevision] = useState(0);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<Patient[]>([]);
  const [patientId, setPatientId] = useState('');
  const [serviceId, setServiceId] = useState(services[0]?.id ?? '');
  const [priority, setPriority] = useState(0);
  const [shortcut, setShortcut] = useState('');
  const [body, setBody] = useState('');
  const [csv, setCsv] = useState('');
  const [report, setReport] = useState<ImportReport | null>(null);

  const fail = useCallback((e: unknown) => {
    if (e instanceof ApiError && e.status === 401) return onUnauthorized();
    setError((e as Error).message);
  }, [onUnauthorized]);

  useEffect(() => {
    let active = true;
    const to = new Date();
    const from = new Date(to.getTime() - DAYS * 86_400_000);
    Promise.all([client.metrics(clinicId, from, to), client.reminders(clinicId), client.waitlist(clinicId), client.templates(), client.surveys(clinicId), client.publicBooking(clinicId), client.bookingRequests(clinicId), client.portal(clinicId)])
      .then(([m, r, w, t, sv, pb, rq, pt]) => { if (!active) return; setPortalOn(pt.enabled); setSurveys(sv.enabled); setPublicOn(pb.enabled); setRequests(rq.requests); setMetrics(m); setReminders(r); setWaitlist(w.entries); setTemplates(t.templates); }, (e) => { if (active) fail(e); });
    return () => { active = false; };
  }, [client, clinicId, revision, fail]);

  useEffect(() => {
    if (query.trim().length < 2) { setFound([]); return; }
    const ctl = new AbortController();
    client.searchPatients(query, ctl.signal).then((r) => setFound(r.patients), () => undefined);
    return () => ctl.abort();
  }, [client, query]);

  const run = async (action: () => Promise<unknown>, message: string) => {
    setError(''); setNotice('');
    try { await action(); setNotice(message); setRevision((v) => v + 1); } catch (e) { fail(e); setRevision((v) => v + 1); } // refetch restores optimistic switches on failure
  };

  return (
    <main id="agenda" tabIndex={-1} className="inbox-main settings-panel growth">
      <header className="page-head">
        <h1>Gestión</h1>
        <p className="muted">Resultados de los últimos {DAYS} días y las automatizaciones de la sede.</p>
      </header>
      {error && <Alert>{error}</Alert>}
      {notice && <p role="status" className="toast-inline">{notice}</p>}

      <section aria-labelledby="g-metrics" className="card">
        <h2 id="g-metrics">Resultados</h2>
        {metrics ? (
          <div className="stat-groups">
            <div className="stat-group">
              <h3><CalendarCheck2 className="icon" aria-hidden="true" />Agenda</h3>
              <dl className="stats">
                <Stat label="Turnos reservados" value={metrics.booked} />
                <Stat label="Atendidos" value={metrics.completed} />
                <Stat label="Ausentismo" value={pct(metrics.noShowRate)} tone={metrics.noShowRate !== null && metrics.noShowRate > 0.2 ? 'warn' : undefined} />
                <Stat label="Cancelados" value={metrics.cancelled} />
              </dl>
            </div>
            <div className="stat-group">
              <h3><Bot className="icon" aria-hidden="true" />Asistente y recepción</h3>
              <dl className="stats">
                <Stat label="Reservados por el asistente" value={metrics.bookedByAgent} tone={metrics.bookedByAgent > 0 ? 'good' : undefined} />
                <Stat label="Derivaciones a recepción" value={metrics.handoffs} />
                <Stat label="Respuesta de recepción" value={metrics.medianReceptionResponseSec === null ? '—' : `${Math.max(1, Math.round(metrics.medianReceptionResponseSec / 60))} min`} hint="mediana" />
              </dl>
            </div>
            <div className="stat-group">
              <h3><BellRing className="icon" aria-hidden="true" />Contacto con pacientes</h3>
              <dl className="stats">
                <Stat label="Recordatorios enviados" value={metrics.remindersSent} />
                <Stat label="Asistencias confirmadas" value={metrics.remindersConfirmed} tone={metrics.remindersConfirmed > 0 ? 'good' : undefined} />
                <Stat label="Avisos de cancelación" value={metrics.cancelRequested} />
                <Stat label="Satisfacción" value={metrics.surveyAverage === null ? '—' : `${metrics.surveyAverage.toLocaleString('es-AR')} / 5`} hint={`${metrics.surveyAnswers} respuestas`} />
                <Stat label="En lista de espera" value={metrics.waitlistWaiting + metrics.waitlistOffered} />
                <Stat label="Reservados desde la espera" value={metrics.waitlistBooked} />
              </dl>
            </div>
          </div>
        ) : <div className="skeleton-block" role="status" aria-label="Cargando resultados" />}
      </section>

      <section aria-labelledby="g-auto" className="card">
        <div className="card-head">
          <h2 id="g-auto">Automatizaciones</h2>
          <p className="muted">Cada función se puede apagar en cualquier momento. Todo mensaje respeta la baja del paciente.</p>
        </div>
        <div className="switch-list">
          {reminders && (
            <div className="switch-group">
              <SwitchRow title="Recordatorio de turno" description="El paciente responde CONFIRMO o CANCELO. Un aviso de cancelación pasa a recepción: el asistente nunca cancela solo."
                checked={reminders.enabled} onChange={(enabled) => { setReminders({ ...reminders, enabled }); void run(() => client.saveReminders(clinicId, enabled, reminders.leadMin), enabled ? 'Recordatorios activados.' : 'Recordatorios pausados.'); }} />
              {reminders.enabled && (
                <div className="inline-field">
                  <label>Enviarlo
                    <select value={reminders.leadMin} onChange={(e) => void run(() => client.saveReminders(clinicId, true, Number(e.target.value)), 'Anticipación guardada.')}>
                      {[[120, '2 horas'], [720, '12 horas'], [1440, '24 horas'], [2880, '48 horas']].map(([min, label]) => <option key={min} value={min}>{label}</option>)}
                    </select> antes del turno
                  </label>
                </div>
              )}
            </div>
          )}
          <SwitchRow title="Encuesta de satisfacción" description="Un mensaje después de la atención pide una nota del 1 al 5."
            checked={surveys} onChange={(on) => { setSurveys(on); void run(() => client.saveSurveys(clinicId, on), on ? 'Encuestas activadas.' : 'Encuestas pausadas.'); }} />
          <SwitchRow title="Formulario “Pedí tu turno”" description="Genera solicitudes para el sitio de la clínica. No reserva hasta que recepción las aprueba."
            checked={publicOn} onChange={(on) => { setPublicOn(on); void run(() => client.savePublicBooking(clinicId, on), on ? 'Formulario activado.' : 'Formulario pausado.'); }} />
          <div className="switch-group">
            <SwitchRow title="Portal del paciente" description="El paciente ingresa con un código por WhatsApp y gestiona sus propios turnos."
              checked={portalOn} onChange={(on) => { setPortalOn(on); void run(() => client.savePortal(clinicId, on), on ? 'Portal activado.' : 'Portal pausado.'); }} />
            {portalOn && <p className="link-box"><span className="muted">Enlace para compartir</span><code>{`${location.origin}/portal?clinic=${clinicId}`}</code></p>}
          </div>
        </div>
      </section>

      <section aria-labelledby="g-req" className="card">
        <div className="card-head">
          <h2 id="g-req">Solicitudes del formulario{requests.length > 0 && <span className="count" aria-label={`${requests.length} pendientes`}>{requests.length}</span>}</h2>
          <p className="muted">Revisalas y aprobalas para reservar el turno.</p>
        </div>
        {requests.length === 0 ? <EmptyState icon={Inbox} title="Sin solicitudes pendientes">Cuando alguien use el formulario, la solicitud aparece acá.</EmptyState> : (
          <ul className="list-rows">
            {requests.map((r) => (
              <li key={r.id}>
                <span className="avatar" aria-hidden="true">{initials(r.fullName)}</span>
                <span className="grow"><strong>{r.fullName}</strong><span className="muted">{r.serviceName} con {r.professionalName} · {new Date(r.startsAt).toLocaleString('es-AR', { weekday: 'short', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' })}</span></span>
                <button type="button" className="btn primary sm" onClick={() => {
                  if (window.confirm(`¿Verificaste que ${r.phone} corresponde a la persona que pidió el turno?`)) {
                    void run(() => client.approveRequest(r.id), 'Turno reservado.');
                  }
                }}>Aprobar</button>
                <button type="button" className="btn ghost sm" onClick={() => void run(() => client.rejectRequest(r.id), 'Solicitud rechazada.')}>Rechazar</button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="g-wait" className="card">
        <div className="card-head">
          <h2 id="g-wait">Lista de espera</h2>
          <p className="muted">Cuando se libera un horario, se avisa al primero de la lista según su prioridad.</p>
        </div>
        {waitlist.length === 0 ? <EmptyState icon={Hourglass} title="Nadie en espera">Anotá a un paciente para ofrecerle los horarios que se liberen.</EmptyState> : (
          <ul className="list-rows">
            {waitlist.map((w) => (
              <li key={w.id}>
                <span className="avatar" aria-hidden="true">{initials(w.patientName)}</span>
                <span className="grow"><strong>{w.patientName}</strong><span className="muted">{w.serviceName} · prioridad {w.priority}</span></span>
                {w.status === 'OFFERED' && <span className="tag">Oferta enviada</span>}
                <button type="button" className="btn ghost sm" onClick={() => void run(() => client.removeWaitlist(w.id), 'Quitado de la lista.')}>Quitar</button>
              </li>
            ))}
          </ul>
        )}
        <div className="fields add-form">
          <label>Buscar paciente <input value={query} placeholder="Nombre o teléfono" onChange={(e) => setQuery(e.target.value)} /></label>
          <label>Paciente <select value={patientId} onChange={(e) => setPatientId(e.target.value)}>
            <option value="">{found.length ? 'Elegí…' : 'Buscá primero'}</option>{found.map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}</select></label>
          <label>Práctica <select value={serviceId} onChange={(e) => setServiceId(e.target.value)}>{services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
          <label>Prioridad (0 a 100) <input type="number" min={0} max={100} value={priority} onChange={(e) => setPriority(Number(e.target.value))} /></label>
          <button type="button" className="btn primary" disabled={!patientId || !serviceId}
            onClick={() => void run(() => client.addWaitlist(clinicId, patientId, serviceId, priority), 'Paciente anotado en la espera.')}>Anotar</button>
        </div>
      </section>

      <section aria-labelledby="g-tpl" className="card">
        <div className="card-head">
          <h2 id="g-tpl">Plantillas de respuesta</h2>
          <p className="muted">Mensajes rápidos para la bandeja de recepción.</p>
        </div>
        {templates.length === 0 ? <EmptyState icon={MessageSquareText} title="Todavía no hay plantillas">Creá la primera, por ejemplo “/direccion”.</EmptyState> : (
          <ul className="list-rows">
            {templates.map((t) => (
              <li key={t.id}>
                <code>/{t.shortcut}</code>
                <span className="grow">{t.body}</span>
                <button type="button" className="btn ghost sm" onClick={() => void run(() => client.deleteTemplate(t.id), 'Plantilla borrada.')}>Borrar</button>
              </li>
            ))}
          </ul>
        )}
        <div className="fields add-form">
          <label>Atajo <input value={shortcut} maxLength={21} placeholder="direccion" onChange={(e) => setShortcut(e.target.value)} /></label>
          <label className="span-2">Mensaje <textarea value={body} maxLength={1000} rows={2} onChange={(e) => setBody(e.target.value)} /></label>
          <button type="button" className="btn primary" disabled={shortcut.length < 2 || !body.trim()}
            onClick={() => void run(async () => { await client.saveTemplate(shortcut, body); setShortcut(''); setBody(''); }, 'Plantilla guardada.')}>Guardar plantilla</button>
        </div>
      </section>

      <section aria-labelledby="g-imp" className="card">
        <div className="card-head">
          <h2 id="g-imp">Importar pacientes</h2>
          <p className="muted">Subí un CSV con las columnas <code>nombre</code> y <code>telefono</code> (formato internacional, por ejemplo +5491122334455). Hasta 2000 filas.</p>
        </div>
        <label className="file-drop"><Upload className="icon" aria-hidden="true" /><span>Elegir archivo CSV</span>
          <input type="file" accept=".csv,text/csv" onChange={(e) => { const f = e.target.files?.[0]; if (f) void f.text().then(setCsv); }} /></label>
        <label>O pegá el contenido <textarea value={csv} rows={4} onChange={(e) => setCsv(e.target.value)} /></label>
        <div className="row">
          <button type="button" className="btn" disabled={!csv.trim()} onClick={() => void run(async () => setReport(await client.importPatients(csv, true)), 'Simulación lista: no se guardó nada.')}>Simular</button>
          <button type="button" className="btn primary" disabled={!csv.trim()} onClick={() => void run(async () => setReport(await client.importPatients(csv, false)), 'Importación terminada.')}>Importar</button>
        </div>
        {report && <p role="status" className="result-line"><strong>{report.created}</strong> nuevos · <strong>{report.duplicates}</strong> repetidos · <strong>{report.invalid.length}</strong> con error
          {report.invalid.length > 0 && <span className="muted"> (líneas {report.invalid.slice(0, 10).map((i) => i.line).join(', ')})</span>}</p>}
      </section>

      <section aria-labelledby="g-audit" className="card">
        <div className="card-head">
          <h2 id="g-audit">Integridad de la auditoría</h2>
          <p className="muted">Comprueba que ningún registro del historial de cambios fue alterado.</p>
        </div>
        <div className="row">
          <button type="button" className="btn" onClick={() => void client.auditIntegrity().then((r) => setIntegrity(r.firstBroken === null ? `Íntegra: se verificaron ${r.checked} registros.` : `Se detectó una alteración en el registro ${r.firstBroken}.`), fail)}><ShieldCheck className="icon" aria-hidden="true" />Verificar ahora</button>
          {integrity && <p role="status" className="result-line">{integrity}</p>}
        </div>
      </section>
    </main>
  );
}
