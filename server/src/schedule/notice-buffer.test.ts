import { Bot } from "grammy";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordApi, stubBotInfo } from "../bot/testbot";

import type { Db } from "../db/client";
import { makeTestDb } from "../db/testdb";
import { createEmployee, linkTelegramAccount } from "../repo/employees";
import { createShift } from "../repo/shifts";
import { createNoticeBuffer } from "./notice-buffer";

const NOW = { date: "2026-08-01", time: "10:00" };
const WINDOW_MS = 20_000;

/** A bot whose `sendMessage` calls land in `sent` instead of hitting the network —
 *  same helper shape as `http/employees.test.ts`, reused rather than reinvented. */
function testBot() {
  const bot = stubBotInfo(new Bot("12345:tok"), { id: 1, first_name: "P", username: "p_bot" });
  const { sent } = recordApi(bot);
  return { bot, sent };
}

function worker(db: Db, displayName: string, tgId: number | null) {
  const person = createEmployee(db, { displayName, inviteToken: `inv-${displayName}` });
  if (tgId != null) linkTelegramAccount(db, `inv-${displayName}`, tgId);
  return person;
}

const shiftOn = (db: Db, employeeId: number, date: string, title: string, start: string, end: string) =>
  createShift(db, { date, start, end, endDate: null, category: "shift", title, employeeId });

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("буфер писем о правке графика", () => {
  it("две правки внутри окна дают одно письмо", async () => {
    const db = makeTestDb();
    const admin = worker(db, "Аня", 111);
    const target = worker(db, "Игорь", 333);
    const { bot, sent } = testBot();
    const buffer = createNoticeBuffer({ db, bot, windowMs: WINDOW_MS });

    const first = shiftOn(db, target.id, "2026-08-11", "День", "09:00", "18:00");
    buffer.register({ actorEmployeeId: admin.id, before: null, after: first, now: NOW });
    await vi.advanceTimersByTimeAsync(WINDOW_MS / 2);
    const second = shiftOn(db, target.id, "2026-08-12", "День", "09:00", "18:00");
    buffer.register({ actorEmployeeId: admin.id, before: null, after: second, now: NOW });

    await vi.advanceTimersByTimeAsync(WINDOW_MS);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain("11 авг");
    expect(sent[0]!.text).toContain("12 авг");
  });

  it("две правки с разрывом больше окна дают два письма", async () => {
    const db = makeTestDb();
    const admin = worker(db, "Аня", 111);
    const target = worker(db, "Игорь", 333);
    const { bot, sent } = testBot();
    const buffer = createNoticeBuffer({ db, bot, windowMs: WINDOW_MS });

    const first = shiftOn(db, target.id, "2026-08-11", "День", "09:00", "18:00");
    buffer.register({ actorEmployeeId: admin.id, before: null, after: first, now: NOW });
    await vi.advanceTimersByTimeAsync(WINDOW_MS + 1);
    expect(sent).toHaveLength(1);

    const second = shiftOn(db, target.id, "2026-08-12", "День", "09:00", "18:00");
    buffer.register({ actorEmployeeId: admin.id, before: null, after: second, now: NOW });
    await vi.advanceTimersByTimeAsync(WINDOW_MS + 1);
    expect(sent).toHaveLength(2);
  });

  it("правка внутри окна сдвигает отправку", async () => {
    const db = makeTestDb();
    const admin = worker(db, "Аня", 111);
    const target = worker(db, "Игорь", 333);
    const { bot, sent } = testBot();
    const buffer = createNoticeBuffer({ db, bot, windowMs: WINDOW_MS });

    const first = shiftOn(db, target.id, "2026-08-11", "День", "09:00", "18:00");
    buffer.register({ actorEmployeeId: admin.id, before: null, after: first, now: NOW });
    // Ждём почти всё окно, потом правим ещё раз — отправка обязана отъехать.
    await vi.advanceTimersByTimeAsync(WINDOW_MS - 1_000);
    const second = shiftOn(db, target.id, "2026-08-12", "День", "09:00", "18:00");
    buffer.register({ actorEmployeeId: admin.id, before: null, after: second, now: NOW });

    // Прежний срок уже миновал бы — значит таймер действительно сброшен.
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sent).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(WINDOW_MS);
    expect(sent).toHaveLength(1);
  });

  it("правки разным людям не смешиваются в одно письмо", async () => {
    const db = makeTestDb();
    const admin = worker(db, "Аня", 111);
    const igor = worker(db, "Игорь", 333);
    const mark = worker(db, "Марк", 444);
    const { bot, sent } = testBot();
    const buffer = createNoticeBuffer({ db, bot, windowMs: WINDOW_MS });

    const forIgor = shiftOn(db, igor.id, "2026-08-11", "День", "09:00", "18:00");
    const forMark = shiftOn(db, mark.id, "2026-08-11", "Вечер", "11:00", "20:00");
    buffer.register({ actorEmployeeId: admin.id, before: null, after: forIgor, now: NOW });
    buffer.register({ actorEmployeeId: admin.id, before: null, after: forMark, now: NOW });

    await vi.advanceTimersByTimeAsync(WINDOW_MS + 1);
    expect(sent).toHaveLength(2);
    const igorText = sent.find((message) => message.chat_id === 333)!.text;
    expect(igorText).toContain("День");
    expect(igorText).not.toContain("Вечер");
  });

  it("register отвечает предсказанием, не дожидаясь отправки", async () => {
    const db = makeTestDb();
    const admin = worker(db, "Аня", 111);
    const noTelegram = worker(db, "Марк", null);
    const { bot, sent } = testBot();
    const buffer = createNoticeBuffer({ db, bot, windowMs: WINDOW_MS });

    const entry = shiftOn(db, noTelegram.id, "2026-08-11", "День", "09:00", "18:00");
    const reach = buffer.register({ actorEmployeeId: admin.id, before: null, after: entry, now: NOW });

    // Ответ есть сразу, отправки ещё не было — в этом весь смысл предсказания.
    expect(reach).toEqual({ delivered: 0, intended: 1 });
    expect(sent).toHaveLength(0);
  });

  it("привязанный телеграм предсказывается как доставка", async () => {
    const db = makeTestDb();
    const admin = worker(db, "Аня", 111);
    const target = worker(db, "Игорь", 333);
    const { bot } = testBot();
    const buffer = createNoticeBuffer({ db, bot, windowMs: WINDOW_MS });

    const entry = shiftOn(db, target.id, "2026-08-11", "День", "09:00", "18:00");
    const reach = buffer.register({ actorEmployeeId: admin.id, before: null, after: entry, now: NOW });

    expect(reach).toEqual({ delivered: 1, intended: 1 });
  });

  it("автору его же правка не пишется", async () => {
    const db = makeTestDb();
    const admin = worker(db, "Аня", 111);
    const { bot, sent } = testBot();
    const buffer = createNoticeBuffer({ db, bot, windowMs: WINDOW_MS });

    const own = shiftOn(db, admin.id, "2026-08-11", "День", "09:00", "18:00");
    const reach = buffer.register({ actorEmployeeId: admin.id, before: null, after: own, now: NOW });

    expect(reach).toEqual({ delivered: 0, intended: 0 });
    await vi.advanceTimersByTimeAsync(WINDOW_MS + 1);
    expect(sent).toHaveLength(0);
  });

  it("архивному сотруднику ничего не ставит и не считает в intended", async () => {
    const { archiveEmployee } = await import("../repo/employees");
    const db = makeTestDb();
    const admin = worker(db, "Аня", 111);
    const target = worker(db, "Бывший", 444);
    archiveEmployee(db, target.id, NOW.date);
    const { bot, sent } = testBot();
    const buffer = createNoticeBuffer({ db, bot, windowMs: WINDOW_MS });

    const entry = shiftOn(db, target.id, "2026-08-11", "День", "09:00", "18:00");
    const reach = buffer.register({ actorEmployeeId: admin.id, before: null, after: entry, now: NOW });

    expect(reach).toEqual({ delivered: 0, intended: 0 });
    await vi.advanceTimersByTimeAsync(WINDOW_MS + 1);
    expect(sent).toHaveLength(0);
  });

  it("flushNow отправляет накопленное немедленно", async () => {
    const db = makeTestDb();
    const admin = worker(db, "Аня", 111);
    const target = worker(db, "Игорь", 333);
    const { bot, sent } = testBot();
    const buffer = createNoticeBuffer({ db, bot, windowMs: WINDOW_MS });

    const entry = shiftOn(db, target.id, "2026-08-11", "День", "09:00", "18:00");
    buffer.register({ actorEmployeeId: admin.id, before: null, after: entry, now: NOW });
    expect(sent).toHaveLength(0);

    await buffer.flushNow();
    expect(sent).toHaveLength(1);
    // Таймер снят вместе с отправкой — иначе письмо ушло бы вторым.
    await vi.advanceTimersByTimeAsync(WINDOW_MS + 1);
    expect(sent).toHaveLength(1);
  });

  // Правила ниже переехали сюда из тестов `notifyEntryChange`, когда буфер стал
  // единственным входом для ручной правки. Они про поведение, а не про буфер, —
  // и без них исчезли бы вместе с той функцией.
  it("молчит про день, который уже прошёл", async () => {
    const db = makeTestDb();
    const admin = worker(db, "Аня", 111);
    const target = worker(db, "Игорь", 333);
    const { bot, sent } = testBot();
    const buffer = createNoticeBuffer({ db, bot, windowMs: WINDOW_MS });

    const past = shiftOn(db, target.id, "2026-07-20", "День", "09:00", "18:00");
    const reach = buffer.register({ actorEmployeeId: admin.id, before: null, after: past, now: NOW });

    expect(reach).toEqual({ delivered: 0, intended: 0 });
    await vi.advanceTimersByTimeAsync(WINDOW_MS + 1);
    expect(sent).toHaveLength(0);
  });

  it("правка внутри прошлого молчит, а перенос из прошлого в будущее — нет", async () => {
    const db = makeTestDb();
    const admin = worker(db, "Аня", 111);
    const target = worker(db, "Игорь", 333);
    const { bot, sent } = testBot();
    const buffer = createNoticeBuffer({ db, bot, windowMs: WINDOW_MS });

    const past = shiftOn(db, target.id, "2026-07-20", "День", "09:00", "18:00");
    buffer.register({
      actorEmployeeId: admin.id, before: past,
      after: { ...past, date: "2026-07-21" }, now: NOW,
    });
    await vi.advanceTimersByTimeAsync(WINDOW_MS + 1);
    expect(sent).toHaveLength(0);

    buffer.register({
      actorEmployeeId: admin.id, before: past,
      after: { ...past, date: "2026-08-20" }, now: NOW,
    });
    await vi.advanceTimersByTimeAsync(WINDOW_MS + 1);
    expect(sent).toHaveLength(1);
  });

  it("смена владельца — снято прежнему, поставлено новому", async () => {
    const db = makeTestDb();
    const admin = worker(db, "Аня", 111);
    const igor = worker(db, "Игорь", 333);
    const mark = worker(db, "Марк", 444);
    const { bot, sent } = testBot();
    const buffer = createNoticeBuffer({ db, bot, windowMs: WINDOW_MS });

    const entry = shiftOn(db, igor.id, "2026-08-11", "День", "09:00", "18:00");
    buffer.register({
      actorEmployeeId: admin.id, before: entry,
      after: { ...entry, employeeId: mark.id }, now: NOW,
    });

    await vi.advanceTimersByTimeAsync(WINDOW_MS + 1);
    expect(sent).toHaveLength(2);
    expect(sent.find((m) => m.chat_id === 333)!.text).toContain("снял(а) с тебя смену");
    expect(sent.find((m) => m.chat_id === 444)!.text).toContain("поставил(а) тебе смену");
  });
});
