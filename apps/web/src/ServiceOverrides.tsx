import { useState, type FormEvent } from 'react';
import type { AdminSettings } from './api.ts';

type Row = { serviceId: string; name: string; defaultDuration: number; defaultBuffer: number; durationMin: number | null; bufferMin: number | null };

function OverrideRow({ row, busy, onSave }: { row: Row; busy: boolean; onSave: (serviceId: string, durationMin: number | null, bufferMin: number | null) => void }) {
  const [duration, setDuration] = useState(row.durationMin?.toString() ?? '');
  const [buffer, setBuffer] = useState(row.bufferMin?.toString() ?? '');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSave(row.serviceId, duration === '' ? null : Number(duration), buffer === '' ? null : Number(buffer));
  };
  const custom = row.durationMin !== null || row.bufferMin !== null;
  return (
    <form className="override-row" onSubmit={submit}>
      <div className="override-name">
        <strong>{row.name}</strong>
        <span className={custom ? 'tag info' : 'tag muted'}>{custom ? 'Personalizada' : 'Estándar'}</span>
      </div>
      <label>Duración (min)
        <input type="number" min={1} max={1440} value={duration} placeholder={String(row.defaultDuration)} onChange={(e) => setDuration(e.target.value)} />
      </label>
      <label>Pausa posterior (min)
        <input type="number" min={0} max={1440} value={buffer} placeholder={String(row.defaultBuffer)} onChange={(e) => setBuffer(e.target.value)} />
      </label>
      <button type="submit" className="btn sm" disabled={busy}>Guardar</button>
    </form>
  );
}

/** Per professional duration and buffer for each enabled practice. Empty fields use the practice default. */
export function ServiceOverrides({ data, professionalId, busy, onSave }: {
  data: AdminSettings; professionalId: string; busy: boolean; onSave: (serviceId: string, durationMin: number | null, bufferMin: number | null) => void;
}) {
  const professional = data.professionals.find((p) => p.id === professionalId);
  if (!professional) return null;
  const rows: Row[] = professional.serviceIds.flatMap((id) => {
    const service = data.services.find((s) => s.id === id);
    if (!service) return [];
    const o = data.overrides.find((x) => x.professionalId === professionalId && x.serviceId === id);
    return [{ serviceId: id, name: service.name, defaultDuration: service.durationMin, defaultBuffer: service.bufferMin, durationMin: o?.durationMin ?? null, bufferMin: o?.bufferMin ?? null }];
  });
  return (
    <fieldset disabled={busy} className="overrides">
      <legend>Duración por profesional</legend>
      <p className="hint">Para que {professional.name} atienda una práctica con otro tiempo. Si dejás un campo vacío se usa el valor estándar de la práctica. Los turnos ya reservados no cambian.</p>
      {rows.length === 0 ? <p className="muted">Habilitá prestaciones para este profesional y guardalo primero.</p> : rows.map((r) => (
        <OverrideRow key={`${r.serviceId}-${r.durationMin}-${r.bufferMin}`} row={r} busy={busy} onSave={onSave} />
      ))}
    </fieldset>
  );
}
