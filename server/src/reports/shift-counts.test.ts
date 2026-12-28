import { describe, it, expect } from "vitest";
import { makeTestDb } from "../db/testdb";
import { eq } from "drizzle-orm";
import { shiftTemplates } from "../db/schema";
import { createEmployee, archiveEmployee } from "../repo/employees";
import { listActiveTemplates } from "../repo/templates";
import { createShift } from "../repo/shifts";
import { buildShiftCountsReport, shiftCountsCsv } from "./shift-counts";
import type { Db } from "../db/client";

const presetId = (db: Db, name: string) => listActiveTemplates(db).find((t) => t.name === name)!.id;
const JUNE = { from: "2026-06-01", to: "2026-06-30" };

/** One worked entry of a given preset. */
function worked(db: Db, employeeId: number, templateId: number, title: string, date: string, category = "shift") {
  createShift(db, {
    employeeId, date, endDate: null, category, templateId,
    start: "09:00", end: "18:00", title,
  } as never);
}

describe("buildShiftCountsReport", () => {
  it("counts entries per person per kind", () => {
    const db = makeTestDb();
    const day = presetId(db, "День");
    const night = presetId(db, "Ночь");
    const a = createEmployee(db, { displayName: "Первый" }).id;
    const b = createEmployee(db, { displayName: "Второй" }).id;

    worked(db, a, day, "День", "2026-06-01");
    worked(db, a, day, "День", "2026-06-02");
    worked(db, a, night, "Ночь", "2026-06-03");
    worked(db, b, night, "Ночь", "2026-06-04");

    const report = buildShiftCountsReport(db, JUNE.from, JUNE.to);
    const row = (name: string) => report.rows.find((r) => r.displayName === name)!;
    expect(row("Первый").byKind).toEqual({ "День": 2, "Ночь": 1 });
    expect(row("Первый").byGroup).toEqual({ shift: 3, duty: 0, other: 0 });
    expect(row("Второй").byKind).toEqual({ "Ночь": 1 });
  });

  it("includes somebody who did nothing, as a row of zeroes", () => {
    const db = makeTestDb();
    createEmployee(db, { displayName: "Отдыхал" });
    const report = buildShiftCountsReport(db, JUNE.from, JUNE.to);
    expect(report.rows.find((r) => r.displayName === "Отдыхал")).toMatchObject({ byKind: {}, byGroup: { shift: 0, duty: 0, other: 0 } });
  });

  it("does not count an absence as a kind of work", () => {
    const db = makeTestDb();
    const a = createEmployee(db, { displayName: "Отпускник" }).id;
    createShift(db, {
      employeeId: a, date: "2026-06-01", endDate: "2026-06-14", category: "vacation",
      templateId: null, start: null, end: null, title: null,
    });
    const report = buildShiftCountsReport(db, JUNE.from, JUNE.to);
    expect(report.rows.find((r) => r.displayName === "Отпускник")!.byGroup).toEqual({ shift: 0, duty: 0, other: 0 });
    expect(report.kinds).toEqual([]);
  });

  it("counts duties, and keeps each duty as its own column", () => {
    const db = makeTestDb();
    const a = createEmployee(db, { displayName: "Дежурный" }).id;
    worked(db, a, presetId(db, "Дежурство · Телефон"), "Дежурство · Телефон", "2026-06-01", "duty");
    worked(db, a, presetId(db, "Дежурство · Поклонка"), "Дежурство · Поклонка", "2026-06-02", "duty");

    const report = buildShiftCountsReport(db, JUNE.from, JUNE.to);
    expect(report.rows[0]!.byKind).toEqual({ "Дежурство · Телефон": 1, "Дежурство · Поклонка": 1 });
  });

  it("groups a preset-less entry under «Своё время»", () => {
    const db = makeTestDb();
    const a = createEmployee(db, { displayName: "Свободный" }).id;
    createShift(db, {
      employeeId: a, date: "2026-06-01", endDate: null, category: "shift",
      templateId: null, start: "10:00", end: "14:00", title: null,
    });
    expect(buildShiftCountsReport(db, JUNE.from, JUNE.to).rows[0]!.byKind).toEqual({ "Своё время": 1 });
  });

  it("labels an unread roster cell apart from a hand-timed «Своё время» shift, but still counts it", () => {
    const db = makeTestDb();
    const a = createEmployee(db, { displayName: "Соколов" }).id;
    // An unread roster cell: no times, the original code kept verbatim.
    createShift(db, {
      employeeId: a, date: "2026-06-01", endDate: null, category: "shift",
      templateId: null, start: null, end: null, title: null, unrecognisedCode: "Ко",
    });
    const report = buildShiftCountsReport(db, JUNE.from, JUNE.to);
    const row = report.rows[0]!;
    expect(row.byGroup.other).toBe(1);
    expect(row.byKind["Своё время"]).toBeUndefined();
    expect(Object.keys(row.byKind)).not.toContain("Своё время");
    // Whatever the label, it must not be the custom-time bucket, and it must carry the count.
    const [label, count] = Object.entries(row.byKind)[0]!;
    expect(label).not.toBe("Своё время");
    expect(count).toBe(1);
  });

  it("stays inside the period", () => {
    const db = makeTestDb();
    const a = createEmployee(db, { displayName: "Кто-то" }).id;
    const day = presetId(db, "День");
    worked(db, a, day, "День", "2026-05-31");
    worked(db, a, day, "День", "2026-06-15");
    worked(db, a, day, "День", "2026-07-01");
    expect(buildShiftCountsReport(db, JUNE.from, JUNE.to).rows[0]!.byGroup.shift).toBe(1);
  });

  it("leaves an archived worker off the report", () => {
    const db = makeTestDb();
    const gone = createEmployee(db, { displayName: "Уволенный" }).id;
    worked(db, gone, presetId(db, "День"), "День", "2026-06-01");
    archiveEmployee(db, gone, "2026-06-20");
    const report = buildShiftCountsReport(db, JUNE.from, JUNE.to);
    expect(report.rows.some((r) => r.displayName === "Уволенный")).toBe(false);
  });

  it("orders columns by the preset order, then anything one-off", () => {
    const db = makeTestDb();
    const a = createEmployee(db, { displayName: "Кто-то" }).id;
    // Deliberately created out of order — the report must not echo insertion order.
    worked(db, a, presetId(db, "Ночь"), "Ночь", "2026-06-03");
    createShift(db, {
      employeeId: a, date: "2026-06-04", endDate: null, category: "shift",
      templateId: null, start: "10:00", end: "14:00", title: null,
    });
    worked(db, a, presetId(db, "Утро"), "Утро", "2026-06-01");

    const report = buildShiftCountsReport(db, JUNE.from, JUNE.to);
    expect(report.kinds.map((k) => k.name)).toEqual(["Утро", "Ночь", "Своё время"]);
    expect(report.kinds.map((k) => k.group)).toEqual(["shift", "shift", "other"]);
  });

  it("вид из базы несёт свой цвет", () => {
    const db = makeTestDb();
    const a = createEmployee(db, { displayName: "Кто-то" }).id;
    worked(db, a, presetId(db, "Ночь"), "Ночь", "2026-06-03");
    const report = buildShiftCountsReport(db, JUNE.from, JUNE.to);
    expect(report.kinds[0]).toMatchObject({ name: "Ночь", group: "shift" });
    expect(report.kinds[0]!.accent).not.toBeNull();
  });

  it("lists people in the admin's order, so the report matches every other screen", () => {
    const db = makeTestDb();
    ["Первый", "Второй", "Третий"].forEach((displayName) => createEmployee(db, { displayName }));
    const report = buildShiftCountsReport(db, JUNE.from, JUNE.to);
    expect(report.rows.map((r) => r.displayName)).toEqual(["Первый", "Второй", "Третий"]);
  });

  it("expands multi-day shifts overlapping the period and skips days waiting for cover", () => {
    const db = makeTestDb();
    const day = presetId(db, "День");
    const a = createEmployee(db, { displayName: "Аня" }).id;

    // Начинается 30 мая и длится по 2 июня — в июне должны попасть 2 дня (1 и 2 июня).
    createShift(db, {
      employeeId: a, date: "2026-05-30", endDate: "2026-06-02", category: "shift",
      templateId: day, start: "09:00", end: "18:00", title: "День",
    });
    // 2 июня человек заболел, значит этот день ждёт замены и не должен считаться отработанным.
    createShift(db, {
      employeeId: a, date: "2026-06-02", endDate: null, category: "sick_leave",
      templateId: null, start: null, end: null, title: null,
    });

    const report = buildShiftCountsReport(db, JUNE.from, JUNE.to);
    expect(report.rows[0]!.byKind).toEqual({ "День": 1 });
    expect(report.rows[0]!.byGroup.shift).toBe(1);
  });

  it("keeps archived template names and groups in historical reports", () => {
    const db = makeTestDb();
    const duty = presetId(db, "Дежурство · Телефон");
    const a = createEmployee(db, { displayName: "Марк" }).id;
    worked(db, a, duty, "Дежурство · Телефон", "2026-06-05", "duty");
    db.update(shiftTemplates).set({ isActive: false }).where(eq(shiftTemplates.id, duty)).run();

    const report = buildShiftCountsReport(db, JUNE.from, JUNE.to);
    expect(report.rows[0]!.byKind).toEqual({ "Дежурство · Телефон": 1 });
    expect(report.rows[0]!.byGroup.duty).toBe(1);
  });
});

describe("shiftCountsCsv", () => {
  it("имя-формула выгружается погашенной", () => {
    const db = makeTestDb();
    createEmployee(db, { displayName: "=HYPERLINK(1)" });
    const csv = shiftCountsCsv(buildShiftCountsReport(db, JUNE.from, JUNE.to));
    expect(csv).toContain("'=HYPERLINK(1)");
  });

  it("колонки по группам, после группы её итог; общего «Всего» нет", () => {
    const db = makeTestDb();
    const a = createEmployee(db, { displayName: "Первый" }).id;
    createEmployee(db, { displayName: "Второй" });
    worked(db, a, presetId(db, "День"), "День", "2026-06-01");
    worked(db, a, presetId(db, "Дежурство · Телефон"), "Дежурство · Телефон", "2026-06-02", "duty");

    const csv = shiftCountsCsv(buildShiftCountsReport(db, JUNE.from, JUNE.to));
    expect(csv.split("\r\n")).toEqual([
      "Работник;День;Смен всего;Дежурство · Телефон;Дежурств всего",
      "Первый;1;1;1;1",
      "Второй;0;0;0;0",
    ]);
  });

  it("название вида с разделителем — в кавычках", () => {
    const db = makeTestDb();
    const a = createEmployee(db, { displayName: "Первый" }).id;
    createShift(db, {
      employeeId: a, date: "2026-06-01", endDate: null, category: "shift",
      templateId: null, start: "10:00", end: "14:00", title: "Склад; ночь",
    });
    expect(shiftCountsCsv(buildShiftCountsReport(db, JUNE.from, JUNE.to)).split("\r\n")[0]).toBe(
      'Работник;"Склад; ночь";Прочего всего',
    );
  });

  it("quotes a name containing the delimiter", () => {
    const db = makeTestDb();
    createEmployee(db, { displayName: 'Иван; "Старший"' });
    const csv = shiftCountsCsv(buildShiftCountsReport(db, JUNE.from, JUNE.to));
    expect(csv).toContain('"Иван; ""Старший"""');
  });
});
