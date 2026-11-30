import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Copy, KeyRound, Webhook } from 'lucide-react';
import { ApiError, type Api, type ApiKey, type WebhookEndpoint } from './api.ts';
import { formatDateTimeLong } from './time.ts';
import { Alert, EmptyState } from './ui.tsx';

/** One-time secret reveal: the value is only held in memory until the person closes it. */
function Reveal({ label, value, onClose }: { label: string; value: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="reveal" role="status">
      <p><strong>{label}</strong> Guardala ahora: no se vuelve a mostrar.</p>
      <div className="reveal-row">
        <code>{value}</code>
        <button type="button" className="btn sm" onClick={() => { void navigator.clipboard?.writeText(value).then(() => setCopied(true), () => undefined); }}>
          <Copy className="icon" aria-hidden="true" />{copied ? 'Copiada' : 'Copiar'}
        </button>
      </div>
      <div className="row end"><button type="button" className="btn ghost sm" onClick={onClose}>Ya la guardé</button></div>
    </div>
  );
}

/** API keys (read-only, ids only) and signed webhooks for connecting other systems. */
export function Integrations({ client, timezone, onUnauthorized }: { client: Api; timezone: string; onUnauthorized: () => void }) {
  const [keys, setKeys] = useState<ApiKey[] | null>(null);
  const [hooks, setHooks] = useState<WebhookEndpoint[] | null>(null);
  const [keyName, setKeyName] = useState('');
  const [url, setUrl] = useState('');
  const [secret, setSecret] = useState<{ label: string; value: string } | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);

  const fail = useCallback((e: unknown) => {
    if (e instanceof ApiError && e.status === 401) return onUnauthorized();
    setError((e as Error).message);
  }, [onUnauthorized]);

  useEffect(() => {
    let active = true;
    Promise.all([client.apiKeys(), client.webhooks()]).then(([k, h]) => { if (active) { setKeys(k.keys); setHooks(h.endpoints.filter((e) => e.active)); } }, (e) => { if (active) fail(e); });
    return () => { active = false; };
  }, [client, revision, fail]);

  const run = async (event: FormEvent | null, action: () => Promise<void>, message: string) => {
    event?.preventDefault();
    setBusy(true); setError(''); setNotice('');
    try { await action(); setNotice(message); setRevision((v) => v + 1); } catch (e) { fail(e); } finally { setBusy(false); }
  };

  return (
    <section className="inbox-main settings-panel growth" aria-label="Integraciones">
      <header className="page-head">
        <h2 className="page-title">Integraciones</h2>
        <p className="muted">Conectá otros sistemas (historia clínica, facturación). Solo comparten identificadores: nunca nombres ni teléfonos.</p>
      </header>
      {error && <Alert>{error}</Alert>}
      {notice && <p role="status" className="toast-inline">{notice}</p>}
      {secret && <Reveal label={secret.label} value={secret.value} onClose={() => setSecret(null)} />}

      <section className="card" aria-labelledby="i-keys">
        <div className="card-head">
          <h2 id="i-keys"><KeyRound className="icon" aria-hidden="true" />Claves de API</h2>
          <p className="muted">Acceso de solo lectura a turnos y horarios libres. Usala como <code>Authorization: Bearer …</code> en <code>/api/v1/ext/…</code>.</p>
        </div>
        {keys === null ? <div className="skeleton-block short" role="status" aria-label="Cargando claves" /> : keys.length === 0 ? (
          <EmptyState icon={KeyRound} title="Todavía no hay claves">Creá una para que otro sistema consulte tu agenda.</EmptyState>
        ) : (
          <ul className="list-rows">
            {keys.map((k) => (
              <li key={k.id}>
                <span className="grow"><strong>{k.name}</strong><span className="muted"><code>{k.prefix}…</code> · {k.lastUsedAt ? `último uso ${formatDateTimeLong(k.lastUsedAt, timezone)}` : 'sin uso todavía'}</span></span>
                <button type="button" className="btn danger-outline sm" disabled={busy}
                  onClick={() => { if (window.confirm(`¿Revocar la clave “${k.name}”? Los sistemas que la usan dejarán de funcionar.`)) void run(null, async () => { await client.revokeApiKey(k.id); }, 'Clave revocada.'); }}>Revocar</button>
              </li>
            ))}
          </ul>
        )}
        <form className="fields add-form" onSubmit={(e) => void run(e, async () => {
          const created = await client.createApiKey(keyName.trim());
          setSecret({ label: 'Tu nueva clave de API.', value: created.key }); setKeyName('');
        }, 'Clave creada.')}>
          <label className="span-2">Nombre de la clave <input value={keyName} maxLength={80} required placeholder="Historia clínica" onChange={(e) => setKeyName(e.target.value)} /></label>
          <button className="btn primary" type="submit" disabled={busy || !keyName.trim()}>Crear clave</button>
        </form>
      </section>

      <section className="card" aria-labelledby="i-hooks">
        <div className="card-head">
          <h2 id="i-hooks"><Webhook className="icon" aria-hidden="true" />Webhooks</h2>
          <p className="muted">Avisan cuando se confirma o cancela un turno. Cada envío va firmado con HMAC-SHA256 en <code>x-turnoflow-signature</code>.</p>
        </div>
        {hooks === null ? <div className="skeleton-block short" role="status" aria-label="Cargando webhooks" /> : hooks.length === 0 ? (
          <EmptyState icon={Webhook} title="Sin destinos">Registrá una dirección https para recibir los avisos.</EmptyState>
        ) : (
          <ul className="list-rows">
            {hooks.map((h) => (
              <li key={h.id}>
                <span className="grow"><strong className="break">{h.url}</strong><span className="muted">Creado {formatDateTimeLong(h.createdAt, timezone)}</span></span>
                <button type="button" className="btn sm" disabled={busy}
                  onClick={() => { if (window.confirm('¿Cambiar la clave de firma? Actualizá también el sistema que recibe los avisos.')) void run(null, async () => {
                    const rotated = await client.rotateWebhook(h.id);
                    setSecret({ label: 'La nueva clave de firma.', value: rotated.secret });
                  }, 'Clave de firma rotada.'); }}>Rotar clave</button>
                <button type="button" className="btn danger-outline sm" disabled={busy}
                  onClick={() => { if (window.confirm('¿Quitar este destino? Los avisos pendientes se descartan.')) void run(null, async () => { await client.deleteWebhook(h.id); }, 'Destino quitado.'); }}>Quitar</button>
              </li>
            ))}
          </ul>
        )}
        <form className="fields add-form" onSubmit={(e) => void run(e, async () => {
          const created = await client.createWebhook(url.trim());
          setSecret({ label: 'El secreto para verificar la firma.', value: created.secret }); setUrl('');
        }, 'Destino registrado.')}>
          <label className="span-2">Dirección (https) <input type="url" value={url} required maxLength={500} placeholder="https://sistema.example.com/turnoflow" onChange={(e) => setUrl(e.target.value)} /></label>
          <button className="btn primary" type="submit" disabled={busy || !url.trim()}>Registrar destino</button>
        </form>
        <p className="hint">Solo se aceptan direcciones públicas por https (puerto 443). Las internas o locales se rechazan por seguridad.</p>
      </section>
    </section>
  );
}
