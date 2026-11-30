import { useEffect, useRef, useState } from 'react';
import { formatTime } from './time.ts';
import { Alert, Logo } from './ui.tsx';

const endpoint = '/api/demo/whatsapp';
const headers = { 'X-Turnoflow-Demo': '1' };
const examples = [
  ['Buscar turno', 'Quiero un turno para una consulta'],
  ['Pedir recepción', 'Quiero hablar con una persona'],
  ['Pedir cancelación', 'Quiero cancelar mi turno'],
  ['Consultar una urgencia', 'Tengo una urgencia'],
] as const;

type Stage = 'queued' | 'processing' | 'sending' | 'sent' | 'handled' | 'suppressed' | 'failed';
const pending: readonly Stage[] = ['queued', 'processing', 'sending'];
const statusText: Record<Stage, string> = {
  queued: 'Mensaje en cola…', processing: 'El asistente está procesando el mensaje…', sending: 'Enviando la respuesta…',
  sent: 'Respuesta entregada.', handled: 'Mensaje recibido.', suppressed: 'El canal omitió el envío.', failed: 'El procesamiento falló. Revisá Operaciones en el panel.',
};
const modeText: Record<string, string> = {
  BOT: 'Asistente automático', HUMAN_PENDING: 'En espera de recepción', HUMAN_ACTIVE: 'Atiende recepción', CLOSED: 'Conversación cerrada',
};

interface Transcript {
  contacts: { id: string; name: string }[];
  messages: { id: string; direction: 'IN' | 'OUT'; senderKind: string; createdAt: string; body: string }[];
  receipt: { id: string; stage: Stage } | null;
  mode: string | null;
  agentEnabled: boolean;
  agentPaused: boolean;
  timezone: string;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, headers: { ...headers, ...init?.headers } });
  if (response.ok) return response.json() as Promise<T>;
  if (response.status === 404) throw new Error('Iniciá la demo con npm run dev:demo y abrí el enlace del simulador que aparece en la terminal.');
  const problem: { detail?: string } = await response.json().catch(() => ({}));
  throw new Error(problem.detail ?? 'No se pudo conectar con la demo.');
}

export default function WhatsAppSandbox() {
  const [contact, setContact] = useState('valentina');
  const [draft, setDraft] = useState('');
  const [data, setData] = useState<{ contact: string; transcript: Transcript }>();
  const [receipt, setReceipt] = useState<string>();
  const [posting, setPosting] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [sendError, setSendError] = useState('');
  const composer = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const transcript = data?.contact === contact ? data.transcript : undefined;
  const stage = transcript?.receipt?.id === receipt ? transcript?.receipt?.stage : undefined;
  const waiting = !!receipt && (!stage || pending.includes(stage));
  const lastMessage = transcript?.messages.at(-1)?.id;

  useEffect(() => { document.title = 'TurnoFlow · Simulador de WhatsApp'; }, []);

  useEffect(() => {
    const abort = new AbortController();
    const params = new URLSearchParams({ contact });
    if (receipt) params.set('receipt', receipt);
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        if (document.visibilityState === 'visible') {
          const transcript = await request<Transcript>(`${endpoint}?${params}`, { signal: abort.signal });
          if (!abort.signal.aborted) { setData({ contact, transcript }); setLoadError(''); }
        }
      } catch (error) {
        if (!abort.signal.aborted) setLoadError(error instanceof Error ? error.message : 'No se pudo leer la conversación.');
      } finally {
        if (!abort.signal.aborted) timer = setTimeout(() => void poll(), 1250);
      }
    }
    void poll();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [contact, receipt]);

  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [lastMessage]);

  async function send() {
    if (!transcript || posting || waiting || !draft.trim()) return;
    setPosting(true);
    setSendError('');
    try {
      const accepted = await request<{ receipt: string }>(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ contact, text: draft.trim() }),
      });
      setReceipt(accepted.receipt);
      setDraft((current) => current === draft ? '' : current);
    } catch (error) {
      setSendError(error instanceof Error ? error.message : 'No se pudo enviar el mensaje.');
    } finally {
      setPosting(false);
    }
  }

  return (
    <main className="wa-demo">
      <header className="wa-demo-head">
        <Logo />
        <a href="/" target="_blank" rel="noopener" className="btn">Abrir panel de la clínica</a>
      </header>
      <h1>Simulador de WhatsApp</h1>
      <p className="muted">Escribí como paciente ficticio y probá el asistente, la agenda y recepción.</p>
      <section className="wa-demo-chat" aria-label="Conversación de prueba">
        <div className="wa-demo-contact">
          <label htmlFor="demo-contact">Paciente ficticio</label>
          <select id="demo-contact" value={contact} disabled={posting || !data} onChange={(event) => {
            setContact(event.target.value); setReceipt(undefined); setDraft(''); setSendError('');
          }}>
            {data ? data.transcript.contacts.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>) : <option value={contact}>Cargando…</option>}
          </select>
          {transcript?.mode && <span className="badge">{modeText[transcript.mode]}</span>}
          {transcript && (!transcript.agentEnabled || transcript.agentPaused) && <span className="badge">Asistente desactivado</span>}
        </div>
        <div ref={log} role="log" aria-label="Mensajes" tabIndex={0} className="messages">
          {transcript?.messages.length === 0 && <p className="muted">Todavía no hay mensajes. Escribí uno o elegí un ejemplo abajo.</p>}
          {transcript?.messages.map((message) => (
            <div key={message.id} className={`msg ${message.direction === 'IN' ? 'out' : 'in'}`}>
              <span className="msg-meta">{message.direction === 'IN' ? 'Vos' : message.senderKind === 'HUMAN' ? 'Recepción' : 'Asistente'} · {formatTime(message.createdAt, transcript.timezone)}</span>
              <p>{message.body}</p>
            </div>
          ))}
        </div>
        <div className="wa-demo-input">
          <p role="status" className="muted wa-demo-status">
            {posting ? 'Enviando tu mensaje…' : receipt ? statusText[stage ?? 'queued'] : !transcript && !loadError ? 'Cargando la conversación…' : ''}
          </p>
          {(sendError || loadError) && <Alert>{sendError || loadError}</Alert>}
          <div className="wa-demo-examples" aria-label="Mensajes de ejemplo" role="group">
            {examples.map(([label, text]) => <button type="button" key={label} className="btn sm" disabled={!transcript || posting || waiting} onClick={() => {
              setDraft(text); composer.current?.focus();
            }}>{label}</button>)}
          </div>
          <form onSubmit={(event) => { event.preventDefault(); void send(); }}>
            <label htmlFor="demo-message">Tu mensaje</label>
            <div className="wa-demo-compose">
              <textarea id="demo-message" ref={composer} value={draft} rows={2} maxLength={4000} onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void send(); } }} />
              <button type="submit" className="btn primary" disabled={!transcript || posting || waiting || !draft.trim()}>Enviar</button>
            </div>
          </form>
        </div>
      </section>
    </main>
  );
}
