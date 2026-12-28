import { eachDayIso } from "./week-dates";
import { absMinutes, dayNumber, shiftDurationHours } from "./time";

type TimedShift = { date: string; start: string; end: string };

/** Absolute [start, end) in minutes since epoch, so overnight & cross-day math just works. */
export function shiftInterval(shift: TimedShift): { start: number; end: number } {
  const start = absMinutes(shift.date, shift.start);
  const end = start + Math.round(shiftDurationHours(shift) * 60);
  return { start, end };
}

export function shiftsOverlap(a: TimedShift, b: TimedShift): boolean {
  const ia = shiftInterval(a);
  const ib = shiftInterval(b);
  return ia.start < ib.end && ib.start < ia.end;
}

/** Запись графика с часами или без — форма, общая для строки базы, DTO и слота. */
export type BusySpan = { date: string; endDate?: string | null; start: string | null; end: string | null };

const MINUTES_PER_DAY = 24 * 60;

/**
 * Абсолютные полуинтервалы [начало, конец) записи в минутах. Запись без часов —
 * отпуск, больничный, импортированный «?» — занимает свои дни целиком. Запись
 * со временем и `endDate > date` (недельное дежурство с часами) разворачивается
 * на каждый свой день: раньше её конец молча отбрасывался, и со вторника по
 * воскресенье человек выглядел свободным.
 */
function busySpansOf(e: BusySpan): { start: number; end: number }[] {
  if (e.start != null && e.end != null) {
    const endDate = e.endDate && e.endDate > e.date ? e.endDate : e.date;
    return eachDayIso(e.date, endDate).map((date) => shiftInterval({ date, start: e.start!, end: e.end! }));
  }
  return [
    {
      start: dayNumber(e.date) * MINUTES_PER_DAY,
      end: (dayNumber(e.endDate ?? e.date) + 1) * MINUTES_PER_DAY,
    },
  ];
}

/**
 * Стоит ли запись `a` поперёк `b` — одно правило «занят» для сервера
 * (`busyWith`) и dev-моков консоли и мини-аппа, чтобы мок отказывал там же,
 * где сервер.
 */
export function entriesClash(a: BusySpan, b: BusySpan): boolean {
  const xs = busySpansOf(a);
  const ys = busySpansOf(b);
  return xs.some((x) => ys.some((y) => x.start < y.end && y.start < x.end));
}
