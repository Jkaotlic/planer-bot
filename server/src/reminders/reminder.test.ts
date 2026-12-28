import { describe, it, expect, vi } from "vitest";
import { recordApi, stubBotInfo } from "../bot/testbot";
import { eq, sql } from "drizzle-orm";
import { Bot } from "grammy";
import { countEmployeeByIdLookups, countTemplateByIdLookups, makeTestDb } from "../db/testdb";
import { employees, shiftTemplates } from "../db/schema";
import { createEmployee, linkTelegramAccount, setRemindersEnabled } from "../repo/employees";
import { createShift, updateShift, deleteShift } from "../repo/shifts";
import { hasEveningReminder, addReminder } from "../repo/reminders";
import { listRecentAudit } from "../repo/audit";
import { setReminderHour } from "../repo/settings";
import { ENTRY_LOCATION_MAX, validateReminderTemplate } from "@planer/shared";
import { runReminderTick } from "./reminder-service";
import type { Db } from "../db/client";

/** Bot with botInfo set (skips getMe) and a transformer capturing outgoing sendMessage. */
function testBot() {
  const bot = stubBotInfo(new Bot("12345:tok"), { id: 42, first_name: "P", username: "p_bot" });
  const { sent } = recordApi(bot);
  return { bot, sent };
}

/**
 * Bot whose sendMessage is refused by Telegram with a real API error, so grammY
 * raises the same `GrammyError` production sees. `attempts` counts how many calls
 * actually reached the wire — the point of the permanent-failure tests.
 */
function refusingBot(errorCode: number, description: string) {
  const bot = new Bot("12345:tok");
  stubBotInfo(bot, { first_name: "P", username: "p_bot" });
  const state = { attempts: 0 };
  bot.api.config.use((_prev, method) => {
    if (method === "sendMessage") {
      state.attempts += 1;
      return { ok: false, error_code: errorCode, description } as any;
    }
    return { ok: true, result: {} } as any;
  });
  return {
    bot,
    get attempts() {
      return state.attempts;
    },
  };
}

function linkedEmployee(db: Db, name: string, tgId: number) {
  createEmployee(db, { displayName: name, inviteToken: `i-${tgId}` });
  return linkTelegramAccount(db, `i-${tgId}`, tgId)!;
}

const TODAY = "2026-07-14";
const TOMORROW = "2026-07-15";

describe("runReminderTick", () => {
  it.each([200, 400, 404, 403, 429, 500])("доставляет карточку или сохраняет контракт доставки при коде %s", async (code) => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 111);
    const shift = createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id, location: "<Офис>" });
    const bot = stubBotInfo(new Bot("12345:tok"));
    const calls: { method: string; payload: unknown }[] = [];
    bot.api.config.use(async (_prev, method, payload) => {
      calls.push({ method, payload });
      return (String(method) === "sendWidget" && code !== 200
        ? { ok: false, error_code: code, description: "Telegram refusal" }
        : { ok: true, result: { message_id: 10 } }) as never;
    });
    const count = await runReminderTick(db, bot, { date: TODAY, time: "20:30" }, "https://example.com", true);
    const fallback = code === 400 || code === 404;
    expect(calls.map(c => c.method)).toEqual(fallback ? ["sendWidget", "sendMessage"] : ["sendWidget"]);
    expect(calls[0]?.payload).toMatchObject({ chat_id: 111, caption: expect.stringContaining("08:00–17:00"), html: expect.stringContaining("&lt;Офис&gt;") });
    expect(JSON.stringify(calls[0]?.payload)).toContain("reminders:off");
    expect(count).toBe(code === 200 || fallback ? 1 : 0);
    expect(hasEveningReminder(db, shift.id, anya.id)).toBe(code === 200 || fallback || code === 403);
    if (count === 1) {
      const event = listRecentAudit(db, 10).find((row) => row.type === "reminders_dispatched");
      expect(event?.payload).toMatchObject({
        deliveries: [{ shiftId: shift.id, employeeId: anya.id, message_id: 10 }],
      });
    }
    if (code === 200) {
      await runReminderTick(db, bot, { date: TODAY, time: "20:35" }, "https://example.com", true);
      expect(calls).toHaveLength(1);
    }
  });

  it.each(["catch-up", "long"])("оставляет обычное сообщение для %s", async (mode) => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 111);
    createShift(db, { date: mode === "catch-up" ? TODAY : TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id, location: mode === "long" ? "Я".repeat(1100) : null });
    const { bot, sent } = testBot();
    expect(await runReminderTick(db, bot, { date: TODAY, time: mode === "catch-up" ? "07:00" : "20:30" }, "https://example.com", true)).toBe(1);
    expect(sent).toHaveLength(1);
  });
  it("sends an evening-before reminder for a morning shift tomorrow", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 111);
    const shift = createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id });
    const { bot, sent } = testBot();

    const count = await runReminderTick(db, bot, { date: TODAY, time: "20:30" });

    expect(count).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.chat_id).toBe(111);
    // Часы смены — да, время подъёма — нет: им письмо не распоряжается.
    expect(sent[0]?.text).toContain("08:00–17:00");
    expect(sent[0]?.text).not.toContain("будильник");
    expect(hasEveningReminder(db, shift.id, shift.employeeId!)).toBe(true);
  });

  it("is idempotent: a second tick does not resend", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 111);
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id });
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "20:30" });
    const secondCount = await runReminderTick(db, bot, { date: TODAY, time: "20:35" });

    expect(secondCount).toBe(0);
    expect(sent).toHaveLength(1);
  });

  it("does not send before 20:00 (quiet hours)", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 111);
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id });
    const { bot, sent } = testBot();

    const count = await runReminderTick(db, bot, { date: TODAY, time: "19:00" });

    expect(count).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it("skips an employee with remindersEnabled = false", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 111);
    db.update(employees).set({ remindersEnabled: false }).where(eq(employees.id, anya.id)).run();
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id });
    const { bot, sent } = testBot();

    const count = await runReminderTick(db, bot, { date: TODAY, time: "20:30" });

    expect(count).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it("does not remind for a plain day shift", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 111);
    createShift(db, { date: TOMORROW, start: "10:00", end: "18:00", employeeId: anya.id });
    createShift(db, { date: TOMORROW, start: "09:00", end: "18:00", employeeId: anya.id }); // «День»
    const { bot, sent } = testBot();

    const count = await runReminderTick(db, bot, { date: TODAY, time: "20:30" });

    expect(count).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it("reminds the NEW owner when the shift was reassigned before the tick (recipient at send time)", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 111);
    const igor = linkedEmployee(db, "Игорь", 222);
    const shift = createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id });

    updateShift(db, shift.id, { employeeId: igor.id });

    const { bot, sent } = testBot();
    const count = await runReminderTick(db, bot, { date: TODAY, time: "20:30" });

    expect(count).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.chat_id).toBe(222);
  });

  it.each(["reassigned", "moved", "unavailable", "template-disabled", "archive"])(
    "takes into account that the next shift changed during an earlier send (%s)",
    async (change) => {
      const db = makeTestDb();
      const first = linkedEmployee(db, "Аня", 111);
      const previous = linkedEmployee(db, "Марк", 222);
      const replacement = linkedEmployee(db, "Игорь", 333);
      const template = db.insert(shiftTemplates).values({
        name: "Утро", start: "08:00", end: "17:00", sendReminder: true,
      }).returning().get();
      createShift(db, { date: TOMORROW, start: "07:00", end: "16:00", employeeId: first.id });
      const shift = createShift(db, {
        date: TOMORROW, start: "08:00", end: "17:00", employeeId: previous.id, templateId: template.id,
      });
      const { bot, sent } = testBot();
      bot.api.config.use(async (prev, method, payload, signal) => {
        if (method === "sendMessage" && (payload as { chat_id: number }).chat_id === first.telegramUserId) {
          await Promise.resolve();
          if (change === "reassigned") updateShift(db, shift.id, { employeeId: replacement.id });
          if (change === "moved") updateShift(db, shift.id, { date: "2026-07-16" });
          if (change === "unavailable") {
            createShift(db, { date: TODAY, endDate: TOMORROW, category: "sick_leave", employeeId: previous.id });
          }
          if (change === "template-disabled") {
            db.update(shiftTemplates).set({ sendReminder: false }).where(eq(shiftTemplates.id, template.id)).run();
          }
          if (change === "archive") {
            db.update(employees).set({ isActive: false }).where(eq(employees.id, previous.id)).run();
          }
        }
        return prev(method, payload, signal);
      });

      await runReminderTick(db, bot, { date: TODAY, time: "20:30" });

      expect(sent.map((message) => message.chat_id)).toEqual(change === "reassigned" ? [111, 333] : [111]);
      expect(hasEveningReminder(db, shift.id, previous.id)).toBe(false);
    },
  );

  it("пропускает догоняющее письмо, если смена началась, пока шло предыдущее письмо", async () => {
    const db = makeTestDb();
    const first = linkedEmployee(db, "Аня", 111);
    const second = linkedEmployee(db, "Игорь", 222);
    createShift(db, { date: TODAY, start: "07:00", end: "16:00", employeeId: first.id });
    createShift(db, { date: TODAY, start: "08:00", end: "17:00", employeeId: second.id });
    const { bot, sent } = testBot();
    let now = { date: TODAY, time: "06:55" };
    bot.api.config.use(async (prev, method, payload, signal) => {
      if (method === "sendMessage") now = { date: TODAY, time: "08:00" };
      return prev(method, payload, signal);
    });

    await runReminderTick(db, bot, () => now);

    expect(sent.map((message) => message.chat_id)).toEqual([111]);
  });

  it("не отправляет обычный текст прежнему работнику после задержанного отказа виджета", async () => {
    const db = makeTestDb();
    const previous = linkedEmployee(db, "Аня", 111);
    const replacement = linkedEmployee(db, "Игорь", 222);
    const shift = createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: previous.id });
    const { bot, sent } = testBot();
    bot.api.config.use(async (prev, method, payload, signal) => {
      if (String(method) === "sendWidget") {
        await Promise.resolve();
        updateShift(db, shift.id, { employeeId: replacement.id });
        return { ok: false, error_code: 400, description: "Bad Request: invalid widget" };
      }
      return prev(method, payload, signal);
    });

    expect(await runReminderTick(db, bot, { date: TODAY, time: "20:30" }, "https://example.com", true)).toBe(0);
    expect(sent).toEqual([]);
    expect(hasEveningReminder(db, shift.id, previous.id)).toBe(false);
    expect(await runReminderTick(db, bot, { date: TODAY, time: "20:35" })).toBe(1);
    expect(sent[0]?.chat_id).toBe(222);
  });

  it("does not record a reminder when the send fails, and retries on the next tick", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 111);
    const shift = createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id });

    const failingBot = new Bot("12345:tok");
    failingBot.botInfo = { id: 42, is_bot: true, first_name: "P", username: "p_bot",
      can_join_groups: false, can_read_all_group_messages: false, supports_inline_queries: false } as unknown as typeof failingBot.botInfo;
    failingBot.api.config.use((_prev, method) => {
      if (method === "sendMessage") throw new Error("boom");
      return { ok: true, result: {} } as any;
    });

    try {
      const failedCount = await runReminderTick(db, failingBot, { date: TODAY, time: "20:30" });

      expect(failedCount).toBe(0);
      expect(hasEveningReminder(db, shift.id, shift.employeeId!)).toBe(false);
      expect(errorLog).toHaveBeenCalledTimes(1);
      expect(errorLog).toHaveBeenCalledWith(
        "notifyReminder: failed for 111:",
        "boom",
      );

      const { bot, sent } = testBot();
      const retryCount = await runReminderTick(db, bot, { date: TODAY, time: "20:35" });

      expect(retryCount).toBe(1);
      expect(sent).toHaveLength(1);
      expect(hasEveningReminder(db, shift.id, shift.employeeId!)).toBe(true);
      expect(errorLog).toHaveBeenCalledTimes(1);
    } finally {
      errorLog.mockRestore();
    }
  });

  it("gives up after Telegram refuses for good, and says so in the journal", async () => {
    // A blocked or deleted account refuses every time. The tick runs every five
    // minutes from 20:00, so retrying a hopeless send meant ~48 futile calls a night,
    // for as long as that person stays on the roster — and nobody ever found out they
    // stopped hearing from the bot. The birthday tick already marks-either-way for
    // exactly this reason; this path did not.
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 111);
    const shift = createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id });

    try {
      const blocked = refusingBot(403, "Forbidden: bot was blocked by the user");
      expect(await runReminderTick(db, blocked.bot, { date: TODAY, time: "20:30" })).toBe(0);
      expect(blocked.attempts).toBe(1);
      expect(hasEveningReminder(db, shift.id, shift.employeeId!)).toBe(true); // won't be retried

      const event = listRecentAudit(db, 10).find((row) => row.type === "reminder_undeliverable");
      expect(event?.payload).toEqual({ employeeId: anya.id, displayName: "Аня", shiftId: shift.id, errorCode: 403 });

      // A later tick stays quiet instead of hammering a chat that will never open.
      const again = refusingBot(403, "Forbidden: bot was blocked by the user");
      expect(await runReminderTick(db, again.bot, { date: TODAY, time: "20:35" })).toBe(0);
      expect(again.attempts).toBe(0);
    } finally {
      errorLog.mockRestore();
    }
  });

  it.each(["Bad Request: message text is empty", "Bad Request: message is too long", "Bad Request: BUTTON_URL_INVALID"])(
    "считает ошибку запроса %s отдельно от недоступного чата",
    async (description) => {
      const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
      try {
        const db = makeTestDb();
        const anya = linkedEmployee(db, "Аня", 111);
        const shift = createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id });
        const failing = refusingBot(400, description);

        expect(await runReminderTick(db, failing.bot, { date: TODAY, time: "20:30" })).toBe(0);
        expect(failing.attempts).toBe(1);
        expect(hasEveningReminder(db, shift.id, anya.id)).toBe(false);
        expect(listRecentAudit(db, 10).some((row) => row.type === "reminder_undeliverable")).toBe(false);
        const { bot, sent } = testBot();
        expect(await runReminderTick(db, bot, { date: TOMORROW, time: "07:00" })).toBe(1);
        expect(sent[0]?.text).toContain("08:00–17:00");
      } finally {
        errorLog.mockRestore();
      }
    },
  );

  it("гасит повтор, когда Telegram отвечает 400 об отсутствии чата", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const db = makeTestDb();
      const owner = linkedEmployee(db, "Аня", 111);
      const shift = createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: owner.id });
      const failing = refusingBot(400, "Bad Request: chat not found");

      expect(await runReminderTick(db, failing.bot, { date: TODAY, time: "20:30" })).toBe(0);
      expect(hasEveningReminder(db, shift.id, owner.id)).toBe(true);
      expect(listRecentAudit(db, 10).some((row) => row.type === "reminder_undeliverable")).toBe(true);
    } finally {
      errorLog.mockRestore();
    }
  });

  it("keeps retrying when Telegram is merely busy (429), and journals nothing", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 111);
    const shift = createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id });

    try {
      const busy = refusingBot(429, "Too Many Requests: retry after 5");
      expect(await runReminderTick(db, busy.bot, { date: TODAY, time: "20:30" })).toBe(0);
      expect(hasEveningReminder(db, shift.id, shift.employeeId!)).toBe(false); // still owed
      expect(listRecentAudit(db, 10)).toEqual([]);

      const { bot, sent } = testBot();
      expect(await runReminderTick(db, bot, { date: TODAY, time: "20:35" })).toBe(1);
      expect(sent).toHaveLength(1);
    } finally {
      errorLog.mockRestore();
    }
  });

  it("does not remind for a shift happening today (only tomorrow)", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 111);
    createShift(db, { date: TODAY, start: "08:00", end: "17:00", employeeId: anya.id });
    const { bot, sent } = testBot();

    const count = await runReminderTick(db, bot, { date: TODAY, time: "20:30" });

    expect(count).toBe(0);
    expect(sent).toHaveLength(0);
  });

  it("пишет одну строку на прогон, когда напоминания ушли", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 111);
    const mark = linkedEmployee(db, "Марк", 112);
    // Игорь тоже даёт заслуживающую напоминания смену — она войдёт в considered —
    // но у него напоминания выключены, так что sent не дойдёт до 3. Без этого
    // третьего человека sent и considered совпали бы (оба 2), и тест не отличил
    // бы правильный `sent: count` от ошибочного `sent: shifts.length`.
    const igor = linkedEmployee(db, "Игорь", 113);
    setRemindersEnabled(db, igor.id, false);
    const first = createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id });
    const second = createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: mark.id });
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: igor.id });

    const { bot } = testBot();
    expect(await runReminderTick(db, bot, { date: TODAY, time: "20:05" })).toBe(2);

    const rows = listRecentAudit(db, 20).filter((row) => row.type === "reminders_dispatched");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload).toMatchObject({
      forDate: TOMORROW,
      sent: 2,
      considered: 3,
      deliveries: [
        { shiftId: first.id, employeeId: anya.id, message_id: 1 },
        { shiftId: second.id, employeeId: mark.id, message_id: 2 },
      ],
    });
    expect(rows[0]!.actorEmployeeId).toBeNull();
  });

  it("сохраняет подтверждённое письмо в SQLite, пока следующая отправка ждёт Telegram", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 111);
    const mark = linkedEmployee(db, "Марк", 112);
    const first = createShift(db, { date: TOMORROW, start: "07:00", end: "16:00", employeeId: anya.id });
    const second = createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: mark.id });
    const { bot } = testBot();
    let signalSecond = () => {};
    let releaseSecond = () => {};
    const secondStarted = new Promise<void>((resolve) => { signalSecond = resolve; });
    const allowSecond = new Promise<void>((resolve) => { releaseSecond = resolve; });
    bot.api.config.use(async (prev, method, payload, signal) => {
      if (method === "sendMessage" && (payload as { chat_id: number }).chat_id === 112) {
        signalSecond();
        await allowSecond;
      }
      return prev(method, payload, signal);
    });

    const tick = runReminderTick(db, bot, { date: TODAY, time: "20:05" });
    const events = () => listRecentAudit(db, 20).filter((row) => row.type === "reminders_dispatched");
    let firstEventId: number | undefined;
    try {
      await Promise.race([secondStarted, tick]);
      expect(hasEveningReminder(db, first.id, anya.id)).toBe(true);
      expect(hasEveningReminder(db, second.id, mark.id)).toBe(false);
      const [entry] = events();
      expect(entry?.payload).toMatchObject({
        forDate: TOMORROW, sent: 1, considered: 2,
        deliveries: [{ shiftId: first.id, employeeId: anya.id, message_id: 1 }],
      });
      firstEventId = entry?.id;
    } finally {
      releaseSecond();
      await tick;
    }

    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({
      id: firstEventId,
      payload: {
        sent: 2,
        deliveries: [
          { shiftId: first.id, employeeId: anya.id, message_id: 1 },
          { shiftId: second.id, employeeId: mark.id, message_id: 2 },
        ],
      },
    });
  });

  it("откатывает пометку доставки, если SQLite отклонила запись подтверждения", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 111);
    const shift = createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id });
    const { bot, sent } = testBot();
    db.run(sql`CREATE TRIGGER reject_dispatch_audit BEFORE INSERT ON audit_log
      WHEN NEW.type = 'reminders_dispatched' BEGIN SELECT RAISE(ABORT, 'journal test failure'); END;`);
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await runReminderTick(db, bot, { date: TODAY, time: "20:05" });
      expect(sent).toHaveLength(1);
      expect(hasEveningReminder(db, shift.id, anya.id)).toBe(false);
      expect(listRecentAudit(db, 20)).toEqual([]);
      expect(errorLog).toHaveBeenCalledTimes(1);
    } finally {
      errorLog.mockRestore();
    }
  });

  it("молчит, когда отправлять было нечего", async () => {
    const db = makeTestDb();
    const { bot } = testBot();
    await runReminderTick(db, bot, { date: TODAY, time: "20:05" });
    expect(listRecentAudit(db, 20).filter((row) => row.type === "reminders_dispatched")).toEqual([]);
  });

  it("на повторном тике в тот же вечер второй строки не появляется", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 111);
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id });

    const { bot } = testBot();
    await runReminderTick(db, bot, { date: TODAY, time: "20:05" });
    // `hasReminder` дедуплицирует отправку, так что второй тик шлёт ноль — и молчит.
    await runReminderTick(db, bot, { date: TODAY, time: "20:10" });

    expect(listRecentAudit(db, 20).filter((row) => row.type === "reminders_dispatched")).toHaveLength(1);
  });
});

describe("who a reminder is addressed to", () => {
  it("greets by the Telegram name, not by the roster's first word", async () => {
    // The roster is «Фамилия Имя», so splitting displayName addressed people by
    // surname alone: «Привет, Петров». See addressOf in @planer/shared.
    const db = makeTestDb();
    const employee = createEmployee(db, { displayName: "Петров Алексей", inviteToken: "i-1" });
    linkTelegramAccount(db, "i-1", 777, "andrey", "Андрей");
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: employee.id });
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "20:30" });

    expect(sent[0]!.text).toContain("Привет, Андрей!");
    expect(sent[0]!.text).not.toContain("Петров");
  });

  it("uses the full name when Telegram gave us none — formal beats rude", async () => {
    const db = makeTestDb();
    const employee = createEmployee(db, { displayName: "Петров Алексей", inviteToken: "i-2" });
    linkTelegramAccount(db, "i-2", 778);
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: employee.id });
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "20:30" });
    expect(sent[0]!.text).toContain("Привет, Петров Алексей!");
  });

  it("напоминание называет место смены и несёт кнопку «Мои смены»", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 940);
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id, location: "Поклонка" });
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "20:30" }, "https://example.com");

    expect(sent[0]!.text).toContain("📍 Поклонка");
    const rows = sent[0]!.reply_markup!.inline_keyboard;
    expect(rows[0]![0]!.text).toBe("📋 Мои смены");
    expect((rows[0]![0] as { web_app?: { url: string } }).web_app?.url).toBe("https://example.com/app/");
    expect((rows[1]![0] as { callback_data?: string }).callback_data).toBe("reminders:off");
  });

  it("без publicUrl кнопки «Мои смены» нет — только отключение", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 941);
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id, location: "Поклонка" });
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "20:30" }); // без publicUrl

    const rows = sent[0]!.reply_markup!.inline_keyboard;
    expect(rows).toHaveLength(1);
    expect((rows[0]![0] as { callback_data?: string }).callback_data).toBe("reminders:off");
    expect(rows.flat().some((b) => b.text === "📋 Мои смены")).toBe(false);
  });

  it("carries the button that turns these off", async () => {
    // The moment somebody wants reminders to stop is the moment one is in front
    // of them — the switch has to be reachable from the message itself.
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 779);
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id });

    const bot = new Bot("12345:tok");
    stubBotInfo(bot, { first_name: "P", username: "p_bot" });
    const payloads: Record<string, unknown>[] = [];
    bot.api.config.use((_prev, method, payload) => {
      if (method === "sendMessage") payloads.push(payload as Record<string, unknown>);
      return { ok: true, result: {} } as never;
    });

    await runReminderTick(db, bot, { date: TODAY, time: "20:30" });
    expect(JSON.stringify(payloads[0]!.reply_markup)).toContain("reminders:off");
  });
});

describe("which shifts get a reminder at all", () => {
  const cases = [
    { label: "утренняя", start: "08:00", end: "17:00", expected: 1 },
    { label: "вечерняя", start: "11:00", end: "20:00", expected: 1 },
    { label: "ночная", start: "15:00", end: "23:00", expected: 1 },
    // The default 09:00–18:00 stays silent on purpose — see isReminderWorthy.
    { label: "обычная дневная", start: "09:00", end: "18:00", expected: 0 },
  ];

  for (const { label, start, end, expected } of cases) {
    it(`${label} ${start}–${end} → ${expected === 1 ? "напоминает" : "молчит"}`, async () => {
      const db = makeTestDb();
      const anya = linkedEmployee(db, "Аня", 800 + start.length + end.length + label.length);
      createShift(db, { date: TOMORROW, start, end, employeeId: anya.id });
      const { bot, sent } = testBot();

      expect(await runReminderTick(db, bot, { date: TODAY, time: "20:30" })).toBe(expected);
      expect(sent).toHaveLength(expected);
    });
  }

  it("says which kind of shift it is, so the message is worth reading", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 860);
    createShift(db, { date: TOMORROW, start: "11:00", end: "20:00", employeeId: anya.id });
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "20:30" });
    expect(sent[0]!.text).toContain("вечерняя");
    expect(sent[0]!.text).toContain("11:00–20:00");
  });

  it("still says nothing to somebody who switched reminders off", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 861);
    db.update(employees).set({ remindersEnabled: false }).where(eq(employees.id, anya.id)).run();
    createShift(db, { date: TOMORROW, start: "11:00", end: "20:00", employeeId: anya.id });
    const { bot, sent } = testBot();

    expect(await runReminderTick(db, bot, { date: TODAY, time: "20:30" })).toBe(0);
    expect(sent).toEqual([]);
  });
});

describe("one bad shift does not end the evening", () => {
  // The tick reads tomorrow's shifts once, then awaits Telegram for each in turn.
  // An admin deleting a shift during that gap made the write-down of «reminder
  // sent» hit a dead foreign key — which threw out of the loop, so everybody
  // further down the list got nothing that evening, and nothing said so.
  it("keeps going when a shift is deleted while its reminder is in flight", async () => {
    const db = makeTestDb();
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const first = linkedEmployee(db, "Первый Работник", 701);
      const second = linkedEmployee(db, "Второй Работник", 702);
      const doomed = createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: first.id });
      createShift(db, { date: TOMORROW, start: "08:30", end: "17:30", employeeId: second.id });

      const bot = new Bot("12345:tok");
      stubBotInfo(bot, { first_name: "P", username: "p_bot" });
      const sent: { chat_id: number | string }[] = [];
      bot.api.config.use((_prev, method, payload) => {
        if (method === "sendMessage") {
          const p = payload as { chat_id: number };
          sent.push(p);
          // The admin removes tomorrow's shift right as its reminder goes out.
          if (p.chat_id === 701) deleteShift(db, doomed.id);
        }
        return { ok: true, result: {} } as any;
      });

      await expect(runReminderTick(db, bot, { date: TODAY, time: "20:05" })).resolves.toBeTypeOf("number");
      expect(sent.map((s) => s.chat_id)).toContain(702);
    } finally {
      errorLog.mockRestore();
    }
  });
});

describe("во сколько уходят напоминания", () => {
  it("по умолчанию — после 20:00, как было до настройки", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 901);
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id });
    const { bot, sent } = testBot();

    expect(await runReminderTick(db, bot, { date: TODAY, time: "19:59" })).toBe(0);
    expect(await runReminderTick(db, bot, { date: TODAY, time: "20:05" })).toBe(1);
    expect(sent).toHaveLength(1);
  });

  it("уходит в час, который поставил админ", async () => {
    const db = makeTestDb();
    const admin = linkedEmployee(db, "Марк", 902);
    const anya = linkedEmployee(db, "Аня", 903);
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id });
    setReminderHour(db, "18:00", admin.id);
    const { bot, sent } = testBot();

    expect(await runReminderTick(db, bot, { date: TODAY, time: "17:55" })).toBe(0);
    expect(await runReminderTick(db, bot, { date: TODAY, time: "18:05" })).toBe(1);
    expect(sent).toHaveLength(1);
  });

  it("новый час позже старого — в 20:00 уже не уходит", async () => {
    // Иначе «перенёс на 22:00» означало бы «шлём и в 20:00, и в 22:00».
    const db = makeTestDb();
    const admin = linkedEmployee(db, "Марк", 904);
    const anya = linkedEmployee(db, "Аня", 905);
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id });
    setReminderHour(db, "22:00", admin.id);
    const { bot, sent } = testBot();

    expect(await runReminderTick(db, bot, { date: TODAY, time: "20:30" })).toBe(0);
    expect(await runReminderTick(db, bot, { date: TODAY, time: "22:00" })).toBe(1);
    expect(sent).toHaveLength(1);
  });
});

describe("галочка вида смены решает, кому напоминать", () => {
  function template(db: Db, fields: { name: string; start: string; end: string; sendReminder: boolean; reminderText?: string }) {
    return db
      .insert(shiftTemplates)
      .values({ ...fields, fridayStart: null, fridayEnd: null, reminderText: fields.reminderText ?? null })
      .returning()
      .all()[0]!;
  }

  it.each([
    { reminderText: "{место}", location: null },
    { reminderText: "{место} ".repeat(21).trim(), location: "А".repeat(ENTRY_LOCATION_MAX) },
  ])("доставляет обычное письмо, когда подстановки делают свой текст неподходящим", async ({ reminderText, location }) => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const db = makeTestDb();
      const owner = linkedEmployee(db, "Аня", 111);
      validateReminderTemplate(reminderText);
      const morning = template(db, { name: "Утро", start: "08:00", end: "17:00", sendReminder: true, reminderText });
      createShift(db, {
        date: TOMORROW, start: "08:00", end: "17:00", templateId: morning.id, employeeId: owner.id, location,
      });
      const { bot, sent } = testBot();
      bot.api.config.use(async (prev, method, payload, signal) => {
        if (method === "sendMessage") {
          const { text } = payload as { text: string };
          if (text.trim() === "" || text.length > 4096) {
            return { ok: false, error_code: 400, description: "Bad Request: invalid message text" };
          }
        }
        return prev(method, payload, signal);
      });

      expect(await runReminderTick(db, bot, { date: TODAY, time: "20:30" })).toBe(1);
      expect(sent).toHaveLength(1);
      expect(sent[0]?.text).toContain("08:00–17:00");
      expect(sent[0]?.text.length).toBeLessThanOrEqual(4096);
    } finally {
      errorLog.mockRestore();
    }
  });

  it("молчит про утреннюю, если у её вида смены галочка снята", async () => {
    // По эвристике утренняя напоминания заслуживает — но админ сказал «не надо».
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 910);
    const kind = template(db, { name: "Утро", start: "08:00", end: "17:00", sendReminder: false });
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id, templateId: kind.id });
    const { bot, sent } = testBot();

    expect(await runReminderTick(db, bot, { date: TODAY, time: "20:30" })).toBe(0);
    expect(sent).toEqual([]);
  });

  it("напоминает про обычную дневную, если админ поставил галочку", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 911);
    const kind = template(db, { name: "Дежурство · Телефон", start: "09:00", end: "18:00", sendReminder: true });
    createShift(db, { date: TOMORROW, start: "09:00", end: "18:00", employeeId: anya.id, templateId: kind.id });
    const { bot, sent } = testBot();

    expect(await runReminderTick(db, bot, { date: TODAY, time: "20:30" })).toBe(1);
    expect(sent).toHaveLength(1);
  });

  it("запись без вида смены по-прежнему решается эвристикой", async () => {
    // Импорт ростера и ручные записи шаблона не имеют, и выключить им нечего.
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 912);
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id, templateId: null });
    const { bot, sent } = testBot();

    expect(await runReminderTick(db, bot, { date: TODAY, time: "20:30" })).toBe(1);
    expect(sent).toHaveLength(1);
  });

  it("свой текст вида смены уходит вместо стандартного, с подставленными значениями", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 913);
    const kind = template(db, {
      name: "Утро",
      start: "08:00",
      end: "17:00",
      sendReminder: true,
      reminderText: "{имя}, завтра {время}. Подъём в {подъём}.",
    });
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id, templateId: kind.id });
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "20:30" });
    expect(sent[0]!.text).toBe("Аня, завтра 08:00–17:00. Подъём в 07:00.");
  });

  it("пустой текст вида смены значит «как было» — стандартная формулировка", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 914);
    const kind = template(db, { name: "Вечер", start: "11:00", end: "20:00", sendReminder: true });
    createShift(db, { date: TOMORROW, start: "11:00", end: "20:00", employeeId: anya.id, templateId: kind.id });
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "20:30" });
    expect(sent[0]!.text).toContain("вечерняя");
    expect(sent[0]!.text).toContain("11:00–20:00");
  });
});

describe("дежурство — не рутина", () => {
  it("напоминает про дежурство без вида смены: часы дневные, но это дежурство", async () => {
    // Запасное правило, когда шаблона нет: решает категория записи, а не часы.
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 920);
    createShift(db, { date: TOMORROW, start: "09:00", end: "18:00", category: "duty", employeeId: anya.id });
    const { bot, sent } = testBot();

    expect(await runReminderTick(db, bot, { date: TODAY, time: "20:30" })).toBe(1);
    expect(sent).toHaveLength(1);
  });

  it("по-прежнему молчит про обычную дневную смену без вида смены", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 921);
    createShift(db, { date: TOMORROW, start: "09:00", end: "18:00", category: "shift", employeeId: anya.id });
    const { bot, sent } = testBot();

    expect(await runReminderTick(db, bot, { date: TODAY, time: "20:30" })).toBe(0);
    expect(sent).toEqual([]);
  });

  it("письмо про дежурство называет его, а не говорит «завтра смена»", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 922);
    const kind = db
      .insert(shiftTemplates)
      .values({ name: "Дежурство · Поклонка", category: "duty", start: "09:00", end: "18:00", sendReminder: true })
      .returning()
      .all()[0]!;
    createShift(db, {
      date: TOMORROW, start: "09:00", end: "18:00", category: "duty", employeeId: anya.id, templateId: kind.id,
    });
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "20:30" });
    expect(sent[0]!.text).toContain("Дежурство · Поклонка");
  });

  it("у обычной смены про вид смены в письме ни слова", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 923);
    const kind = db
      .insert(shiftTemplates)
      .values({ name: "День", category: "shift", start: "09:00", end: "18:00", sendReminder: true })
      .returning()
      .all()[0]!;
    createShift(db, {
      date: TOMORROW, start: "09:00", end: "18:00", category: "shift", employeeId: anya.id, templateId: kind.id,
    });
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "20:30" });
    expect(sent[0]!.text).toContain("завтра смена");
    expect(sent[0]!.text).not.toContain("«День»");
  });
});

/**
 * Недельное дежурство — одно письмо в воскресенье вечером, а не пять подряд.
 *
 * Вс 2026-05-31 → Пн 2026-06-01 … Пт 2026-06-05. Отрезок читается из графика, а
 * не из `rotationUnit`: очередь можно было не выставить, а «кто держит Поклонку
 * всю неделю» видно по самим записям.
 */
describe("дежурство напоминает один раз на отрезок", () => {
  const SUNDAY = "2026-05-31";
  const MONDAY = "2026-06-01";
  const FRIDAY = "2026-06-05";

  function dutyKind(db: Db, name: string) {
    return db
      .insert(shiftTemplates)
      .values({ name, category: "duty", start: "09:00", end: "18:00", sendReminder: true })
      .returning()
      .all()[0]!;
  }

  function holdWeek(db: Db, employeeId: number, templateId: number) {
    for (const date of [MONDAY, "2026-06-02", "2026-06-03", "2026-06-04", FRIDAY]) {
      createShift(db, { date, start: "09:00", end: "18:00", category: "duty", employeeId, templateId });
    }
  }

  it("в воскресенье вечером пишет один раз и называет последний день недели", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 930);
    holdWeek(db, anya.id, dutyKind(db, "Дежурство · Поклонка").id);
    const { bot, sent } = testBot();

    expect(await runReminderTick(db, bot, { date: SUNDAY, time: "20:05" })).toBe(1);
    expect(sent[0]!.text).toContain("5 июня");
    expect(sent[0]!.text).toContain("Дежурство · Поклонка");
  });

  it("догоняющее во вторник утром молчит — это продолжение недели, про неё уже написали", async () => {
    // Вторничной записи вечерняя пометка не ставится никогда (письмо было одно,
    // в воскресенье), поэтому без проверки отрезка догоняющее писало бы каждое
    // утро недели.
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 934);
    holdWeek(db, anya.id, dutyKind(db, "Дежурство · Поклонка").id);
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: "2026-06-02", time: "07:00" });
    expect(sent).toEqual([]);
  });

  it("в понедельник вечером молчит — про вторник уже написали", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 931);
    holdWeek(db, anya.id, dutyKind(db, "Дежурство · Поклонка").id);
    const { bot, sent } = testBot();

    expect(await runReminderTick(db, bot, { date: MONDAY, time: "20:05" })).toBe(0);
    expect(sent).toEqual([]);
  });

  it("одиночный день дежурства предупреждает вечером перед ним", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 932);
    const kind = dutyKind(db, "Дежурство · Вавилова 19");
    createShift(db, { date: MONDAY, start: "09:00", end: "18:00", category: "duty", employeeId: anya.id, templateId: kind.id });
    const { bot, sent } = testBot();

    expect(await runReminderTick(db, bot, { date: SUNDAY, time: "20:05" })).toBe(1);
    // Диапазона нет: день одиночный, и «по 1 июня» было бы шумом.
    expect(sent[0]!.text).toContain("Завтра");
    expect(sent[0]!.text).not.toContain("по 1 июня");
  });

  it("два разных дежурства подряд не склеиваются в один отрезок", async () => {
    // Поклонка в понедельник, Вавилова во вторник — это две разные обязанности,
    // и про вторую человек должен узнать отдельно.
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 933);
    const poklonka = dutyKind(db, "Дежурство · Поклонка");
    const vavilova = dutyKind(db, "Дежурство · Вавилова 19");
    createShift(db, { date: MONDAY, start: "09:00", end: "18:00", category: "duty", employeeId: anya.id, templateId: poklonka.id });
    createShift(db, { date: "2026-06-02", start: "09:00", end: "18:00", category: "duty", employeeId: anya.id, templateId: vavilova.id });
    const { bot, sent } = testBot();

    expect(await runReminderTick(db, bot, { date: SUNDAY, time: "20:05" })).toBe(1);
    expect(await runReminderTick(db, bot, { date: MONDAY, time: "20:05" })).toBe(1);
    expect(sent.map((s) => s.text).join("\n")).toContain("Вавилова 19");
  });

  it("отрезок считается по человеку: чужое дежурство вчера не глушит своё завтра", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 934);
    const igor = linkedEmployee(db, "Игорь", 935);
    const kind = dutyKind(db, "Дежурство · Телефон");
    createShift(db, { date: SUNDAY, start: "09:00", end: "18:00", category: "duty", employeeId: igor.id, templateId: kind.id });
    createShift(db, { date: MONDAY, start: "09:00", end: "18:00", category: "duty", employeeId: anya.id, templateId: kind.id });
    const { bot, sent } = testBot();

    expect(await runReminderTick(db, bot, { date: SUNDAY, time: "20:05" })).toBe(1);
    expect(sent[0]!.chat_id).toBe(934);
  });

  it("обычная смена по-прежнему напоминает каждый вечер", async () => {
    // Правило про отрезок — про дежурства. «Завтра утренняя» нужна каждый день:
    // у неё в письме есть то, что меняется от дня ко дню. Берём вт–ср, потому что
    // понедельничную утреннюю ведёт отдельный тик `runMondayAckTick` с подтверждением.
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 936);
    const tuesday = "2026-06-02";
    const wednesday = "2026-06-03";
    createShift(db, { date: tuesday, start: "08:00", end: "17:00", employeeId: anya.id });
    createShift(db, { date: wednesday, start: "08:00", end: "17:00", employeeId: anya.id });
    const { bot, sent } = testBot();

    expect(await runReminderTick(db, bot, { date: MONDAY, time: "20:05" })).toBe(1);
    expect(await runReminderTick(db, bot, { date: tuesday, time: "20:05" })).toBe(1);
    expect(sent).toHaveLength(2);
  });
});

describe("«Завтра с тобой»: кто ещё работает в этот день", () => {
  it("утренний видит только утренних: дневной с пересекающимися часами не «с тобой»", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 950);
    const igor = linkedEmployee(db, "Игорь", 951);
    const mark = linkedEmployee(db, "Марк", 952);
    const semyon = linkedEmployee(db, "Семён", 953);
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id });
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: igor.id }); // тоже утро
    createShift(db, { date: TOMORROW, start: "09:00", end: "18:00", employeeId: mark.id }); // день, часы пересекаются
    createShift(db, { date: TOMORROW, category: "vacation", employeeId: semyon.id, start: null, end: null }); // отсутствие
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "20:30" });

    const anyaMsg = sent.find((s) => s.chat_id === 950)!;
    expect(anyaMsg.text).toContain("👥 Завтра с тобой: Игорь");
    expect(anyaMsg.text).not.toContain("Марк");
    expect(anyaMsg.text).not.toContain("Семён");
  });

  it("многодневная запись с часами, начатая вчера, не делает человека соседом на завтра", async () => {
    // Записи дня читаются с пересечением (ради больничных), поэтому запись Марка, начатая вчера и
    // идущая до завтра, попадает в выборку. Он начинает не завтра, и «с тобой» его быть не должно.
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 960);
    const igor = linkedEmployee(db, "Игорь", 961);
    const mark = linkedEmployee(db, "Марк", 962);
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id });
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: igor.id });
    createShift(db, { date: TODAY, endDate: TOMORROW, start: "08:00", end: "17:00", employeeId: mark.id });
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "20:30" });

    const anyaMsg = sent.find((s) => s.chat_id === 960)!;
    expect(anyaMsg.text).toContain("👥 Завтра с тобой: Игорь");
    expect(anyaMsg.text).not.toContain("Марк");
  });

  it("вечерний видит вечерних, а не утренних и не дневных", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 970);
    const igor = linkedEmployee(db, "Игорь", 971);
    const mark = linkedEmployee(db, "Марк", 972);
    const semyon = linkedEmployee(db, "Семён", 973);
    createShift(db, { date: TOMORROW, start: "12:00", end: "21:00", employeeId: anya.id });
    createShift(db, { date: TOMORROW, start: "12:00", end: "21:00", employeeId: igor.id }); // вечер
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: mark.id }); // утро, пересекается
    createShift(db, { date: TOMORROW, start: "09:00", end: "18:00", employeeId: semyon.id }); // день, пересекается
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "20:30" });

    const anyaMsg = sent.find((s) => s.chat_id === 970)!;
    expect(anyaMsg.text).toContain("👥 Завтра с тобой: Игорь");
    expect(anyaMsg.text).not.toContain("Марк");
    expect(anyaMsg.text).not.toContain("Семён");
  });

  it("ночной видит ночных, а не вечерних", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 974);
    const igor = linkedEmployee(db, "Игорь", 975);
    const mark = linkedEmployee(db, "Марк", 976);
    createShift(db, { date: TOMORROW, start: "20:00", end: "08:00", employeeId: anya.id });
    createShift(db, { date: TOMORROW, start: "20:00", end: "08:00", employeeId: igor.id }); // ночь
    createShift(db, { date: TOMORROW, start: "12:00", end: "21:00", employeeId: mark.id }); // вечер, пересекается
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "20:30" });

    const anyaMsg = sent.find((s) => s.chat_id === 974)!;
    expect(anyaMsg.text).toContain("👥 Завтра с тобой: Игорь\n");
    // Вечерний — не в «с тобой», а своей строкой «до вечера».
    expect(anyaMsg.text).toContain("🌆 Завтра с тобой до вечера: Марк");
  });

  it("ночной видит вечерних отдельной строкой: без дежурных, отсутствующих, чужого дня и дублей", async () => {
    // Его просьба от 2026-09-29. Отбор тот же, что у «Завтра с тобой», только вид — вечерний.
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 1100);
    const igor = linkedEmployee(db, "Игорь", 1101);
    const mark = linkedEmployee(db, "Марк", 1102);
    const lena = linkedEmployee(db, "Лена", 1103);
    const semyon = linkedEmployee(db, "Семён", 1104);
    const oleg = linkedEmployee(db, "Олег", 1105);
    const vera = linkedEmployee(db, "Вера", 1106);
    createShift(db, { date: TOMORROW, start: "20:00", end: "08:00", employeeId: anya.id });
    createShift(db, { date: TOMORROW, start: "12:00", end: "21:00", employeeId: igor.id }); // вечер — да
    createShift(db, { date: TOMORROW, start: "15:00", end: "21:00", employeeId: igor.id }); // он же, вторая вечерняя запись
    createShift(db, { date: TOMORROW, start: "12:00", end: "21:00", category: "duty", employeeId: mark.id }); // дежурный
    createShift(db, { date: TOMORROW, start: "12:00", end: "21:00", employeeId: lena.id });
    createShift(db, { date: TODAY, endDate: TOMORROW, category: "sick_leave", start: null, end: null, employeeId: lena.id });
    createShift(db, { date: TODAY, start: "12:00", end: "21:00", employeeId: semyon.id }); // вечер, но сегодня
    createShift(db, { date: TOMORROW, start: "09:00", end: "18:00", employeeId: oleg.id }); // день
    createShift(db, { date: TOMORROW, start: "14:00", end: "20:30", employeeId: vera.id }); // вечер — да
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "20:30" });

    const anyaMsg = sent.find((s) => s.chat_id === 1100)!;
    expect(anyaMsg.text).toContain("\n🌆 Завтра с тобой до вечера: Игорь, Вера");
    expect(anyaMsg.text).not.toContain("👥");
    for (const name of ["Марк", "Лена", "Семён", "Олег", "Игорь, Игорь"]) expect(anyaMsg.text).not.toContain(name);
  });

  it("ночь по виду смены «дежурство» над записью «смена» — без строки «до вечера»", async () => {
    // Вид сужает запись: категорию решает и запись, и её шаблон (`isNonShiftKind`).
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 1140);
    const igor = linkedEmployee(db, "Игорь", 1141);
    const duty = db
      .insert(shiftTemplates)
      .values({ name: "Ночное дежурство", category: "duty", start: "20:00", end: "08:00", sendReminder: true })
      .returning()
      .all()[0]!;
    createShift(db, { date: TOMORROW, start: "20:00", end: "08:00", employeeId: anya.id, templateId: duty.id });
    createShift(db, { date: TOMORROW, start: "12:00", end: "21:00", employeeId: igor.id });
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "20:30" });

    const anyaMsg = sent.find((s) => s.chat_id === 1140)!;
    expect(anyaMsg.text).not.toContain("Игорь");
  });

  it("вечерний строки про ночных не получает", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 1110);
    const igor = linkedEmployee(db, "Игорь", 1111);
    createShift(db, { date: TOMORROW, start: "12:00", end: "21:00", employeeId: anya.id });
    createShift(db, { date: TOMORROW, start: "20:00", end: "08:00", employeeId: igor.id });
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "20:30" });

    const anyaMsg = sent.find((s) => s.chat_id === 1110)!;
    expect(anyaMsg.text).not.toContain("Игорь");
    expect(anyaMsg.text).not.toContain("🌆 Завтра");
  });

  it("ночное дежурство строки «до вечера» не получает", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 1120);
    const igor = linkedEmployee(db, "Игорь", 1121);
    createShift(db, { date: TOMORROW, start: "20:00", end: "08:00", category: "duty", employeeId: anya.id });
    createShift(db, { date: TOMORROW, start: "12:00", end: "21:00", employeeId: igor.id });
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "20:30" });

    const anyaMsg = sent.find((s) => s.chat_id === 1120)!;
    expect(anyaMsg.text).not.toContain("Игорь");
  });

  it("свой текст ночной — строка «до вечера» дописывается в конце", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 1130);
    const igor = linkedEmployee(db, "Игорь", 1131);
    const night = db
      .insert(shiftTemplates)
      .values({ name: "Ночь", category: "shift", start: "20:00", end: "08:00", sendReminder: true, reminderText: "Ночь {время}." })
      .returning()
      .all()[0]!;
    createShift(db, { date: TOMORROW, start: "20:00", end: "08:00", employeeId: anya.id, templateId: night.id });
    createShift(db, { date: TOMORROW, start: "12:00", end: "21:00", employeeId: igor.id });
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "20:30" });

    const anyaMsg = sent.find((s) => s.chat_id === 1130)!;
    expect(anyaMsg.text).toBe("Ночь 20:00–08:00.\n🌆 Завтра с тобой до вечера: Игорь");
  });

  it("имя соседа — как в графике, а не из Telegram", async () => {
    // Его решение от 2026-09-28: в перечне — те имена, что забиты в графике.
    // Приветствие адресату по-прежнему идёт через addressOf.
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 977);
    createEmployee(db, { displayName: "Петров Игорь", inviteToken: "i-978" });
    const igor = linkTelegramAccount(db, "i-978", 978, "igor_tg", "Гоша")!;
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id });
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: igor.id });
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "20:30" });

    const anyaMsg = sent.find((s) => s.chat_id === 977)!;
    expect(anyaMsg.text).toContain("👥 Завтра с тобой: Петров Игорь");
    expect(anyaMsg.text).not.toContain("Гоша");
    // Сам Игорь в своём письме — по-прежнему «Гоша».
    const igorMsg = sent.find((s) => s.chat_id === 978)!;
    expect(igorMsg.text).toContain("Привет, Гоша!");
  });

  it("у дежурства (день) строки «Завтра с тобой» нет, даже если рядом есть пересекающаяся смена", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 954);
    const igor = linkedEmployee(db, "Игорь", 955);
    const duty = db
      .insert(shiftTemplates)
      .values({ name: "Дежурство · Поклонка", category: "duty", start: "09:00", end: "18:00", sendReminder: true })
      .returning()
      .all()[0]!;
    createShift(db, {
      date: TOMORROW, start: "09:00", end: "18:00", category: "duty", employeeId: anya.id, templateId: duty.id,
    });
    createShift(db, { date: TOMORROW, start: "09:00", end: "18:00", employeeId: igor.id });
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "20:30" });

    const anyaMsg = sent.find((s) => s.chat_id === 954)!;
    expect(anyaMsg.text).not.toContain("👥");
  });

  it("дежурство в ранние часы (07:00–16:00) — без «Завтра с тобой», даже если сосед есть", async () => {
    // Ловит регресс с первого прогона ревью: дежурство — не то же самое, что
    // «kind === day». Дежурство в 07:00 — это «early» (та же граница, что у
    // reminderKind), и старый гейт `kind === "day" ? [] : ...` пропускал его.
    // Категорию решает вид смены (template.category), а не часы.
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 956);
    const igor = linkedEmployee(db, "Игорь", 957);
    const duty = db
      .insert(shiftTemplates)
      .values({ name: "Дежурство · Поклонка", category: "duty", start: "07:00", end: "16:00", sendReminder: true })
      .returning()
      .all()[0]!;
    createShift(db, {
      date: TOMORROW, start: "07:00", end: "16:00", category: "duty", employeeId: anya.id, templateId: duty.id,
    });
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: igor.id }); // пересекается по часам
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "20:30" });

    const anyaMsg = sent.find((s) => s.chat_id === 956)!;
    expect(anyaMsg.text).not.toContain("👥");
  });

  it("свой текст дежурства с {с кем} — пусто даже в ранние часы", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 958);
    const igor = linkedEmployee(db, "Игорь", 959);
    const duty = db
      .insert(shiftTemplates)
      .values({
        name: "Дежурство · Поклонка", category: "duty", start: "07:00", end: "16:00", sendReminder: true,
        reminderText: "Дежурство. С тобой: {с кем}.",
      })
      .returning()
      .all()[0]!;
    createShift(db, {
      date: TOMORROW, start: "07:00", end: "16:00", category: "duty", employeeId: anya.id, templateId: duty.id,
    });
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: igor.id });
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "20:30" });

    const anyaMsg = sent.find((s) => s.chat_id === 958)!;
    expect(anyaMsg.text).toBe("Дежурство. С тобой: .");
  });

  it("дежурство без вида смены (импорт/ручная запись) — без «Завтра с тобой», даже если сосед есть", async () => {
    // Без шаблона решать нечем по `template.category` — старый гейт проверял
    // только его и пропускал кадры без шаблона насквозь. Категорию несёт сама
    // запись (`shift.category`), и дежурство 07:00–16:00 по часам не отличить
    // от обычной ранней смены.
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 962);
    const igor = linkedEmployee(db, "Игорь", 963);
    createShift(db, {
      date: TOMORROW, start: "07:00", end: "16:00", category: "duty", employeeId: anya.id, templateId: null,
    });
    createShift(db, { date: TOMORROW, start: "09:00", end: "18:00", employeeId: igor.id }); // пересекается по часам

    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "20:30" });

    const anyaMsg = sent.find((s) => s.chat_id === 962)!;
    expect(anyaMsg.text).not.toContain("👥");
  });

  it("дежурный и выездное с теми же часами — не «с тобой»", async () => {
    // Утренний ищет в перечне свою смену, а не дежурного в 08:00: у того своё
    // место и свои обязанности. Правило то же, что у адресата — только «смена».
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 980);
    const igor = linkedEmployee(db, "Игорь", 981);
    const mark = linkedEmployee(db, "Марк", 982);
    const semyon = linkedEmployee(db, "Семён", 983);
    const duty = db
      .insert(shiftTemplates)
      .values({ name: "Дежурство · Поклонка", category: "duty", start: "08:00", end: "17:00", sendReminder: true })
      .returning()
      .all()[0]!;
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id });
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: igor.id }); // смена — «с тобой»
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", category: "duty", employeeId: mark.id });
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", category: "offsite", employeeId: semyon.id });
    const lena = linkedEmployee(db, "Лена", 984);
    // Запись без своей категории-дежурства, но с видом смены «дежурство»: вид сужает.
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: lena.id, templateId: duty.id });
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "20:30" });

    const anyaMsg = sent.find((s) => s.chat_id === 980)!;
    expect(anyaMsg.text).toContain("👥 Завтра с тобой: Игорь");
    expect(anyaMsg.text).not.toContain("Марк");
    expect(anyaMsg.text).not.toContain("Семён");
    expect(anyaMsg.text).not.toContain("Лена");
  });

  it("сосед с двумя утренними записями за день попадает в список один раз", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 960);
    const igor = linkedEmployee(db, "Игорь", 961);
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id });
    // У Игоря две утренние записи в этот день (например, смена и подработка
    // рядом) — без дедупа он попал бы в перечень дважды.
    createShift(db, { date: TOMORROW, start: "08:00", end: "12:00", employeeId: igor.id });
    createShift(db, { date: TOMORROW, start: "08:30", end: "16:00", employeeId: igor.id });
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "20:30" });

    const anyaMsg = sent.find((s) => s.chat_id === 960)!;
    expect(anyaMsg.text).toContain("👥 Завтра с тобой: Игорь");
    expect(anyaMsg.text).not.toContain("Игорь, Игорь");
  });
});

describe("отсутствующему хозяину — тишина", () => {
  // Решение владельца от 2026-09-28: больной вечером накануне смены, которую
  // отдаёт, не получает ничего, а коллеги не видят его в «Завтра с тобой».
  // Больничный начат СЕГОДНЯ и тянется на завтра — запись завтрашнего дня не
  // начинается, а покрывает его.
  it("больничный на завтра — ни «Завтра смена», ни места в перечне коллег", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 990);
    const igor = linkedEmployee(db, "Игорь", 991);
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id });
    createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: igor.id });
    createShift(db, { date: TODAY, endDate: TOMORROW, category: "sick_leave", start: null, end: null, employeeId: anya.id });
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "20:30" });

    expect(sent.find((s) => s.chat_id === 990)).toBeUndefined();
    const igorMsg = sent.find((s) => s.chat_id === 991)!;
    expect(igorMsg.text).not.toContain("Аня");
    expect(igorMsg.text).not.toContain("👥");
  });
});

describe("пометка «ушло» — на человека, а не на запись", () => {
  // Обмен в 21:00 переносит завтрашнюю смену на Игоря, а пометка «напоминание
  // ушло» висела на записи — и Игорь своего напоминания не получал.
  it("смену переписали на другого после напоминания — новый хозяин получает своё", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 995);
    const igor = linkedEmployee(db, "Игорь", 996);
    const shift = createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id });
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "20:05" });
    updateShift(db, shift.id, { employeeId: igor.id });
    await runReminderTick(db, bot, { date: TODAY, time: "21:00" });

    expect(sent.filter((m) => m.chat_id === 995)).toHaveLength(1);
    expect(sent.filter((m) => m.chat_id === 996)).toHaveLength(1);
  });

  it("пометка старого вида (до выкатки) по-прежнему глушит повтор тому же вечеру", async () => {
    // Выкатка посреди вечера не должна разослать напоминание второй раз всем,
    // кому оно уже ушло по старой пометке.
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 997);
    const shift = createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", employeeId: anya.id });
    addReminder(db, shift.id, "evening_before");
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "21:00" });

    expect(sent).toHaveLength(0);
  });
});

describe("догоняющее напоминание", () => {
  // Решение владельца от 2026-09-28: вечернее не ушло (бот лежал, нет сети) —
  // пишем сразу, как ожили, даже ночью, лишь бы до начала смены.
  it("вечером не ушло — ночью бот ожил и пишет «Сегодня смена»", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 1101);
    createShift(db, { date: TODAY, start: "08:00", end: "17:00", employeeId: anya.id });
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "02:00" });

    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain("Сегодня смена — 08:00–17:00");
  });

  it("догоняющее ночному — без строки «до вечера»: вечер, о котором она, уже прошёл", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 1150);
    const igor = linkedEmployee(db, "Игорь", 1151);
    createShift(db, { date: TODAY, start: "20:00", end: "08:00", employeeId: anya.id });
    createShift(db, { date: TODAY, start: "12:00", end: "21:00", employeeId: igor.id });
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "02:00" });

    const anyaMsg = sent.find((s) => s.chat_id === 1150)!;
    expect(anyaMsg.text).toContain("Сегодня смена");
    expect(anyaMsg.text).not.toContain("Игорь");
  });

  it("второй тик не повторяет", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 1102);
    createShift(db, { date: TODAY, start: "08:00", end: "17:00", employeeId: anya.id });
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "02:00" });
    await runReminderTick(db, bot, { date: TODAY, time: "02:05" });

    expect(sent).toHaveLength(1);
  });

  it("вечернее ушло (и по старой пометке тоже) — догоняющего нет", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 1103);
    const igor = linkedEmployee(db, "Игорь", 1104);
    const a = createShift(db, { date: TODAY, start: "08:00", end: "17:00", employeeId: anya.id });
    const i = createShift(db, { date: TODAY, start: "08:00", end: "17:00", employeeId: igor.id });
    addReminder(db, a.id, `evening_before:${anya.id}`);
    addReminder(db, i.id, "evening_before");
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "02:00" });

    expect(sent).toHaveLength(0);
  });

  it("смена уже идёт — поздно", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 1105);
    createShift(db, { date: TODAY, start: "08:00", end: "17:00", employeeId: anya.id });
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "08:30" });

    expect(sent).toHaveLength(0);
  });

  it("на больничном — тишина", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 1106);
    createShift(db, { date: TODAY, start: "08:00", end: "17:00", employeeId: anya.id });
    createShift(db, { date: TODAY, endDate: TODAY, category: "sick_leave", start: null, end: null, employeeId: anya.id });
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "02:00" });

    expect(sent).toHaveLength(0);
  });

  it("на больничном, который ещё ждёт ОК, — тоже тишина: отсутствие не ждёт решения", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 1190);
    createShift(db, { date: TODAY, start: "08:00", end: "17:00", employeeId: anya.id });
    createShift(db, { date: TODAY, endDate: TODAY, category: "sick_leave", start: null, end: null, employeeId: anya.id, approvalRequestedAt: new Date() });
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "02:00" });

    expect(sent).toHaveLength(0);
  });

  it("обычная дневная смена догоняющего не получает — её и вечером не напоминают", async () => {
    const db = makeTestDb();
    const anya = linkedEmployee(db, "Аня", 1107);
    createShift(db, { date: TODAY, start: "09:00", end: "18:00", employeeId: anya.id });
    const { bot, sent } = testBot();

    await runReminderTick(db, bot, { date: TODAY, time: "02:00" });

    expect(sent).toHaveLength(0);
  });
});

describe("тик напоминаний читает людей и виды смен картой, а не на каждого соседа", () => {
  it("шесть утренних с одним видом смены: чтений по id не больше, чем писем", async () => {
    // «Завтра с тобой» перебирает соседей для каждого письма: при запросе на соседа шесть
    // утренних давали 6 × 6 чтений людей и столько же видов смены — квадрат от команды.
    const db = makeTestDb();
    const morning = db
      .insert(shiftTemplates)
      .values({ name: "Утро", category: "shift", start: "08:00", end: "17:00", sendReminder: true })
      .returning()
      .all()[0]!;
    const names = ["Аня", "Игорь", "Марк", "Вера", "Олег", "Лена"];
    names.forEach((name, i) => {
      const person = linkedEmployee(db, name, 1200 + i);
      createShift(db, { date: TOMORROW, start: "08:00", end: "17:00", templateId: morning.id, employeeId: person.id });
    });
    const { bot, sent } = testBot();

    let templates = 0;
    const employeesRead = await countEmployeeByIdLookups(db, async () => {
      templates = await countTemplateByIdLookups(db, () => runReminderTick(db, bot, { date: TODAY, time: "20:30" }));
    });

    expect(sent).toHaveLength(6);
    // Соседи — те же, что и раньше: порядок графика, без себя.
    expect(sent.find((s) => s.chat_id === 1200)!.text).toContain("👥 Завтра с тобой: Игорь, Марк, Вера, Олег, Лена");
    expect(employeesRead).toBeLessThanOrEqual(6);
    expect(templates).toBeLessThanOrEqual(6);
  });
});
