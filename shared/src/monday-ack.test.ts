import { describe, expect, it } from "vitest";
import {
  MONDAY_ACK_FRIDAY_FROM,
  MONDAY_ACK_SATURDAY_FROM,
  MONDAY_ACK_SATURDAY_UNTIL,
  MONDAY_ACK_SUNDAY_FROM,
  MONDAY_ACK_SUNDAY_UNTIL,
  MONDAY_ACK_SUNDAY_REPEAT_MS,
  MONDAY_ACK_ADMIN_REPORT_AT,
  isMondayAckCandidate,
  mondayAckTargetDate,
  shiftAckSignature,
  shiftAckToken,
  shouldSendMondayAck,
  shouldSendMondayAckAdminReport,
  buildMondayAckText,
  buildMondayAckAdminReportText,
  type MondayAckStateLike,
} from "./monday-ack";

const MONDAY = "2026-12-28";
const TUESDAY = "2026-12-29";
const FRIDAY = "2026-12-25";
const SATURDAY = "2026-12-26";
const SUNDAY = "2026-12-27";

describe("константы окна напоминаний понедельника", () => {
  it("фиксируют согласованное расписание", () => {
    expect(MONDAY_ACK_FRIDAY_FROM).toBe("18:00");
    expect(MONDAY_ACK_SATURDAY_FROM).toBe("12:00");
    expect(MONDAY_ACK_SATURDAY_UNTIL).toBe("22:00");
    expect(MONDAY_ACK_SUNDAY_FROM).toBe("10:00");
    expect(MONDAY_ACK_SUNDAY_UNTIL).toBe("22:00");
    expect(MONDAY_ACK_SUNDAY_REPEAT_MS).toBe(2 * 60 * 60 * 1000);
    expect(MONDAY_ACK_ADMIN_REPORT_AT).toBe("20:00");
  });
});

describe("isMondayAckCandidate", () => {
  it("берёт обычные утреннюю, вечернюю, ночную и раннюю смены понедельника", () => {
    expect(isMondayAckCandidate({ date: MONDAY, start: "08:00", end: "17:00", category: "shift" })).toBe(true);
    expect(isMondayAckCandidate({ date: MONDAY, start: "11:00", end: "20:00", category: "shift" })).toBe(true);
    expect(isMondayAckCandidate({ date: MONDAY, start: "15:00", end: "23:00", category: "shift" })).toBe(true);
    expect(isMondayAckCandidate({ date: MONDAY, start: "22:00", end: "07:00", category: "shift" })).toBe(true);
    expect(isMondayAckCandidate({ date: MONDAY, start: "07:00", end: "16:00", category: "shift" })).toBe(true);
  });

  it("пропускает обычный День 09:00–18:00 даже если у шаблона включено напоминание", () => {
    expect(
      isMondayAckCandidate(
        { date: MONDAY, start: "09:00", end: "18:00", category: "shift" },
        { category: "shift", sendReminder: true },
      ),
    ).toBe(false);
  });

  it("пропускает дежурства, выездные, выходные и отсутствия", () => {
    expect(isMondayAckCandidate({ date: MONDAY, start: "07:00", end: "16:00", category: "duty" })).toBe(false);
    expect(isMondayAckCandidate({ date: MONDAY, start: "15:00", end: "23:00", category: "duty" })).toBe(false);
    expect(isMondayAckCandidate({ date: MONDAY, start: "11:00", end: "20:00", category: "offsite" })).toBe(false);
    expect(isMondayAckCandidate({ date: MONDAY, start: "08:00", end: "17:00", category: "weekend_work" })).toBe(false);
    expect(isMondayAckCandidate({ date: MONDAY, start: null, end: null, category: "vacation" })).toBe(false);
    expect(isMondayAckCandidate({ date: MONDAY, start: null, end: null, category: "sick_leave" })).toBe(false);
  });

  it("уважает категорию и флаг sendReminder шаблона", () => {
    expect(
      isMondayAckCandidate(
        { date: MONDAY, start: "08:00", end: "17:00", category: "shift" },
        { category: "duty", sendReminder: true },
      ),
    ).toBe(false);
    expect(
      isMondayAckCandidate(
        { date: MONDAY, start: "08:00", end: "17:00", category: "shift" },
        { category: "shift", sendReminder: false },
      ),
    ).toBe(false);
    expect(
      isMondayAckCandidate(
        { date: MONDAY, start: "08:00", end: "17:00", category: "shift" },
        { category: "shift", sendReminder: true },
      ),
    ).toBe(true);
  });

  it("пропускает записи без часов и не-понедельники", () => {
    expect(isMondayAckCandidate({ date: MONDAY, start: null, end: "17:00", category: "shift" })).toBe(false);
    expect(isMondayAckCandidate({ date: MONDAY, start: "08:00", end: null, category: "shift" })).toBe(false);
    expect(isMondayAckCandidate({ date: TUESDAY, start: "08:00", end: "17:00", category: "shift" })).toBe(false);
    expect(isMondayAckCandidate({ date: FRIDAY, start: "15:00", end: "23:00", category: "shift" })).toBe(false);
  });
});

describe("mondayAckTargetDate", () => {
  it("вычисляет ближайший понедельник для Пт/Сб/Вс и молчит в Пн..Чт", () => {
    expect(mondayAckTargetDate(FRIDAY)).toEqual({ phase: "friday", mondayDate: MONDAY });
    expect(mondayAckTargetDate(SATURDAY)).toEqual({ phase: "saturday", mondayDate: MONDAY });
    expect(mondayAckTargetDate(SUNDAY)).toEqual({ phase: "sunday", mondayDate: MONDAY });
    expect(mondayAckTargetDate(MONDAY)).toBeNull();
    expect(mondayAckTargetDate(TUESDAY)).toBeNull();
    expect(mondayAckTargetDate("2026-12-23")).toBeNull(); // среда
    expect(mondayAckTargetDate("2026-12-24")).toBeNull(); // четверг
  });
});

describe("shouldSendMondayAck", () => {
  const sig = shiftAckSignature({ date: MONDAY, start: "08:00", end: "17:00" });
  const baseMs = Date.UTC(2026, 11, 25, 15, 0, 0);

  const emptyState: MondayAckStateLike = {
    signature: sig,
    fridaySentAt: null,
    saturdaySentAt: null,
    lastSentAt: null,
    acknowledgedAt: null,
    undeliverableAt: null,
  };

  it("формирует 8-значный hex-токен из signature и меняет его при правке времени", () => {
    const tMorning = shiftAckToken(shiftAckSignature({ date: MONDAY, start: "08:00", end: "17:00" }));
    const tNight = shiftAckToken(shiftAckSignature({ date: MONDAY, start: "15:00", end: "23:00" }));
    expect(tMorning).toMatch(/^[0-9a-f]{8}$/);
    expect(tNight).toMatch(/^[0-9a-f]{8}$/);
    expect(tMorning).not.toBe(tNight);
  });

  it("пятница: молчит до 18:00, шлёт один раз с 18:00", () => {
    expect(shouldSendMondayAck("friday", "17:55", baseMs, sig, undefined)).toBe(false);
    expect(shouldSendMondayAck("friday", "18:00", baseMs, sig, undefined)).toBe(true);
    expect(
      shouldSendMondayAck("friday", "20:00", baseMs, sig, {
        ...emptyState,
        fridaySentAt: new Date(baseMs),
        lastSentAt: new Date(baseMs),
      }),
    ).toBe(false);
  });

  it("суббота: шлёт один раз в окне 12:00..22:00", () => {
    expect(shouldSendMondayAck("saturday", "11:55", baseMs, sig, emptyState)).toBe(false);
    expect(shouldSendMondayAck("saturday", "12:00", baseMs, sig, emptyState)).toBe(true);
    expect(shouldSendMondayAck("saturday", "22:00", baseMs, sig, emptyState)).toBe(true);
    expect(shouldSendMondayAck("saturday", "22:05", baseMs, sig, emptyState)).toBe(false);
    expect(
      shouldSendMondayAck("saturday", "16:00", baseMs, sig, {
        ...emptyState,
        saturdaySentAt: new Date(baseMs),
        lastSentAt: new Date(baseMs),
      }),
    ).toBe(false);
  });

  it("воскресенье: шлёт в 10:00..22:00 каждые 2 часа", () => {
    const satSent = new Date(Date.UTC(2026, 11, 26, 9, 0, 0));
    const sun10 = Date.UTC(2026, 11, 27, 7, 0, 0);
    expect(shouldSendMondayAck("sunday", "09:55", sun10, sig, { ...emptyState, saturdaySentAt: satSent, lastSentAt: satSent })).toBe(false);
    expect(shouldSendMondayAck("sunday", "10:00", sun10, sig, { ...emptyState, saturdaySentAt: satSent, lastSentAt: satSent })).toBe(true);

    const sun10Sent = new Date(sun10);
    expect(
      shouldSendMondayAck("sunday", "11:55", sun10 + 115 * 60 * 1000, sig, { ...emptyState, lastSentAt: sun10Sent }),
    ).toBe(false);
    expect(
      shouldSendMondayAck("sunday", "12:00", sun10 + 120 * 60 * 1000, sig, { ...emptyState, lastSentAt: sun10Sent }),
    ).toBe(true);
    expect(shouldSendMondayAck("sunday", "22:05", sun10 + 12 * 60 * 60 * 1000, sig, { ...emptyState, lastSentAt: sun10Sent })).toBe(false);
  });

  it("останавливает напоминания после подтверждения или недоставки", () => {
    const done = { ...emptyState, acknowledgedAt: new Date(baseMs) };
    expect(shouldSendMondayAck("friday", "19:00", baseMs, sig, done)).toBe(false);
    expect(shouldSendMondayAck("saturday", "13:00", baseMs, sig, done)).toBe(false);
    expect(shouldSendMondayAck("sunday", "14:00", baseMs + 5 * 3600_000, sig, done)).toBe(false);

    const blocked = { ...emptyState, undeliverableAt: new Date(baseMs) };
    expect(shouldSendMondayAck("saturday", "13:00", baseMs, sig, blocked)).toBe(false);
    expect(shouldSendMondayAck("sunday", "14:00", baseMs + 5 * 3600_000, sig, blocked)).toBe(false);
  });

  it("при смене времени/даты смены (другая signature) игнорирует старое состояние", () => {
    const newSig = shiftAckSignature({ date: MONDAY, start: "15:00", end: "23:00" });
    const oldState: MondayAckStateLike = {
      signature: sig,
      fridaySentAt: new Date(baseMs),
      saturdaySentAt: new Date(baseMs),
      lastSentAt: new Date(baseMs),
      acknowledgedAt: new Date(baseMs),
      undeliverableAt: new Date(baseMs),
    };
    expect(shouldSendMondayAck("friday", "18:00", baseMs, newSig, oldState)).toBe(true);
    expect(shouldSendMondayAck("saturday", "12:00", baseMs, newSig, oldState)).toBe(true);
    expect(shouldSendMondayAck("sunday", "10:00", baseMs, newSig, oldState)).toBe(true);
  });
});

describe("shouldSendMondayAckAdminReport", () => {
  it("разрешает один отчёт в воскресенье с 20:00", () => {
    expect(shouldSendMondayAckAdminReport(FRIDAY, "20:00", null)).toBeNull();
    expect(shouldSendMondayAckAdminReport(SATURDAY, "20:00", null)).toBeNull();
    expect(shouldSendMondayAckAdminReport(SUNDAY, "19:55", null)).toBeNull();
    expect(shouldSendMondayAckAdminReport(SUNDAY, "20:00", null)).toBe(MONDAY);
    expect(shouldSendMondayAckAdminReport(SUNDAY, "20:05", "2026-12-21")).toBe(MONDAY);
    expect(shouldSendMondayAckAdminReport(SUNDAY, "20:05", MONDAY)).toBeNull();
  });
});

describe("тексты сообщений", () => {
  it("формирует первое письмо и повтор с местом и коллегами", () => {
    const first = buildMondayAckText({
      name: "Аня",
      date: MONDAY,
      kind: "morning",
      timeRange: "08:00–17:00",
      location: "Офис А",
      coworkers: ["Игорь"],
      repeatNumber: 1,
    });
    expect(first).toContain("Привет, Аня!");
    expect(first).toContain("утренняя смена");
    expect(first).toContain("28 декабря");
    expect(first).toContain("08:00–17:00");
    expect(first).toContain("📍 Офис А");
    expect(first).toContain("👥 В понедельник с тобой: Игорь");
    expect(first).toContain("Я знаю о смене");
    expect(first).not.toContain("Напоминание №");

    const nightRepeat = buildMondayAckText({
      name: "Марк",
      date: MONDAY,
      kind: "night",
      timeRange: "15:00–23:00",
      coworkers: ["Аня"],
      eveningCoworkers: ["Игорь"],
      repeatNumber: 3,
    });
    expect(nightRepeat).toContain("Напоминание №3");
    expect(nightRepeat).toContain("ночная смена");
    expect(nightRepeat).toContain("👥 В понедельник с тобой: Аня");
    expect(nightRepeat).toContain("🌆 В понедельник с тобой до вечера: Игорь");
  });

  it("формирует сводку админам с причинами недоставки", () => {
    expect(buildMondayAckAdminReportText(MONDAY, [])).toBeNull();
    const text = buildMondayAckAdminReportText(MONDAY, [
      { displayName: "Аня", shiftLabel: "Утро", timeRange: "08:00–17:00", reason: "unacked" },
      { displayName: "Игорь", shiftLabel: "Вечер", timeRange: "11:00–20:00", reason: "no_telegram" },
      { displayName: "Марк", shiftLabel: "Ночь", timeRange: "15:00–23:00", reason: "bot_blocked" },
    ]);
    expect(text).toContain("28 декабря");
    expect(text).toContain("Аня");
    expect(text).toContain("Игорь");
    expect(text).toContain("не привязан Telegram");
    expect(text).toContain("Марк");
    expect(text).toContain("бот заблокирован");
  });
});
