import type { Bot } from "grammy";
import {
  addressOf,
  buildMondayAckAdminReportText,
  buildMondayAckText,
  clampTelegramText,
  isAbsentOn,
  isMondayAckCandidate,
  mondayAckTargetDate,
  reminderKind,
  shiftAckSignature,
  shiftAckToken,
  shouldSendMondayAck,
  shouldSendMondayAckAdminReport,
  type MondayAckAdminReportItem,
} from "@planer/shared";
import type { Db } from "../db/client";
import type { Shift, ShiftTemplate } from "../db/schema";
import { employeesByIds, getEmployeeById } from "../repo/employees";
import { getShift, listEmployeeShiftsOverlapping, listShiftsInRange, listShiftsOverlapping } from "../repo/shifts";
import { getTemplate, templatesByIds } from "../repo/templates";
import {
  getShiftAckState,
  listShiftAckStates,
  recordShiftAckSent,
  recordShiftAckUndeliverable,
} from "../repo/shift-ack";
import { mondayAckReportFor, markMondayAckReportSent, restoreMondayAckReportSent } from "../repo/settings";
import { recordAudit } from "../repo/audit";
import { notifyAdmins, notifyMondayShiftAck, reachedNobody, scheduleLink } from "../bot/notify";
import { safeErrorMessage } from "../util/safe-error";
import { coworkerNamesFor } from "./reminder-service";

type LocalNow = { date: string; time: string };

interface CandidateRow {
  shift: Shift;
  template: ShiftTemplate | undefined;
  employeeId: number;
  signature: string;
}

function mondayCandidates(db: Db, mondayDate: string): CandidateRow[] {
  const dayEntries = listShiftsOverlapping(db, mondayDate, mondayDate);
  const dayShifts = listShiftsInRange(db, mondayDate, mondayDate);
  const templates = templatesByIds(db, dayShifts.map((s) => s.templateId));
  const people = employeesByIds(db, dayShifts.flatMap((s) => (s.employeeId == null ? [] : [s.employeeId])));
  const result: CandidateRow[] = [];
  for (const shift of dayShifts) {
    if (shift.employeeId == null || shift.start == null || shift.end == null) continue;
    const owner = people.get(shift.employeeId);
    if (!owner?.isActive || owner.isObserver) continue;
    if (isAbsentOn(dayEntries, shift.employeeId, mondayDate)) continue;
    const template = shift.templateId == null ? undefined : templates.get(shift.templateId);
    if (!isMondayAckCandidate(shift, template)) continue;
    result.push({
      shift,
      template,
      employeeId: shift.employeeId,
      signature: shiftAckSignature({ date: shift.date, start: shift.start, end: shift.end }),
    });
  }
  return result;
}

function shiftShortLabel(shift: Shift, template: ShiftTemplate | undefined): string {
  if (template?.name) return template.name;
  const kind = reminderKind({ start: shift.start!, end: shift.end! });
  if (kind === "early") return "Ранняя";
  if (kind === "morning") return "Утро";
  if (kind === "evening") return "Вечер";
  if (kind === "night") return "Ночь";
  return "Смена";
}

function prepareAckMessage(db: Db, shiftId: number, expectedEmployeeId: number, expectedSignature: string, mondayDate: string) {
  const shift = getShift(db, shiftId);
  if (!shift || shift.date !== mondayDate || shift.employeeId !== expectedEmployeeId || shift.start == null || shift.end == null) {
    return undefined;
  }
  const signature = shiftAckSignature({ date: shift.date, start: shift.start, end: shift.end });
  if (signature !== expectedSignature) return undefined;
  const template = shift.templateId == null ? undefined : getTemplate(db, shift.templateId);
  if (!isMondayAckCandidate(shift, template)) return undefined;
  const owner = getEmployeeById(db, expectedEmployeeId);
  if (!owner?.isActive || owner.isObserver || owner.telegramUserId == null) return undefined;
  if (isAbsentOn(listEmployeeShiftsOverlapping(db, expectedEmployeeId, mondayDate, mondayDate), expectedEmployeeId, mondayDate)) {
    return undefined;
  }
  return { shift, template, owner, signature };
}

/**
 * Напоминания с подтверждением «Я знаю о смене» для утренних, вечерних и ночных
 * смен понедельника (Пт 18:00 — 1 раз, Сб 12:00..22:00 — 1 раз, Вс 10:00..22:00
 * — каждые 2 часа) и воскресная сводка админам в 20:00.
 */
export async function runMondayAckTick(
  db: Db,
  bot: Bot,
  now: LocalNow | (() => LocalNow),
  nowMs: number | (() => number) = Date.now,
  publicUrl?: string,
): Promise<number> {
  const readNow = typeof now === "function" ? now : () => now;
  const readMs = typeof nowMs === "function" ? nowMs : () => nowMs;
  const initialNow = readNow();
  const target = mondayAckTargetDate(initialNow.date);
  if (!target) return 0;

  let sent = 0;
  const candidates = mondayCandidates(db, target.mondayDate);
  const appUrl = publicUrl ? `${publicUrl}/app/` : undefined;

  for (const candidate of candidates) {
    try {
      const currentNow = readNow();
      const currentMs = readMs();
      const existing = getShiftAckState(db, candidate.shift.id, candidate.employeeId);
      if (!shouldSendMondayAck(target.phase, currentNow.time, currentMs, candidate.signature, existing)) continue;

      const fresh = prepareAckMessage(db, candidate.shift.id, candidate.employeeId, candidate.signature, target.mondayDate);
      if (!fresh) continue;

      const kind = reminderKind({ start: fresh.shift.start!, end: fresh.shift.end! });
      const coworkers = coworkerNamesFor(db, { date: fresh.shift.date, kind, employeeId: fresh.owner.id });
      const eveningCoworkers = kind === "night"
        ? coworkerNamesFor(db, { date: fresh.shift.date, kind: "evening", employeeId: fresh.owner.id })
        : [];
      const repeatNumber = (existing && existing.signature === fresh.signature ? existing.sentCount : 0) + 1;
      const text = clampTelegramText(
        buildMondayAckText({
          name: addressOf(fresh.owner),
          date: fresh.shift.date,
          kind,
          timeRange: `${fresh.shift.start}–${fresh.shift.end}`,
          location: fresh.shift.location,
          coworkers,
          eveningCoworkers,
          repeatNumber,
        }),
        () => "Подробности — в графике.",
      );

      const outcome = await notifyMondayShiftAck(
        bot,
        fresh.owner.telegramUserId!,
        fresh.shift.id,
        shiftAckToken(fresh.signature),
        text,
        appUrl,
      );
      const stamp = new Date(readMs());
      if (outcome.ok) {
        recordShiftAckSent(db, fresh.shift.id, fresh.owner.id, fresh.signature, target.phase, stamp);
        sent += 1;
      } else if (outcome.permanent) {
        recordShiftAckUndeliverable(db, fresh.shift.id, fresh.owner.id, fresh.signature, stamp);
        recordAudit(db, "reminder_undeliverable", null, {
          employeeId: fresh.owner.id,
          displayName: fresh.owner.displayName,
          shiftId: fresh.shift.id,
          errorCode: outcome.errorCode,
        });
      }
    } catch (error) {
      console.error(`runMondayAckTick: shift ${candidate.shift.id} failed:`, safeErrorMessage(error));
    }
  }

  const reportNow = readNow();
  const reportMonday = shouldSendMondayAckAdminReport(reportNow.date, reportNow.time, mondayAckReportFor(db));
  if (!reportMonday) return sent;

  // Перечитываем кандидатов и их состояния после отправок/403 выше, чтобы только что
  // обнаруженная блокировка бота сразу попала в сводку админам.
  const freshCandidates = mondayCandidates(db, reportMonday);
  const stateMap = new Map(
    listShiftAckStates(db, freshCandidates.map((c) => c.shift.id)).map((s) => [`${s.shiftId}:${s.employeeId}`, s]),
  );
  const people = employeesByIds(db, freshCandidates.map((c) => c.employeeId));
  freshCandidates.sort(
    (a, b) =>
      (a.shift.start ?? "").localeCompare(b.shift.start ?? "") ||
      (people.get(a.employeeId)?.displayName ?? "").localeCompare(people.get(b.employeeId)?.displayName ?? "", "ru"),
  );
  const missing: MondayAckAdminReportItem[] = [];
  for (const c of freshCandidates) {
    const state = stateMap.get(`${c.shift.id}:${c.employeeId}`);
    const active = state && state.signature === c.signature ? state : undefined;
    if (active?.acknowledgedAt != null) continue;
    const owner = people.get(c.employeeId);
    if (!owner) continue;
    const reason = owner.telegramUserId == null
      ? "no_telegram"
      : active?.undeliverableAt != null || owner.botBlockedAt != null
        ? "bot_blocked"
        : "unacked";
    missing.push({
      displayName: owner.displayName,
      shiftLabel: shiftShortLabel(c.shift, c.template),
      timeRange: `${c.shift.start}–${c.shift.end}`,
      reason,
    });
  }

  const previous = mondayAckReportFor(db);
  markMondayAckReportSent(db, reportMonday);
  const rawReportText = buildMondayAckAdminReportText(reportMonday, missing);
  if (!rawReportText) return sent;
  const reportText = clampTelegramText(rawReportText, () => "Полный список — в графике.");

  const action = publicUrl ? { text: "📅 Открыть график", webApp: scheduleLink(publicUrl, reportMonday) } : undefined;
  const reach = await notifyAdmins(bot, db, "shift_ack", reportText, action);
  if (reachedNobody(reach)) {
    restoreMondayAckReportSent(db, previous);
    return sent;
  }
  if (reach.delivered > 0) {
    recordAudit(db, "shift_ack_admin_report", null, { mondayDate: reportMonday, missing: missing.length });
  }
  return sent;
}
