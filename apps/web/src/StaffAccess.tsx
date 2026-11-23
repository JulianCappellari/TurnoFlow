import { useEffect, useState, type FormEvent } from 'react';
import { staffAuth, type Catalog, type InvitedRole } from './api.ts';
import { formatDateTimeLong } from './time.ts';

const labels: Record<string, string> = {
  owner: 'Titular', admin_clinic: 'Administración', receptionist: 'Recepción', practitioner: 'Profesional', support_limited: 'Soporte',
};

export function StaffAccess({ role, catalog }: { role: string; catalog: Catalog }) {
  const [staff, setStaff] = useState<Awaited<ReturnType<typeof staffAuth.list>>['staff'] | null>(null);
  const [operators, setOperators] = useState<Awaited<ReturnType<typeof staffAuth.supportGrants>>['operators'] | null>(null);
  const [invitation, setInvitation] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  const reload = async () => setStaff((await staffAuth.list()).staff);
  useEffect(() => {
    let active = true;
    staffAuth.list().then((r) => { if (active) setStaff(r.staff); }, (e: Error) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (role !== 'owner') return;
    let active = true;
    staffAuth.supportGrants().then((r) => { if (active) setOperators(r.operators); }, (e: Error) => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [role]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError('');
    setNotice('');
    try { await action(); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  const invite = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    void run(async () => {
      const result = await staffAuth.invite(String(values.get('email')).trim(), String(values.get('role')) as InvitedRole);
      setInvitation(`${location.origin}/#invitacion=${result.token}`);
      form.reset();
    });
  };

  return (
    <main id="agenda" tabIndex={-1} className="inbox-main settings-panel">
      <h1>Accesos del equipo</h1>
      {error && <p role="alert" className="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <form onSubmit={invite}>
        <fieldset>
          <legend>Invitar a una persona</legend>
          <div className="fields">
            <label>Correo electrónico <input type="email" name="email" maxLength={254} required /></label>
            <label>Rol <select name="role"><option value="receptionist">Recepción</option><option value="practitioner">Profesional</option>
              {role === 'owner' && <option value="admin_clinic">Administración</option>}</select></label>
          </div>
          <button type="submit" className="btn primary" disabled={busy}>Generar invitación</button>
          {invitation && <label>Enlace de un solo uso, válido por 24 horas
            <input value={invitation} readOnly onFocus={(e) => e.target.select()} /></label>}
        </fieldset>
      </form>
      <h2>Personas con acceso</h2>
      {!staff && !error && <p role="status">Cargando accesos…</p>}
      {staff?.map((person) => (
        <p key={person.userId} className="summary" style={{ overflowWrap: 'anywhere' }}>
          <strong>{person.email}</strong> · {labels[person.role] ?? person.role} · {person.status === 'ACTIVE' ? 'Activo' : 'Revocado'}{' '}
          {person.status === 'ACTIVE' && person.role !== 'owner' && (role === 'owner' || !['admin_clinic', 'support_limited'].includes(person.role)) &&
            (revoking === person.userId ? <>
              <button className="btn danger" disabled={busy} type="button" onClick={() => void run(async () => {
                await staffAuth.revoke(person.userId); setRevoking(null); await reload();
                if (role === 'owner' && person.role === 'support_limited') setOperators((await staffAuth.supportGrants()).operators);
              })}>Confirmar revocación</button>{' '}
              <button className="btn" disabled={busy} type="button" onClick={() => setRevoking(null)}>Cancelar</button>
            </> : <button className="btn" disabled={busy} type="button" onClick={() => setRevoking(person.userId)}>Revocar</button>)}
        </p>
      ))}
      {role === 'owner' && operators && <section>
        <h2>Acceso temporal de soporte</h2>
        {operators.length === 0 && <p>No hay cuentas de soporte habilitadas.</p>}
        {operators.map((operator) => <form key={operator.userId} onSubmit={(e) => {
          e.preventDefault();
          const minutes = Number(new FormData(e.currentTarget).get('minutes'));
          void run(async () => {
            await staffAuth.grantSupport(operator.userId, minutes);
            setOperators((await staffAuth.supportGrants()).operators);
            setNotice('Concediste acceso temporal a las métricas de colas.');
          });
        }}>
          <fieldset disabled={busy}>
            <legend>{operator.email}</legend>
            {operator.expiresAt && <p>Vence el {formatDateTimeLong(operator.expiresAt, catalog.clinic.timezone)}</p>}
            <label>Minutos de acceso <input name="minutes" type="number" min={5} max={60} defaultValue={30} required /></label>
            <button type="submit" className="btn">{operator.expiresAt ? 'Renovar acceso' : 'Conceder acceso'}</button>
            {operator.expiresAt && <button type="button" className="btn" onClick={() => void run(async () => {
              await staffAuth.revokeSupport(operator.userId);
              setOperators((await staffAuth.supportGrants()).operators);
              setNotice('Revocaste el acceso temporal de soporte.');
            })}>Revocar acceso temporal</button>}
          </fieldset>
        </form>)}
      </section>}
      {staff?.some((p) => p.role === 'practitioner' && p.status === 'ACTIVE') && catalog.professionals.length > 0 && (
        <form onSubmit={(event) => {
          event.preventDefault();
          const fields = new FormData(event.currentTarget);
          void run(async () => {
            await staffAuth.link(String(fields.get('professional')), String(fields.get('account')) || null);
            setNotice('Se actualizó el vínculo con la agenda.');
          });
        }}>
          <fieldset>
            <legend>Vincular una cuenta con su agenda</legend>
            <div className="fields">
              <label>Profesional <select name="professional">{catalog.professionals.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
              <label>Cuenta <select name="account"><option value="">Sin cuenta vinculada</option>{staff.filter((p) => p.role === 'practitioner' && p.status === 'ACTIVE')
                .map((p) => <option key={p.userId} value={p.userId}>{p.email}</option>)}</select></label>
            </div>
            <button className="btn primary" disabled={busy} type="submit">Guardar vínculo</button>
          </fieldset>
        </form>
      )}
    </main>
  );
}
