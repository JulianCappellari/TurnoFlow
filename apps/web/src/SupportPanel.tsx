import { useEffect, useState } from 'react';
import { ApiError, staffAuth } from './api.ts';
import { Logo } from './ui.tsx';

export function SupportPanel({ onLogout, onUnauthorized }: { onLogout: () => void; onUnauthorized: () => void }) {
  const [data, setData] = useState<Awaited<ReturnType<typeof staffAuth.supportHealth>> | null>(null);
  const [error, setError] = useState('');
  const [revision, refresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    staffAuth.supportHealth(controller.signal).then((metrics) => {
      if (!controller.signal.aborted) setData(metrics);
    }, (e: Error) => {
      if (controller.signal.aborted) return;
      if (e instanceof ApiError && e.status === 401) return onUnauthorized();
      setError(e.message);
    });
    return () => controller.abort();
  }, [revision, onUnauthorized]);
  return (
    <main className="login">
      <div>
        <Logo /><h1>Estado de colas</h1>
        {error && <p className="alert" role="alert">{error}</p>}
        {!data && !error && <p role="status">Cargando…</p>}
        {data && <dl>
          <dt>Entradas pendientes</dt><dd>{data.inboxPending}</dd>
          <dt>Entradas fallidas</dt><dd>{data.inboxDead}</dd>
          <dt>Salidas pendientes</dt><dd>{data.outgoingPending}</dd>
        </dl>}
        <button type="button" className="btn primary" onClick={() => { setError(''); setData(null); refresh((n) => n + 1); }}>Actualizar</button>{' '}
        <button type="button" className="btn" onClick={onLogout}>Salir</button>
      </div>
    </main>
  );
}
