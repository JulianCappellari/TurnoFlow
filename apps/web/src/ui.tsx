import { useEffect, useRef, type ReactNode } from 'react';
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
