import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { ApiError, api, peekRole, staffAuth, type Catalog, type Clinic, type SupabaseConfig } from './api.ts';
import { Agenda } from './Agenda.tsx';
import { BookingDialog } from './BookingDialog.tsx';
import { Inbox } from './Inbox.tsx';
import { StaffAccess } from './StaffAccess.tsx';
import { SupportPanel } from './SupportPanel.tsx';
import { ClinicSettings, NewClinic } from './ClinicSettings.tsx';
import { Operations } from './Operations.tsx';
import { Growth } from './Growth.tsx';
import { Integrations } from './Integrations.tsx';
import { Patients } from './Patients.tsx';
import { addDays, formatDayLong, todayIn, tzLabel } from './time.ts';
import { AnimatePresence, LazyMotion, MotionConfig, domAnimation, m } from 'motion/react';
import { Activity, CalendarDays, ChartNoAxesCombined, ChevronLeft, ChevronRight, LogOut, MessagesSquare, Plus, Settings, ShieldCheck, UsersRound, type LucideIcon } from 'lucide-react';
import { Logo } from './ui.tsx';

type View = 'agenda' | 'inbox' | 'staff' | 'settings' | 'operations' | 'patients' | 'growth';

const KEY = 'turnoflow.token';
const StaffLogin = lazy(() => import('./StaffLogin.tsx'));
const readToken = (): string => { try { return sessionStorage.getItem(KEY) ?? ''; } catch { return ''; } };
const writeToken = (t: string) => { try { t ? sessionStorage.setItem(KEY, t) : sessionStorage.removeItem(KEY); } catch { /* storage unavailable */ } };

export function App() {
  const [token, setToken] = useState(readToken);
  const [config, setConfig] = useState<SupabaseConfig | null | undefined>();
  const [role, setRole] = useState<string | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    staffAuth.config().then(async ({ supabase }) => {
      if (supabase) {
        const session = await staffAuth.session().catch((e: unknown) => {
          if (e instanceof ApiError && e.status === 401) return null;
          throw e;
        });
        if (active) setRole(session?.role ?? null);
      }
      if (active) setConfig(supabase);
    }).catch((e: Error) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, []);
  const login = (t: string) => { writeToken(t); setToken(t); };
  const logout = useCallback(() => { writeToken(''); setToken(''); }, []);
  const clearStaff = useCallback(() => { setRole(null); }, []);
  const staffLogout = useCallback(() => {
    staffAuth.logout().then(clearStaff, (e: Error) => setError(e.message));
  }, [clearStaff]);
  if (error) return <main className="login"><div><p role="alert" className="alert">{error}</p>
    <button className="btn" type="button" onClick={() => location.reload()}>Volver a intentar</button></div></main>;
  if (config === undefined) return <main className="login"><p role="status">Cargando TurnoFlow…</p></main>;
  if (config && role === 'support_limited') return <SupportPanel onLogout={staffLogout} onUnauthorized={clearStaff} />;
  if (config) return role ? <Panel token="" staffRole={role} onLogout={staffLogout} onUnauthorized={clearStaff} /> : (
    <Suspense fallback={<main className="login"><p role="status">Cargando el acceso…</p></main>}>
      <StaffLogin config={config} onLogin={setRole} />
    </Suspense>
  );
  return token ? <Panel token={token} onLogout={logout} /> : <Login onLogin={login} />;
}

function Login({ onLogin }: { onLogin: (t: string) => void }) {
  const [value, setValue] = useState('');
  return (
    <main className="login">
      <form onSubmit={(e) => { e.preventDefault(); if (value.trim()) onLogin(value.trim()); }}>
        <Logo />
        <h1>Panel de recepción</h1>
        <label htmlFor="token">Token de sesión</label>
        <textarea id="token" rows={4} value={value} onChange={(e) => setValue(e.target.value)} spellCheck={false} autoComplete="off" required />
        <p className="hint">Entorno de desarrollo. Generá un token con <code>npm run dev:seed</code>.</p>
        <button className="btn primary" type="submit">Ingresar</button>
      </form>
    </main>
  );
}

function Panel({ token, staffRole, onLogout, onUnauthorized = onLogout }: { token: string; staffRole?: string; onLogout: () => void; onUnauthorized?: () => void }) {
  const client = useMemo(() => api(token), [token]);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [clinics, setClinics] = useState<Clinic[] | null>(null);
  const [clinicId, setClinicId] = useState('');
  const [catalogRevision, setCatalogRevision] = useState(0);
  const [error, setError] = useState('');
  const [day, setDay] = useState('');
  const [professionalId, setProfessionalId] = useState('');
  const [booking, setBooking] = useState(false);
  const [version, setVersion] = useState(0);
  const [toast, setToast] = useState('');
  const [view, setView] = useState<View>('agenda');
  const [pending, setPending] = useState(0);
  const role = staffRole ?? peekRole(token);
  const canConfigure = role === 'owner' || role === 'admin_clinic';

  useEffect(() => {
    let alive = true;
    client.clinics().then(({ clinics: items }) => {
      if (!alive) return;
      setClinics(items);
      setClinicId((previous) => items.some((clinic) => clinic.id === previous) ? previous : items[0]?.id ?? '');
    }, (e: Error) => {
      if (!alive) return;
      if (e instanceof ApiError && e.status === 401) return onUnauthorized();
      setError(e.message);
    });
    return () => { alive = false; };
  }, [client, catalogRevision, onUnauthorized]);

  useEffect(() => {
    if (!clinicId) return;
    let active = true;
    client.catalog(clinicId).then((cat) => {
      if (!active) return;
      setCatalog(cat);
      setDay((d) => d || todayIn(cat.clinic.timezone));
    }, (e: Error) => {
      if (!active) return;
      if (e instanceof ApiError && e.status === 401) return onUnauthorized();
      setError(e.message);
    });
    return () => { active = false; };
  }, [client, clinicId, catalogRevision, onUnauthorized]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 6000);
    return () => clearTimeout(t);
  }, [toast]);

  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  const refreshCatalog = useCallback(() => setCatalogRevision((v) => v + 1), []);
  const createdClinic = (id: string) => {
    setClinicId(id);
    setProfessionalId('');
    setDay('');
    setView('settings');
    refreshCatalog();
  };

  // Keep the "waiting for a person" badge fresh while the agenda is showing (the inbox view updates it itself).
  useEffect(() => {
    if (!catalog || view !== 'agenda' || role === 'practitioner') return;
    const tick = () => { if (document.visibilityState === 'visible') client.conversations('HUMAN_PENDING').then((r) => setPending(r.items.length), () => undefined); };
    tick();
    const t = setInterval(tick, 15000);
    return () => clearInterval(t);
  }, [client, catalog, view, role]);

  if (error) return <main className="login"><div><p role="alert" className="alert">{error}</p><button className="btn" onClick={onLogout}>Volver a ingresar</button></div></main>;
  if (clinics?.length === 0 && !clinicId) return <main className="login"><div>
    <Logo /><h1>Configurá tu primera sede</h1>
    {canConfigure ? <NewClinic client={client} onCreated={createdClinic} onUnauthorized={onUnauthorized} /> : <p>Pedile a un administrador que configure una sede para tu cuenta.</p>}
    <button className="btn ghost" onClick={onLogout}>Salir</button>
  </div></main>;
  if (!catalog || catalog.clinic.id !== clinicId) return <main className="login"><p role="status" className="muted">Cargando…</p></main>;
  const tz = catalog.clinic.timezone;
  const canBook = role === 'owner' || role === 'admin_clinic' || role === 'receptionist';
  const canManageStaff = Boolean(staffRole) && (role === 'owner' || role === 'admin_clinic');

  const items: { id: View; label: string; Icon: LucideIcon; show: boolean }[] = [
    { id: 'agenda', label: 'Agenda', Icon: CalendarDays, show: true },
    { id: 'inbox', label: 'Bandeja', Icon: MessagesSquare, show: canBook },
    { id: 'patients', label: 'Pacientes', Icon: UsersRound, show: canBook },
    { id: 'staff', label: 'Equipo', Icon: ShieldCheck, show: canManageStaff },
    { id: 'settings', label: 'Configuración', Icon: Settings, show: canConfigure },
    { id: 'growth', label: 'Gestión', Icon: ChartNoAxesCombined, show: canConfigure },
    { id: 'operations', label: 'Operación', Icon: Activity, show: canConfigure },
  ];

  return (
    <MotionConfig reducedMotion="user"><LazyMotion features={domAnimation} strict>
    <div className="shell">
      <a className="skip" href="#agenda">Saltar al contenido</a>
      <aside className="sidebar">
        <div className="side-top">
          <Logo />
          <div className="clinic">
            <span>Sede</span>
            {clinics && clinics.length > 1 ? <select aria-label="Sede" value={clinicId} onChange={(e) => {
              setClinicId(e.target.value); setProfessionalId(''); setDay(''); setBooking(false);
            }}>{clinics.map((clinic) => <option key={clinic.id} value={clinic.id}>{clinic.name}</option>)}</select> :
              <strong>{catalog.clinic.name}</strong>}
          </div>
        </div>
        <nav className="nav" aria-label="Secciones">
          {items.filter((item) => item.show).map(({ id, label, Icon }) => (
            <button key={id} type="button" className={view === id ? 'on' : ''} aria-current={view === id ? 'page' : undefined} onClick={() => setView(id)}>
              <Icon className="icon" aria-hidden="true" />{label}
              {id === 'inbox' && pending > 0 && <span className="count" aria-label={`${pending} esperando a una persona`}>{pending}</span>}
            </button>
          ))}
        </nav>
        <div className="side-foot">
          <button type="button" onClick={onLogout} aria-label="Salir"><LogOut className="icon" aria-hidden="true" /><span>Salir</span></button>
        </div>
      </aside>
      <div className="content">
        {view === 'agenda' ? (
          <div className="view" key="agenda">
            <header className="page-head">
              <div><h1 className="day-title">{formatDayLong(day)}</h1><p className="muted">Horarios en {tzLabel(tz)}</p></div>
              <div className="toolbar">
                <div className="datenav" role="group" aria-label="Elegir día">
                  <button className="btn square" onClick={() => setDay(addDays(day, -1))} aria-label="Día anterior"><ChevronLeft className="icon" aria-hidden="true" /></button>
                  <input type="date" aria-label="Fecha" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} />
                  <button className="btn square" onClick={() => setDay(addDays(day, 1))} aria-label="Día siguiente"><ChevronRight className="icon" aria-hidden="true" /></button>
                  <button className="btn" onClick={() => setDay(todayIn(tz))}>Hoy</button>
                </div>
                <label className="inline">
                  <span>Profesional</span>
                  <select value={professionalId} onChange={(e) => setProfessionalId(e.target.value)}>
                    <option value="">Todos</option>
                    {catalog.professionals.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </label>
                {canBook && <button className="btn primary" onClick={() => setBooking(true)}><Plus className="icon" aria-hidden="true" />Nuevo turno</button>}
              </div>
            </header>
            <main id="agenda" tabIndex={-1}>
              <Agenda
                client={client} catalog={catalog} day={day} professionalId={professionalId} version={version} canCancel={canBook}
                onUnauthorized={onUnauthorized} onChanged={(msg) => { refresh(); setToast(msg); }}
              />
            </main>
          </div>
        ) : view === 'staff' && role ? <div className="view" key="staff"><StaffAccess role={role} catalog={catalog} /></div> : view === 'settings' ? (
          <div className="view" key="settings">
            <ClinicSettings key={clinicId} client={client} clinicId={clinicId} onSaved={refreshCatalog} onUnauthorized={onUnauthorized} />
            <section className="inbox-main settings-panel" aria-label="Nueva sede">
              <NewClinic client={client} onCreated={createdClinic} onUnauthorized={onUnauthorized} />
            </section>
            <Integrations client={client} timezone={tz} onUnauthorized={onUnauthorized} />
          </div>
        ) : view === 'growth' ? (
          <div className="view" key="growth"><Growth client={client} clinicId={clinicId} services={catalog.services} onUnauthorized={onUnauthorized} /></div>
        ) : view === 'operations' ? (
          <div className="view" key="operations"><Operations client={client} timezone={tz} canSetBudget={role === 'owner'} onUnauthorized={onUnauthorized} /></div>
        ) : view === 'patients' ? (
          <div className="view" key="patients"><Patients client={client} canReview={canConfigure} canExport={role === 'owner'} timezone={tz} onUnauthorized={onUnauthorized} /></div>
        ) : (
          <main id="agenda" tabIndex={-1} className="inbox-main view" key="inbox">
            <h1 className="sr-only">Bandeja de conversaciones</h1>
            <Inbox
              client={client} tz={tz} canAct={canBook} isAdmin={role === 'owner' || role === 'admin_clinic'}
              onUnauthorized={onUnauthorized} onPendingCount={setPending}
            />
          </main>
        )}
      </div>
      {booking && (
        <BookingDialog
          client={client} catalog={catalog} initialDay={day} onClose={() => setBooking(false)} onUnauthorized={onUnauthorized}
          onBooked={(msg, bookedDay) => { setBooking(false); setDay(bookedDay); refresh(); setToast(msg); }}
        />
      )}
      <div className="toast-region" role="status" aria-live="polite">
        <AnimatePresence>
          {toast && <m.p key={toast} className="toast" initial={{ opacity: 0, y: 12, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8 }} transition={{ type: 'spring', duration: 0.35, bounce: 0.15 }}>{toast}</m.p>}
        </AnimatePresence>
      </div>
    </div>
    </LazyMotion></MotionConfig>
  );
}
