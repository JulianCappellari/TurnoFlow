import { createClient } from '@supabase/supabase-js';
import { useState, type FormEvent } from 'react';
import { staffAuth, type MembershipChoice, type SupabaseConfig } from './api.ts';
import { Logo } from './ui.tsx';

let current: { config: SupabaseConfig; client: ReturnType<typeof createClient> } | undefined;
function loginClient(config: SupabaseConfig) {
  if (!current || config.url !== current.config.url || config.publishableKey !== current.config.publishableKey) {
    current = { config, client: createClient(config.url, config.publishableKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    }) };
  }
  return current.client;
}

export default function StaffLogin({ config, onLogin }: { config: SupabaseConfig; onLogin: (role: string) => void }) {
  const [client] = useState(() => loginClient(config));
  const [invitation, setInvitation] = useState(() => new URLSearchParams(location.hash.slice(1)).get('invitacion') ?? '');
  const [token, setToken] = useState('');
  const [factors, setFactors] = useState<{ id: string; friendly_name?: string }[]>([]);
  const [factorId, setFactorId] = useState('');
  const [setup, setSetup] = useState<{ qr_code: string; secret: string } | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [choices, setChoices] = useState<MembershipChoice[]>([]);
  const [tenantId, setTenantId] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try { await action(); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  const signIn = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const password = String(fields.get('password') ?? '');
    event.currentTarget.reset();
    void run(async () => {
      const { data, error: failed } = await client.auth.signInWithPassword({ email: String(fields.get('email')).trim(), password });
      if (failed || !data.session) throw new Error('No pudimos verificar el correo y la contraseña.');
      const { data: registered, error: factorError } = await client.auth.mfa.listFactors();
      if (factorError) throw new Error('No pudimos consultar los factores de seguridad. Volvé a intentar.');
      setFactors(registered.totp);
      setFactorId(registered.totp[0]?.id ?? '');
      setToken(data.session.access_token);
    });
  };

  const listMemberships = async (accessToken: string) => {
    if (invitation.trim()) {
      await staffAuth.accept(accessToken, invitation.trim());
      setInvitation('');
      if (location.hash) history.replaceState(null, '', location.pathname + location.search);
    }
    const { memberships } = await staffAuth.memberships(accessToken);
    if (!memberships.length) throw new Error('Tu cuenta todavía no tiene acceso a una clínica de TurnoFlow.');
    setTenantId(memberships[0]!.tenantId);
    setChoices(memberships);
  };

  const verify = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const code = String(new FormData(event.currentTarget).get('code')).trim();
    void run(async () => {
      const { data, error: failed } = await client.auth.mfa.challengeAndVerify({ factorId, code });
      if (failed || !data.access_token) throw new Error('El código no es válido. Probá con el código actual de tu aplicación.');
      setConfirmed(true);
      setSetup(null);
      setToken(data.access_token);
      await listMemberships(data.access_token);
    });
  };

  return (
    <main className="login">
      {!token ? (
        <form onSubmit={signIn}>
          <Logo />
          <h1>Ingresá a tu clínica</h1>
          <label htmlFor="staff-email">Correo electrónico</label>
          <input id="staff-email" name="email" type="email" autoComplete="username" required />
          <label htmlFor="staff-password">Contraseña</label>
          <input id="staff-password" name="password" type="password" autoComplete="current-password" required />
          <label htmlFor="invitation">Código de invitación (si es tu primer ingreso)</label>
          <input id="invitation" value={invitation} onChange={(e) => setInvitation(e.target.value)} autoComplete="off" spellCheck={false} />
          {error && <p role="alert" className="alert">{error}</p>}
          <button className="btn primary" disabled={busy} type="submit">{busy ? 'Verificando…' : 'Ingresar'}</button>
        </form>
      ) : (
        <form onSubmit={choices.length ? (e) => { e.preventDefault(); void run(async () => {
          await staffAuth.open(token, tenantId);
          const { role } = await staffAuth.session();
          await client.auth.signOut({ scope: 'local' }).catch(() => undefined);
          onLogin(role);
        }); } : verify}>
          <h1>{choices.length ? 'Elegí tu clínica' : 'Verificá tu acceso'}</h1>
          {error && <p role="alert" className="alert">{error}</p>}
          {choices.length ? (
            <>
              <label htmlFor="tenant-choice">Clínica</label>
              <select id="tenant-choice" value={tenantId} onChange={(e) => setTenantId(e.target.value)}>
                {choices.map((choice) => <option key={choice.tenantId} value={choice.tenantId}>{choice.name}</option>)}
              </select>
              <button className="btn primary" type="submit" disabled={busy}>Abrir panel</button>
              {!confirmed && <button className="btn" type="button" disabled={busy} onClick={() => { setChoices([]); setError(''); }}>Configurar verificación en dos pasos</button>}
            </>
          ) : (
            <>
              {setup && <><img src={setup.qr_code} width={160} height={160} alt="Código QR para tu aplicación autenticadora" />
                <p className="hint">Si tu aplicación pide la clave manual, ingresá <code style={{ overflowWrap: 'anywhere' }}>{setup.secret}</code>.</p></>}
              {factors.length > 1 && <><label htmlFor="auth-factor">Aplicación autenticadora</label>
                <select id="auth-factor" value={factorId} onChange={(e) => setFactorId(e.target.value)}>
                  {factors.map((factor, i) => <option key={factor.id} value={factor.id}>{factor.friendly_name ?? `Aplicación ${i + 1}`}</option>)}
                </select></>}
              {factorId && !confirmed && <><label htmlFor="totp-code">Código de seis dígitos</label>
                <input id="totp-code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" required />
                <button className="btn primary" type="submit" disabled={busy}>Verificar código</button></>}
              {!factorId && <button className="btn primary" type="button" disabled={busy} onClick={() => void run(async () => {
                const { data, error: failed } = await client.auth.mfa.enroll({ factorType: 'totp' });
                if (failed || !data) throw new Error('No se pudo configurar la verificación. Volvé a intentar.');
                setFactorId(data.id);
                setSetup(data.totp);
              })}>Configurar aplicación autenticadora</button>}
              {(!factorId || confirmed) && <button className="btn" type="button" disabled={busy} onClick={() => void run(() => listMemberships(token))}>Continuar</button>}
            </>
          )}
          <button className="btn ghost" type="button" disabled={busy} onClick={() => location.reload()}>Volver al ingreso</button>
        </form>
      )}
    </main>
  );
}
