import { and, eq, inArray } from "drizzle-orm";
import type { MondayAckPhase } from "@planer/shared";
import type { Db } from "../db/client";
import { shiftAckState, type ShiftAckState } from "../db/schema";

export function getShiftAckState(db: Db, shiftId: number, employeeId: number): ShiftAckState | undefined {
  return db
    .select()
    .from(shiftAckState)
    .where(and(eq(shiftAckState.shiftId, shiftId), eq(shiftAckState.employeeId, employeeId)))
    .get();
}

export function listShiftAckStates(db: Db, shiftIds: readonly number[]): ShiftAckState[] {
  if (shiftIds.length === 0) return [];
  return db.select().from(shiftAckState).where(inArray(shiftAckState.shiftId, [...shiftIds])).all();
}

export function isShiftAcknowledged(db: Db, shiftId: number, employeeId: number, signature: string): boolean {
  const row = getShiftAckState(db, shiftId, employeeId);
  return row !== undefined && row.signature === signature && row.acknowledgedAt != null;
}

/**
 * Записать успешную отправку напоминания.
 *
 * Если `signature` изменилась (например, смену сдвинули с утра на ночь),
 * прежние отметки отправок, подтверждения и недоставки сбрасываются — это
 * новая серия напоминаний.
 */
export function recordShiftAckSent(
  db: Db,
  shiftId: number,
  employeeId: number,
  signature: string,
  phase: MondayAckPhase,
  at: Date,
): ShiftAckState {
  const existing = getShiftAckState(db, shiftId, employeeId);
  const same = existing && existing.signature === signature;
  const values = {
    shiftId,
    employeeId,
    signature,
    fridaySentAt: phase === "friday" ? at : same ? existing.fridaySentAt : null,
    saturdaySentAt: phase === "saturday" ? at : same ? existing.saturdaySentAt : null,
    lastSentAt: at,
    sentCount: same ? existing.sentCount + 1 : 1,
    acknowledgedAt: same ? existing.acknowledgedAt : null,
    undeliverableAt: same ? existing.undeliverableAt : null,
  };
  return db
    .insert(shiftAckState)
    .values(values)
    .onConflictDoUpdate({
      target: [shiftAckState.shiftId, shiftAckState.employeeId],
      set: {
        signature: values.signature,
        fridaySentAt: values.fridaySentAt,
        saturdaySentAt: values.saturdaySentAt,
        lastSentAt: values.lastSentAt,
        sentCount: values.sentCount,
        acknowledgedAt: values.acknowledgedAt,
        undeliverableAt: values.undeliverableAt,
      },
    })
    .returning()
    .get()!;
}

/** Пометить, что чат недостижим (403/удалён), чтобы тик не долбил каждые 2 часа. */
export function recordShiftAckUndeliverable(
  db: Db,
  shiftId: number,
  employeeId: number,
  signature: string,
  at: Date,
): ShiftAckState {
  const existing = getShiftAckState(db, shiftId, employeeId);
  const same = existing && existing.signature === signature;
  const values = {
    shiftId,
    employeeId,
    signature,
    fridaySentAt: same ? existing.fridaySentAt : null,
    saturdaySentAt: same ? existing.saturdaySentAt : null,
    lastSentAt: same ? existing.lastSentAt : null,
    sentCount: same ? existing.sentCount : 0,
    acknowledgedAt: same ? existing.acknowledgedAt : null,
    undeliverableAt: at,
  };
  return db
    .insert(shiftAckState)
    .values(values)
    .onConflictDoUpdate({
      target: [shiftAckState.shiftId, shiftAckState.employeeId],
      set: {
        signature: values.signature,
        fridaySentAt: values.fridaySentAt,
        saturdaySentAt: values.saturdaySentAt,
        lastSentAt: values.lastSentAt,
        sentCount: values.sentCount,
        acknowledgedAt: values.acknowledgedAt,
        undeliverableAt: values.undeliverableAt,
      },
    })
    .returning()
    .get()!;
}

/**
 * Зафиксировать нажатие «Я знаю о смене».
 *
 * Возвращает `newlyAcknowledged: false`, если эта же версия смены уже была
 * подтверждена — так обработчик не дублирует строку в журнале.
 */
export function markShiftAcknowledged(
  db: Db,
  shiftId: number,
  employeeId: number,
  signature: string,
  at: Date,
): { state: ShiftAckState; newlyAcknowledged: boolean } {
  const existing = getShiftAckState(db, shiftId, employeeId);
  const same = existing && existing.signature === signature;
  if (same && existing.acknowledgedAt != null) {
    return { state: existing, newlyAcknowledged: false };
  }
  const values = {
    shiftId,
    employeeId,
    signature,
    fridaySentAt: same ? existing.fridaySentAt : null,
    saturdaySentAt: same ? existing.saturdaySentAt : null,
    lastSentAt: same ? existing.lastSentAt : null,
    sentCount: same ? existing.sentCount : 0,
    acknowledgedAt: at,
    undeliverableAt: null,
  };
  const state = db
    .insert(shiftAckState)
    .values(values)
    .onConflictDoUpdate({
      target: [shiftAckState.shiftId, shiftAckState.employeeId],
      set: {
        signature: values.signature,
        fridaySentAt: values.fridaySentAt,
        saturdaySentAt: values.saturdaySentAt,
        lastSentAt: values.lastSentAt,
        sentCount: values.sentCount,
        acknowledgedAt: values.acknowledgedAt,
        undeliverableAt: values.undeliverableAt,
      },
    })
    .returning()
    .get()!;
  return { state, newlyAcknowledged: true };
}
