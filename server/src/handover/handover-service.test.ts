import { describe, it, expect, beforeEach } from "vitest";
import { recordApi, stubBotInfo } from "../bot/testbot";
import { Bot } from "grammy";
import { countEmployeeByIdLookups, makeTestDb } from "../db/testdb";
import { eq } from "drizzle-orm";
import { employees, shifts, auditLog, handovers as handoversTable, vacantSlots, weekendAssignments, type Shift } from "../db/schema";
import { getShift, deleteShift } from "../repo/shifts";
import { addDecline, createHandover, getHandover, listDeclines, listHandoversForEntry } from "../repo/handovers";
import { startHandovers, offerTo, fanOut, declineHandover, takeHandover, cancelHandoversForEntry, detachHandoversFromEntry, escalate, moveHandoversToSplitPiecesDb } from "./handover-service";
import { createHandoverMessenger } from "./handover-messenger";
import { createEmployee, linkTelegramAccount, setEmployeeRestrictions } from "../repo/employees";
import { setNoticeMuted } from "../repo/notice-prefs";
import type { Db } from "../db/client";

const CONFIG = { teamTz: "Europe/Moscow", publicUrl: "https://example.com" } as const;
/** Fixtures below sit on 2026-08-12/13 — «today» has to sit on or after them. */
const TODAY = "2026-08-12";

/** Every message that would have gone to Telegram, without a bot at all. */
let sent: { to: string; text: string }[] = [];

/**
 * The messenger is an interface rather than a `Bot`, so a test can see WHO was
 * written to — not merely that something was sent. A message reaching the wrong
 * person is the most expensive defect this feature can have, and a check on
 * «ушло N сообщений» is blind to exactly that.
 */
/** 12 авг 2026, 08:00 по Москве — до девятичасовых фикстур этого дня. */
const NOW = Date.UTC(2026, 7, 12, 5, 0);

function deps(db: Db) {
  return {
    db,
    config: CONFIG,
    now: () => NOW,
    messenger: {
      offer: async (employeeId: number, _handoverId: number, text: string) => {
        sent.push({ to: `employee:${employeeId}`, text });
      },
      fan: async (employeeIds: readonly number[], _handoverId: number, text: string) => {
        for (const id of employeeIds) sent.push({ to: `employee:${id}`, text });
      },
      plain: async (employeeId: number, text: string) => {
        sent.push({ to: `employee:${employeeId}`, text });
      },
      admins: async (text: string) => {
        sent.push({ to: "admins", text });
      },
      adminsAlways: async (text: string) => {
        sent.push({ to: "admins", text });
        return { attempted: 1, delivered: 1 };
      },
    },
  };
}

type TestDb = ReturnType<typeof makeTestDb>;

let nextTgId = 2000;
function person(db: TestDb, displayName: string): number {
  return db.insert(employees).values({ displayName, telegramUserId: nextTgId++ }).returning().get().id;
}

function shift(db: TestDb, employeeId: number, date: string, start = "09:00", end = "18:00"): Shift {
  return db.insert(shifts).values({ date, start, end, category: "shift", title: "День", employeeId }).returning().get();
}

function sickLeave(db: TestDb, employeeId: number, date: string, endDate: string): Shift {
  return db.insert(shifts).values({ date, endDate, category: "sick_leave", employeeId }).returning().get();
}

function auditTypes(db: TestDb): string[] {
  return db.select().from(auditLog).all().map((row) => row.type);
}

/** Настоящий бот-заглушка: нужен там, где тест проверяет не «кому из
 *  доменных ролей ушло», а «дошло ли до конкретного chat_id» — то есть когда
 *  между отправителем и `sendMessage` стоит `notifyAdmins`, а не фейковый
 *  `messenger` из `deps()` выше. */
function testBot() {
  const bot = stubBotInfo(new Bot("12345:tok"), { id: 42, first_name: "P", username: "p_bot" });
  const { sent: wire } = recordApi(bot);
  return { bot, wire };
}

beforeEach(() => {
  sent = [];
});

describe("starting handovers for a sick leave", () => {
  it("makes one per shift the sick leave covers", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    person(db, "Игорь");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-14");
    const first = shift(db, anya, "2026-08-12");
    const second = shift(db, anya, "2026-08-13");

    const made = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });

    expect(made).toHaveLength(2);
    expect(made.map((h) => h.shiftId).sort()).toEqual([first.id, second.id].sort());
    expect(listHandoversForEntry(db, sick.id)).toHaveLength(2);
  });

  it("makes none when those days hold no shifts", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    person(db, "Игорь");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-14");
    expect(await startHandovers(deps(db), { sickEntry: sick, employeeId: anya })).toEqual([]);
  });

  it("does not offer the sick leave itself", async () => {
    // Больничный сам лежит в тех же днях — предложить его коллеге было бы
    // буквально «возьми мою болезнь».
    const db = makeTestDb();
    const anya = person(db, "Аня");
    person(db, "Игорь");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
    expect(await startHandovers(deps(db), { sickEntry: sick, employeeId: anya })).toEqual([]);
  });

  it("escalates at birth when nobody is free", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
    shift(db, anya, "2026-08-12");
    shift(db, igor, "2026-08-12");

    const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });

    expect(handover!.status).toBe("fanned");
    expect(handover!.escalatedAt).not.toBeNull();
    expect(auditTypes(db)).toContain("handover_escalated");
  });
});

describe("два пересекающихся больничных — одна передача на смену", () => {
  it("второй больничный не открывает вторую передачу смены, которую уже отдаёт первый", async () => {
    // Иначе коллеги получают «Возьмёшь смену?» про одну и ту же смену дважды,
    // а две живые передачи потом спорят, чья она.
    const db = makeTestDb();
    const anya = person(db, "Аня");
    person(db, "Игорь");
    const first = sickLeave(db, anya, "2026-08-12", "2026-08-13");
    const second = sickLeave(db, anya, "2026-08-13", "2026-08-14");
    const work = shift(db, anya, "2026-08-13");

    const fromFirst = await startHandovers(deps(db), { sickEntry: first, employeeId: anya });
    const fromSecond = await startHandovers(deps(db), { sickEntry: second, employeeId: anya });

    expect(fromFirst.map((h) => h.shiftId)).toEqual([work.id]);
    expect(fromSecond).toEqual([]);
    expect(db.select().from(handoversTable).where(eq(handoversTable.shiftId, work.id)).all()).toHaveLength(1);
  });

  it("закрытая передача (отменённая) не мешает новой", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    person(db, "Игорь");
    const first = sickLeave(db, anya, "2026-08-12", "2026-08-13");
    const second = sickLeave(db, anya, "2026-08-13", "2026-08-14");
    const work = shift(db, anya, "2026-08-13");
    const [old] = await startHandovers(deps(db), { sickEntry: first, employeeId: anya });
    db.update(handoversTable).set({ status: "cancelled" }).where(eq(handoversTable.id, old!.id)).run();

    const fromSecond = await startHandovers(deps(db), { sickEntry: second, employeeId: anya });

    expect(fromSecond.map((h) => h.shiftId)).toEqual([work.id]);
  });
});

describe("startHandovers — only shifts starting before a moment", () => {
  it("hands over only the shifts that start before `startsBefore`", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    person(db, "Игорь");
    const sick = db.insert(shifts).values({ date: "2026-08-13", endDate: "2026-08-14", category: "sick_leave", employeeId: anya }).returning().get();
    const near = shift(db, anya, "2026-08-13", "15:00");
    const far = shift(db, anya, "2026-08-14", "15:00");
    // 13 Aug 18:00 Moscow = 15:00 UTC: the 13th's 15:00 shift is before it, the 14th's is not.
    const made = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya, startsBefore: Date.UTC(2026, 7, 13, 15, 0) });
    expect(made.map((h) => h.shiftId)).toEqual([near.id]);
    expect(made.map((h) => h.shiftId)).not.toContain(far.id);
  });

  it("the threshold itself is excluded: a shift starting exactly at `startsBefore` waits for the admin", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    person(db, "Игорь");
    const sick = db.insert(shifts).values({ date: "2026-08-13", category: "sick_leave", employeeId: anya }).returning().get();
    const at = shift(db, anya, "2026-08-13", "15:00");
    const exact = Date.UTC(2026, 7, 13, 12, 0); // 15:00 Moscow
    expect(await startHandovers(deps(db), { sickEntry: sick, employeeId: anya, startsBefore: exact })).toEqual([]);
    const made = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya, startsBefore: exact + 1 });
    expect(made.map((h) => h.shiftId)).toEqual([at.id]);
  });
});

describe("offering to one colleague", () => {
  it("remembers the addressee and writes to them", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
    const work = shift(db, anya, "2026-08-12");
    const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });

    await offerTo(deps(db), handover!.id, igor);

    const after = getHandover(db, handover!.id);
    expect(after?.status).toBe("offered");
    expect(after?.offeredToEmployeeId).toBe(igor);
    expect(auditTypes(db)).toContain("handover_offered");
    expect(work.id).toBe(after?.shiftId);
  });
});

describe("going straight to the fan-out", () => {
  it("asks everybody free at once — this is what «Потом» does", async () => {
    // Пропуск выбора не должен означать «смена тихо осталась на больном».
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    const mark = person(db, "Марк");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
    shift(db, anya, "2026-08-12");
    const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });
    sent = [];

    await fanOut(deps(db), handover!.id);

    expect(getHandover(db, handover!.id)?.status).toBe("fanned");
    expect(getHandover(db, handover!.id)?.offeredToEmployeeId).toBeNull();
    expect(sent.map((m) => m.to).sort()).toEqual([`employee:${igor}`, `employee:${mark}`].sort());
    expect(auditTypes(db)).toContain("handover_fanned");
  });

  it("skips those who already said no", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    const mark = person(db, "Марк");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
    shift(db, anya, "2026-08-12");
    const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });
    await offerTo(deps(db), handover!.id, igor);
    // Отказ записан, а веер ещё не ушёл — тот, что пустит тик или «Спросить всех».
    addDecline(db, handover!.id, igor);
    sent = [];

    await fanOut(deps(db), handover!.id);

    expect(sent.map((m) => m.to)).toEqual([`employee:${mark}`]);
  });

  it("второй веер по уже разосланной передаче никому не пишет — всех уже спросили", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    person(db, "Игорь");
    person(db, "Марк");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
    shift(db, anya, "2026-08-12");
    const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });
    let fans = 0;
    const counting = { ...deps(db), messenger: { ...deps(db).messenger, fan: async () => void (fans += 1) } };

    const first = await fanOut(counting, handover!.id);
    const second = await fanOut(counting, handover!.id);

    expect(fans).toBe(1);
    expect([first, second]).toEqual([{ ok: true, sent: true }, { ok: true, sent: false }]);
    expect(auditTypes(db).filter((t) => t === "handover_fanned")).toHaveLength(1);
  });

  it("передача, эскалированная без веера (свободных не было), — «Спросить всех» рассылает её, когда свободный появился", async () => {
    // Эскалация «свободных нет» ставит `fanned`, но никому не пишет. Если веер считать
    // по статусу, «Спросить всех» по ней стал бы молчаливым «да» — смена так и висит.
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
    shift(db, anya, "2026-08-12");
    const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });
    expect(getHandover(db, handover!.id)?.status).toBe("fanned");
    const igor = person(db, "Игорь");
    const fans: number[][] = [];
    const counting = { ...deps(db), messenger: { ...deps(db).messenger, fan: async (ids: readonly number[]) => void fans.push([...ids]) } };

    const first = await fanOut(counting, handover!.id);
    const second = await fanOut(counting, handover!.id);

    expect(fans).toEqual([[igor]]);
    expect([first, second]).toEqual([{ ok: true, sent: true }, { ok: true, sent: false }]);
  });

  it("веер, которому некого спросить, говорит «не отправлено» — и не закрывает дорогу следующему", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
    shift(db, anya, "2026-08-12");
    const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });
    // Игорь отказался раньше — круг пуст.
    addDecline(db, handover!.id, igor);
    const mark = person(db, "Марк");
    addDecline(db, handover!.id, mark);
    let fans = 0;
    const counting = { ...deps(db), messenger: { ...deps(db).messenger, fan: async () => void (fans += 1) } };

    expect(await fanOut(counting, handover!.id)).toEqual({ ok: true, sent: false });
    expect(fans).toBe(0);
    expect(getHandover(db, handover!.id)?.status).toBe("fanned");

    // Освободилась Даша — веера ещё не было, значит, он ещё впереди.
    person(db, "Даша");
    expect(await fanOut(counting, handover!.id)).toEqual({ ok: true, sent: true });
    expect(fans).toBe(1);
  });

  it("передачу, которую уже разослали веером, нельзя откатить личным предложением", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    person(db, "Марк");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
    shift(db, anya, "2026-08-12");
    const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });
    let fans = 0;
    const counting = { ...deps(db), messenger: { ...deps(db).messenger, fan: async () => void (fans += 1) } };
    expect(await fanOut(counting, handover!.id)).toEqual({ ok: true, sent: true });
    expect((await offerTo(counting, handover!.id, igor)).ok).toBe(false);
    expect(fans).toBe(1);
  });

  it("веер по закрытой передаче отказывает словами и никому не пишет", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
    shift(db, anya, "2026-08-12");
    const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });
    await takeHandover(deps(db), handover!.id, igor, TODAY);
    sent = [];

    expect(await fanOut(deps(db), handover!.id)).toEqual({ ok: false, reason: "Передача уже закрыта" });
    expect(sent).toEqual([]);
  });
});

describe("declining", () => {
  it("records the refusal and fans out immediately", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    person(db, "Марк");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
    shift(db, anya, "2026-08-12");
    const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });
    await offerTo(deps(db), handover!.id, igor);

    const result = await declineHandover(deps(db), handover!.id, igor);

    expect(result.ok).toBe(true);
    expect(getHandover(db, handover!.id)?.status).toBe("fanned");
    expect(listDeclines(db, handover!.id)).toEqual([igor]);
    expect(auditTypes(db)).toContain("handover_declined");
  });

  it("does not write to the person who just refused", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    const mark = person(db, "Марк");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
    shift(db, anya, "2026-08-12");
    const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });
    await offerTo(deps(db), handover!.id, igor);
    sent = [];

    await declineHandover(deps(db), handover!.id, igor);

    expect(sent.map((m) => m.to)).toEqual([`employee:${mark}`]);
  });

  it("тик, сработавший, пока бот отвечал на «Не могу», — веер уходит один раз (H8)", async () => {
    // Воспроизведение из аудита: ответ на нажатие ждёт Telegram, и в эту паузу тик
    // успевает разослать ту же передачу; после ответа «Не могу» рассылало её второй раз.
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    person(db, "Марк");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
    shift(db, anya, "2026-08-12");
    const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });
    await offerTo(deps(db), handover!.id, igor);
    let fans = 0;
    const counting = { ...deps(db), messenger: { ...deps(db).messenger, fan: async () => void (fans += 1) } };

    const result = await declineHandover(counting, handover!.id, igor, async () => {
      await fanOut(counting, handover!.id);
    });

    expect(result.ok).toBe(true);
    expect(fans).toBe(1);
    expect(getHandover(db, handover!.id)?.status).toBe("fanned");
  });

  it("refuses a decline on a handover that is already resolved", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
    shift(db, anya, "2026-08-12");
    const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });
    await takeHandover(deps(db), handover!.id, igor, TODAY);

    expect((await declineHandover(deps(db), handover!.id, igor)).ok).toBe(false);
  });
});

describe("taking a shift", () => {
  it("несостоявшийся ответ на нажатие не отменяет письма: смена уже переехала", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
    shift(db, anya, "2026-08-12");
    const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });
    sent = [];

    const result = await takeHandover(deps(db), handover!.id, igor, TODAY, async () => {
      throw new Error("Bad Request: query is too old");
    });

    expect(result.ok).toBe(true);
    expect(sent.map((m) => m.to)).toContain(`employee:${anya}`);
  });

  it("moves the entry to the taker and closes the handover", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
    const work = shift(db, anya, "2026-08-12");
    const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });

    const result = await takeHandover(deps(db), handover!.id, igor, TODAY);

    expect(result.ok).toBe(true);
    expect(getShift(db, work.id)?.employeeId).toBe(igor);
    const after = getHandover(db, handover!.id);
    expect(after?.status).toBe("taken");
    expect(after?.takenByEmployeeId).toBe(igor);
    expect(after?.resolvedAt).not.toBeNull();
    expect(auditTypes(db)).toContain("handover_taken");
  });

  it("gives the shift to exactly one of two simultaneous takers", async () => {
    // Тот класс, что дважды спамил команду: гонка живёт там, где статус
    // пишется ПОСЛЕ await. Захват обязан завершиться до первой отправки.
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    const mark = person(db, "Марк");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
    const work = shift(db, anya, "2026-08-12");
    const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });

    const [first, second] = await Promise.all([
      takeHandover(deps(db), handover!.id, igor, TODAY),
      takeHandover(deps(db), handover!.id, mark, TODAY),
    ]);

    expect([first.ok, second.ok].filter(Boolean)).toHaveLength(1);
    expect([igor, mark]).toContain(getShift(db, work.id)?.employeeId);
    expect(auditTypes(db).filter((t) => t === "handover_taken")).toHaveLength(1);
  });

  it("refuses somebody who has picked up their own shift meanwhile", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
    const work = shift(db, anya, "2026-08-12", "09:00", "18:00");
    const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });
    // Три часа спустя Игорю поставили свою смену на те же часы.
    shift(db, igor, "2026-08-12", "12:00", "20:00");

    const result = await takeHandover(deps(db), handover!.id, igor, TODAY);

    expect(result.ok).toBe(false);
    expect(getShift(db, work.id)?.employeeId).toBe(anya);
  });

  it("«Беру» отказывает тому, кто в это утро ещё на ночной с вечера накануне (H7)", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    // На 13-е, а не на 12-е: часы теста стоят на 12-м 08:00, и смена 12-го с
    // 07:00 отказала бы раньше — «уже идёт».
    const sick = sickLeave(db, anya, "2026-08-13", "2026-08-13");
    const work = shift(db, anya, "2026-08-13", "07:00", "16:00");
    const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });
    shift(db, igor, "2026-08-12", "22:00", "08:00");

    const result = await takeHandover(deps(db), handover!.id, igor, TODAY);

    expect(result).toEqual({ ok: false, reason: "У тебя в это время уже стоит: Ср 12 авг · 22:00–08:00 · День" });
    expect(getShift(db, work.id)?.employeeId).toBe(anya);
  });

  it("«Беру» в отпуске — отказ называет отпуск, а не «свою смену»", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    const sick = sickLeave(db, anya, "2026-08-13", "2026-08-13");
    const work = shift(db, anya, "2026-08-13", "09:00", "18:00");
    const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });
    db.insert(shifts).values({ date: "2026-08-13", endDate: "2026-08-15", category: "vacation", employeeId: igor }).run();

    const result = await takeHandover(deps(db), handover!.id, igor, TODAY);

    expect(result).toEqual({ ok: false, reason: "У тебя в это время уже стоит: Чт 13 авг – Сб 15 авг · весь день · Отпуск" });
    expect(getShift(db, work.id)?.employeeId).toBe(anya);
  });

  it("отказ «Беру» с длинной подписью мешающей записи влезает в ответ кнопки (200 символов)", async () => {
    // Подпись записи — до 200 символов (ENTRY_TITLE_MAX), а ответ на нажатие
    // Telegram больше 200 не примет: человек не увидел бы вообще ничего.
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    const sick = sickLeave(db, anya, "2026-08-13", "2026-08-13");
    shift(db, anya, "2026-08-13", "09:00", "18:00");
    const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });
    db.insert(shifts).values({ date: "2026-08-13", start: "10:00", end: "12:00", category: "offsite", title: "Я".repeat(200), employeeId: igor }).run();

    const result = await takeHandover(deps(db), handover!.id, igor, TODAY);

    expect(result.ok).toBe(false);
    const reason = result.ok ? "" : result.reason;
    expect(Array.from(reason).length).toBe(200);
    expect(reason.startsWith("У тебя в это время уже стоит: Чт 13 авг · 10:00–12:00 · ЯЯЯ")).toBe(true);
    expect(reason.endsWith("Я…")).toBe(true);
  });

  it("refuses a handover that is no longer open, whatever closed it", async () => {
    for (const closer of ["taken", "cancelled"] as const) {
      const db = makeTestDb();
      const anya = person(db, "Аня");
      const igor = person(db, "Игорь");
      const mark = person(db, "Марк");
      const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
      const work = shift(db, anya, "2026-08-12");
      const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });
      if (closer === "taken") await takeHandover(deps(db), handover!.id, igor, TODAY);
      else await cancelHandoversForEntry(deps(db), sick.id, []);

      const result = await takeHandover(deps(db), handover!.id, mark, TODAY);

      expect(result.ok, closer).toBe(false);
      expect(getShift(db, work.id)?.employeeId, closer).not.toBe(mark);
    }
  });

  // «Беру» под предложением живёт в чате вечно. Оффер мог уйти Семёну до того,
  // как админ вывел его из обменов — кнопка не должна отпускать смену человеку,
  // которому это сейчас запрещено.
  it("refuses a taker excluded from swaps after the offer went out; the shift stays with the giver", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const semyon = person(db, "Семён");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
    const work = shift(db, anya, "2026-08-12");
    const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });

    setEmployeeRestrictions(db, semyon, { excludedFromSwaps: true });
    const result = await takeHandover(deps(db), handover!.id, semyon, TODAY);

    expect(result).toEqual({ ok: false, reason: "Ты сейчас не участвуешь в обменах — смену взять нельзя" });
    expect(getShift(db, work.id)?.employeeId).toBe(anya);
  });

  // Тот же вечный-кнопки случай, что и у выходных: «Беру» нажали на смену,
  // которая уже прошла.
  it("refuses to take a shift that has already passed", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    const sick = sickLeave(db, anya, "2026-08-11", "2026-08-11");
    const work = shift(db, anya, "2026-08-11");
    // Передача родилась накануне смены, а «Беру» нажали на следующий день.
    const [handover] = await startHandovers({ ...deps(db), now: () => NOW - 2 * 86_400_000 }, { sickEntry: sick, employeeId: anya });

    // "Сегодня" в этом тесте — на день позже даты смены.
    const result = await takeHandover(deps(db), handover!.id, igor, "2026-08-12");

    expect(result).toEqual({ ok: false, reason: "Эта смена уже прошла" });
    expect(getShift(db, work.id)?.employeeId).toBe(anya);
  });

  // Ревью раунда 1: сравнение по `shift.date` одному гасило передачу ещё
  // идущей многодневной записи (дежурство на неделю с понедельника) — `date`
  // остаётся понедельником всю неделю, и «Беру» в среду читалось как «смена
  // уже прошла».
  it("многодневная запись, начавшаяся вчера и ещё идущая — «Беру» проходит", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    const work = db.insert(shifts).values({
      date: "2026-08-10", endDate: "2026-08-16", start: "07:00", end: "16:00",
      category: "duty", employeeId: anya,
    }).returning().get();
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
    const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });

    // "Сегодня" — среда, запись идёт с понедельника по воскресенье.
    const result = await takeHandover(deps(db), handover!.id, igor, "2026-08-12");

    expect(result.ok).toBe(true);
    expect(getShift(db, work.id)?.employeeId).toBe(igor);
  });
});

describe("«Беру» только у того, кого сейчас спрашивают", () => {
  it("после переадресации Марку прежний адресат Игорь смену не берёт — она ждёт Марка", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    const mark = person(db, "Марк");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
    const work = shift(db, anya, "2026-08-12");
    const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });
    await offerTo(deps(db), handover!.id, igor);
    await offerTo(deps(db), handover!.id, mark);

    const byIgor = await takeHandover(deps(db), handover!.id, igor, TODAY);

    expect(byIgor).toEqual({ ok: false, reason: "Это предложение уже ушло другому" });
    expect(getShift(db, work.id)?.employeeId).toBe(anya);
    expect((await takeHandover(deps(db), handover!.id, mark, TODAY)).ok).toBe(true);
    expect(getShift(db, work.id)?.employeeId).toBe(mark);
  });

  it("веер не берёт тот, кто уже сказал «Не могу», — остальные берут", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    const mark = person(db, "Марк");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
    const work = shift(db, anya, "2026-08-12");
    const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });
    await offerTo(deps(db), handover!.id, igor);
    await declineHandover(deps(db), handover!.id, igor);
    expect(getHandover(db, handover!.id)?.status).toBe("fanned");

    const byIgor = await takeHandover(deps(db), handover!.id, igor, TODAY);

    expect(byIgor).toEqual({ ok: false, reason: "Ты уже ответил(а) «Не могу» на эту смену" });
    expect(getShift(db, work.id)?.employeeId).toBe(anya);
    expect((await takeHandover(deps(db), handover!.id, mark, TODAY)).ok).toBe(true);
  });
});

describe("cancelling", () => {
  it("kills the handovers a removed sick leave spawned and tells the people asked", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-13");
    shift(db, anya, "2026-08-12");
    shift(db, anya, "2026-08-13");
    const made = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });
    await offerTo(deps(db), made[0]!.id, igor);
    sent = [];

    const killed = await cancelHandoversForEntry(deps(db), sick.id, []);

    expect(killed).toBe(2);
    for (const handover of made) expect(getHandover(db, handover.id)?.status).toBe("cancelled");
    expect(sent.map((m) => m.to)).toContain(`employee:${igor}`);
    expect(auditTypes(db).filter((t) => t === "handover_cancelled")).toHaveLength(2);
  });

  it("keeps the days a shortened sick leave still covers", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    person(db, "Игорь");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-14");
    const stays = shift(db, anya, "2026-08-12");
    const goes = shift(db, anya, "2026-08-14");
    await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });

    // Больничный укорочен до 12–13: 14-е больше не покрыто.
    const killed = await cancelHandoversForEntry(deps(db), sick.id, ["2026-08-12", "2026-08-13"]);

    expect(killed).toBe(1);
    const rows = listHandoversForEntry(db, sick.id);
    expect(rows.find((h) => h.shiftId === goes.id)?.status).toBe("cancelled");
    expect(rows.find((h) => h.shiftId === stays.id)?.status).not.toBe("cancelled");
  });

  it("leaves an already taken handover alone — that shift has an owner now", async () => {
    // Погасить взятую передачу значило бы сказать Игорю «не выходи», когда
    // смена уже на нём и в графике.
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
    const work = shift(db, anya, "2026-08-12");
    const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });
    await takeHandover(deps(db), handover!.id, igor, TODAY);

    await cancelHandoversForEntry(deps(db), sick.id, []);

    expect(getHandover(db, handover!.id)?.status).toBe("taken");
    expect(getShift(db, work.id)?.employeeId).toBe(igor);
  });
});

describe("тот же день покрывает второй больничный — передача не гаснет", () => {
  /** Больничные A (12–13) и B (13–14), смена 13-го, передача по A предложена Игорю. */
  async function twoSickLeaves(db: TestDb) {
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    const first = sickLeave(db, anya, "2026-08-12", "2026-08-13");
    const second = sickLeave(db, anya, "2026-08-13", "2026-08-14");
    const work = shift(db, anya, "2026-08-13");
    const [handover] = await startHandovers(deps(db), { sickEntry: first, employeeId: anya });
    await offerTo(deps(db), handover!.id, igor);
    sent = [];
    return { anya, igor, first, second, work, handover: handover! };
  }

  function liveOn(db: TestDb, shiftId: number) {
    return db.select().from(handoversTable).where(eq(handoversTable.shiftId, shiftId)).all()
      .filter((h) => h.status === "offered" || h.status === "fanned");
  }

  it("удалили больничный A — живая передача смены одна, и она по B; Игорю «отбой» не пишут", async () => {
    const db = makeTestDb();
    const { igor, first, second, work } = await twoSickLeaves(db);

    await cancelHandoversForEntry(deps(db), first.id, []);
    detachHandoversFromEntry(db, first.id);
    deleteShift(db, first.id);

    const live = liveOn(db, work.id);
    expect(live).toHaveLength(1);
    expect(live[0]!.sickEntryId).toBe(second.id);
    // Предложение Игорю живо: Аня по-прежнему больна, смена по-прежнему ищет человека.
    expect(live[0]!.offeredToEmployeeId).toBe(igor);
    expect(sent).toEqual([]);
  });

  it("укоротили A так, что 13-е выпало, — передача переходит к B", async () => {
    const db = makeTestDb();
    const { first, second, work } = await twoSickLeaves(db);

    await cancelHandoversForEntry(deps(db), first.id, ["2026-08-12"]);

    expect(liveOn(db, work.id).map((h) => h.sickEntryId)).toEqual([second.id]);
  });

  it("B ещё ждёт «ОК» — передача гаснет, как раньше: неодобренный больничный смену не отдаёт", async () => {
    const db = makeTestDb();
    const { first, second, work } = await twoSickLeaves(db);
    db.update(shifts).set({ approvalRequestedAt: new Date(NOW) }).where(eq(shifts.id, second.id)).run();

    await cancelHandoversForEntry(deps(db), first.id, []);

    expect(liveOn(db, work.id)).toEqual([]);
  });

  it("у B ждёт «ОК» только продление на 13-е — одобренное 14-е его не покрывает, передача гаснет", async () => {
    const db = makeTestDb();
    const { first, second, work } = await twoSickLeaves(db);
    db.update(shifts)
      .set({ approvalRequestedAt: new Date(NOW), approvedDate: "2026-08-14", approvedEndDate: "2026-08-14" })
      .where(eq(shifts.id, second.id)).run();

    await cancelHandoversForEntry(deps(db), first.id, []);

    expect(liveOn(db, work.id)).toEqual([]);
  });

  it("продление B ждёт «ОК», но 13-е в одобренной части — передача переходит к B", async () => {
    const db = makeTestDb();
    const { first, second, work } = await twoSickLeaves(db);
    db.update(shifts)
      .set({ approvalRequestedAt: new Date(NOW), approvedDate: "2026-08-13", approvedEndDate: "2026-08-13" })
      .where(eq(shifts.id, second.id)).run();

    await cancelHandoversForEntry(deps(db), first.id, []);

    expect(liveOn(db, work.id).map((h) => h.sickEntryId)).toEqual([second.id]);
  });

  // Основание сменилось мимо `cancelHandoversForEntryDb` (прямая правка записи в отпуск),
  // тик ещё не прошёл. «Беру» и «предложить» обязаны спросить про второй больничный так же,
  // как тик: иначе до тика они отвечали «больничный сняли», хотя Аня по-прежнему больна.
  it("основание стало отпуском мимо отмены — «Беру» до тика работает и смена переходит", async () => {
    const db = makeTestDb();
    const { igor, first, second, work, handover } = await twoSickLeaves(db);
    db.update(shifts).set({ category: "vacation" }).where(eq(shifts.id, first.id)).run();

    const res = await takeHandover(deps(db), handover.id, igor, TODAY);

    expect(res).toEqual({ ok: true });
    expect(getShift(db, work.id)!.employeeId).toBe(igor);
    expect(getHandover(db, handover.id)!.sickEntryId).toBe(second.id);
  });

  it("основание стало отпуском мимо отмены — «предложить» до тика работает", async () => {
    const db = makeTestDb();
    const { first, handover } = await twoSickLeaves(db);
    const mark = person(db, "Марк");
    db.update(shifts).set({ category: "vacation" }).where(eq(shifts.id, first.id)).run();

    expect(await offerTo(deps(db), handover.id, mark)).toEqual({ ok: true });
    expect(getHandover(db, handover.id)!.offeredToEmployeeId).toBe(mark);
  });

  it("второй больничный — другого человека — не держит чужую передачу", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const mark = person(db, "Марк");
    person(db, "Игорь");
    const first = sickLeave(db, anya, "2026-08-13", "2026-08-13");
    sickLeave(db, mark, "2026-08-13", "2026-08-13");
    const work = shift(db, anya, "2026-08-13");
    await startHandovers(deps(db), { sickEntry: first, employeeId: anya });

    await cancelHandoversForEntry(deps(db), first.id, []);

    expect(liveOn(db, work.id)).toEqual([]);
  });
});

// Замечание с ревью Задачи 1: пока `admins` и `adminsAlways` вели себя
// одинаково, тестовый `deps()` выше складывал оба в один список с одним тегом
// «admins» — и разницу между ними никто не видел. Она реальна только через
// настоящий `createHandoverMessenger` поверх настоящего `notifyAdmins` /
// `notifyAdminsAlways`, поэтому здесь — живой grammy-бот, а не фейковый
// messenger.
describe("выключенный вид фильтрует «забрали», но не эскалацию", () => {
  it("админ без «передач смен» не видит взятую смену, но видит эскалацию", async () => {
    const db = makeTestDb();
    const anya = createEmployee(db, { displayName: "Аня", inviteToken: "i-anya", isAdmin: true });
    linkTelegramAccount(db, "i-anya", 111);
    const igor = person(db, "Игорь");
    const mark = person(db, "Марк");
    setNoticeMuted(db, anya.id, "handovers", true);

    const { bot, wire } = testBot();
    const realDeps = { db, config: CONFIG, messenger: createHandoverMessenger(bot, db), now: () => NOW };

    // Обычное «смену забрали»: Марк свободен 12-го, поэтому передача не
    // эскалирует при рождении — эскалация ушла бы через adminsAlways и
    // смазала бы проверку.
    const sick = sickLeave(db, igor, "2026-08-12", "2026-08-12");
    shift(db, igor, "2026-08-12");
    const [handover] = await startHandovers(realDeps, { sickEntry: sick, employeeId: igor });
    expect(handover!.status).toBe("offered");
    await takeHandover(realDeps, handover!.id, mark, TODAY);

    expect(wire.some((m) => m.chat_id === 111)).toBe(false);

    wire.length = 0;

    // Эскалация: 13-го заняты все, кроме самого Игоря, — свободных нет,
    // `startHandovers` эскалирует при рождении через `adminsAlways`, и её мут
    // не касается. Аня — тоже кандидат по умолчанию (админ, но не выключена
    // из обменов), поэтому и её нужно занять, иначе передача снова уйдёт
    // одному свободному человеку, а не эскалирует.
    const sick2 = sickLeave(db, igor, "2026-08-13", "2026-08-13");
    shift(db, igor, "2026-08-13");
    shift(db, mark, "2026-08-13");
    shift(db, anya.id, "2026-08-13");
    const [handover2] = await startHandovers(realDeps, { sickEntry: sick2, employeeId: igor });

    expect(handover2!.status).toBe("fanned");
    expect(wire.some((m) => m.chat_id === 111)).toBe(true);
  });
});

// Задача 2: у эскалации («смена без человека — нужно решение») есть кнопка на
// график нужной даты. Живой бот — тем же доводом, что и в блоке выше: клавиатура
// собирается в `notifyAdminsAlways`, за фейковым `messenger` из `deps()` её не
// увидеть.
describe("эскалация несёт кнопку «Открыть график»", () => {
  it("рождение без свободных (startHandovers): web_app.url ведёт на график нужной даты", async () => {
    const db = makeTestDb();
    const anya = createEmployee(db, { displayName: "Аня", inviteToken: "i-anya3", isAdmin: true });
    linkTelegramAccount(db, "i-anya3", 311);
    const igor = person(db, "Игорь");
    const { bot, wire } = testBot();
    const realDeps = { db, config: CONFIG, messenger: createHandoverMessenger(bot, db), now: () => NOW };

    // Никого свободного 14-го (Аня тоже занята) — эскалация при рождении.
    const sick = sickLeave(db, igor, "2026-08-14", "2026-08-14");
    shift(db, igor, "2026-08-14");
    shift(db, anya.id, "2026-08-14");
    await startHandovers(realDeps, { sickEntry: sick, employeeId: igor });

    const msg = wire.find((m) => m.chat_id === 311)!;
    const rows = msg.reply_markup!.inline_keyboard;
    expect((rows[0]![0] as { web_app?: { url: string } }).web_app?.url).toBe(
      "https://example.com/app/?screen=schedule&date=2026-08-14",
    );
  });

  // Второй путь той же кнопки: не рождение, а сама лестница (`escalate`, зовёт
  // её `handover-tick.ts` через N часов без ответа). Найдено при ревью раунда
  // 1 — фейки `deps()` роняли `action` молча, и этот путь оставался без теста.
  it("лестница (escalate): web_app.url ведёт на график той же даты смены", async () => {
    const db = makeTestDb();
    createEmployee(db, { displayName: "Аня", inviteToken: "i-anya5", isAdmin: true });
    linkTelegramAccount(db, "i-anya5", 511);
    const igor = person(db, "Игорь");
    person(db, "Марк"); // свободен → handover рождается «offered», не эскалирует сам
    const { bot, wire } = testBot();
    const realDeps = { db, config: CONFIG, messenger: createHandoverMessenger(bot, db), now: () => NOW };

    const sick = sickLeave(db, igor, "2026-08-15", "2026-08-15");
    shift(db, igor, "2026-08-15");
    const [handover] = await startHandovers(realDeps, { sickEntry: sick, employeeId: igor });
    expect(handover!.status).toBe("offered");
    expect(wire).toHaveLength(0); // никакого письма админам пока — это birth-путь молчал

    const outcome = await escalate(realDeps, handover!.id);

    expect(outcome).toEqual({ ok: true });
    const msg = wire.find((m) => m.chat_id === 511)!;
    const rows = msg.reply_markup!.inline_keyboard;
    expect((rows[0]![0] as { web_app?: { url: string } }).web_app?.url).toBe(
      "https://example.com/app/?screen=schedule&date=2026-08-15",
    );
  });
});

describe("удаление записи, по которой была передача", () => {
  // Спека передач обещала: «строка обязана пережить удаление смены». FK без
  // ON DELETE делал наоборот — смена, которую хоть раз передавали, становилась
  // неудаляемой навсегда (админское удаление, перезапись месяца, выходные).
  for (const status of ["offered", "fanned", "taken", "expired", "cancelled"] as const) {
    it(`смена и больничный удаляются при передаче в статусе ${status}`, async () => {
      const db = makeTestDb();
      const anya = person(db, "Аня");
      person(db, "Игорь");
      const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
      const work = shift(db, anya, "2026-08-12");
      const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });
      db.update(handoversTable).set({ status }).where(eq(handoversTable.id, handover!.id)).run();

      expect(deleteShift(db, work.id).deleted).toBe(true);
      expect(deleteShift(db, sick.id).deleted).toBe(true);
      const row = getHandover(db, handover!.id)!;
      expect(row.shiftId).toBeNull();
      expect(row.sickEntryId).toBeNull();
      expect(row.status).toBe(status);
    });
  }
});

describe("«Беру» и «предложить» — только по живой и не начавшейся смене", () => {
  it("смену переназначили — «Беру» отказывает, смена остаётся у нового хозяина", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    const mark = person(db, "Марк");
    const sick = sickLeave(db, anya, "2026-08-13", "2026-08-13");
    const work = shift(db, anya, "2026-08-13");
    const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });
    await fanOut(deps(db), handover!.id);
    db.update(shifts).set({ employeeId: igor }).where(eq(shifts.id, work.id)).run();

    const result = await takeHandover(deps(db), handover!.id, mark, TODAY);

    expect(result).toEqual({ ok: false, reason: "Смену уже переназначили" });
    expect(getShift(db, work.id)?.employeeId).toBe(igor);
  });

  it("смена сегодня с 07:00, сейчас 08:00 — «Беру» и «предложить» отказывают: смена уже идёт", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
    const work = shift(db, anya, "2026-08-12", "07:00", "16:00");
    const [handover] = await startHandovers({ ...deps(db), now: () => NOW - 2 * 3600_000 }, { sickEntry: sick, employeeId: anya });

    expect(await offerTo(deps(db), handover!.id, igor)).toEqual({ ok: false, reason: "Эта смена уже началась" });
    expect(await takeHandover(deps(db), handover!.id, igor, TODAY)).toEqual({ ok: false, reason: "Эта смена уже началась" });
    expect(getShift(db, work.id)?.employeeId).toBe(anya);
  });

  it("предложить Марку смену, которую уже отдали Игорю, нельзя", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    const mark = person(db, "Марк");
    const sick = sickLeave(db, anya, "2026-08-13", "2026-08-13");
    const work = shift(db, anya, "2026-08-13");
    const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });
    db.update(shifts).set({ employeeId: igor }).where(eq(shifts.id, work.id)).run();
    sent = [];

    expect(await offerTo(deps(db), handover!.id, mark)).toEqual({ ok: false, reason: "Смену уже переназначили" });
    expect(sent).toEqual([]);
  });

  it("больничный задним числом: прошедшие и уже начавшиеся смены не передаются, админов не будят", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const sick = sickLeave(db, anya, "2026-08-10", "2026-08-13");
    shift(db, anya, "2026-08-10");
    shift(db, anya, "2026-08-11");
    shift(db, anya, "2026-08-12", "07:00", "16:00"); // уже идёт
    const tomorrow = shift(db, anya, "2026-08-13");
    sent = [];

    const made = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });

    // Свободных нет — у завтрашней эскалация есть, у прошедших — нет.
    expect(made.map((h) => h.shiftId)).toEqual([tomorrow.id]);
    expect(sent.filter((m) => m.to === "admins")).toHaveLength(1);
  });
});

describe("«Беру» после смены категории больничного", () => {
  it("отказывает, если запись-основание стала отпуском, и смена остаётся у дающего", async () => {
    // Сама передача не гасится — проверяем именно правило у передачи, независимо от путей правки.
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const marat = person(db, "Марат");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
    const work = shift(db, anya, "2026-08-12", "18:00", "23:00");
    const [handover] = await startHandovers(deps(db), { sickEntry: sick, employeeId: anya });
    db.update(shifts).set({ category: "vacation" }).where(eq(shifts.id, sick.id)).run();

    const outcome = await takeHandover(deps(db), handover!.id, marat, TODAY);

    expect(outcome.ok).toBe(false);
    expect(getShift(db, work.id)!.employeeId).toBe(anya);
  });
});

describe("escalate: имена отказавшихся — одним запросом", () => {
  async function escalateWithDeclines(names: readonly string[]) {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
    const work = shift(db, anya, "2026-08-12");
    const handover = createHandover(db, { shiftId: work.id, fromEmployeeId: anya, sickEntryId: sick.id, status: "fanned" });
    for (const name of names) addDecline(db, handover.id, person(db, name));
    sent = [];
    const reads = await countEmployeeByIdLookups(db, () => escalate(deps(db), handover.id));
    return { reads, letter: sent.find((m) => m.to === "admins")!.text };
  }

  it("четыре отказа читают людей столько же раз, сколько один; порядок отказов тот же", async () => {
    // Раньше — getEmployeeById на каждого отказавшегося.
    const one = await escalateWithDeclines(["Игорь"]);
    const four = await escalateWithDeclines(["Марк", "Игорь", "Вера", "Олег"]);

    expect(four.letter).toContain("Отказались: Марк, Игорь, Вера, Олег.");
    expect(four.reads).toBe(one.reads);
  });
});

describe("разрез больничного: передача переходит на отколотый кусок", () => {
  // Многодневное дежурство, которое покрывает и первый кусок (он сохраняет id), и
  // отколотый. Через диапазон так разрезать нельзя — вырезанный день лёг бы на само
  // дежурство и переписал его, — но функция не должна полагаться на это: перевешенная
  // на отколотый кусок передача погасла бы при его правке, хотя первый кусок
  // по-прежнему покрывает дежурство.
  it("дежурство, которое ещё покрывает первый кусок, остаётся на старой строке", () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-13");
    const piece = sickLeave(db, anya, "2026-08-15", "2026-08-16");
    const duty = db.insert(shifts).values({
      date: "2026-08-13", endDate: "2026-08-15", start: "09:00", end: "18:00", category: "duty", title: "Неделя", employeeId: anya,
    }).returning().get();
    const handover = createHandover(db, { shiftId: duty.id, fromEmployeeId: anya, sickEntryId: sick.id, status: "fanned" });

    moveHandoversToSplitPiecesDb(db, sick.id, sick, [piece]);

    expect(getHandover(db, handover.id)!.sickEntryId).toBe(sick.id);
  });

  it("смена только в днях куска переходит на кусок", () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-13");
    const piece = sickLeave(db, anya, "2026-08-15", "2026-08-16");
    const work = shift(db, anya, "2026-08-15");
    const handover = createHandover(db, { shiftId: work.id, fromEmployeeId: anya, sickEntryId: sick.id, status: "fanned" });

    moveHandoversToSplitPiecesDb(db, sick.id, sick, [piece]);

    expect(getHandover(db, handover.id)!.sickEntryId).toBe(piece.id);
  });
});

describe("передача weekend_work с конфликтом UNIQUE(slot_id, employee_id)", () => {
  it("переносит назначение, заменяя прошлую declined-строку забирающего", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    const slot = db.insert(vacantSlots).values({ date: "2026-08-12", start: "10:00", end: "18:00" }).returning().get();
    const work = db.insert(shifts).values({
      date: "2026-08-12", start: "10:00", end: "18:00", category: "weekend_work", employeeId: anya,
    }).returning().get();
    db.insert(weekendAssignments).values({ slotId: slot.id, employeeId: anya, hours: 8, status: "confirmed", shiftId: work.id }).run();
    db.insert(weekendAssignments).values({ slotId: slot.id, employeeId: igor, hours: 8, status: "declined" }).run();
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
    const handover = createHandover(db, { shiftId: work.id, fromEmployeeId: anya, sickEntryId: sick.id, status: "fanned" });

    const res = await takeHandover(deps(db), handover.id, igor, TODAY);

    expect(res).toEqual({ ok: true });
    expect(getShift(db, work.id)!.employeeId).toBe(igor);
    const rows = db.select().from(weekendAssignments).where(eq(weekendAssignments.slotId, slot.id)).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.employeeId).toBe(igor);
    expect(rows[0]!.status).toBe("confirmed");
    expect(rows[0]!.shiftId).toBe(work.id);
  });

  it("не падает, если у забирающего уже есть живое назначение на тот же слот", async () => {
    const db = makeTestDb();
    const anya = person(db, "Аня");
    const igor = person(db, "Игорь");
    const slot = db.insert(vacantSlots).values({ date: "2026-08-12", start: "10:00", end: "18:00" }).returning().get();
    const anyaWork = db.insert(shifts).values({
      date: "2026-08-12", start: "10:00", end: "18:00", category: "weekend_work", employeeId: anya,
    }).returning().get();
    const igorWork = db.insert(shifts).values({
      date: "2026-08-13", start: "10:00", end: "18:00", category: "weekend_work", employeeId: igor,
    }).returning().get();
    const anyaRow = db.insert(weekendAssignments).values({ slotId: slot.id, employeeId: anya, hours: 8, status: "confirmed", shiftId: anyaWork.id }).returning().get();
    db.insert(weekendAssignments).values({ slotId: slot.id, employeeId: igor, hours: 8, status: "confirmed", shiftId: igorWork.id }).run();
    const sick = sickLeave(db, anya, "2026-08-12", "2026-08-12");
    const handover = createHandover(db, { shiftId: anyaWork.id, fromEmployeeId: anya, sickEntryId: sick.id, status: "fanned" });

    const res = await takeHandover(deps(db), handover.id, igor, TODAY);

    expect(res).toEqual({ ok: true });
    expect(getShift(db, anyaWork.id)!.employeeId).toBe(igor);
    const oldRow = db.select().from(weekendAssignments).where(eq(weekendAssignments.id, anyaRow.id)).get();
    expect(oldRow!.shiftId).toBeNull();
  });
});
