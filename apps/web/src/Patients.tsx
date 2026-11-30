import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, type Api, type Patient, type PrivacyRequest, type PrivacyRequestType, type WhatsAppConsent } from './api.ts';
import { formatDateTimeLong } from './time.ts';
import { PatientProfile } from './PatientProfile.tsx';

const requestLabels: Record<PrivacyRequestType, string> = { ACCESS: 'Acceso', RECTIFICATION: 'Rectificación', ERASURE: 'Supresión', EXPORT: 'Exportación' };
const consentSources = { IN_PERSON: 'En persona', WRITTEN: 'Por escrito', INBOUND_WHATSAPP: 'Por WhatsApp' };

function download(file: Blob, filename: string) {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function Patients({ client, canReview, canExport, timezone, onUnauthorized }: {
  client: Api; canReview: boolean; canExport: boolean; timezone: string; onUnauthorized: () => void;
}) {
  const [items, setItems] = useState<Patient[] | null>(null);
  const [selected, setSelected] = useState<Patient | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [requests, setRequests] = useState<PrivacyRequest[] | null>(null);
  const [revision, setRevision] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [preference, setPreference] = useState<(WhatsAppConsent & { patientId: string }) | null>(null);
  const patientId = selected?.id;
  useEffect(() => {
    if (!canReview || !patientId) return;
    const controller = new AbortController();
    client.whatsappConsent(patientId, controller.signal).then((consent) => {
      if (!controller.signal.aborted) setPreference({ patientId, ...consent });
    }, (e: Error) => {
      if (controller.signal.aborted) return;
      if (e instanceof ApiError && e.status === 401) return onUnauthorized();
      setError(e.message);
    });
    return () => controller.abort();
  }, [client, canReview, patientId, onUnauthorized]);
  useEffect(() => {
    if (!canReview) return;
    let active = true;
    client.privacyRequests().then((r) => { if (active) setRequests(r.requests); }, (e: Error) => {
      if (!active) return;
      if (e instanceof ApiError && e.status === 401) return onUnauthorized();
      setError(e.message);
    });
    return () => { active = false; };
  }, [client, canReview, revision, onUnauthorized]);
  const run = async (event: FormEvent<HTMLFormElement>, handler: (fields: FormData) => Promise<void>) => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setError('');
    setNotice('');
    setBusy(true);
    try { await handler(fields); }
    catch (e) {
      if (e instanceof ApiError && e.status === 401) return onUnauthorized();
      setError((e as Error).message);
    } finally { setBusy(false); }
  };

  return (
    <main id="agenda" tabIndex={-1} className="inbox-main settings-panel">
      <h1>Pacientes</h1>
      {error && <p className="alert" role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <form onSubmit={(e) => void run(e, async (f) => {
        setSelected(null);
        setItems((await client.searchPatients(String(f.get('q')).trim())).patients);
      })}>
        <fieldset disabled={busy}>
          <legend>Buscar pacientes</legend>
          <label>Nombre o teléfono <input name="q" minLength={2} maxLength={80} required /></label>
          <button className="btn primary" type="submit">Buscar</button>
        </fieldset>
      </form>
      {items?.length === 0 && <p role="status">No encontramos pacientes con esa búsqueda.</p>}
      {items?.length ? <ul className="results">{items.map((p) => <li key={p.id}>
        <button type="button" disabled={busy} onClick={() => setSelected(p)}><strong>{p.fullName}</strong><span>{p.phone}</span></button>
      </li>)}</ul> : null}
      {selected && <PatientProfile key={`profile-${selected.id}`} client={client} patientId={selected.id} timezone={timezone} onUnauthorized={onUnauthorized} />}
      {selected && <form key={selected.id} onSubmit={(e) => void run(e, async (f) => {
        const updated = await client.updatePatientName(selected.id, String(f.get('name')));
        setItems(items?.map((p) => p.id === updated.id ? updated : p) ?? null);
        setSelected(null);
        setNotice('Se actualizó el nombre del paciente.');
      })}>
        <fieldset disabled={busy}>
          <legend>Rectificar nombre</legend>
          <label>Nombre y apellido <input name="name" defaultValue={selected.fullName} minLength={2} maxLength={120} required /></label>
          <button className="btn primary" type="submit">Guardar nombre</button>
          <button className="btn" type="button" onClick={() => setSelected(null)}>Cancelar</button>
        </fieldset>
      </form>}
      {canReview && selected && preference?.patientId === selected.id && <fieldset disabled={busy} key={`whatsapp-${selected.id}`}>
        <legend>Contacto por WhatsApp</legend>
        <p>{preference.optOut ? 'Baja registrada.' : preference.granted ? 'Contacto autorizado.' : 'Sin autorización para iniciar mensajes.'}
          {preference.recordedAt && ` · ${formatDateTimeLong(preference.recordedAt, timezone)}`}
        </p>
        {!preference.granted && <form className="stack" onSubmit={(e) => void run(e, async (fields) => {
          await client.grantWhatsAppConsent(selected.id, String(fields.get('source')));
          setPreference({ patientId: selected.id, ...await client.whatsappConsent(selected.id) });
          setNotice('Registraste la autorización de contacto.');
        })}>
          <label className="field">Medio de autorización <select name="source" defaultValue="" required>
            <option value="" disabled>Elegí un medio</option>
            {Object.entries(consentSources).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
          </select></label>
          <label className="inline"><input type="checkbox" required /> El paciente autorizó expresamente los avisos de la clínica por WhatsApp.</label>
          <div><button className="btn primary" type="submit">Registrar autorización</button></div>
        </form>}
        {!preference.optOut && <form onSubmit={(e) => void run(e, async () => {
          await client.updateOptOut(selected.id, true);
          setPreference({ patientId: selected.id, ...await client.whatsappConsent(selected.id) });
          setNotice('Registraste la baja de envíos automáticos.');
        })}>
          <button className="btn" type="submit">Registrar baja</button>
        </form>}
      </fieldset>}
      {selected && <form onSubmit={(e) => void run(e, async (f) => {
        await client.requestPrivacy(selected.id, String(f.get('kind')) as PrivacyRequestType);
        setNotice('Registraste la solicitud para revisión.');
        setRevision((v) => v + 1);
      })}>
        <fieldset disabled={busy}>
          <legend>Registrar solicitud de privacidad</legend>
          <label>Tipo de solicitud <select name="kind">{Object.entries(requestLabels).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}</select></label>
          <button className="btn primary" type="submit">Registrar solicitud</button>
        </fieldset>
      </form>}
      <form onSubmit={(e) => {
        const form = e.currentTarget;
        void run(e, async (f) => {
          const created = await client.createPatient(String(f.get('name')), String(f.get('phone')));
          setItems([created]);
          setSelected(null);
          setNotice('Agregaste un paciente.');
          form.reset();
        });
      }}>
        <fieldset disabled={busy}>
          <legend>Agregar paciente</legend>
          <div className="fields">
            <label>Nombre y apellido <input name="name" minLength={2} maxLength={120} required /></label>
            <label>Teléfono con código de país <input name="phone" type="tel" autoComplete="off" maxLength={30} required /></label>
          </div>
          <button className="btn primary" type="submit">Agregar paciente</button>
        </fieldset>
      </form>
      {canReview && <section><h2>Solicitudes de privacidad</h2>
        {requests === null && !error && <p role="status">Cargando solicitudes…</p>}
        {requests?.length === 0 && <p>No hay solicitudes pendientes.</p>}
        {requests?.map((r) => <fieldset key={r.id} disabled={busy}>
          <legend>{requestLabels[r.type]} · {r.patientName ?? 'Paciente no disponible'}</legend>
          <p>{formatDateTimeLong(r.createdAt, timezone)} · {r.status === 'OPEN' ? 'Pendiente' : 'En revisión'}</p>
          {r.status === 'OPEN' ? <form onSubmit={(e) => void run(e, async () => {
            await client.reviewPrivacy(r.id);
            setNotice('La solicitud quedó en revisión.');
            setRevision((v) => v + 1);
          })}><button className="btn" type="submit">Iniciar revisión</button></form> : <>
            {(r.type === 'ACCESS' || r.type === 'EXPORT') && <form className="stack" onSubmit={(e) => void run(e, async () => {
              download(await client.downloadPatientExport(r.id), 'turnoflow-paciente.json');
              setNotice('Preparaste el archivo administrativo del paciente.');
            })}>
              <label className="inline"><input type="checkbox" required /> Verifiqué la identidad de quien hizo la solicitud.</label>
              <div><button className="btn" type="submit">Descargar datos del paciente</button></div>
            </form>}
            {r.type === 'ERASURE' ? <p className="muted">Pendiente de un procedimiento de supresión aprobado.</p> : <form className="stack" onSubmit={(e) => void run(e, async () => {
              await client.completePrivacy(r.id);
              setNotice('Cerraste la solicitud como atendida.');
              setRevision((v) => v + 1);
            })}>
              <label className="inline"><input type="checkbox" required /> {r.type === 'RECTIFICATION' ? 'Verifiqué la identidad y apliqué la rectificación.' : 'Entregué la información a la persona verificada.'}</label>
              <div><button className="btn" type="submit">Cerrar solicitud</button></div>
            </form>}
          </>}
        </fieldset>)}
      </section>}
      {canExport && <form onSubmit={(e) => void run(e, async () => {
        download(await client.downloadTenant(), 'turnoflow-export.json');
        setExporting(false);
        setNotice('Preparaste la exportación administrativa.');
      })}>
        <fieldset disabled={busy}>
          <legend>Exportación administrativa</legend>
          {exporting ? <>
            <p>El archivo incluye datos de contacto y turnos. Guardalo en un lugar seguro.</p>
            <button className="btn primary" type="submit">Descargar JSON</button>
            <button className="btn" type="button" onClick={() => setExporting(false)}>Cancelar</button>
          </> : <button className="btn" type="button" onClick={() => setExporting(true)}>Preparar exportación</button>}
        </fieldset>
      </form>}
    </main>
  );
}
