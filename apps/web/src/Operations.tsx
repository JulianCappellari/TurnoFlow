import { useEffect, useState } from 'react';
import { ApiError, type Api, type OperationsData } from './api.ts';
import { formatDateTimeLong } from './time.ts';
import { STATUS_LABEL } from './ui.tsx';

const modeLabels: Record<string, string> = { BOT: 'Asistente', HUMAN_PENDING: 'Espera a una persona', HUMAN_ACTIVE: 'Atención humana', CLOSED: 'Cerrada' };
const alertLabels: Record<string, string> = {
  INBOX_DEAD: 'Hay entradas que agotaron sus reintentos', INBOX_BACKLOG: 'Hay 50 o más entradas pendientes',
  OUTBOX_STALLED: 'Hay trabajos pendientes desde hace cinco minutos o más', HOLDS_OVERDUE: 'Hay reservas temporales vencidas sin liberar',
  BUDGET_50: 'Se alcanzó el 50 % del presupuesto mensual', BUDGET_80: 'Se alcanzó el 80 % del presupuesto mensual', BUDGET_100: 'Se alcanzó el presupuesto mensual',
};
const usd = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'USD' });

export function Operations({ client, timezone, canSetBudget, onUnauthorized }: { client: Api; timezone: string; canSetBudget: boolean; onUnauthorized: () => void }) {
  const [data, setData] = useState<OperationsData | null>(null);
  const [hours, setHours] = useState(24);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    client.operations(hours).then((r) => { if (active) setData(r); }, (e: Error) => {
      if (!active) return;
      if (e instanceof ApiError && e.status === 401) return onUnauthorized();
      setError(e.message);
    });
    return () => { active = false; };
  }, [client, hours, revision, onUnauthorized]);

  const perform = async (action: () => Promise<unknown>, message: string) => {
    setBusy(true);
    setError('');
    setNotice('');
    try { await action(); setRevision((v) => v + 1); setNotice(message); }
    catch (e) {
      if (e instanceof ApiError && e.status === 401) return onUnauthorized();
      setError((e as Error).message);
    } finally { setBusy(false); }
  };

  const s = data?.summary;
  return (
    <main id="agenda" tabIndex={-1} className="inbox-main settings-panel">
      <h1>Operación</h1>
      <div className="fields">
        <label>Período <select value={hours} onChange={(e) => { setData(null); setError(''); setHours(Number(e.target.value)); }}>
          <option value={24}>Últimas 24 horas</option><option value={168}>Últimos 7 días</option>
        </select></label>
        <button type="button" className="btn" onClick={() => { setError(''); setRevision((v) => v + 1); }}>Actualizar</button>
      </div>
      {error && <p role="alert" className="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!data && !error && <p role="status">Cargando operación…</p>}
      {data && s && <>
        <section><h2>Alertas activas</h2>
          {data.alerts.length ? <ul>{data.alerts.map((alert) => <li key={alert.id}>{alertLabels[alert.kind] ?? alert.kind} · {formatDateTimeLong(alert.openedAt, timezone)}</li>)}</ul> : <p>No hay alertas activas.</p>}
        </section>
        {data.budget && <section><h2>Consumo mensual</h2>
          <p>{data.budget.period} (UTC) · {usd.format(Number(data.budget.spentUsdMicros) / 1_000_000)} registrados · {data.budget.modelCalls} llamadas simuladas</p>
          {canSetBudget && <form onSubmit={(event) => {
            event.preventDefault();
            const value = String(new FormData(event.currentTarget).get('budget') ?? '');
            void perform(() => client.setBudget(value ? Math.round(Number(value) * 1_000_000) : null), 'Guardaste el presupuesto mensual.');
          }}><fieldset disabled={busy}>
            <legend>Presupuesto mensual en USD</legend>
            <label>Monto (vacío desactiva alertas de presupuesto) <input key={data.budget.budgetUsdMicros} type="number" name="budget" min="0.01" max="1000000" step="0.01"
              defaultValue={data.budget.budgetUsdMicros ? Number(data.budget.budgetUsdMicros) / 1_000_000 : ''} /></label>
            <button type="submit" className="btn">Guardar presupuesto</button>
          </fieldset></form>}
        </section>}
        <section><h2>Seguimiento</h2>
          {(s.inboxDead > 0 || s.overdueHolds > 0) && <p role="status" className="alert">Hay eventos fallidos o reservas temporales vencidas que requieren revisión.</p>}
          <dl className="details">
            <dt>Entradas pendientes</dt><dd>{s.inboxPending}</dd><dt>Entradas fallidas</dt><dd>{s.inboxDead}</dd>
            <dt>Trabajos de salida pendientes</dt><dd>{s.outboxPending}</dd>
            {s.oldestOutgoing && <><dt>Salida pendiente más antigua</dt><dd>{formatDateTimeLong(s.oldestOutgoing, timezone)}</dd></>}
            <dt>Reservas vencidas sin liberar</dt><dd>{s.overdueHolds}</dd>
            <dt>Envíos fallidos en el período</dt><dd>{s.failedMessages}</dd>
            <dt>Envíos suprimidos en el período</dt><dd>{s.suppressedMessages}</dd>
            <dt>Procesamientos fallidos del agente en el período</dt><dd>{s.failedAgentRuns}</dd>
          </dl>
        </section>
        <section><h2>Turnos en el período</h2>
          {Object.entries(s.appointments).length ? <ul>{Object.entries(s.appointments).map(([key, total]) => <li key={key}>{STATUS_LABEL[key] ?? key} · {total}</li>)}</ul> : <p>No hubo turnos en este período.</p>}
        </section>
        <section><h2>Conversaciones por estado</h2>
          {Object.entries(s.conversations).length ? <ul>{Object.entries(s.conversations).map(([key, total]) => <li key={key}>{modeLabels[key] ?? key} · {total}</li>)}</ul> : <p>Todavía no hay conversaciones.</p>}
        </section>
        <section><h2>Asistente por sede</h2>
          {data.clinics.map((clinic) => <p className="summary" key={clinic.id}>
            <strong>{clinic.name}</strong> · {clinic.agentEnabled ? 'Activo' : clinic.agentPaused ? 'Atención humana' : 'Desactivado'}{' '}
            <button type="button" className="btn" disabled={busy} onClick={() => void perform(
              () => client.setAgent(clinic.id, !clinic.agentEnabled), clinic.agentEnabled ? 'Pausaste el asistente.' : 'Activaste el asistente.',
            )}>{clinic.agentEnabled ? 'Pausar' : 'Activar'}</button>
            {!clinic.agentEnabled && !clinic.agentPaused && <button type="button" className="btn" disabled={busy} onClick={() => void perform(
              () => client.setAgent(clinic.id, false), 'Las conversaciones quedan en atención humana.',
            )}>Derivar a recepción</button>}
          </p>)}
        </section>
        <section><h2>Incidentes recientes</h2>
          {data.incidents.length ? <ul>{data.incidents.map((incident) => <li key={incident.id}>
            {incident.source === 'INBOX' ? 'Entrada fallida' : 'Envío fallido'}{' '}
            {incident.occurredAt && `· ${formatDateTimeLong(incident.occurredAt, timezone)}`}{' '}
            {incident.source === 'INBOX' && <button type="button" className="btn" disabled={busy}
              onClick={() => void perform(() => client.retryIncident(incident.id), 'El worker volverá a procesar el evento.')}>Reintentar entrada</button>}
          </li>)}</ul> : <p>No hay incidentes pendientes.</p>}
        </section>
      </>}
    </main>
  );
}
