import { describe, expect, it, vi } from "vitest";
import { Bot, GrammyError } from "grammy";
import { makeTestDb } from "../db/testdb";
import { createEmployee, linkTelegramAccount, setEmployeeAdmin, setEmployeeObserver, setRemindersEnabled, archiveEmployee } from "../repo/employees";
import { shiftTemplates } from "../db/schema";
import { createShift, updateShift } from "../repo/shifts";
import { setNoticeMuted } from "../repo/notice-prefs";
import { queryAudit } from "../repo/audit";
import { markShiftAcknowledged } from "../repo/shift-ack";
import { shiftAckSignature, shiftAckToken } from "@planer/shared";
import { runMondayAckTick } from "./monday-ack-service";
import { runReminderTick } from "./reminder-service";
import type { Db } from "../db/client";

const FRIDAY = "2026-12-25";
const SATURDAY = "2026-12-26";
const SUNDAY = "2026-12-27";
const MONDAY = "2026-12-28";
const TUESDAY = "2026-12-29";

const PUBLIC_URL = "https://planer.example";

function fakeBot(opts: { failChatIds?: Set<number>; failCode?: number; failDesc?: string } = {}) {
  const sent: { chatId: number; text: string; replyMarkup?: unknown }[] = [];
  const bot = new Bot("0:fake");
  bot.botInfo = { id: 1, is_bot: true, first_name: "Test", username: "test_bot" } as never;
  bot.api.config.use(async (_prev, method, payload) => {
    const p = payload as { chat_id: number; text: string; reply_markup?: unknown };
    if (method === "sendMessage") {
      if (opts.failChatIds?.has(p.chat_id)) {
        throw new GrammyError(
          opts.failDesc ?? "Forbidden: bot was blocked by the user",
          { ok: false, error_code: opts.failCode ?? 403, description: opts.failDesc ?? "Forbidden: bot was blocked by the user" },
          "sendMessage",
          payload as never,
        );
      }
      sent.push({ chatId: p.chat_id, text: p.text, replyMarkup: p.reply_markup });
      return { ok: true, result: { message_id: sent.length, date: 0, chat: { id: p.chat_id, type: "private" } } } as never;
    }
    return { ok: true, result: true } as never;
  });
  return { bot, sent };
}

function worker(db: Db, name: string, tgId: number) {
  createEmployee(db, { displayName: name, inviteToken: `inv-${tgId}` });
  return linkTelegramAccount(db, `inv-${tgId}`, tgId)!;
}

function setupTemplates(db: Db) {
  const ins = (v: { name: string; category: "shift" | "duty"; start: string; end: string; sendReminder: boolean }) =>
    db.insert(shiftTemplates).values(v).returning().get()!;
  const morning = ins({ name: "Утро", category: "shift", start: "08:00", end: "17:00", sendReminder: true });
  const day = ins({ name: "День", category: "shift", start: "09:00", end: "18:00", sendReminder: false });
  const evening = ins({ name: "Вечер", category: "shift", start: "11:00", end: "20:00", sendReminder: true });
  const night = ins({ name: "Ночь", category: "shift", start: "15:00", end: "23:00", sendReminder: true });
  const duty = ins({ name: "Дежурство с 07:00", category: "duty", start: "07:00", end: "16:00", sendReminder: true });
  return { morning, day, evening, night, duty };
}

const ms = (iso: string) => new Date(iso).getTime();

describe("runMondayAckTick", () => {
  it("пятница: молчит до 18:00, шлёт один раз с 18:00 только для Утро/Вечер/Ночь без кнопки 🔕", async () => {
    const db = makeTestDb();
    const { bot, sent } = fakeBot();
    const t = setupTemplates(db);
    const anya = worker(db, "Аня", 101);
    const igor = worker(db, "Игорь", 102);
    const mark = worker(db, "Марк", 103);
    const lena = worker(db, "Лена", 104);
    const oleg = worker(db, "Олег", 105);

    const sAnya = createShift(db, { date: MONDAY, start: "08:00", end: "17:00", category: "shift", employeeId: anya.id, templateId: t.morning.id });
    createShift(db, { date: MONDAY, start: "11:00", end: "20:00", category: "shift", employeeId: igor.id, templateId: t.evening.id });
    createShift(db, { date: MONDAY, start: "15:00", end: "23:00", category: "shift", employeeId: mark.id, templateId: t.night.id });
    createShift(db, { date: MONDAY, start: "09:00", end: "18:00", category: "shift", employeeId: lena.id, templateId: t.day.id });
    createShift(db, { date: MONDAY, start: "07:00", end: "16:00", category: "duty", employeeId: oleg.id, templateId: t.duty.id });

    expect(await runMondayAckTick(db, bot, { date: FRIDAY, time: "17:55" }, ms("2026-12-25T14:55:00Z"), PUBLIC_URL)).toBe(0);
    expect(sent).toHaveLength(0);

    expect(await runMondayAckTick(db, bot, { date: FRIDAY, time: "18:00" }, ms("2026-12-25T15:00:00Z"), PUBLIC_URL)).toBe(3);
    expect(sent.map((m) => m.chatId).sort()).toEqual([101, 102, 103]);

    const anyaMsg = sent.find((m) => m.chatId === 101)!;
    const kbJson = JSON.stringify(anyaMsg.replyMarkup);
    const expectedToken = shiftAckToken(shiftAckSignature({ date: MONDAY, start: "08:00", end: "17:00" }));
    expect(kbJson).toContain(`shift:ack:${sAnya.id}:${expectedToken}`);
    expect(kbJson).toContain("Я знаю о смене");
    expect(kbJson).toContain(`${PUBLIC_URL}/app/`);
    expect(kbJson).not.toContain("reminders:off");

    // Второе срабатывание в пятницу не дублирует.
    expect(await runMondayAckTick(db, bot, { date: FRIDAY, time: "20:00" }, ms("2026-12-25T17:00:00Z"), PUBLIC_URL)).toBe(0);
    expect(sent).toHaveLength(3);
  });

  it("суббота: шлёт один раз в 12:00..22:00 только неподтвердившим", async () => {
    const db = makeTestDb();
    const { bot, sent } = fakeBot();
    const t = setupTemplates(db);
    const anya = worker(db, "Аня", 101);
    const igor = worker(db, "Игорь", 102);

    const sAnya = createShift(db, { date: MONDAY, start: "08:00", end: "17:00", category: "shift", employeeId: anya.id, templateId: t.morning.id });
    createShift(db, { date: MONDAY, start: "11:00", end: "20:00", category: "shift", employeeId: igor.id, templateId: t.evening.id });

    await runMondayAckTick(db, bot, { date: FRIDAY, time: "18:00" }, ms("2026-12-25T15:00:00Z"));
    markShiftAcknowledged(db, sAnya.id, anya.id, shiftAckSignature({ date: MONDAY, start: "08:00", end: "17:00" }), new Date("2026-12-25T16:00:00Z"));
    sent.length = 0;

    expect(await runMondayAckTick(db, bot, { date: SATURDAY, time: "11:55" }, ms("2026-12-26T08:55:00Z"))).toBe(0);
    expect(await runMondayAckTick(db, bot, { date: SATURDAY, time: "12:00" }, ms("2026-12-26T09:00:00Z"))).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.chatId).toBe(102);
    expect(sent[0]!.text).toContain("Напоминание №2");

    expect(await runMondayAckTick(db, bot, { date: SATURDAY, time: "16:00" }, ms("2026-12-26T13:00:00Z"))).toBe(0);
    expect(sent).toHaveLength(1);
  });

  it("воскресенье: шлёт в 10:00..22:00 каждые 2 часа, пока не подтверждено", async () => {
    const db = makeTestDb();
    const { bot, sent } = fakeBot();
    const t = setupTemplates(db);
    const anya = worker(db, "Аня", 101);
    const shift = createShift(db, { date: MONDAY, start: "08:00", end: "17:00", category: "shift", employeeId: anya.id, templateId: t.morning.id });

    await runMondayAckTick(db, bot, { date: SATURDAY, time: "12:00" }, ms("2026-12-26T09:00:00Z"));
    sent.length = 0;

    expect(await runMondayAckTick(db, bot, { date: SUNDAY, time: "09:55" }, ms("2026-12-27T06:55:00Z"))).toBe(0);
    expect(await runMondayAckTick(db, bot, { date: SUNDAY, time: "10:00" }, ms("2026-12-27T07:00:00Z"))).toBe(1);
    expect(await runMondayAckTick(db, bot, { date: SUNDAY, time: "11:30" }, ms("2026-12-27T08:30:00Z"))).toBe(0);
    expect(await runMondayAckTick(db, bot, { date: SUNDAY, time: "12:00" }, ms("2026-12-27T09:00:00Z"))).toBe(1);
    expect(sent).toHaveLength(2);

    markShiftAcknowledged(db, shift.id, anya.id, shiftAckSignature({ date: MONDAY, start: "08:00", end: "17:00" }), new Date("2026-12-27T09:30:00Z"));
    expect(await runMondayAckTick(db, bot, { date: SUNDAY, time: "14:00" }, ms("2026-12-27T11:00:00Z"))).toBe(0);
    expect(await runMondayAckTick(db, bot, { date: SUNDAY, time: "22:05" }, ms("2026-12-27T19:05:00Z"))).toBe(0);
  });

  it("игнорирует remindersEnabled=false, но пропускает отсутствующих, архивных и наблюдателей", async () => {
    const db = makeTestDb();
    const { bot, sent } = fakeBot();
    const t = setupTemplates(db);

    const muted = worker(db, "Аня", 101);
    setRemindersEnabled(db, muted.id, false);
    const sick = worker(db, "Игорь", 102);
    const observer = worker(db, "Марк", 103);
    setEmployeeObserver(db, observer.id, true);
    const archived = worker(db, "Лена", 104);
    archiveEmployee(db, archived.id, FRIDAY);

    createShift(db, { date: MONDAY, start: "08:00", end: "17:00", category: "shift", employeeId: muted.id, templateId: t.morning.id });
    createShift(db, { date: MONDAY, start: "08:00", end: "17:00", category: "shift", employeeId: sick.id, templateId: t.morning.id });
    createShift(db, { date: "2026-12-27", endDate: "2026-12-30", category: "sick_leave", employeeId: sick.id });
    createShift(db, { date: MONDAY, start: "08:00", end: "17:00", category: "shift", employeeId: observer.id, templateId: t.morning.id });
    createShift(db, { date: MONDAY, start: "08:00", end: "17:00", category: "shift", employeeId: archived.id, templateId: t.morning.id });

    await runMondayAckTick(db, bot, { date: FRIDAY, time: "18:00" }, ms("2026-12-25T15:00:00Z"));
    expect(sent.map((m) => m.chatId)).toEqual([101]);
  });

  it("при переназначении смены и смене времени требует нового подтверждения", async () => {
    const db = makeTestDb();
    const { bot, sent } = fakeBot();
    const t = setupTemplates(db);
    const anya = worker(db, "Аня", 101);
    const igor = worker(db, "Игорь", 102);
    const shift = createShift(db, { date: MONDAY, start: "08:00", end: "17:00", category: "shift", employeeId: anya.id, templateId: t.morning.id });

    await runMondayAckTick(db, bot, { date: FRIDAY, time: "18:00" }, ms("2026-12-25T15:00:00Z"));
    markShiftAcknowledged(db, shift.id, anya.id, shiftAckSignature({ date: MONDAY, start: "08:00", end: "17:00" }), new Date("2026-12-25T16:00:00Z"));

    // Смена переехала к Игорю — Игорь должен получить уведомление.
    updateShift(db, shift.id, { employeeId: igor.id });
    sent.length = 0;
    await runMondayAckTick(db, bot, { date: SATURDAY, time: "12:00" }, ms("2026-12-26T09:00:00Z"));
    expect(sent.map((m) => m.chatId)).toEqual([102]);

    // Игорь подтвердил, но смену перенесли с Утра на Ночь — нужно новое подтверждение.
    markShiftAcknowledged(db, shift.id, igor.id, shiftAckSignature({ date: MONDAY, start: "08:00", end: "17:00" }), new Date("2026-12-26T09:30:00Z"));
    updateShift(db, shift.id, { start: "15:00", end: "23:00", templateId: t.night.id });
    sent.length = 0;
    await runMondayAckTick(db, bot, { date: SUNDAY, time: "10:00" }, ms("2026-12-27T07:00:00Z"));
    expect(sent.map((m) => m.chatId)).toEqual([102]);
    expect(sent[0]!.text).toContain("ночная смена");
  });

  it("при 403 помечает недоставку, пишет аудит и не долбит повторно", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const db = makeTestDb();
      const { bot, sent } = fakeBot({ failChatIds: new Set([101]), failCode: 403 });
      const t = setupTemplates(db);
      const anya = worker(db, "Аня", 101);
      createShift(db, { date: MONDAY, start: "08:00", end: "17:00", category: "shift", employeeId: anya.id, templateId: t.morning.id });

      expect(await runMondayAckTick(db, bot, { date: SUNDAY, time: "10:00" }, ms("2026-12-27T07:00:00Z"))).toBe(0);
      expect(sent).toHaveLength(0);
      expect(queryAudit(db, { types: ["reminder_undeliverable"], limit: 20 }).rows).toHaveLength(1);

      // Повтор через 2 часа не должен пытаться снова и не дублирует аудит.
      expect(await runMondayAckTick(db, bot, { date: SUNDAY, time: "12:00" }, ms("2026-12-27T09:00:00Z"))).toBe(0);
      expect(queryAudit(db, { types: ["reminder_undeliverable"], limit: 20 }).rows).toHaveLength(1);
    } finally {
      errorLog.mockRestore();
    }
  });

  it("в воскресенье в 20:00 шлёт админам сводку один раз с причинами недоставки", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const db = makeTestDb();
      const { bot, sent } = fakeBot({ failChatIds: new Set([103]), failCode: 403 });
      const t = setupTemplates(db);
      const admin = worker(db, "Олег", 900);
      setEmployeeAdmin(db, admin.id, true);

      const anya = worker(db, "Аня", 101);
      const igor = createEmployee(db, { displayName: "Игорь" }); // без Telegram
      const mark = worker(db, "Марк", 103); // 403
      const lena = worker(db, "Лена", 104); // подтвердит

      createShift(db, { date: MONDAY, start: "08:00", end: "17:00", category: "shift", employeeId: anya.id, templateId: t.morning.id });
      createShift(db, { date: MONDAY, start: "11:00", end: "20:00", category: "shift", employeeId: igor.id, templateId: t.evening.id });
      createShift(db, { date: MONDAY, start: "15:00", end: "23:00", category: "shift", employeeId: mark.id, templateId: t.night.id });
      const sLena = createShift(db, { date: MONDAY, start: "08:00", end: "17:00", category: "shift", employeeId: lena.id, templateId: t.morning.id });
      markShiftAcknowledged(db, sLena.id, lena.id, shiftAckSignature({ date: MONDAY, start: "08:00", end: "17:00" }), new Date("2026-12-27T08:00:00Z"));

      await runMondayAckTick(db, bot, { date: SUNDAY, time: "19:55" }, ms("2026-12-27T16:55:00Z"), PUBLIC_URL);
      expect(sent.filter((m) => m.chatId === 900)).toHaveLength(0);

      await runMondayAckTick(db, bot, { date: SUNDAY, time: "20:00" }, ms("2026-12-27T17:00:00Z"), PUBLIC_URL);
      const adminMsgs = sent.filter((m) => m.chatId === 900);
      expect(adminMsgs).toHaveLength(1);
      expect(adminMsgs[0]!.text).toContain("Аня");
      expect(adminMsgs[0]!.text).toContain("Игорь");
      expect(adminMsgs[0]!.text).toContain("не привязан Telegram");
      expect(adminMsgs[0]!.text).toContain("Марк");
      expect(adminMsgs[0]!.text).toContain("бот заблокирован");
      expect(adminMsgs[0]!.text).not.toContain("Лена");
      const kbJson = JSON.stringify(adminMsgs[0]!.replyMarkup);
      expect(kbJson).toContain("notice:mute:shift_ack");
      expect(kbJson).toContain(`date=${MONDAY}`);
      expect(queryAudit(db, { types: ["shift_ack_admin_report"], limit: 20 }).rows).toHaveLength(1);

      // Повторный тик не дублирует сводку.
      await runMondayAckTick(db, bot, { date: SUNDAY, time: "20:05" }, ms("2026-12-27T17:05:00Z"), PUBLIC_URL);
      expect(sent.filter((m) => m.chatId === 900)).toHaveLength(1);
    } finally {
      errorLog.mockRestore();
    }
  });

  it("молчит админам, если все подтвердили, и откатывает отметку при сбое доставки всем админам", async () => {
    const db = makeTestDb();
    const { bot, sent } = fakeBot();
    const t = setupTemplates(db);
    const admin = worker(db, "Олег", 900);
    setEmployeeAdmin(db, admin.id, true);
    const anya = worker(db, "Аня", 101);
    const s = createShift(db, { date: MONDAY, start: "08:00", end: "17:00", category: "shift", employeeId: anya.id, templateId: t.morning.id });
    markShiftAcknowledged(db, s.id, anya.id, shiftAckSignature({ date: MONDAY, start: "08:00", end: "17:00" }), new Date("2026-12-27T08:00:00Z"));

    await runMondayAckTick(db, bot, { date: SUNDAY, time: "20:00" }, ms("2026-12-27T17:00:00Z"));
    expect(sent).toHaveLength(0);

    // Проверка отката при reachedNobody.
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const db2 = makeTestDb();
      const t2 = setupTemplates(db2);
      const admin2 = worker(db2, "Олег", 900);
      setEmployeeAdmin(db2, admin2.id, true);
      const igor = worker(db2, "Игорь", 102);
      createShift(db2, { date: MONDAY, start: "08:00", end: "17:00", category: "shift", employeeId: igor.id, templateId: t2.morning.id });

      const down = fakeBot({ failChatIds: new Set([900]), failCode: 500, failDesc: "Server error" });
      await runMondayAckTick(db2, down.bot, { date: SUNDAY, time: "20:00" }, ms("2026-12-27T17:00:00Z"));
      expect(queryAudit(db2, { types: ["shift_ack_admin_report"], limit: 20 }).rows).toHaveLength(0);

      // Когда Telegram ожил, сводка уходит на следующем тике.
      const up = fakeBot();
      await runMondayAckTick(db2, up.bot, { date: SUNDAY, time: "20:05" }, ms("2026-12-27T17:05:00Z"));
      expect(up.sent.filter((m) => m.chatId === 900)).toHaveLength(1);

      // Если все админы замутили shift_ack — тик не пытается снова.
      const db3 = makeTestDb();
      const t3 = setupTemplates(db3);
      const admin3 = worker(db3, "Олег", 900);
      setEmployeeAdmin(db3, admin3.id, true);
      setNoticeMuted(db3, admin3.id, "shift_ack", true);
      const mark = worker(db3, "Марк", 103);
      createShift(db3, { date: MONDAY, start: "08:00", end: "17:00", category: "shift", employeeId: mark.id, templateId: t3.morning.id });
      const b3 = fakeBot();
      await runMondayAckTick(db3, b3.bot, { date: SUNDAY, time: "20:00" }, ms("2026-12-27T17:00:00Z"));
      expect(b3.sent.filter((m) => m.chatId === 900)).toHaveLength(0);
      expect(queryAudit(db3, { types: ["shift_ack_admin_report"], limit: 20 }).rows).toHaveLength(0);
    } finally {
      errorLog.mockRestore();
    }
  });

  it("runReminderTick не дублирует обычные смены понедельника в воскресенье вечером, но оставляет дежурства и вторник", async () => {
    const db = makeTestDb();
    const { bot, sent } = fakeBot();
    const t = setupTemplates(db);
    const anya = worker(db, "Аня", 101);
    const igor = worker(db, "Игорь", 102);
    const mark = worker(db, "Марк", 103);

    const sAnya = createShift(db, { date: MONDAY, start: "08:00", end: "17:00", category: "shift", employeeId: anya.id, templateId: t.morning.id });
    createShift(db, { date: MONDAY, start: "07:00", end: "16:00", category: "duty", employeeId: igor.id, templateId: t.duty.id });
    createShift(db, { date: TUESDAY, start: "08:00", end: "17:00", category: "shift", employeeId: mark.id, templateId: t.morning.id });

    // В воскресенье вечером — только дежурство Игоря, не утренняя смена Ани.
    await runReminderTick(db, bot, { date: SUNDAY, time: "20:00" });
    expect(sent.map((m) => m.chatId)).toEqual([102]);

    // В понедельник вечером — обычная смена вторника у Марка работает как раньше.
    sent.length = 0;
    await runReminderTick(db, bot, { date: MONDAY, time: "20:00" });
    expect(sent.map((m) => m.chatId)).toEqual([103]);

    // Догоняющее утром понедельника пропускает подтверждённую смену Ани.
    sent.length = 0;
    markShiftAcknowledged(db, sAnya.id, anya.id, shiftAckSignature({ date: MONDAY, start: "08:00", end: "17:00" }), new Date("2026-12-27T10:00:00Z"));
    await runReminderTick(db, bot, { date: MONDAY, time: "06:00" });
    expect(sent.map((m) => m.chatId)).not.toContain(101);
  });
});
