import { useCallback, useEffect, useState } from 'react';
import { CalendarClock, StickyNote } from 'lucide-react';
import { ApiError, type Api, type PatientProfileData } from './api.ts';
import { formatDateTimeLong } from './time.ts';
import { EmptyState, STATUS_LABEL, initials } from './ui.tsx';

const TONE: Record<string, string> = { CONFIRMED: 'info', IN_PROGRESS: 'info', COMPLETED: 'ok', NO_SHOW: 'warn', CANCELLED: 'muted' };

/** Administrative profile: appointment history, notes and tags. Notes are never clinical (stated on screen). */
export function PatientProfile({ client, patientId, timezone, onUnauthorized }: { client: Api; patientId: string; timezone: string; onUnauthorized: () => void }) {
  const [profile, setProfile] = useState<PatientProfileData | null>(null);
  const [note, setNote] = useState('');
  const [tags, setTags] = useState('');
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);

  const fail = useCallback((e: unknown) => {
    if (e instanceof ApiError && e.status === 401) return onUnauthorized();
    setError((e as Error).message);
  }, [onUnauthorized]);

  useEffect(() => {
    let active = true;
    client.profile(patientId).then((p) => { if (active) { setProfile(p); setTags(p.tags.join(', ')); } }, (e) => { if (active) fail(e); });
    return () => { active = false; };
  }, [client, patientId, revision, fail]);

  const run = async (action: () => Promise<unknown>) => {
    setError('');
    try { await action(); setRevision((v) => v + 1); } catch (e) { fail(e); }
  };

  if (!profile) return error ? <p className="alert" role="alert">{error}</p> : <div className="skeleton-block short" role="status" aria-label="Cargando ficha" />;
  const savedTags = profile.tags.join(', ');
  return (
    <section className="profile card" aria-label={`Ficha de ${profile.fullName}`}>
      <header className="profile-head">
        <span className="avatar lg" aria-hidden="true">{initials(profile.fullName)}</span>
        <div className="grow">
          <h2>{profile.fullName}</h2>
          <p className="muted">{profile.phone}{profile.optOut ? ' · no recibe envíos automáticos' : ''}</p>
        </div>
        {profile.tags.length > 0 && <div className="tag-list" role="group" aria-label="Etiquetas">
          {profile.tags.map((t) => <span key={t} className="tag">{t}</span>)}
        </div>}
      </header>
      {error && <p className="alert" role="alert">{error}</p>}

      <div className="profile-grid">
        <div className="profile-col">
          <h3><CalendarClock className="icon" aria-hidden="true" />Turnos</h3>
          {profile.appointments.length === 0 ? <EmptyState icon={CalendarClock} title="Sin turnos">Todavía no tiene turnos registrados.</EmptyState> : (
            <ol className="timeline">
              {profile.appointments.map((a) => (
                <li key={a.id}>
                  <span className="timeline-dot" aria-hidden="true" />
                  <div>
                    <strong>{a.service}</strong>
                    <span className="muted">{formatDateTimeLong(a.startsAt, timezone)} · {a.professional}</span>
                  </div>
                  <span className={`tag ${TONE[a.status] ?? 'muted'}`}>{STATUS_LABEL[a.status] ?? a.status}</span>
                </li>
              ))}
            </ol>
          )}
        </div>

        <div className="profile-col">
          <h3><StickyNote className="icon" aria-hidden="true" />Notas administrativas</h3>
          <p className="hint">Solo preferencias de contacto y trato. No escribas datos clínicos.</p>
          {profile.notes.length > 0 && (
            <ul className="notes">
              {profile.notes.map((n) => <li key={n.id}><p>{n.body}</p><time className="muted" dateTime={n.createdAt}>{formatDateTimeLong(n.createdAt, timezone)}</time></li>)}
            </ul>
          )}
          <label>Nueva nota <textarea value={note} rows={2} maxLength={500} onChange={(e) => setNote(e.target.value)} /></label>
          <div className="row end"><button type="button" className="btn primary sm" disabled={!note.trim()} onClick={() => void run(async () => { await client.addNote(patientId, note); setNote(''); })}>Agregar nota</button></div>
          <label>Etiquetas (separadas por coma) <input value={tags} maxLength={260} placeholder="vip, ortodoncia" onChange={(e) => setTags(e.target.value)} /></label>
          <div className="row end"><button type="button" className="btn sm" disabled={tags.trim() === savedTags}
            onClick={() => void run(() => client.setTags(patientId, tags.split(',').map((t) => t.trim()).filter(Boolean)))}>Guardar etiquetas</button></div>
        </div>
      </div>
    </section>
  );
}
