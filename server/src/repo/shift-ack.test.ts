import { describe, expect, it } from "vitest";
import { makeTestDb } from "../db/testdb";
import { createEmployee } from "./employees";
import { createShift, deleteShift } from "./shifts";
import { mondayAckReportFor, markMondayAckReportSent, restoreMondayAckReportSent } from "./settings";
import {
  getShiftAckState,
  listShiftAckStates,
  recordShiftAckSent,
  recordShiftAckUndeliverable,
  markShiftAcknowledged,
  isShiftAcknowledged,
} from "./shift-ack";

const MONDAY = "2026-12-28";
const SIG_MORNING = `${MONDAY}|08:00|17:00`;
const SIG_NIGHT = `${MONDAY}|15:00|23:00`;

describe("shift-ack repository", () => {
  it("сохраняет историю отправок по фазам Пт/Сб/Вс", () => {
    const db = makeTestDb();
    const anya = createEmployee(db, { displayName: "Аня" });
    const shift = createShift(db, { date: MONDAY, start: "08:00", end: "17:00", category: "shift", employeeId: anya.id });

    const fri = new Date("2026-12-25T15:00:00.000Z");
    const sat = new Date("2026-12-26T09:00:00.000Z");
    const sun = new Date("2026-12-27T07:00:00.000Z");

    const afterFri = recordShiftAckSent(db, shift.id, anya.id, SIG_MORNING, "friday", fri);
    expect(afterFri.sentCount).toBe(1);
    expect(afterFri.fridaySentAt?.getTime()).toBe(fri.getTime());
    expect(afterFri.saturdaySentAt).toBeNull();
    expect(afterFri.lastSentAt?.getTime()).toBe(fri.getTime());

    const afterSat = recordShiftAckSent(db, shift.id, anya.id, SIG_MORNING, "saturday", sat);
    expect(afterSat.sentCount).toBe(2);
    expect(afterSat.fridaySentAt?.getTime()).toBe(fri.getTime());
    expect(afterSat.saturdaySentAt?.getTime()).toBe(sat.getTime());
    expect(afterSat.lastSentAt?.getTime()).toBe(sat.getTime());

    const afterSun = recordShiftAckSent(db, shift.id, anya.id, SIG_MORNING, "sunday", sun);
    expect(afterSun.sentCount).toBe(3);
    expect(afterSun.fridaySentAt?.getTime()).toBe(fri.getTime());
    expect(afterSun.saturdaySentAt?.getTime()).toBe(sat.getTime());
    expect(afterSun.lastSentAt?.getTime()).toBe(sun.getTime());
  });

  it("сбрасывает старые отметки при смене signature", () => {
    const db = makeTestDb();
    const anya = createEmployee(db, { displayName: "Аня" });
    const shift = createShift(db, { date: MONDAY, start: "08:00", end: "17:00", category: "shift", employeeId: anya.id });

    const fri = new Date("2026-12-25T15:00:00.000Z");
    const sat = new Date("2026-12-26T09:00:00.000Z");
    recordShiftAckSent(db, shift.id, anya.id, SIG_MORNING, "friday", fri);
    recordShiftAckUndeliverable(db, shift.id, anya.id, SIG_MORNING, fri);
    markShiftAcknowledged(db, shift.id, anya.id, SIG_MORNING, fri);

    const reset = recordShiftAckSent(db, shift.id, anya.id, SIG_NIGHT, "saturday", sat);
    expect(reset.signature).toBe(SIG_NIGHT);
    expect(reset.sentCount).toBe(1);
    expect(reset.fridaySentAt).toBeNull();
    expect(reset.saturdaySentAt?.getTime()).toBe(sat.getTime());
    expect(reset.acknowledgedAt).toBeNull();
    expect(reset.undeliverableAt).toBeNull();
  });

  it("фиксирует подтверждение идемпотентно и сбрасывает его при смене signature", () => {
    const db = makeTestDb();
    const anya = createEmployee(db, { displayName: "Аня" });
    const shift = createShift(db, { date: MONDAY, start: "08:00", end: "17:00", category: "shift", employeeId: anya.id });
    const at = new Date("2026-12-25T16:00:00.000Z");

    expect(isShiftAcknowledged(db, shift.id, anya.id, SIG_MORNING)).toBe(false);
    expect(markShiftAcknowledged(db, shift.id, anya.id, SIG_MORNING, at).newlyAcknowledged).toBe(true);
    expect(isShiftAcknowledged(db, shift.id, anya.id, SIG_MORNING)).toBe(true);
    expect(markShiftAcknowledged(db, shift.id, anya.id, SIG_MORNING, at).newlyAcknowledged).toBe(false);

    // Время смены поменялось — старое подтверждение не подходит.
    expect(isShiftAcknowledged(db, shift.id, anya.id, SIG_NIGHT)).toBe(false);
    expect(markShiftAcknowledged(db, shift.id, anya.id, SIG_NIGHT, at).newlyAcknowledged).toBe(true);
    expect(isShiftAcknowledged(db, shift.id, anya.id, SIG_NIGHT)).toBe(true);
  });

  it("помечает недоставку и возвращает список состояний по сменам", () => {
    const db = makeTestDb();
    const anya = createEmployee(db, { displayName: "Аня" });
    const igor = createEmployee(db, { displayName: "Игорь" });
    const s1 = createShift(db, { date: MONDAY, start: "08:00", end: "17:00", category: "shift", employeeId: anya.id });
    const s2 = createShift(db, { date: MONDAY, start: "15:00", end: "23:00", category: "shift", employeeId: igor.id });
    const at = new Date("2026-12-25T15:00:00.000Z");

    recordShiftAckUndeliverable(db, s1.id, anya.id, SIG_MORNING, at);
    recordShiftAckSent(db, s2.id, igor.id, SIG_NIGHT, "friday", at);

    const states = listShiftAckStates(db, [s1.id, s2.id]);
    expect(states).toHaveLength(2);
    expect(getShiftAckState(db, s1.id, anya.id)?.undeliverableAt?.getTime()).toBe(at.getTime());
    expect(getShiftAckState(db, s2.id, igor.id)?.undeliverableAt).toBeNull();
  });

  it("удаление смены каскадно удаляет строки из shift_ack_state", () => {
    const db = makeTestDb();
    const anya = createEmployee(db, { displayName: "Аня" });
    const shift = createShift(db, { date: MONDAY, start: "08:00", end: "17:00", category: "shift", employeeId: anya.id });
    recordShiftAckSent(db, shift.id, anya.id, SIG_MORNING, "friday", new Date());

    const res = deleteShift(db, shift.id);
    expect(res.deleted).toBe(true);
    expect(getShiftAckState(db, shift.id, anya.id)).toBeUndefined();
  });

  it("хранит, обновляет и откатывает отметку воскресного отчёта админам", () => {
    const db = makeTestDb();
    expect(mondayAckReportFor(db)).toBeNull();
    markMondayAckReportSent(db, "2026-12-21");
    expect(mondayAckReportFor(db)).toBe("2026-12-21");
    markMondayAckReportSent(db, MONDAY);
    expect(mondayAckReportFor(db)).toBe(MONDAY);
    restoreMondayAckReportSent(db, "2026-12-21");
    expect(mondayAckReportFor(db)).toBe("2026-12-21");
    restoreMondayAckReportSent(db, null);
    expect(mondayAckReportFor(db)).toBeNull();
  });
});
