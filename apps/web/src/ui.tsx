import { useEffect, useId, useRef, type ReactNode } from 'react';
import { CalendarCheck2, X, type LucideIcon } from 'lucide-react';

/** Modal built on <dialog>: native focus trap, Esc to close, focus restored to the trigger. */
export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
  }, []);
  const dismiss = () => {
    ref.current?.close();
    onClose();
  };
  return (
    <dialog
      ref={ref} className={wide ? 'dialog wide' : 'dialog'} aria-labelledby="dialog-title"
      onCancel={(e) => { e.preventDefault(); dismiss(); }}
      onClick={(e) => { if (e.target === ref.current) dismiss(); }}
    >
      <div className="dialog-head">
        <h2 id="dialog-title">{title}</h2>
        <button type="button" className="icon-btn" aria-label="Cerrar" onClick={dismiss}><X className="icon" aria-hidden="true" /></button>
      </div>
      <div className="dialog-body">{children}</div>
    </dialog>
  );
}

export function Alert({ children }: { children: ReactNode }) {
  return <p role="alert" className="alert">{children}</p>;
}

export const STATUS_LABEL: Record<string, string> = {
  CONFIRMED: 'Confirmado', IN_PROGRESS: 'En curso', COMPLETED: 'Atendido', NO_SHOW: 'No asistió',
  CANCELLED: 'Cancelado', NEEDS_REVIEW: 'Requiere revisión', SYNC_CONFLICT: 'Conflicto',
};

export function Logo() {
  return <span className="logo"><span className="logo-mark" aria-hidden="true"><CalendarCheck2 className="icon" /></span>TurnoFlow</span>;
}

export function EmptyState({ icon: Glyph, title, children }: { icon: LucideIcon; title: string; children?: ReactNode }) {
  return (
    <div className="empty-state">
      <span className="glyph" aria-hidden="true"><Glyph className="icon" /></span>
      <strong>{title}</strong>
      {children && <p>{children}</p>}
    </div>
  );
}

export const initials = (name: string): string =>
  name.replace(/^(dr\.?|dra\.?)\s+/i, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';

/** Accessible on/off control (role="switch") with a title and a short explanation, used for per-clinic features. */
export function SwitchRow({ title, description, checked, disabled, onChange }: { title: string; description: string; checked: boolean; disabled?: boolean; onChange: (next: boolean) => void }) {
  const id = useId();
  return (
    <div className="switch-row">
      <label className="switch-text" htmlFor={id}><strong id={`${id}-t`}>{title}</strong><span id={`${id}-d`} className="muted">{description}</span></label>
      <input id={id} type="checkbox" role="switch" className="switch" aria-labelledby={`${id}-t`} aria-describedby={`${id}-d`} checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
    </div>
  );
}

export function Stat({ label, value, hint, tone }: { label: string; value: string | number; hint?: string; tone?: 'good' | 'warn' }) {
  return (
    <div className={tone ? `stat ${tone}` : 'stat'}>
      <dt>{label}</dt>
      <dd>{value}</dd>
      {hint && <dd className="stat-hint">{hint}</dd>}
    </div>
  );
}
