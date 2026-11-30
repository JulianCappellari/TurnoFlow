import type { WeeklyRule } from '@turnoflow/domain';
import { DateTime } from 'luxon';

export function afterHoursNotice(hours: WeeklyRule[] | null, timezone: string, now: Date): string | undefined {
  if (hours === null) return undefined;
  const local = DateTime.fromJSDate(now, { zone: timezone }).setLocale('es-AR');
  const minute = local.hour * 60 + local.minute;
  if (hours.some((rule) => rule.weekday === local.weekday && rule.startMinute <= minute && minute < rule.endMinute)) return undefined;

  const notice = 'Recepción está fuera de horario. Dejé tu mensaje para el equipo.';
  const next = hours.reduce<{ day: number; minute: number } | undefined>((earliest, rule) => {
    const distance = (rule.weekday - local.weekday + 7) % 7;
    const day = distance === 0 && rule.startMinute <= minute ? 7 : distance;
    if (earliest && (day > earliest.day || (day === earliest.day && rule.startMinute >= earliest.minute))) return earliest;
    return { day, minute: rule.startMinute };
  }, undefined);
  if (!next) return notice;
  const formatted = local.plus({ days: next.day }).toFormat('cccc d/LL');
  const time = [Math.floor(next.minute / 60), next.minute % 60].map((part) => String(part).padStart(2, '0')).join(':');
  return `${notice} El próximo horario de recepción es el ${formatted} a las ${time}.`;
}
