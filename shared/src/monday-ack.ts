import { dayOfWeek, toMinutes } from "./time";
import { addDaysIso } from "./week-dates";
import { formatDayMonth } from "./collection";
import { coworkersEnumeration, reminderKind, remindsByDefault, type ReminderKind } from "./reminder";
import type { EntryCategory } from "./category";

/**
 * Ритм напоминаний с подтверждением о сменах понедельника.
 *
 * Пятница с 18:00 — первое письмо в конце рабочей недели, суббота 12:00..22:00 —
 * один мягкий повтор днём, воскресенье 10:00..22:00 — каждые два часа, пока
 * человек не нажмёт «Я знаю о смене». Ночных часов нет, чтобы не будить.
 */
export const MONDAY_ACK_FRIDAY_FROM = "18:00";
export const MONDAY_ACK_SATURDAY_FROM = "12:00";
export const MONDAY_ACK_SATURDAY_UNTIL = "22:00";
export const MONDAY_ACK_SUNDAY_FROM = "10:00";
export const MONDAY_ACK_SUNDAY_UNTIL = "22:00";
export const MONDAY_ACK_SUNDAY_REPEAT_MS = 2 * 60 * 60 * 1000;
export const MONDAY_ACK_ADMIN_REPORT_AT = "20:00";

export type MondayAckPhase = "friday" | "saturday" | "sunday";

export interface MondayAckStateLike {
  signature: string;
  fridaySentAt: Date | null;
  saturdaySentAt: Date | null;
  lastSentAt: Date | null;
  acknowledgedAt: Date | null;
  undeliverableAt: Date | null;
}

/**
 * Слепок «что именно человек подтверждает».
 *
 * При изменении даты или времени смены старое подтверждение «я знаю про Утро»
 * больше не доказывает, что человек знает про Ночь — отметка сбрасывается.
 */
export function shiftAckSignature(shift: { date: string; start: string; end: string }): string {
  return `${shift.date}|${shift.start}|${shift.end}`;
}

/**
 * Короткий отпечаток `signature` для `callback_data` (лимит Telegram — 64 байта).
 *
 * Без него нажатие на старое пятничное письмо (Утро) после переноса смены на
 * Ночь молча подтверждало новую версию смены.
 */
export function shiftAckToken(signature: string): string {
  // FNV-1a 32-bit вместо node:crypto: shared импортируют оба браузерных фронта.
  let hash = 0x811c9dc5;
  for (let i = 0; i < signature.length; i += 1) {
    hash ^= signature.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/**
 * Подходит ли запись под подтверждение смен понедельника:
 * обычная смена (не дежурство, не выездное, не выходной, не отсутствие) в
 * понедельник, с часами, для которой включено напоминание и это не «День».
 */
export function isMondayAckCandidate(
  shift: { date: string; start: string | null; end: string | null; category: EntryCategory },
  template?: { category: EntryCategory; sendReminder: boolean },
): boolean {
  if (dayOfWeek(shift.date) !== 1) return false;
  if (shift.start == null || shift.end == null) return false;
  if (shift.category !== "shift") return false;
  if (template && template.category !== "shift") return false;
  const wants = template ? template.sendReminder : remindsByDefault({ start: shift.start, end: shift.end, category: shift.category });
  if (!wants) return false;
  return reminderKind({ start: shift.start, end: shift.end }) !== "day";
}

/** Ближайший понедельник и фаза для Пт/Сб/Вс; в Пн..Чт тик молчит. */
export function mondayAckTargetDate(todayDate: string): { phase: MondayAckPhase; mondayDate: string } | null {
  const dow = dayOfWeek(todayDate);
  if (dow === 5) return { phase: "friday", mondayDate: addDaysIso(todayDate, 3) };
  if (dow === 6) return { phase: "saturday", mondayDate: addDaysIso(todayDate, 2) };
  if (dow === 0) return { phase: "sunday", mondayDate: addDaysIso(todayDate, 1) };
  return null;
}

function inWindow(time: string, from: string, until?: string): boolean {
  const now = toMinutes(time);
  if (now < toMinutes(from)) return false;
  if (until !== undefined && now > toMinutes(until)) return false;
  return true;
}

/** Пора ли отправить напоминание по текущему состоянию этой смены и владельца. */
export function shouldSendMondayAck(
  phase: MondayAckPhase,
  time: string,
  nowMs: number,
  signature: string,
  state: MondayAckStateLike | undefined,
): boolean {
  // Старое состояние от другой даты/времени смены недействительно.
  const active = state && state.signature === signature ? state : undefined;
  if (active?.acknowledgedAt != null) return false;
  if (active?.undeliverableAt != null) return false;

  if (phase === "friday") {
    return inWindow(time, MONDAY_ACK_FRIDAY_FROM) && active?.fridaySentAt == null;
  }
  if (phase === "saturday") {
    return inWindow(time, MONDAY_ACK_SATURDAY_FROM, MONDAY_ACK_SATURDAY_UNTIL) && active?.saturdaySentAt == null;
  }
  if (!inWindow(time, MONDAY_ACK_SUNDAY_FROM, MONDAY_ACK_SUNDAY_UNTIL)) return false;
  if (!active?.lastSentAt) return true;
  return nowMs - active.lastSentAt.getTime() >= MONDAY_ACK_SUNDAY_REPEAT_MS;
}

/** Возвращает дату понедельника, если пора отправить воскресную сводку админам. */
export function shouldSendMondayAckAdminReport(
  todayDate: string,
  time: string,
  lastReportedMonday: string | null,
): string | null {
  const target = mondayAckTargetDate(todayDate);
  if (!target || target.phase !== "sunday") return null;
  if (toMinutes(time) < toMinutes(MONDAY_ACK_ADMIN_REPORT_AT)) return null;
  if (lastReportedMonday === target.mondayDate) return null;
  return target.mondayDate;
}

function shiftKindLabel(kind: ReminderKind): string {
  switch (kind) {
    case "early":
      return "ранняя смена";
    case "morning":
      return "утренняя смена";
    case "evening":
      return "вечерняя смена";
    case "night":
      return "ночная смена";
    default:
      return "смена";
  }
}

export function buildMondayAckText(p: {
  name: string;
  date: string;
  kind: ReminderKind;
  timeRange: string;
  location?: string | null;
  coworkers?: readonly string[];
  eveningCoworkers?: readonly string[];
  repeatNumber: number;
}): string {
  const head = p.repeatNumber > 1 ? `⏰ Напоминание №${p.repeatNumber}\n` : "";
  const label = shiftKindLabel(p.kind);
  const lines = [
    `${head}Привет, ${p.name}! В понедельник, ${formatDayMonth(p.date)}, у тебя ${label} — ${p.timeRange}.`,
  ];
  const loc = p.location?.trim();
  if (loc) lines.push(`📍 ${loc}`);
  const same = p.coworkers ? coworkersEnumeration(p.coworkers) : "";
  if (same) lines.push(`👥 В понедельник с тобой: ${same}`);
  if (p.kind === "night" && p.eveningCoworkers) {
    const evening = coworkersEnumeration(p.eveningCoworkers);
    if (evening) lines.push(`🌆 В понедельник с тобой до вечера: ${evening}`);
  }
  lines.push("Нажми «Я знаю о смене», чтобы я перестал напоминать.");
  return lines.join("\n");
}

export type MondayAckMissingReason = "unacked" | "no_telegram" | "bot_blocked";

export interface MondayAckAdminReportItem {
  displayName: string;
  shiftLabel: string;
  timeRange: string;
  reason: MondayAckMissingReason;
}

function missingReasonSuffix(reason: MondayAckMissingReason): string {
  if (reason === "no_telegram") return " — не привязан Telegram";
  if (reason === "bot_blocked") return " — бот заблокирован";
  return "";
}

export function buildMondayAckAdminReportText(
  mondayDate: string,
  items: readonly MondayAckAdminReportItem[],
): string | null {
  if (items.length === 0) return null;
  const rows = items.map(
    (item) => `• ${item.displayName} — ${item.shiftLabel} (${item.timeRange})${missingReasonSuffix(item.reason)}`,
  );
  return [
    `⚠️ На понедельник, ${formatDayMonth(mondayDate)}, не подтвердили смену:`,
    ...rows,
  ].join("\n");
}
