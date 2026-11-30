import { useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, type Api, type AgendaItem, type Catalog, type Slot } from './api.ts';
import { Alert, Dialog, STATUS_LABEL, initials } from './ui.tsx';
import { addDays, dayRange, formatDateTimeLong, formatTime, minutesOfDay, todayIn } from './time.ts';

const HOUR_PX = 72;
const LEGEND: [string, string][] = [
  ['CONFIRMED', 'var(--accent)'], ['IN_PROGRESS', 'var(--info)'], ['COMPLETED', 'var(--muted)'], ['NO_SHOW', 'var(--warn)'], ['CANCELLED', 'var(--line-strong)'],
];

interface Props {
  client: Api; catalog: Catalog; day: string; professionalId: string; version: number; canCancel: boolean;
  onUnauthorized: () => void; onChanged: (message: string) => void;
}

export function Agenda({ client, catalog, day, professionalId, version, canCancel, onUnauthorized, onChanged }: Props) {
  const tz = catalog.clinic.timezone;
  const [items, setItems] = useState<AgendaItem[] | null>(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<AgendaItem | null>(null);

  useEffect(() => {
    if (!day) return;
    const ctl = new AbortController();
    setItems(null); setError('');
    const { from, to } = dayRange(day, tz);
    client.agenda(catalog.clinic.id, from, to, ctl.signal).then(
      (r) => setItems(r.items),
      (e: Error) => {
        if (e.name === 'AbortError') return;
        if (e instanceof ApiError && e.status === 401) return onUnauthorized();
        setError(e.message);
      },
    );
    return () => ctl.abort();
  }, [client, catalog.clinic.id, day, tz, version, onUnauthorized]);

  const listed = new Map(catalog.professionals.map((p) => [p.id, p]));
  for (const item of items ?? []) {
    if (!listed.has(item.professionalId)) listed.set(item.professionalId, { id: item.professionalId, name: item.professionalName, specialty: 'Inactivo', serviceIds: [] });
  }
  const columns = [...listed.values()].filter((p) => !professionalId || p.id === professionalId);
  const { startHour, endHour } = useMemo(() => {
    let s = 8; let e = 20;
    for (const i of items ?? []) {
      s = Math.min(s, Math.floor(minutesOfDay(i.startsAt, tz) / 60));
      const end = minutesOfDay(i.endsAt, tz);
      e = Math.max(e, Math.ceil((end === 0 ? 1440 : end) / 60));
    }
    return { startHour: s, endHour: e };
  }, [items, tz]);

  if (error) return <Alert>{error}</Alert>;
  if (!items) return (
    <div className="agenda-skeleton" aria-busy="true">
      <p role="status" className="sr-only">Cargando agenda…</p>
      {[0, 1, 2, 3].map((n) => <div key={n} className="skeleton" style={{ opacity: 1 - n * 0.2 }} />)}
    </div>
  );

  const active = items.filter((i) => i.status !== 'CANCELLED');
  const hours = Array.from({ length: endHour - startHour }, (_, i) => startHour + i);
  const nowMinutes = day === todayIn(tz) ? minutesOfDay(new Date().toISOString(), tz) : -1;
  const nowTop = nowMinutes >= startHour * 60 && nowMinutes < endHour * 60 ? ((nowMinutes - startHour * 60) / 60) * HOUR_PX : null;

  return (
    <>
      {active.length === 0 && <p className="empty">No hay turnos para este día.</p>}
      <ul className="legend" aria-label="Referencias de color">
        {LEGEND.map(([status, tone]) => <li key={status}><span className="dot" style={{ background: tone }} aria-hidden="true" />{STATUS_LABEL[status]}</li>)}
      </ul>
      <div className="grid-scroll">
        <div className="grid" style={{ gridTemplateColumns: `4rem repeat(${columns.length}, minmax(15rem, 1fr))` }}>
          <div className="corner" />
          {columns.map((p) => (
            <div key={p.id} className="col-head"><span className="avatar" aria-hidden="true">{initials(p.name)}</span><span><strong>{p.name}</strong><span className="muted">{p.specialty}</span></span></div>
          ))}
          <div className="hours" style={{ height: hours.length * HOUR_PX }}>
            {hours.map((h) => <span key={h} style={{ top: (h - startHour) * HOUR_PX }}>{String(h).padStart(2, '0')}:00</span>)}
          </div>
          {columns.map((p) => (
            <div key={p.id} className="col" style={{ height: hours.length * HOUR_PX, ['--hour' as string]: `${HOUR_PX}px` }}>
              {nowTop !== null && <div className="now-line" style={{ top: nowTop }} aria-hidden="true" />}
              {items.filter((i) => i.professionalId === p.id).map((i) => {
                const top = ((minutesOfDay(i.startsAt, tz) - startHour * 60) / 60) * HOUR_PX;
                const mins = Math.max(15, (new Date(i.endsAt).getTime() - new Date(i.startsAt).getTime()) / 60_000);
                return (
                  <button
                    key={i.id} type="button" className={`appt status-${i.status.toLowerCase()}${mins <= 30 ? ' short' : ''}`}
                    style={{ top: top + 1, height: Math.max(30, (mins / 60) * HOUR_PX - 3) }}
                    onClick={() => setSelected(i)}
                    aria-label={`${formatTime(i.startsAt, tz)} a ${formatTime(i.endsAt, tz)}, ${i.patientName}, ${i.serviceName}, ${STATUS_LABEL[i.status] ?? i.status}`}
                  >
                    <span className="appt-time"><span className="dot" aria-hidden="true" />{formatTime(i.startsAt, tz)}–{formatTime(i.endsAt, tz)}</span>
                    <span className="appt-name">{i.patientName}</span>
                    {mins >= 30 && <span className="appt-meta">{i.serviceName}{i.status !== 'CONFIRMED' ? ` · ${STATUS_LABEL[i.status] ?? i.status}` : ''}</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>
      {selected && (
        <AppointmentDialog
          client={client} clinicId={catalog.clinic.id} item={selected} tz={tz} professionalName={selected.professionalName}
          canCancel={canCancel} onClose={() => setSelected(null)} onUnauthorized={onUnauthorized}
          onCancelled={(msg) => { setSelected(null); onChanged(msg); }}
        />
      )}
    </>
  );
}

function AppointmentDialog({ client, clinicId, item, tz, professionalName, canCancel, onClose, onUnauthorized, onCancelled }: {
  client: Api; clinicId: string; item: AgendaItem; tz: string; professionalName: string; canCancel: boolean;
  onClose: () => void; onUnauthorized: () => void; onCancelled: (message: string) => void;
}) {
  const [asking, setAsking] = useState(false);
  const [moving, setMoving] = useState(false);
  const [moveDay, setMoveDay] = useState(() => addDays(todayIn(tz), 1));
  const [slots, setSlots] = useState<Slot[] | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const cancelButton = useRef<HTMLButtonElement>(null);
  const returnToCancel = useRef(false);
  useEffect(() => {
    if (!asking && returnToCancel.current) {
      returnToCancel.current = false;
      cancelButton.current?.focus();
    }
  }, [asking]);

  useEffect(() => {
    if (!moving || !moveDay) return;
    const ctl = new AbortController();
    setSlots(null);
    const { from, to } = dayRange(moveDay, tz);
    client.availability(clinicId, item.serviceId, from, to, item.professionalId, ctl.signal).then((r) => setSlots(r.slots), (e: Error) => {
      if (e.name !== 'AbortError') { setError(e.message); setSlots([]); }
    });
    return () => ctl.abort();
  }, [client, clinicId, item.serviceId, item.professionalId, moving, moveDay, tz]);

  async function moveTo(slot: Slot) {
    setBusy(true); setError('');
    try {
      const hold = await client.hold(slot.professionalId, item.serviceId, slot.startsAt);
      await client.reschedule(item.id, hold.holdId, hold.confirmationToken);
      onCancelled(`Turno de ${item.patientName} reprogramado.`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return onUnauthorized();
      setError((e as Error).message); setBusy(false);
    }
  }

  async function cancel() {
    setBusy(true); setError('');
    try {
      await client.cancel(item.id, reason.trim() || undefined);
      onCancelled(`Turno de ${item.patientName} cancelado.`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return onUnauthorized();
      setError((e as Error).message); setBusy(false);
    }
  }

  async function attendance(status: 'IN_PROGRESS' | 'COMPLETED' | 'NO_SHOW') {
    setBusy(true); setError('');
    try {
      await client.attendance(item.id, status);
      onCancelled(`El turno quedó como «${STATUS_LABEL[status]}».`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return onUnauthorized();
      setError((e as Error).message); setBusy(false);
    }
  }

  return (
    <Dialog title="Detalle del turno" onClose={onClose}>
      <dl className="details">
        <dt>Paciente</dt><dd>{item.patientName}</dd>
        <dt>Teléfono</dt><dd>{item.patientPhone}</dd>
        <dt>Práctica</dt><dd>{item.serviceName}</dd>
        <dt>Profesional</dt><dd>{professionalName}</dd>
        <dt>Cuándo</dt><dd>{formatDateTimeLong(item.startsAt, tz)} a {formatTime(item.endsAt, tz)}</dd>
        <dt>Estado</dt><dd>{STATUS_LABEL[item.status] ?? item.status}</dd>
      </dl>
      {error && <Alert>{error}</Alert>}
      {canCancel && !asking && (item.status === 'CONFIRMED' || item.status === 'IN_PROGRESS') && (
        <div className="row" role="group" aria-label="Asistencia">
          {item.status === 'CONFIRMED' && <>
            <button type="button" className="btn" disabled={busy} onClick={() => void attendance('IN_PROGRESS')}>Iniciar atención</button>
            <button type="button" className="btn" disabled={busy} onClick={() => void attendance('NO_SHOW')}>Marcar inasistencia</button>
          </>}
          <button type="button" className="btn" disabled={busy} onClick={() => void attendance('COMPLETED')}>Marcar atendido</button>
        </div>
      )}
      {canCancel && item.status === 'CONFIRMED' && !asking && !moving && (
        <div className="row end"><button type="button" className="btn" onClick={() => setMoving(true)}>Reprogramar…</button></div>
      )}
      {moving && (
        <div className="stack">
          <p><strong>Elegí el nuevo horario.</strong> El turno actual se libera recién cuando el nuevo queda confirmado.</p>
          <label>Día <input type="date" value={moveDay} min={todayIn(tz)} onChange={(e) => setMoveDay(e.target.value)} /></label>
          {slots === null ? <p role="status" className="muted">Buscando horarios…</p> : slots.length === 0 ? <p>No hay horarios libres ese día.</p> : (
            <div className="row" role="group" aria-label="Horarios disponibles">
              {slots.map((s) => <button key={s.startsAt} type="button" className="btn" disabled={busy} onClick={() => void moveTo(s)}>{formatTime(s.startsAt, tz)}</button>)}
            </div>
          )}
          <div className="row end"><button type="button" className="btn" onClick={() => setMoving(false)} disabled={busy}>Volver</button></div>
        </div>
      )}
      {canCancel && item.status === 'CONFIRMED' && !asking && !moving && (
        <div className="row end"><button ref={cancelButton} type="button" className="btn danger-outline" onClick={() => setAsking(true)}>Cancelar turno…</button></div>
      )}
      {asking && (
        <form onSubmit={(e) => { e.preventDefault(); void cancel(); }} className="stack">
          <p><strong>¿Cancelar este turno?</strong> El horario vuelve a quedar disponible. Esta acción queda registrada.</p>
          <label htmlFor="reason">Motivo (opcional)</label>
          <input id="reason" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} autoFocus />
          <div className="row end">
            <button type="button" className="btn" onClick={() => { returnToCancel.current = true; setAsking(false); }} disabled={busy}>Volver</button>
            <button type="submit" className="btn danger" disabled={busy}>{busy ? 'Cancelando…' : 'Sí, cancelar turno'}</button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
