import { describe, it, expect } from "vitest";
import { createApp } from "./app";
import { countEmployeeByIdLookups, makeTestDb } from "../db/testdb";
import { createEmployee, linkTelegramAccount, setBirthDate, setEmployeeAdmin } from "../repo/employees";
import { listActiveTemplates } from "../repo/templates";
import { createShift } from "../repo/shifts";
import { recordAudit } from "../repo/audit";
import { signInitData } from "../auth/telegram";
import { testConfig } from "../test-config";
import type { Db } from "../db/client";
import { auditLog } from "../db/schema";

const config = testConfig();
const initDataFor = (id: number) =>
  signInitData({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: "T" }) }, config.botToken);
const tokenFor = async (app: ReturnType<typeof createApp>, id: number) =>
  (await (await app.request(new Request("http://x/api/auth", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ initData: initDataFor(id) }),
  }))).json()).token as string;
const auth = (token: string) => ({ headers: { Authorization: `Bearer ${token}` } });
const send = (token: string, body: unknown, method: string) => ({
  method, headers: { Authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body),
});
const presetId = (db: Db, name: string) => listActiveTemplates(db).find((t) => t.name === name)!.id;

describe("GET /api/admin/journal", () => {
  it("returns newest first, with the actor's name resolved", async () => {
    const db = makeTestDb();
    const app = createApp({ db, config });
    const token = await tokenFor(app, 111);
    const actor = createEmployee(db, { displayName: "Аня" }).id;

    recordAudit(db, "entry_created", actor, { entryId: 1 });
    recordAudit(db, "entry_deleted", actor, { entryId: 1 });

    const res = await app.request("/api/admin/journal", auth(token));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.events.map((e: { type: string }) => e.type)).toEqual(["entry_deleted", "entry_created"]);
    expect(body.events[0].actorName).toBe("Аня");
    expect(body.total).toBe(2);
  });

  it("имена авторов — картой: чтений сотрудника по id не больше, чем у одной строки", async () => {
    // Страница журнала — до 200 строк; запрос на строку ради имени рос бы вместе с ней.
    const lookups = async (rows: number) => {
      const db = makeTestDb();
      const app = createApp({ db, config });
      const token = await tokenFor(app, 111);
      for (let i = 0; i < rows; i += 1) recordAudit(db, "entry_created", createEmployee(db, { displayName: `Аня ${i}` }).id, {});
      let journal: { events: { actorName: string | null }[] } = { events: [] };
      let events: { events: { actorName: string | null }[] } = { events: [] };
      const n = await countEmployeeByIdLookups(db, async () => {
        journal = await (await app.request("/api/admin/journal", auth(token))).json();
        events = await (await app.request("/api/admin/events", auth(token))).json();
      });
      expect(journal.events.filter((e) => e.actorName?.startsWith("Аня"))).toHaveLength(rows);
      expect(events.events.filter((e) => e.actorName?.startsWith("Аня"))).toHaveLength(rows);
      return n;
    };
    expect(await lookups(6)).toBe(await lookups(1));
  });

  it("filters by type, and offers only the types actually present", async () => {
    const db = makeTestDb();
    const app = createApp({ db, config });
    const token = await tokenFor(app, 111);
    recordAudit(db, "entry_created", null, {});
    recordAudit(db, "entry_created", null, {});
    recordAudit(db, "roster_import", null, {});

    const filtered = await (await app.request("/api/admin/journal?types=roster_import", auth(token))).json();
    expect(filtered.total).toBe(1);
    expect(filtered.events).toHaveLength(1);

    const all = await (await app.request("/api/admin/journal", auth(token))).json();
    expect(all.availableTypes).toEqual(["entry_created", "roster_import"]);
  });

  it("accepts several types at once", async () => {
    const db = makeTestDb();
    const app = createApp({ db, config });
    const token = await tokenFor(app, 111);
    recordAudit(db, "entry_created", null, {});
    recordAudit(db, "entry_updated", null, {});
    recordAudit(db, "roster_import", null, {});

    const res = await (await app.request("/api/admin/journal?types=entry_created,entry_updated", auth(token))).json();
    expect(res.total).toBe(2);
  });

  it("pages: total counts everything matching, not just this page", async () => {
    const db = makeTestDb();
    const app = createApp({ db, config });
    const token = await tokenFor(app, 111);
    for (let i = 0; i < 7; i++) recordAudit(db, "entry_created", null, { i });

    const first = await (await app.request("/api/admin/journal?limit=3", auth(token))).json();
    expect(first.events).toHaveLength(3);
    expect(first.total).toBe(7);

    const second = await (await app.request("/api/admin/journal?limit=3&offset=3", auth(token))).json();
    expect(second.events).toHaveLength(3);
    expect(second.events[0].id).not.toBe(first.events[0].id);

    const last = await (await app.request("/api/admin/journal?limit=3&offset=6", auth(token))).json();
    expect(last.events).toHaveLength(1);
  });

  it("rejects a malformed or reversed date range", async () => {
    const db = makeTestDb();
    const app = createApp({ db, config });
    const token = await tokenFor(app, 111);
    expect((await app.request("/api/admin/journal?from=вчера", auth(token))).status).toBe(400);
    expect((await app.request("/api/admin/journal?from=2026-02-30", auth(token))).status).toBe(400);
    expect((await app.request("/api/admin/journal?from=2026-08-05&to=2026-08-01", auth(token))).status).toBe(400);
  });

  it("не падает с 500 на дробных или бесконечных limit/offset", async () => {
    const db = makeTestDb();
    const app = createApp({ db, config });
    const token = await tokenFor(app, 111);
    recordAudit(db, "entry_created", null, {});

    for (const qs of ["limit=10.5&offset=1.5", "offset=Infinity", "limit=1e400", "offset=1e400"]) {
      const res = await app.request(`/api/admin/journal?${qs}`, auth(token));
      expect(res.status).toBe(200);
    }
  });

  it("is admin-only", async () => {
    const db = makeTestDb();
    const app = createApp({ db, config });
    createEmployee(db, { displayName: "Работник", inviteToken: "inv-1" });
    linkTelegramAccount(db, "inv-1", 222);
    expect((await app.request("/api/admin/journal", auth(await tokenFor(app, 222)))).status).toBe(403);
  });

  it("filters by actor, and offers only people who actually did something", async () => {
    const db = makeTestDb();
    const app = createApp({ db, config });
    const token = await tokenFor(app, 111);
    const anya = createEmployee(db, { displayName: "Аня" }).id;
    const igor = createEmployee(db, { displayName: "Игорь" }).id;
    createEmployee(db, { displayName: "Марк" }); // never acts — must not show up as an actor

    recordAudit(db, "entry_created", anya, { entryId: 1 });
    recordAudit(db, "entry_created", igor, { entryId: 2 });
    recordAudit(db, "entry_created", igor, { entryId: 3 });
    recordAudit(db, "roster_import", null, {}); // the bot's own tick — no author

    const forAnya = await (await app.request(`/api/admin/journal?actor=${anya}`, auth(token))).json();
    expect(forAnya.total).toBe(1);
    expect(forAnya.events[0].payload).toEqual({ entryId: 1 });

    const forIgor = await (await app.request(`/api/admin/journal?actor=${igor}`, auth(token))).json();
    expect(forIgor.total).toBe(2);

    const all = await (await app.request("/api/admin/journal", auth(token))).json();
    expect(all.total).toBe(4); // the null-actor row is still in the unfiltered feed
    // "Аня" sorts before "Игорь"; "Марк" never acted, so he's absent even though he's an employee.
    expect(all.availableActors).toEqual([
      { id: anya, displayName: "Аня" },
      { id: igor, displayName: "Игорь" },
    ]);
  });

  it("rejects a non-numeric actor (400)", async () => {
    const db = makeTestDb();
    const app = createApp({ db, config });
    const token = await tokenFor(app, 111);
    expect((await app.request("/api/admin/journal?actor=abc", auth(token))).status).toBe(400);
    expect((await app.request("/api/admin/journal?actor=", auth(token))).status).toBe(400);
  });

  it("never matches a null-actor event even when nothing else narrows the query", async () => {
    const db = makeTestDb();
    const app = createApp({ db, config });
    const token = await tokenFor(app, 111);
    const anya = createEmployee(db, { displayName: "Аня" }).id;
    recordAudit(db, "birthday_admin_notice", null, {}); // the bot's tick, no author
    recordAudit(db, "entry_created", anya, { entryId: 1 });

    const res = await (await app.request(`/api/admin/journal?actor=${anya}`, auth(token))).json();
    expect(res.total).toBe(1);
    expect(res.events.every((e: { actorName: string | null }) => e.actorName !== null)).toBe(true);
  });

  /**
   * The surprise rule applies to the journal too: an event about a person's own
   * birthday round must not tell them the amount, the wording, or who is
   * chipping in — even when they are one of the admins who can otherwise read
   * the whole feed. Two admins, so the honouree's own filtered-out view is
   * distinguishable from a query that filters everything.
   */
  it("hides a birthday-round event from its own honouree, even though they are an admin", async () => {
    const db = makeTestDb();
    const app = createApp({ db, config });
    const honouree = createEmployee(db, { displayName: "Honouree", inviteToken: "inv-honouree" }).id;
    linkTelegramAccount(db, "inv-honouree", 111);
    setBirthDate(db, honouree, "08-05");
    setEmployeeAdmin(db, honouree, true);
    const otherAdmin = createEmployee(db, { displayName: "OtherAdmin", inviteToken: "inv-other" }).id;
    linkTelegramAccount(db, "inv-other", 222);
    setEmployeeAdmin(db, otherAdmin, true);

    const otherToken = await tokenFor(app, 222);
    await app.request(`/api/admin/birthdays/${honouree}?asOf=2026-08-01`,
      send(otherToken, { collectUrl: "https://example.test/c/1" }, "PUT"));

    const honoureeToken = await tokenFor(app, 111);
    const asHonouree = await (await app.request("/api/admin/journal", auth(honoureeToken))).json();
    expect(asHonouree.events.map((e: { type: string }) => e.type)).not.toContain("birthday_campaign_updated");

    // The other admin — who is not the honouree — must still see it: an empty
    // feed for everyone would also pass the assertion above.
    const asOther = await (await app.request("/api/admin/journal", auth(otherToken))).json();
    expect(asOther.events.map((e: { type: string }) => e.type)).toContain("birthday_campaign_updated");
  });
});

describe("GET /api/admin/reports/shift-counts", () => {
  const seed = (db: Db) => {
    const a = createEmployee(db, { displayName: "Первый" }).id;
    const b = createEmployee(db, { displayName: "Второй" }).id;
    const day = presetId(db, "День");
    const phone = presetId(db, "Дежурство · Телефон");
    createShift(db, { employeeId: a, date: "2026-06-01", endDate: null, category: "shift", templateId: day, start: "09:00", end: "18:00", title: "День" });
    createShift(db, { employeeId: a, date: "2026-06-02", endDate: null, category: "duty", templateId: phone, start: "09:00", end: "18:00", title: "Дежурство · Телефон" });
    createShift(db, { employeeId: b, date: "2026-06-03", endDate: null, category: "shift", templateId: day, start: "09:00", end: "18:00", title: "День" });
    return { a, b };
  };

  it("returns the table people × kinds", async () => {
    const db = makeTestDb();
    const app = createApp({ db, config });
    const token = await tokenFor(app, 111);
    seed(db);

    const res = await app.request("/api/admin/reports/shift-counts?from=2026-06-01&to=2026-06-30", auth(token));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.kinds.map((k: { name: string; group: string }) => [k.name, k.group])).toEqual([
      ["День", "shift"],
      ["Дежурство · Телефон", "duty"],
    ]);
    const first = body.rows.find((r: { displayName: string }) => r.displayName === "Первый");
    expect(first).toMatchObject({ byGroup: { shift: 1, duty: 1, other: 0 }, byKind: { "День": 1, "Дежурство · Телефон": 1 } });
  });

  it("downloads the same table as an Excel-readable CSV", async () => {
    const db = makeTestDb();
    const app = createApp({ db, config });
    const token = await tokenFor(app, 111);
    seed(db);

    const res = await app.request("/api/admin/reports/shift-counts.csv?from=2026-06-01&to=2026-06-30", auth(token));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]); // BOM, or Excel mangles Cyrillic
    expect(new TextDecoder().decode(bytes)).toContain("Работник;День;Смен всего;Дежурство · Телефон;Дежурств всего");
  });

  it("validates the range like every other ranged report", async () => {
    const db = makeTestDb();
    const app = createApp({ db, config });
    const token = await tokenFor(app, 111);
    expect((await app.request("/api/admin/reports/shift-counts", auth(token))).status).toBe(400);
    expect((await app.request("/api/admin/reports/shift-counts?from=2026-06-30&to=2026-06-01", auth(token))).status).toBe(400);
    expect((await app.request("/api/admin/reports/shift-counts?from=2020-01-01&to=2026-12-31", auth(token))).status).toBe(400);
  });
});

describe("журнал «за день» — командные сутки через маршрут", () => {
  // Маршрут обязан передать пояс команды: без него фильтр снова считает
  // сутки по UTC, и ночная правка 5-го уезжает в 4-е.
  it("событие в 01:30 по командному времени 5-го — в выдаче за 5-е", async () => {
    const db = makeTestDb();
    const app = createApp({ db, config });
    const token = await tokenFor(app, 111);
    db.insert(auditLog).values({ type: "entry_created", actorEmployeeId: null, payload: { n: 1 }, createdAt: new Date("2026-08-04T22:30:00Z") }).run();

    const body = await (await app.request("/api/admin/journal?from=2026-08-05&to=2026-08-05", auth(token))).json();

    expect(body.events.map((e: { type: string }) => e.type)).toContain("entry_created");
  });
});
