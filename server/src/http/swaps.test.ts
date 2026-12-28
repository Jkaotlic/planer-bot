import { describe, it, expect } from "vitest";
import { recordApi, stubBotInfo } from "../bot/testbot";
import { Bot } from "grammy";
import { createApp } from "./app";
import { makeTestDb } from "../db/testdb";
import { createEmployee, linkTelegramAccount, createAdminEmployee } from "../repo/employees";
import { createShift, getShift, updateShift } from "../repo/shifts";
import { auditLog, shiftTemplates } from "../db/schema";
import { setTemplateRoles } from "../repo/template-roles";
import { signInitData } from "../auth/telegram";
import { testConfig } from "../test-config";
import type { Db } from "../db/client";

const config = testConfig();
function testBot() {
  const bot = stubBotInfo(new Bot("12345:tok"), { id: 1, first_name: "P", username: "p_bot" });
  const { sent } = recordApi(bot);
  return { bot, sent };
}
const initDataFor = (id: number) => signInitData({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: "T" }) }, config.botToken);
// acceptSwap validates shift start against real wall-clock "now" (teamToday()), so fixture
// shift dates must always be in the future — compute them relative to today rather than
// hardcoding a literal date that would eventually lapse into the past.
const daysFromNow = (n: number): string => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + n);
  return new Intl.DateTimeFormat("en-CA", { timeZone: config.teamTz }).format(d);
};
async function worker(db: Db, app: ReturnType<typeof createApp>, name: string, tgId: number) {
  const w = createEmployee(db, { displayName: name, inviteToken: `i-${tgId}` });
  linkTelegramAccount(db, `i-${tgId}`, tgId);
  const token = (await (await app.request(new Request("http://x/api/auth", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ initData: initDataFor(tgId) }) }))).json()).token as string;
  return { w, token };
}
const authed = (t: string, body?: unknown) => ({ method: "POST", headers: { Authorization: `Bearer ${t}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });

describe("swap endpoints", () => {
  it("create → notify counterparty → accept exchanges + notifies", async () => {
    const db = makeTestDb();
    const { bot, sent } = testBot();
    const app = createApp({ db, config, bot });
    const anya = await worker(db, app, "Аня", 201);
    const igor = await worker(db, app, "Игорь", 202);
    const sa = createShift(db, { date: daysFromNow(2), start: "08:00", end: "17:00", employeeId: anya.w.id });
    const sb = createShift(db, { date: daysFromNow(2), start: "11:00", end: "20:00", employeeId: igor.w.id });

    const created = await app.request("/api/swaps", authed(anya.token, { fromShiftId: sa.id, toShiftId: sb.id, message: "выручи" }));
    expect(created.status).toBe(201);
    const reqId = (await created.json()).request.id as number;
    expect(sent.some((s) => s.chat_id === 202)).toBe(true); // Игорь notified

    const accepted = await app.request(`/api/swaps/${reqId}/accept`, authed(igor.token));
    expect(accepted.status).toBe(200);
    expect(getShift(db, sa.id)?.employeeId).toBe(igor.w.id);
    expect(getShift(db, sb.id)?.employeeId).toBe(anya.w.id);

    // Аня hears which swap, not just that one happened: with several proposals
    // out at once «Твой обмен приняли» names none of them. Admins already got
    // the fully-named version of the same event.
    const toAnya = sent.filter((s) => s.chat_id === 201).map((s) => s.text).join("\n");
    expect(toAnya).toContain("Игорь");
    expect(toAnya).toContain("08:00–17:00");
    expect(toAnya).toContain("11:00–20:00");
  });

  it("accept notifies admins by name and notifies the counterparty of a sibling swap it auto-cancels", async () => {
    const db = makeTestDb();
    const { bot, sent } = testBot();
    const app = createApp({ db, config, bot });
    createAdminEmployee(db, { telegramUserId: 111, tgUsername: "boss", displayName: "Босс" }); // 111 ∈ config.adminTelegramIds

    const anya = await worker(db, app, "Аня", 201);
    const igor = await worker(db, app, "Игорь", 202);
    const mark = await worker(db, app, "Марк", 203);
    const sa = createShift(db, { date: daysFromNow(2), start: "08:00", end: "17:00", employeeId: anya.w.id });
    const sb = createShift(db, { date: daysFromNow(2), start: "11:00", end: "20:00", employeeId: igor.w.id });
    const sm = createShift(db, { date: daysFromNow(2), start: "09:00", end: "18:00", employeeId: mark.w.id });

    const main = await app.request("/api/swaps", authed(anya.token, { fromShiftId: sa.id, toShiftId: sb.id }));
    const mainId = (await main.json()).request.id as number;
    // Марк also proposes to trade his own shift for Ани's sa — still pending,
    // and about to be invalidated by the accept below.
    const siblingRes = await app.request("/api/swaps", authed(mark.token, { fromShiftId: sm.id, toShiftId: sa.id }));
    expect(siblingRes.status).toBe(201);

    const accepted = await app.request(`/api/swaps/${mainId}/accept`, authed(igor.token));
    expect(accepted.status).toBe(200);

    const adminMsg = sent.find((s) => s.chat_id === 111);
    expect(adminMsg).toBeDefined();
    expect(adminMsg!.text).toContain("Аня");
    expect(adminMsg!.text).toContain("Игорь");

    // Аня held the live Принять/Отклонить buttons for Марк's offer — she's told
    // it's now moot instead of just finding out by tapping a stale button.
    const anyaMessages = sent.filter((s) => s.chat_id === 201).map((s) => s.text);
    expect(anyaMessages.some((t) => t.toLowerCase().includes("отменил"))).toBe(true);

    // So is Марк, who proposed that offer and has been waiting on it — he'd
    // otherwise see only «Отменено», identical to having withdrawn it himself.
    const markMessages = sent.filter((s) => s.chat_id === 203).map((s) => s.text);
    expect(markMessages.some((t) => t.toLowerCase().includes("отменил"))).toBe(true);
  });

  it("rejects a swap the caller doesn't own (400) and lists my swaps", async () => {
    const db = makeTestDb();
    const app = createApp({ db, config });
    const anya = await worker(db, app, "Аня", 201);
    const igor = await worker(db, app, "Игорь", 202);
    const sa = createShift(db, { date: daysFromNow(2), start: "08:00", end: "17:00", employeeId: anya.w.id });
    const sb = createShift(db, { date: daysFromNow(2), start: "11:00", end: "20:00", employeeId: igor.w.id });
    // Игорь tries to swap Аня's shift (not his)
    const bad = await app.request("/api/swaps", authed(igor.token, { fromShiftId: sa.id, toShiftId: sb.id }));
    expect(bad.status).toBe(400);
    // valid create, then GET /api/swaps for Аня
    await app.request("/api/swaps", authed(anya.token, { fromShiftId: sa.id, toShiftId: sb.id }));
    const list = await app.request("/api/swaps", { headers: { Authorization: `Bearer ${anya.token}` } });
    expect((await list.json()).swaps.length).toBe(1);
  });

  it("enriches GET /api/swaps with direction, counterpartyName, and shift summaries for both sides", async () => {
    const db = makeTestDb();
    const app = createApp({ db, config });
    const anya = await worker(db, app, "Аня", 201);
    const igor = await worker(db, app, "Игорь", 202);
    const sa = createShift(db, { date: daysFromNow(2), start: "08:00", end: "17:00", employeeId: anya.w.id, title: "Смена Ани" });
    const sb = createShift(db, { date: daysFromNow(2), start: "11:00", end: "20:00", employeeId: igor.w.id, title: "Смена Игоря" });
    const created = await app.request("/api/swaps", authed(anya.token, { fromShiftId: sa.id, toShiftId: sb.id, message: "выручи" }));
    expect(created.status).toBe(201);

    const fromAnya = await app.request("/api/swaps", { headers: { Authorization: `Bearer ${anya.token}` } });
    const anyaSwap = (await fromAnya.json()).swaps[0];
    expect(anyaSwap.direction).toBe("outgoing");
    expect(anyaSwap.counterpartyName).toBe("Игорь");
    expect(anyaSwap.yourShift).toEqual({ date: sa.date, start: sa.start, end: sa.end, title: "Смена Ани", category: "shift" });
    expect(anyaSwap.theirShift).toEqual({ date: sb.date, start: sb.start, end: sb.end, title: "Смена Игоря", category: "shift" });

    const fromIgor = await app.request("/api/swaps", { headers: { Authorization: `Bearer ${igor.token}` } });
    const igorSwap = (await fromIgor.json()).swaps[0];
    expect(igorSwap.direction).toBe("incoming");
    expect(igorSwap.counterpartyName).toBe("Аня");
    expect(igorSwap.yourShift).toEqual({ date: sb.date, start: sb.start, end: sb.end, title: "Смена Игоря", category: "shift" });
    expect(igorSwap.theirShift).toEqual({ date: sa.date, start: sa.start, end: sa.end, title: "Смена Ани", category: "shift" });
  });

  it("refuses to propose a swap between two identical shifts (400, identical-shift)", async () => {
    const db = makeTestDb();
    const app = createApp({ db, config });
    const anya = await worker(db, app, "Аня", 201);
    const igor = await worker(db, app, "Игорь", 202);
    // Both work the same hand-made «08:00–17:00» shift on the same day — a swap
    // between them would leave both exactly where they started.
    const same = daysFromNow(2);
    const sa = createShift(db, { date: same, start: "08:00", end: "17:00", employeeId: anya.w.id });
    const sb = createShift(db, { date: same, start: "08:00", end: "17:00", employeeId: igor.w.id });

    const res = await app.request("/api/swaps", authed(anya.token, { fromShiftId: sa.id, toShiftId: sb.id }));
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("identical-shift");
  });

  it("refuses the mirror of a swap the colleague already proposed (400, mirror)", async () => {
    const db = makeTestDb();
    const app = createApp({ db, config });
    const anya = await worker(db, app, "Аня", 201);
    const igor = await worker(db, app, "Игорь", 202);
    const sa = createShift(db, { date: daysFromNow(2), start: "08:00", end: "17:00", employeeId: anya.w.id });
    const sb = createShift(db, { date: daysFromNow(2), start: "11:00", end: "20:00", employeeId: igor.w.id });
    // They agreed in person, so both open a request from their own side. It's one
    // trade; two rows for it made the accept contradict itself in chat.
    expect((await app.request("/api/swaps", authed(anya.token, { fromShiftId: sa.id, toShiftId: sb.id }))).status).toBe(201);
    const mirrored = await app.request("/api/swaps", authed(igor.token, { fromShiftId: sb.id, toShiftId: sa.id }));
    expect(mirrored.status).toBe(400);
    expect((await mirrored.json()).error).toBe("mirror");
  });

  it("rejects a non-string message (400)", async () => {
    const db = makeTestDb();
    const app = createApp({ db, config });
    const anya = await worker(db, app, "Аня", 201);
    const igor = await worker(db, app, "Игорь", 202);
    const sa = createShift(db, { date: daysFromNow(2), start: "08:00", end: "17:00", employeeId: anya.w.id });
    const sb = createShift(db, { date: daysFromNow(2), start: "11:00", end: "20:00", employeeId: igor.w.id });
    const res = await app.request("/api/swaps", authed(anya.token, { fromShiftId: sa.id, toShiftId: sb.id, message: {} }));
    expect(res.status).toBe(400);
  });

  it("decline flow: counterparty declines a pending swap (200), naming the swap", async () => {
    const db = makeTestDb();
    const { bot, sent } = testBot();
    const app = createApp({ db, config, bot });
    const anya = await worker(db, app, "Аня", 201);
    const igor = await worker(db, app, "Игорь", 202);
    const sa = createShift(db, { date: daysFromNow(2), start: "08:00", end: "17:00", employeeId: anya.w.id });
    const sb = createShift(db, { date: daysFromNow(2), start: "11:00", end: "20:00", employeeId: igor.w.id });
    const created = await app.request("/api/swaps", authed(anya.token, { fromShiftId: sa.id, toShiftId: sb.id }));
    const reqId = (await created.json()).request.id as number;
    const declined = await app.request(`/api/swaps/${reqId}/decline`, authed(igor.token));
    expect(declined.status).toBe(200);
    const toAnya = sent.filter((s) => s.chat_id === 201).map((s) => s.text).join("\n");
    expect(toAnya).toContain("Игорь");
    expect(toAnya).toContain("08:00–17:00");
  });

  it("cancel flow: initiator cancels a pending swap (200)", async () => {
    const db = makeTestDb();
    const app = createApp({ db, config });
    const anya = await worker(db, app, "Аня", 201);
    const igor = await worker(db, app, "Игорь", 202);
    const sa = createShift(db, { date: daysFromNow(2), start: "08:00", end: "17:00", employeeId: anya.w.id });
    const sb = createShift(db, { date: daysFromNow(2), start: "11:00", end: "20:00", employeeId: igor.w.id });
    const created = await app.request("/api/swaps", authed(anya.token, { fromShiftId: sa.id, toShiftId: sb.id }));
    const reqId = (await created.json()).request.id as number;
    const cancelled = await app.request(`/api/swaps/${reqId}/cancel`, authed(anya.token));
    expect(cancelled.status).toBe(200);
  });

  it("proposal carries the author's message, and a cancel names the author and both shifts", async () => {
    const db = makeTestDb();
    const { bot, sent } = testBot();
    const app = createApp({ db, config, bot });
    const anya = await worker(db, app, "Аня", 201);
    const igor = await worker(db, app, "Игорь", 202);
    const sa = createShift(db, { date: daysFromNow(2), start: "08:00", end: "17:00", employeeId: anya.w.id });
    const sb = createShift(db, { date: daysFromNow(2), start: "11:00", end: "20:00", employeeId: igor.w.id });

    const created = await app.request("/api/swaps", authed(anya.token, { fromShiftId: sa.id, toShiftId: sb.id, message: "подменишь?" }));
    const reqId = (await created.json()).request.id as number;
    const toIgor = sent.filter((s) => s.chat_id === 202).map((s) => s.text).join("\n");
    expect(toIgor).toContain("подменишь?");

    const cancelled = await app.request(`/api/swaps/${reqId}/cancel`, authed(anya.token));
    expect(cancelled.status).toBe(200);
    // Голое «Заявку на обмен отменили.» не говорило, кто и какую — а заявок бывает
    // несколько сразу. Вторая сторона должна прочитать имя автора и обе смены.
    const secondToIgor = sent.filter((s) => s.chat_id === 202).map((s) => s.text).at(-1)!;
    expect(secondToIgor).not.toBe("Заявку на обмен отменили.");
    expect(secondToIgor).toContain("Аня");
    expect(secondToIgor).toContain("08:00–17:00");
    expect(secondToIgor).toContain("11:00–20:00");
  });

  it("journals swap_proposed for the initiator and swap_accepted for the accepter, both with readable names and shifts", async () => {
    const db = makeTestDb();
    const app = createApp({ db, config });
    const anya = await worker(db, app, "Аня", 201);
    const igor = await worker(db, app, "Игорь", 202);
    const sa = createShift(db, { date: daysFromNow(2), start: "08:00", end: "17:00", employeeId: anya.w.id });
    const sb = createShift(db, { date: daysFromNow(2), start: "11:00", end: "20:00", employeeId: igor.w.id });

    const created = await app.request("/api/swaps", authed(anya.token, { fromShiftId: sa.id, toShiftId: sb.id }));
    const reqId = (await created.json()).request.id as number;

    const rowsAfterPropose = db.select().from(auditLog).all();
    const proposed = rowsAfterPropose.find((r) => r.type === "swap_proposed")!;
    expect(proposed.actorEmployeeId).toBe(anya.w.id); // the initiator, not the counterparty
    expect(proposed.payload).toMatchObject({
      requestId: reqId,
      fromEmployeeId: anya.w.id,
      fromName: "Аня",
      toEmployeeId: igor.w.id,
      toName: "Игорь",
    });
    // A line must read without a join back to shifts — both sides carry a description, not bare ids.
    expect(typeof (proposed.payload as { fromShift: unknown }).fromShift).toBe("string");
    expect(typeof (proposed.payload as { toShift: unknown }).toShift).toBe("string");

    const accepted = await app.request(`/api/swaps/${reqId}/accept`, authed(igor.token));
    expect(accepted.status).toBe(200);
    const acceptedRow = db.select().from(auditLog).all().find((r) => r.type === "swap_accepted")!;
    // Игорь accepted — he's the actor, even though Аня proposed the swap.
    expect(acceptedRow.actorEmployeeId).toBe(igor.w.id);
    expect(acceptedRow.payload).toMatchObject({ requestId: reqId, fromEmployeeId: anya.w.id, toEmployeeId: igor.w.id });
  });

  it("deleting a shift expires the swap hanging on it, tells both sides, and journals it", async () => {
    const db = makeTestDb();
    const { bot, sent } = testBot();
    const app = createApp({ db, config, bot });
    createAdminEmployee(db, { telegramUserId: 111, tgUsername: "boss", displayName: "Босс" });
    const adminToken = (await (await app.request(new Request("http://x/api/auth", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ initData: initDataFor(111) }),
    }))).json()).token as string;

    const anya = await worker(db, app, "Аня", 201);
    const igor = await worker(db, app, "Игорь", 202);
    const sa = createShift(db, { date: daysFromNow(2), start: "08:00", end: "17:00", employeeId: anya.w.id });
    const sb = createShift(db, { date: daysFromNow(2), start: "11:00", end: "20:00", employeeId: igor.w.id });
    const created = await app.request("/api/swaps", authed(anya.token, { fromShiftId: sa.id, toShiftId: sb.id }));
    const reqId = (await created.json()).request.id as number;
    sent.length = 0;

    // The admin deletes Игорь's shift out from under the pending request.
    const del = await app.request(`/api/admin/entries/${sb.id}`, { method: "DELETE", headers: { Authorization: `Bearer ${adminToken}` } });
    expect(del.status).toBe(200);

    // The request survives as history, in the state the spec reserves for this.
    const list = await app.request("/api/swaps", { headers: { Authorization: `Bearer ${anya.token}` } });
    const rows = (await list.json()).swaps as { id: number; status: string }[];
    expect(rows.find((r) => r.id === reqId)?.status).toBe("expired");

    // Both sides hear about it — including Аня, who never touched anything.
    for (const chat of [201, 202]) {
      const text = sent.filter((s) => s.chat_id === chat).map((s) => s.text).join("\n");
      expect(text.toLowerCase()).toContain("обмен");
    }

    const expired = db.select().from(auditLog).all().find((r) => r.type === "swap_expired");
    expect(expired).toBeDefined();
    expect(expired!.payload).toMatchObject({ requestId: reqId, fromName: "Аня", toName: "Игорь" });
  });

  // Его решение от 2026-08-17: перенос смены на другой день гасит висящую заявку
  // сразу, и обоим приходит письмо. Удаление так работало с самого начала, правка
  // даты — нет: заявка оставалась живой, коллега жал «Принять» и получал отказ
  // «обмен только внутри одного дня» — кнопка была, толку ноль.
  it("перенос смены на другой день гасит висящий обмен, обоим письмо и строка в журнале", async () => {
    const db = makeTestDb();
    const { bot, sent } = testBot();
    const app = createApp({ db, config, bot });
    createAdminEmployee(db, { telegramUserId: 111, tgUsername: "boss", displayName: "Босс" });
    const adminToken = (await (await app.request(new Request("http://x/api/auth", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ initData: initDataFor(111) }),
    }))).json()).token as string;

    const anya = await worker(db, app, "Аня", 211);
    const igor = await worker(db, app, "Игорь", 212);
    const sa = createShift(db, { date: daysFromNow(2), start: "08:00", end: "17:00", employeeId: anya.w.id });
    const sb = createShift(db, { date: daysFromNow(2), start: "11:00", end: "20:00", employeeId: igor.w.id });
    const created = await app.request("/api/swaps", authed(anya.token, { fromShiftId: sa.id, toShiftId: sb.id }));
    const reqId = (await created.json()).request.id as number;
    sent.length = 0;

    // Админ переносит смену Игоря из-под висящей заявки на другой день.
    const moved = await app.request(`/api/admin/entries/${sb.id}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${adminToken}`, "content-type": "application/json" },
      body: JSON.stringify({ date: daysFromNow(4) }),
    });
    expect(moved.status).toBe(200);

    const list = await app.request("/api/swaps", { headers: { Authorization: `Bearer ${anya.token}` } });
    const rows = (await list.json()).swaps as { id: number; status: string }[];
    expect(rows.find((r) => r.id === reqId)?.status).toBe("expired");

    // Обоим — и Ане, которая ничего не делала, и Игорю, чью смену перенесли.
    for (const chat of [211, 212]) {
      const text = sent.filter((s) => s.chat_id === chat).map((s) => s.text).join("\n");
      expect(text).toContain("Обмен неактуален");
    }

    const expired = db.select().from(auditLog).all().find((r) => r.type === "swap_expired");
    expect(expired).toBeDefined();
    expect(expired!.payload).toMatchObject({ requestId: reqId, fromName: "Аня", toName: "Игорь" });
    // Письмо называет ТУ смену, о которой договаривались, а не новую: сказано «Было».
    expect((expired!.payload as { toShift: string }).toShift).toContain("11:00–20:00");
  });

  it("правка, не сдвинувшая день, заявку не трогает", async () => {
    const db = makeTestDb();
    const { bot, sent } = testBot();
    const app = createApp({ db, config, bot });
    createAdminEmployee(db, { telegramUserId: 111, tgUsername: "boss", displayName: "Босс" });
    const adminToken = (await (await app.request(new Request("http://x/api/auth", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ initData: initDataFor(111) }),
    }))).json()).token as string;

    const anya = await worker(db, app, "Аня", 213);
    const igor = await worker(db, app, "Игорь", 214);
    const day = daysFromNow(2);
    const sa = createShift(db, { date: day, start: "08:00", end: "17:00", employeeId: anya.w.id });
    const sb = createShift(db, { date: day, start: "11:00", end: "20:00", employeeId: igor.w.id });
    const created = await app.request("/api/swaps", authed(anya.token, { fromShiftId: sa.id, toShiftId: sb.id }));
    const reqId = (await created.json()).request.id as number;
    sent.length = 0;

    // Заметка и та же самая дата — обмен по-прежнему возможен, гасить нечего.
    await app.request(`/api/admin/entries/${sb.id}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${adminToken}`, "content-type": "application/json" },
      body: JSON.stringify({ date: day, note: "перезвонить" }),
    });

    const list = await app.request("/api/swaps", { headers: { Authorization: `Bearer ${anya.token}` } });
    const rows = (await list.json()).swaps as { id: number; status: string }[];
    expect(rows.find((r) => r.id === reqId)?.status).toBe("pending");
    expect(sent.filter((s) => s.text.includes("Обмен неактуален"))).toHaveLength(0);
  });

  // Меняться договаривались о конкретной смене: другой день был первым таким
  // случаем (2026-08-17), но другие часы или другой вид — та же история. Смена,
  // которую подвинули на 12:00–21:00 вместо 11:00–20:00, — уже не та смена,
  // на которую соглашалась Аня, и обмен «Было: … ↔ …» больше не описывает
  // ничего настоящего.
  it("правка часов той же самой даты гасит висящий обмен", async () => {
    const db = makeTestDb();
    const { bot, sent } = testBot();
    const app = createApp({ db, config, bot });
    createAdminEmployee(db, { telegramUserId: 111, tgUsername: "boss", displayName: "Босс" });
    const adminToken = (await (await app.request(new Request("http://x/api/auth", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ initData: initDataFor(111) }),
    }))).json()).token as string;

    const anya = await worker(db, app, "Аня", 215);
    const igor = await worker(db, app, "Игорь", 216);
    const day = daysFromNow(2);
    const sa = createShift(db, { date: day, start: "08:00", end: "17:00", employeeId: anya.w.id });
    const sb = createShift(db, { date: day, start: "11:00", end: "20:00", employeeId: igor.w.id });
    const created = await app.request("/api/swaps", authed(anya.token, { fromShiftId: sa.id, toShiftId: sb.id }));
    const reqId = (await created.json()).request.id as number;
    sent.length = 0;

    // Только начало — конец не назван, значит форма его не трогает и он остаётся
    // прежним (20:00). Одного изменившегося поля должно быть достаточно.
    const moved = await app.request(`/api/admin/entries/${sb.id}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${adminToken}`, "content-type": "application/json" },
      body: JSON.stringify({ date: day, start: "12:00" }),
    });
    expect(moved.status).toBe(200);

    const list = await app.request("/api/swaps", { headers: { Authorization: `Bearer ${anya.token}` } });
    const rows = (await list.json()).swaps as { id: number; status: string }[];
    expect(rows.find((r) => r.id === reqId)?.status).toBe("expired");
    for (const chat of [215, 216]) {
      const text = sent.filter((s) => s.chat_id === chat).map((s) => s.text).join("\n");
      expect(text).toContain("Обмен неактуален");
    }
  });

  it("смена пресета той же самой даты гасит висящий обмен", async () => {
    const db = makeTestDb();
    const { bot, sent } = testBot();
    const app = createApp({ db, config, bot });
    createAdminEmployee(db, { telegramUserId: 111, tgUsername: "boss", displayName: "Босс" });
    const adminToken = (await (await app.request(new Request("http://x/api/auth", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ initData: initDataFor(111) }),
    }))).json()).token as string;

    const anya = await worker(db, app, "Аня", 217);
    const igor = await worker(db, app, "Игорь", 218);
    const day = daysFromNow(2);
    const sa = createShift(db, { date: day, start: "08:00", end: "17:00", employeeId: anya.w.id });
    const sb = createShift(db, { date: day, start: "11:00", end: "20:00", employeeId: igor.w.id });
    const created = await app.request("/api/swaps", authed(anya.token, { fromShiftId: sa.id, toShiftId: sb.id }));
    const reqId = (await created.json()).request.id as number;
    sent.length = 0;

    const preset = db.insert(shiftTemplates).values({ name: "Вечер", category: "shift", start: "11:00", end: "20:00" }).returning().all()[0]!;
    const moved = await app.request(`/api/admin/entries/${sb.id}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${adminToken}`, "content-type": "application/json" },
      body: JSON.stringify({ date: day, templateId: preset.id }),
    });
    expect(moved.status).toBe(200);

    const list = await app.request("/api/swaps", { headers: { Authorization: `Bearer ${anya.token}` } });
    const rows = (await list.json()).swaps as { id: number; status: string }[];
    expect(rows.find((r) => r.id === reqId)?.status).toBe("expired");
    for (const chat of [217, 218]) {
      const text = sent.filter((s) => s.chat_id === chat).map((s) => s.text).join("\n");
      expect(text).toContain("Обмен неактуален");
    }
  });

  // `category` — тоже часть того, о чём договаривались (смена → дежурство —
  // другая запись, не просто другие часы), и стоит в том же списке, что date/
  // start/end/templateId. Отдельный тест, а не расширение соседнего: выпадение
  // ровно этого поля из списка не должно прятаться за другим изменившимся полем.
  it("смена категории той же самой даты гасит висящий обмен", async () => {
    const db = makeTestDb();
    const { bot, sent } = testBot();
    const app = createApp({ db, config, bot });
    createAdminEmployee(db, { telegramUserId: 111, tgUsername: "boss", displayName: "Босс" });
    const adminToken = (await (await app.request(new Request("http://x/api/auth", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ initData: initDataFor(111) }),
    }))).json()).token as string;

    const anya = await worker(db, app, "Аня", 223);
    const igor = await worker(db, app, "Игорь", 224);
    const day = daysFromNow(2);
    const sa = createShift(db, { date: day, start: "08:00", end: "17:00", employeeId: anya.w.id });
    const sb = createShift(db, { date: day, start: "11:00", end: "20:00", employeeId: igor.w.id, category: "duty" });
    const created = await app.request("/api/swaps", authed(anya.token, { fromShiftId: sa.id, toShiftId: sb.id }));
    const reqId = (await created.json()).request.id as number;
    sent.length = 0;

    const moved = await app.request(`/api/admin/entries/${sb.id}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${adminToken}`, "content-type": "application/json" },
      body: JSON.stringify({ date: day, category: "shift", start: "11:00", end: "20:00" }),
    });
    expect(moved.status).toBe(200);

    const list = await app.request("/api/swaps", { headers: { Authorization: `Bearer ${anya.token}` } });
    const rows = (await list.json()).swaps as { id: number; status: string }[];
    expect(rows.find((r) => r.id === reqId)?.status).toBe("expired");
    for (const chat of [223, 224]) {
      const text = sent.filter((s) => s.chat_id === chat).map((s) => s.text).join("\n");
      expect(text).toContain("Обмен неактуален");
    }
  });

  it("правка только места не трогает висящий обмен", async () => {
    const db = makeTestDb();
    const { bot, sent } = testBot();
    const app = createApp({ db, config, bot });
    createAdminEmployee(db, { telegramUserId: 111, tgUsername: "boss", displayName: "Босс" });
    const adminToken = (await (await app.request(new Request("http://x/api/auth", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ initData: initDataFor(111) }),
    }))).json()).token as string;

    const anya = await worker(db, app, "Аня", 219);
    const igor = await worker(db, app, "Игорь", 220);
    const day = daysFromNow(2);
    const sa = createShift(db, { date: day, start: "08:00", end: "17:00", employeeId: anya.w.id });
    const sb = createShift(db, { date: day, start: "11:00", end: "20:00", employeeId: igor.w.id });
    const created = await app.request("/api/swaps", authed(anya.token, { fromShiftId: sa.id, toShiftId: sb.id }));
    const reqId = (await created.json()).request.id as number;
    sent.length = 0;

    const moved = await app.request(`/api/admin/entries/${sb.id}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${adminToken}`, "content-type": "application/json" },
      body: JSON.stringify({ date: day, location: "Поклонка" }),
    });
    expect(moved.status).toBe(200);

    const list = await app.request("/api/swaps", { headers: { Authorization: `Bearer ${anya.token}` } });
    const rows = (await list.json()).swaps as { id: number; status: string }[];
    expect(rows.find((r) => r.id === reqId)?.status).toBe("pending");
    expect(sent.filter((s) => s.text.includes("Обмен неактуален"))).toHaveLength(0);
  });

  // «Поле пришло» — не «поле поменялось»: форма мини-аппа шлёт `start` тем же
  // значением, что уже стоит в записи (например, submit без изменений), и это
  // не должно читаться как новая смена.
  it("правка тем же самым временем начала обмен не трогает", async () => {
    const db = makeTestDb();
    const { bot, sent } = testBot();
    const app = createApp({ db, config, bot });
    createAdminEmployee(db, { telegramUserId: 111, tgUsername: "boss", displayName: "Босс" });
    const adminToken = (await (await app.request(new Request("http://x/api/auth", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ initData: initDataFor(111) }),
    }))).json()).token as string;

    const anya = await worker(db, app, "Аня", 221);
    const igor = await worker(db, app, "Игорь", 222);
    const day = daysFromNow(2);
    const sa = createShift(db, { date: day, start: "08:00", end: "17:00", employeeId: anya.w.id });
    const sb = createShift(db, { date: day, start: "11:00", end: "20:00", employeeId: igor.w.id });
    const created = await app.request("/api/swaps", authed(anya.token, { fromShiftId: sa.id, toShiftId: sb.id }));
    const reqId = (await created.json()).request.id as number;
    sent.length = 0;

    const moved = await app.request(`/api/admin/entries/${sb.id}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${adminToken}`, "content-type": "application/json" },
      body: JSON.stringify({ date: day, start: "11:00", end: "20:00" }),
    });
    expect(moved.status).toBe(200);

    const list = await app.request("/api/swaps", { headers: { Authorization: `Bearer ${anya.token}` } });
    const rows = (await list.json()).swaps as { id: number; status: string }[];
    expect(rows.find((r) => r.id === reqId)?.status).toBe("pending");
    expect(sent.filter((s) => s.text.includes("Обмен неактуален"))).toHaveLength(0);
  });

  // Without its own event the journal shows the sibling as `swap_cancelled` —
  // nothing, in other words, which reads exactly like the initiator withdrawing it.
  it("journals an auto-cancelled sibling as its own event, with the accepter as actor", async () => {
    const db = makeTestDb();
    const app = createApp({ db, config });
    const anya = await worker(db, app, "Аня", 201);
    const igor = await worker(db, app, "Игорь", 202);
    const mark = await worker(db, app, "Марк", 203);
    const sa = createShift(db, { date: daysFromNow(2), start: "08:00", end: "17:00", employeeId: anya.w.id });
    const sb = createShift(db, { date: daysFromNow(2), start: "11:00", end: "20:00", employeeId: igor.w.id });
    const sm = createShift(db, { date: daysFromNow(2), start: "09:00", end: "18:00", employeeId: mark.w.id });

    const main = await app.request("/api/swaps", authed(anya.token, { fromShiftId: sa.id, toShiftId: sb.id }));
    const mainId = (await main.json()).request.id as number;
    const sibling = await app.request("/api/swaps", authed(mark.token, { fromShiftId: sm.id, toShiftId: sa.id }));
    const siblingId = (await sibling.json()).request.id as number;

    expect((await app.request(`/api/swaps/${mainId}/accept`, authed(igor.token))).status).toBe(200);

    const rows = db.select().from(auditLog).all();
    const auto = rows.find((r) => r.type === "swap_auto_cancelled");
    expect(auto).toBeDefined();
    expect(auto!.actorEmployeeId).toBe(igor.w.id); // whose accept knocked it out
    expect(auto!.payload).toMatchObject({ requestId: siblingId, fromName: "Марк", toName: "Аня" });
    // And it is not filed as a withdrawal — nobody withdrew anything.
    expect(rows.some((r) => r.type === "swap_cancelled")).toBe(false);
  });

  it("tells the initiator when their pending swap expires under an accept, and journals it", async () => {
    const db = makeTestDb();
    const { bot, sent } = testBot();
    const app = createApp({ db, config, bot });
    const anya = await worker(db, app, "Аня", 201);
    const igor = await worker(db, app, "Игорь", 202);
    const mark = await worker(db, app, "Марк", 203);
    const sa = createShift(db, { date: daysFromNow(2), start: "08:00", end: "17:00", employeeId: anya.w.id });
    const sb = createShift(db, { date: daysFromNow(2), start: "11:00", end: "20:00", employeeId: igor.w.id });
    const created = await app.request("/api/swaps", authed(anya.token, { fromShiftId: sa.id, toShiftId: sb.id }));
    const reqId = (await created.json()).request.id as number;

    // The shift moved out from under the proposal — an admin edit, or another swap.
    updateShift(db, sa.id, { employeeId: mark.w.id });
    sent.length = 0;

    const accepted = await app.request(`/api/swaps/${reqId}/accept`, authed(igor.token));
    expect(accepted.status).toBe(400);

    // Игорь saw the reason in the response. Аня, who proposed it and has been
    // waiting, would otherwise just find «Истекло» in her archive one day.
    const anyaMessages = sent.filter((s) => s.chat_id === 201).map((s) => s.text);
    expect(anyaMessages.some((t) => t.toLowerCase().includes("обмен"))).toBe(true);
    expect(db.select().from(auditLog).all().some((r) => r.type === "swap_expired")).toBe(true);
  });

  it("journals swap_declined for the decliner and swap_cancelled for the initiator who withdraws", async () => {
    const db = makeTestDb();
    const app = createApp({ db, config });
    const anya = await worker(db, app, "Аня", 201);
    const igor = await worker(db, app, "Игорь", 202);
    const sa = createShift(db, { date: daysFromNow(2), start: "08:00", end: "17:00", employeeId: anya.w.id });
    const sb = createShift(db, { date: daysFromNow(2), start: "11:00", end: "20:00", employeeId: igor.w.id });

    const first = await app.request("/api/swaps", authed(anya.token, { fromShiftId: sa.id, toShiftId: sb.id }));
    const firstId = (await first.json()).request.id as number;
    await app.request(`/api/swaps/${firstId}/decline`, authed(igor.token));
    const declined = db.select().from(auditLog).all().find((r) => r.type === "swap_declined")!;
    expect(declined.actorEmployeeId).toBe(igor.w.id); // the one who declined

    const second = await app.request("/api/swaps", authed(anya.token, { fromShiftId: sa.id, toShiftId: sb.id }));
    const secondId = (await second.json()).request.id as number;
    await app.request(`/api/swaps/${secondId}/cancel`, authed(anya.token));
    const cancelled = db.select().from(auditLog).all().find((r) => r.type === "swap_cancelled")!;
    expect(cancelled.actorEmployeeId).toBe(anya.w.id); // the initiator who withdrew it
  });

  it("дежурство вне пула: предупреждение берущему до нажатия и админам после", async () => {
    const db = makeTestDb();
    const { bot, sent } = testBot();
    const app = createApp({ db, config, bot });
    const anya = await worker(db, app, "Аня", 501);
    const igor = await worker(db, app, "Игорь", 502);
    // Админ существует только чтобы принять рассылку — своего токена ему не надо.
    createAdminEmployee(db, { telegramUserId: 503, displayName: "Админ" });

    const pokl = db
      .insert(shiftTemplates)
      .values({ name: "Дежурство · Поклонка", category: "duty", start: "09:00", end: "18:00" })
      .returning()
      .all()[0]!;
    // В пуле только Аня — Игорь на Поклонке не бывает.
    setTemplateRoles(db, pokl.id, { pool: [anya.w.id], preference: {} });

    const day = daysFromNow(3);
    const duty = createShift(db, {
      date: day, start: "09:00", end: "18:00", category: "duty",
      templateId: pokl.id, title: pokl.name, employeeId: anya.w.id,
    });
    const his = createShift(db, { date: day, start: "11:00", end: "20:00", employeeId: igor.w.id });

    const created = await app.request(
      new Request("http://x/api/swaps", authed(anya.token, { fromShiftId: duty.id, toShiftId: his.id })),
    );
    expect(created.status).toBe(201);
    const proposal = sent.find((m) => m.chat_id === 502);
    expect(proposal?.text).toContain("Дежурство · Поклонка");
    expect(proposal?.text).toContain("Ты не в списке");

    const requestId = (await created.json()).request.id as number;
    const accepted = await app.request(new Request(`http://x/api/swaps/${requestId}/accept`, authed(igor.token)));
    expect(accepted.status).toBe(200);

    const toAdmin = sent.filter((m) => m.chat_id === 503).map((m) => m.text).join("\n");
    expect(toAdmin).toContain("Игорь не в списке");
  });


  it("GET /api/swaps называет вид записи, а не только часы", async () => {
    const db = makeTestDb();
    const app = createApp({ db, config });
    const anya = await worker(db, app, "Аня", 511);
    const igor = await worker(db, app, "Игорь", 512);
    const day = daysFromNow(4);
    const duty = createShift(db, {
      date: day, start: "09:00", end: "18:00", category: "duty",
      title: "Дежурство · Поклонка", employeeId: anya.w.id,
    });
    const his = createShift(db, { date: day, start: "11:00", end: "20:00", employeeId: igor.w.id });
    await app.request(new Request("http://x/api/swaps", authed(anya.token, { fromShiftId: duty.id, toShiftId: his.id })));

    const mine = await (await app.request(
      new Request("http://x/api/swaps", { headers: { Authorization: `Bearer ${anya.token}` } }),
    )).json();
    expect(mine.swaps[0].yourShift.category).toBe("duty");
    expect(mine.swaps[0].theirShift.category).toBe("shift");
  });

});

describe("предложение обмена: дошло ли", () => {
  // Инициатор ждал ответа, которого не могло быть: второй стороне письмо не
  // уходило (нет Telegram, бот заблокирован), а экран говорил «отправлено».
  it("письмо дошло — notified: true", async () => {
    const db = makeTestDb();
    const { bot } = testBot();
    const app = createApp({ db, config, bot });
    const anya = await worker(db, app, "Аня", 301);
    const igor = await worker(db, app, "Игорь", 302);
    const sa = createShift(db, { date: daysFromNow(2), start: "08:00", end: "17:00", employeeId: anya.w.id });
    const sb = createShift(db, { date: daysFromNow(2), start: "11:00", end: "20:00", employeeId: igor.w.id });

    const res = await app.request("/api/swaps", authed(anya.token, { fromShiftId: sa.id, toShiftId: sb.id }));
    expect((await res.json()).notified).toBe(true);
  });

  it("у второй стороны нет Telegram — notified: false", async () => {
    const db = makeTestDb();
    const { bot } = testBot();
    const app = createApp({ db, config, bot });
    const anya = await worker(db, app, "Аня", 303);
    const igor = createEmployee(db, { displayName: "Игорь", inviteToken: "i-no-tg" });
    const sa = createShift(db, { date: daysFromNow(2), start: "08:00", end: "17:00", employeeId: anya.w.id });
    const sb = createShift(db, { date: daysFromNow(2), start: "11:00", end: "20:00", employeeId: igor.id });

    const res = await app.request("/api/swaps", authed(anya.token, { fromShiftId: sa.id, toShiftId: sb.id }));
    expect(res.status).toBe(201);
    expect((await res.json()).notified).toBe(false);
  });

  it("бот заблокирован — notified: false", async () => {
    const db = makeTestDb();
    const bot = stubBotInfo(new Bot("12345:tok"), { id: 1, first_name: "P", username: "p_bot" });
    bot.api.config.use((_prev, method) =>
      (method === "sendMessage"
        ? { ok: false, error_code: 403, description: "Forbidden: bot was blocked by the user" }
        : { ok: true, result: {} }) as never);
    const app = createApp({ db, config, bot });
    const anya = await worker(db, app, "Аня", 305);
    const igor = await worker(db, app, "Игорь", 306);
    const sa = createShift(db, { date: daysFromNow(2), start: "08:00", end: "17:00", employeeId: anya.w.id });
    const sb = createShift(db, { date: daysFromNow(2), start: "11:00", end: "20:00", employeeId: igor.w.id });

    const res = await app.request("/api/swaps", authed(anya.token, { fromShiftId: sa.id, toShiftId: sb.id }));
    expect((await res.json()).notified).toBe(false);
  });

  it("смена владельца смены (employeeId) в PATCH /api/admin/entries/:id гасит висящий обмен и уведомляет обе стороны", async () => {
    const db = makeTestDb();
    const { bot, sent } = testBot();
    const app = createApp({ db, config, bot });
    createAdminEmployee(db, { telegramUserId: 111, tgUsername: "boss", displayName: "Босс" });
    const adminToken = (await (await app.request(new Request("http://x/api/auth", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ initData: initDataFor(111) }),
    }))).json()).token as string;
    const anya = await worker(db, app, "Аня", 311);
    const igor = await worker(db, app, "Игорь", 312);
    const mark = await worker(db, app, "Марк", 313);
    const day = daysFromNow(2);
    const sa = createShift(db, { date: day, start: "08:00", end: "17:00", employeeId: anya.w.id });
    const sb = createShift(db, { date: day, start: "11:00", end: "20:00", employeeId: igor.w.id });
    const reqId = ((await (await app.request("/api/swaps", authed(anya.token, { fromShiftId: sa.id, toShiftId: sb.id }))).json()) as { request: { id: number } }).request.id;
    sent.length = 0;

    const res = await app.request(`/api/admin/entries/${sb.id}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${adminToken}`, "content-type": "application/json" },
      body: JSON.stringify({ employeeId: mark.w.id }),
    });
    expect(res.status).toBe(200);
    const list = await app.request("/api/swaps", { headers: { Authorization: `Bearer ${anya.token}` } });
    const rows = (await list.json()).swaps as { id: number; status: string }[];
    expect(rows.find((r) => r.id === reqId)?.status).toBe("expired");
    for (const chat of [311, 312]) {
      expect(sent.filter((s) => s.chat_id === chat).map((s) => s.text).join("\n")).toContain("Обмен неактуален");
    }
  });

  it("обмен уже expired внутри транзакции PATCH до начала await Telegram — параллельный acceptSwap получает not_pending", async () => {
    const db = makeTestDb();
    let seenStatus: string | undefined;
    let igorId = 0;
    const { bot } = testBot();
    const app = createApp({ db, config, bot });
    createAdminEmployee(db, { telegramUserId: 111, tgUsername: "boss", displayName: "Босс" });
    const adminToken = (await (await app.request(new Request("http://x/api/auth", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ initData: initDataFor(111) }),
    }))).json()).token as string;
    const anya = await worker(db, app, "Аня", 321);
    const igor = await worker(db, app, "Игорь", 322);
    igorId = igor.w.id;
    const day = daysFromNow(2);
    const sa = createShift(db, { date: day, start: "08:00", end: "17:00", employeeId: anya.w.id });
    const sb = createShift(db, { date: day, start: "11:00", end: "20:00", employeeId: igorId });
    const reqId = ((await (await app.request("/api/swaps", authed(anya.token, { fromShiftId: sa.id, toShiftId: sb.id }))).json()) as { request: { id: number } }).request.id;

    // Вклиниваемся прямо в первый вызов sendMessage при правке смены.
    const orig = bot.api.sendMessage.bind(bot.api);
    let checked = false;
    (bot.api as { sendMessage: unknown }).sendMessage = async (...args: Parameters<typeof orig>) => {
      if (!checked) {
        checked = true;
        const rows = (await (await app.request("/api/swaps", { headers: { Authorization: `Bearer ${anya.token}` } })).json()).swaps as { id: number; status: string }[];
        seenStatus = rows.find((r) => r.id === reqId)?.status;
      }
      return orig(...args);
    };

    const res = await app.request(`/api/admin/entries/${sb.id}`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${adminToken}`, "content-type": "application/json" },
      body: JSON.stringify({ start: "12:00" }),
    });
    expect(res.status).toBe(200);
    expect(seenStatus).toBe("expired");
  });
});
