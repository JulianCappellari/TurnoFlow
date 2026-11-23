import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, type AdminSettings, type Api, type BlockKind, type WeeklyRule } from './api.ts';
import { formatDateTimeLong } from './time.ts';

const days = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
const blockLabels: Record<BlockKind, string> = { BLOCK: 'Bloqueo', ABSENCE: 'Ausencia', HOLIDAY: 'Feriado' };
const clock = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
const clockMinute = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
const text = (form: FormData, name: string) => String(form.get(name) ?? '').trim();
type EditableRule = Omit<WeeklyRule, 'endMinute'> & { end: string };

export function NewClinic({ client, onCreated, onUnauthorized }: { client: Api; onCreated: (id: string) => void; onUnauthorized: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const create = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try { onCreated((await client.createClinic(text(fields, 'name'), text(fields, 'timezone'))).id); }
    catch (e) {
      if (e instanceof ApiError && e.status === 401) return onUnauthorized();
      setError((e as Error).message);
    } finally { setBusy(false); }
  };
  return <form onSubmit={(event) => void create(event)}>
    <fieldset disabled={busy}>
      <legend>Agregar sede</legend>
      {error && <p className="alert" role="alert">{error}</p>}
      <div className="fields">
        <label>Nombre de la nueva sede <input name="name" required minLength={2} maxLength={120} /></label>
        <label>Zona horaria (IANA) <input name="timezone" defaultValue="America/Argentina/Buenos_Aires" required maxLength={80} /></label>
      </div>
      <button className="btn primary" type="submit">Crear sede</button>
    </fieldset>
  </form>;
}

export function ClinicSettings({ client, clinicId, onSaved, onUnauthorized }: {
  client: Api; clinicId: string; onSaved: () => void; onUnauthorized: () => void;
}) {
  const [data, setData] = useState<AdminSettings | null>(null);
  const [revision, setRevision] = useState(0);
  const [serviceId, setServiceId] = useState('');
  const [profId, setProfId] = useState('');
  const [scheduleId, setScheduleId] = useState('');
  const [rules, setRules] = useState<EditableRule[] | null>(null);
  const [affected, setAffected] = useState<{ id: string; startsAt: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [removeId, setRemoveId] = useState('');
  const [address, setAddress] = useState<Awaited<ReturnType<Api['agentAddress']>> | null>(null);

  useEffect(() => {
    let active = true;
    Promise.all([client.settings(clinicId), client.agentAddress(clinicId)]).then(([settings, fact]) => {
      if (active) { setData(settings); setAddress(fact); }
    }, (e: Error) => {
      if (!active) return;
      if (e instanceof ApiError && e.status === 401) return onUnauthorized();
      setError(e.message);
    });
    return () => { active = false; };
  }, [client, clinicId, onUnauthorized]);

  const run = async (action: () => Promise<void>, success = '') => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await action();
      if (success) {
        setData(await client.settings(clinicId));
        setRevision((v) => v + 1);
        onSaved();
        setNotice(success);
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return onUnauthorized();
      setError((e as Error).message);
    } finally { setBusy(false); }
  };

  const submit = (event: FormEvent<HTMLFormElement>, action: (values: FormData) => Promise<void>, success: string) => {
    event.preventDefault();
    setAffected([]);
    const fields = new FormData(event.currentTarget);
    void run(() => action(fields), success);
  };

  const professional = data?.professionals.find((p) => p.id === profId);
  const service = data?.services.find((s) => s.id === serviceId);

  return (
    <main id="agenda" tabIndex={-1} className="inbox-main settings-panel">
      <h1>Configuración de la sede</h1>
      {error && <p className="alert" role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!data && !error && <p role="status">Cargando configuración…</p>}
      {data && <>
        <form key={`settings-${revision}`} onSubmit={(e) => submit(e, async (f) => {
          await client.saveSettings(clinicId, { name: text(f, 'name'), timezone: text(f, 'timezone'),
            bookingMinNoticeMin: Number(f.get('bookingMinNoticeMin')), cancellationNoticeMin: Number(f.get('cancellationNoticeMin')),
            holdTtlMin: Number(f.get('holdTtlMin')), slotStepMin: Number(f.get('slotStepMin')), maxBookingHorizonDays: Number(f.get('maxBookingHorizonDays')) });
        }, 'Guardaste la configuración de la sede.')}>
          <fieldset disabled={busy}>
            <legend>Sede y reglas de reserva</legend>
            <div className="fields">
              <label>Nombre <input name="name" defaultValue={data.clinic.name} required maxLength={120} /></label>
              <label>Zona horaria (IANA) <input name="timezone" defaultValue={data.clinic.timezone} required maxLength={80} /></label>
              {([
                ['bookingMinNoticeMin', 'Anticipación mínima (min)', 0, 43200],
                ['cancellationNoticeMin', 'Aviso para cancelar (min)', 0, 43200],
                ['holdTtlMin', 'Reserva temporal (min)', 1, 120],
                ['maxBookingHorizonDays', 'Horizonte de reserva (días)', 1, 365],
              ] as const).map(([key, label, min, max]) => <label key={key}>{label}
                <input name={key} type="number" min={min} max={max} required defaultValue={data.clinic[key]} /></label>)}
              <label>Intervalo de turnos (min) <select name="slotStepMin" defaultValue={data.clinic.slotStepMin}>
                {[5, 10, 15, 20, 30, 60].map((n) => <option key={n}>{n}</option>)}
              </select></label>
            </div>
            <button className="btn primary" type="submit">Guardar sede</button>
          </fieldset>
        </form>

        {address && <form key={address.draft?.id ?? address.published?.id ?? 'address'} onSubmit={(e) => submit(e, async (f) => {
          await client.saveAgentAddress(clinicId, text(f, 'address'));
          setAddress(await client.agentAddress(clinicId));
        }, 'Guardaste el borrador de la dirección.')}>
          <fieldset disabled={busy}>
            <legend>Dirección que puede compartir el asistente</legend>
            <p className="muted">{address.published ? `Publicada: ${address.published.body}` : 'No hay una dirección publicada.'}</p>
            <label>Dirección pública <input name="address" defaultValue={address.draft?.body ?? address.published?.body ?? ''} minLength={2} maxLength={240} required /></label>
            <button className="btn" type="submit">Guardar borrador</button>
            {address.draft && <>
              <p>Borrador para aprobar: {address.draft.body}</p>
              <button className="btn primary" type="button" onClick={() => void run(async () => {
                await client.publishAgentAddress(clinicId, address.draft!.id);
                setAddress(await client.agentAddress(clinicId));
              }, 'Publicaste la dirección de la sede.')}>Publicar dirección</button>
            </>}
            {address.published && <button className="btn" type="button" onClick={() => void run(async () => {
              await client.withdrawAgentAddress(clinicId, address.published!.id);
              setAddress(await client.agentAddress(clinicId));
            }, 'Retiraste la dirección publicada.')}>Retirar dirección</button>}
          </fieldset>
        </form>}

        <form key={`service-${serviceId}-${revision}`} onSubmit={(e) => submit(e, async (f) => {
          const saved = await client.saveService(serviceId, { name: text(f, 'name'), durationMin: Number(f.get('duration')),
            bufferMin: Number(f.get('buffer')), active: text(f, 'active') === 'active' });
          setServiceId(saved.id);
        }, 'Guardaste la prestación.')}>
          <fieldset disabled={busy}>
            <legend>Prestaciones</legend>
            <label>Prestación <select value={serviceId} onChange={(e) => setServiceId(e.target.value)}>
              <option value="">Nueva prestación</option>{data.services.map((s) => <option key={s.id} value={s.id}>{s.name}{s.active ? '' : ' (inactiva)'}</option>)}
            </select></label>
            <div className="fields">
              <label>Nombre <input name="name" defaultValue={service?.name ?? ''} required maxLength={120} /></label>
              <label>Duración (min) <input name="duration" type="number" min={1} max={1440} required defaultValue={service?.durationMin ?? 30} /></label>
              <label>Pausa posterior (min) <input name="buffer" type="number" min={0} max={1440} required defaultValue={service?.bufferMin ?? 0} /></label>
            </div>
            <label>Estado <select name="active" defaultValue={service?.active === false ? 'inactive' : 'active'}>
              <option value="active">Activa</option><option value="inactive">Inactiva</option>
            </select></label>
            <button className="btn primary" type="submit">Guardar prestación</button>
          </fieldset>
        </form>

        <form key={`prof-${profId}-${revision}`} onSubmit={(e) => submit(e, async (f) => {
          const saved = await client.saveProfessional(clinicId, profId, { name: text(f, 'name'), specialty: text(f, 'specialty') || null,
            active: text(f, 'active') === 'active', serviceIds: f.getAll('serviceIds').map(String) });
          setProfId(saved.id);
        }, 'Guardaste el profesional.')}>
          <fieldset disabled={busy}>
            <legend>Profesionales</legend>
            <label>Profesional <select value={profId} onChange={(e) => setProfId(e.target.value)}>
              <option value="">Nuevo profesional</option>{data.professionals.map((p) => <option key={p.id} value={p.id}>{p.name}{p.active ? '' : ' (inactivo)'}</option>)}
            </select></label>
            <div className="fields">
              <label>Nombre <input name="name" defaultValue={professional?.name ?? ''} required maxLength={120} /></label>
              <label>Especialidad <input name="specialty" defaultValue={professional?.specialty ?? ''} maxLength={120} /></label>
              <label>Estado <select name="active" defaultValue={professional?.active === false ? 'inactive' : 'active'}>
                <option value="active">Activo</option><option value="inactive">Inactivo</option>
              </select></label>
            </div>
            <label>Prestaciones habilitadas <select name="serviceIds" multiple size={Math.min(6, Math.max(2, data.services.length))} defaultValue={professional?.serviceIds ?? []}>
              {data.services.map((s) => <option key={s.id} value={s.id}>{s.name}{s.active ? '' : ' (inactiva)'}</option>)}
            </select></label>
            <button className="btn primary" type="submit">Guardar profesional</button>
          </fieldset>
        </form>

        <form onSubmit={(e) => submit(e, async (f) => {
          const saved = (rules ?? []).map((_, i) => ({ weekday: Number(f.get(`day-${i}`)),
            startMinute: clockMinute(text(f, `start-${i}`)), endMinute: clockMinute(text(f, `end-${i}`)) }));
          setAffected((await client.replaceWeekly(scheduleId, saved)).affectedAppointments);
        }, 'Guardaste el horario semanal.')}>
          <fieldset disabled={busy}>
            <legend>Horario semanal</legend>
            <label>Profesional <select value={scheduleId} onChange={(e) => {
              const id = e.target.value;
              setScheduleId(id);
              setRules(null);
              if (id) void run(async () => setRules((await client.weekly(id)).rules.map(({ endMinute, ...rule }) => ({ ...rule, end: clock(endMinute) }))));
            }}>
              <option value="">Elegí un profesional</option>{data.professionals.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select></label>
            {rules && <>
              {rules.map((r, i) => <div className="fields" key={`${scheduleId}-${i}`}>
                <label>Día <select name={`day-${i}`} value={r.weekday} onChange={(e) => setRules(rules.map((rule, j) => j === i ? { ...rule, weekday: Number(e.target.value) } : rule))}>
                  {days.map((day, j) => <option key={day} value={j + 1}>{day}</option>)}
                </select></label>
                <label>Desde <input name={`start-${i}`} type="time" value={clock(r.startMinute)} required onChange={(e) => {
                  if (e.target.value) setRules(rules.map((rule, j) => j === i ? { ...rule, startMinute: clockMinute(e.target.value) } : rule));
                }} /></label>
                <label>Hasta <input name={`end-${i}`} value={r.end} placeholder="HH:MM" pattern="(?:[01][0-9]|2[0-3]):[0-5][0-9]|24:00" required
                  onChange={(e) => setRules(rules.map((rule, j) => j === i ? { ...rule, end: e.target.value } : rule))} /></label>
                <button className="btn" type="button" onClick={() => setRules(rules.filter((_, j) => j !== i))}>Quitar tramo</button>
              </div>)}
              <button className="btn" type="button" disabled={rules.length >= 100} onClick={() => setRules([...rules, { weekday: 1, startMinute: 540, end: '13:00' }])}>Agregar tramo</button>
              <button className="btn primary" type="submit">Guardar horario</button>
            </>}
          </fieldset>
        </form>

        <form onSubmit={(e) => submit(e, async (f) => {
          const result = await client.block(clinicId, { kind: text(f, 'kind') as BlockKind, professionalId: text(f, 'professional') || undefined,
            startsLocal: text(f, 'start'), endsLocal: text(f, 'end') });
          setAffected(result.affectedAppointments);
        }, 'Guardaste el bloqueo de agenda.')}>
          <fieldset disabled={busy}>
            <legend>Feriados, ausencias y bloqueos</legend>
            <p className="muted">Horarios en {data.clinic.timezone}.</p>
            <div className="fields">
              <label>Tipo <select name="kind">{Object.entries(blockLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
              <label>Agenda <select name="professional"><option value="">Toda la sede</option>{data.professionals.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
              <label>Desde <input type="datetime-local" name="start" required /></label>
              <label>Hasta <input type="datetime-local" name="end" required /></label>
            </div>
            <button className="btn primary" type="submit">Crear bloqueo</button>
          </fieldset>
        </form>
        {affected.length > 0 && <section role="status"><h2>Turnos que requieren revisión</h2>
          <p>Revisalos en la agenda para acordar cambios con cada paciente.</p>
          <ul>{affected.map((a) => <li key={a.id}>{formatDateTimeLong(a.startsAt, data.clinic.timezone)}</li>)}</ul></section>}
        {data.exceptions.length > 0 && <section><h2>Bloqueos vigentes y futuros</h2>
          <ul>{data.exceptions.map((b) => <li key={b.id}>
            {blockLabels[b.kind]} · {b.professionalId ? data.professionals.find((p) => p.id === b.professionalId)?.name : 'Toda la sede'} · {' '}
            {formatDateTimeLong(b.startsAt, data.clinic.timezone)} a {formatDateTimeLong(b.endsAt, data.clinic.timezone)}{' '}
            {removeId === b.id ? <>
              <button type="button" className="btn danger" disabled={busy} onClick={() => void run(async () => {
                await client.removeBlock(clinicId, b.id); setRemoveId('');
              }, 'Quitaste el bloqueo.')}>Confirmar</button>{' '}
              <button type="button" className="btn" disabled={busy} onClick={() => setRemoveId('')}>Cancelar</button>
            </> : <button type="button" className="btn" disabled={busy} onClick={() => setRemoveId(b.id)}>Quitar bloqueo</button>}
          </li>)}</ul></section>}
      </>}
    </main>
  );
}
