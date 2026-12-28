import { describe, expect, it } from "vitest";
import { recordApi, stubBotInfo } from "./testbot";
import { makeTestDb } from "../db/testdb";
import { createBot } from "./bot";
import { createEmployee, linkTelegramAccount } from "../repo/employees";
import { createShift, updateShift } from "../repo/shifts";
import { queryAudit } from "../repo/audit";
import { isShiftAcknowledged } from "../repo/shift-ack";
import { describeAuditEvent, shiftAckSignature, shiftAckToken } from "@planer/shared";
import { testConfig } from "../test-config";
import type { Db } from "../db/client";

const MONDAY = "2026-12-28";
const config = testConfig();

function testBot(db: Db) {
  const bot = stubBotInfo(createBot({ db, config }), { id: 42, first_name: "P", username: "p_bot" });
  const { calls } = recordApi(bot);
  return { bot, calls };
}

function worker(db: Db, name: string, tgId: number) {
  createEmployee(db, { displayName: name, inviteToken: `inv-${tgId}` });
  return linkTelegramAccount(db, `inv-${tgId}`, tgId)!;
}

const tap = (tgId: number, data: string, updateId = 1) => ({
  update_id: updateId,
  callback_query: {
    id: `cb-${updateId}`,
    from: { id: tgId, is_bot: false, first_name: "T" },
    chat_instance: "1",
    data,
    message: {
      message_id: 10,
      date: 1_712_803_046,
      chat: { id: tgId, first_name: "T", type: "private" as const },
      text: "Привет!",
    },
  },
});

describe("callback shift:ack:<shiftId>:<token>", () => {
  const tokenFor = (date: string, start: string, end: string) => shiftAckToken(shiftAckSignature({ date, start, end }));

  it("фиксирует подтверждение хозяином смены, пишет аудит и меняет кнопку", async () => {
    const db = makeTestDb();
    const anya = worker(db, "Аня", 201);
    const shift = createShift(db, { date: MONDAY, start: "08:00", end: "17:00", category: "shift", employeeId: anya.id });
    const { bot, calls } = testBot(db);

    await bot.handleUpdate(tap(201, `shift:ack:${shift.id}:${tokenFor(MONDAY, "08:00", "17:00")}`, 1) as never);

    expect(isShiftAcknowledged(db, shift.id, anya.id, shiftAckSignature({ date: MONDAY, start: "08:00", end: "17:00" }))).toBe(true);
    const rows = queryAudit(db, { types: ["shift_acknowledged"], limit: 20 }).rows;
    expect(rows).toHaveLength(1);
    expect(describeAuditEvent(rows[0]!).lines.join("\n")).toContain("Аня");
    const edit = calls.find((c) => c.method === "editMessageReplyMarkup");
    expect(edit).toBeTruthy();
    expect(JSON.stringify(edit!.payload.reply_markup)).toContain("Знаю о смене");
  });

  it("повторный тап отвечает без дубля аудита и обновляет разметку", async () => {
    const db = makeTestDb();
    const anya = worker(db, "Аня", 202);
    const shift = createShift(db, { date: MONDAY, start: "08:00", end: "17:00", category: "shift", employeeId: anya.id });
    const { bot, calls } = testBot(db);
    const data = `shift:ack:${shift.id}:${tokenFor(MONDAY, "08:00", "17:00")}`;

    await bot.handleUpdate(tap(202, data, 1) as never);
    await bot.handleUpdate(tap(202, data, 2) as never);

    const rows = queryAudit(db, { types: ["shift_acknowledged"], limit: 20 }).rows;
    expect(rows).toHaveLength(1);
    expect(describeAuditEvent(rows[0]!).lines.join("\n")).toContain("Аня");
    const answers = calls.filter((c) => c.method === "answerCallbackQuery").map((c) => String(c.payload.text));
    expect(answers.at(-1)).toMatch(/уже подтвердил/i);
    expect(calls.filter((c) => c.method === "editMessageReplyMarkup")).toHaveLength(2);
  });

  it("отказывает по старой кнопке после изменения времени смены", async () => {
    const db = makeTestDb();
    const anya = worker(db, "Аня", 206);
    const shift = createShift(db, { date: MONDAY, start: "08:00", end: "17:00", category: "shift", employeeId: anya.id });
    const oldData = `shift:ack:${shift.id}:${tokenFor(MONDAY, "08:00", "17:00")}`;
    updateShift(db, shift.id, { start: "15:00", end: "23:00" });
    const { bot, calls } = testBot(db);

    await bot.handleUpdate(tap(206, oldData, 1) as never);

    expect(isShiftAcknowledged(db, shift.id, anya.id, shiftAckSignature({ date: MONDAY, start: "15:00", end: "23:00" }))).toBe(false);
    expect(String(calls.find((c) => c.method === "answerCallbackQuery")!.payload.text)).toMatch(/уже изменилась/i);
    expect(calls.some((c) => c.method === "editMessageReplyMarkup")).toBe(true);
    expect(queryAudit(db, { types: ["shift_acknowledged"], limit: 20 }).rows).toHaveLength(0);
  });

  it("отказывает чужому работнику и после переназначения смены", async () => {
    const db = makeTestDb();
    const anya = worker(db, "Аня", 203);
    const igor = worker(db, "Игорь", 204);
    const shift = createShift(db, { date: MONDAY, start: "08:00", end: "17:00", category: "shift", employeeId: anya.id });
    const { bot, calls } = testBot(db);
    const data = `shift:ack:${shift.id}:${tokenFor(MONDAY, "08:00", "17:00")}`;

    await bot.handleUpdate(tap(204, data, 1) as never);
    expect(isShiftAcknowledged(db, shift.id, igor.id, shiftAckSignature({ date: MONDAY, start: "08:00", end: "17:00" }))).toBe(false);
    expect(String(calls.find((c) => c.method === "answerCallbackQuery")!.payload.text)).toMatch(/не на тебе/i);

    updateShift(db, shift.id, { employeeId: igor.id });
    calls.length = 0;
    await bot.handleUpdate(tap(203, data, 2) as never);
    expect(isShiftAcknowledged(db, shift.id, anya.id, shiftAckSignature({ date: MONDAY, start: "08:00", end: "17:00" }))).toBe(false);
    expect(String(calls.find((c) => c.method === "answerCallbackQuery")!.payload.text)).toMatch(/не на тебе/i);
  });

  it("игнорирует тап от незнакомца", async () => {
    const db = makeTestDb();
    const anya = worker(db, "Аня", 205);
    const shift = createShift(db, { date: MONDAY, start: "08:00", end: "17:00", category: "shift", employeeId: anya.id });
    const { bot } = testBot(db);

    await bot.handleUpdate(tap(999, `shift:ack:${shift.id}:${tokenFor(MONDAY, "08:00", "17:00")}`, 1) as never);
    expect(isShiftAcknowledged(db, shift.id, anya.id, shiftAckSignature({ date: MONDAY, start: "08:00", end: "17:00" }))).toBe(false);
    expect(queryAudit(db, { types: ["shift_acknowledged"], limit: 20 }).rows).toHaveLength(0);
  });
});
