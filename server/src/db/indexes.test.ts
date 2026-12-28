import { describe, expect, it } from "vitest";
import { openDb, runMigrations } from "./client";
import { shifts } from "./schema";
import { pendingWithinQuery } from "../repo/sick-approvals";

/**
 * Горячие чтения идут по индексу, а не полным сканом.
 *
 * До этой миграции на `shifts`, `swap_requests`, `vacant_slots` и `audit_log` не
 * было ни одного индекса, и семь горячих запросов шли `SCAN` — в том числе 28
 * сканов за один разбор недели. Замер на размноженной копии живой базы:
 * 1038 строк → 1.3 мс, 6188 (≈ +1 год) → 6.4 мс, 20608 (≈ +3 года) → 21.4 мс.
 * Не горело, но его добро получено 2026-08-17, а миграция делается один раз.
 *
 * Проверяется план, а не время: время на пустой тестовой базе ничего не скажет
 * (SQLite и скан по десяти строкам сделает мгновенно), а план — это ровно то
 * утверждение, которое индекс и обещает. Тест падает, если миграцию потеряли или
 * если запрос переписали так, что индекс перестал подходить.
 */
function planFor(sql: string): string {
  const { db, sqlite } = openDb(":memory:");
  runMigrations(db, sqlite);
  const rows = sqlite.prepare(`explain query plan ${sql}`).all() as { detail: string }[];
  const plan = rows.map((row) => row.detail).join(" | ");
  sqlite.close();
  return plan;
}

describe("индексы под горячие чтения", () => {
  const cases: { what: string; sql: string; index: string }[] = [
    {
      what: "ждущие ОК больничные (срочная ветка тика каждые пять минут)",
      sql: "select * from shifts where approval_requested_at is not null and category = 'sick_leave'",
      index: "shift_pending_approval",
    },
    {
      what: "расписание за месяц (обе сетки, отчёты, выгрузка)",
      sql: "select * from shifts where date >= '2026-08-01' and date <= '2026-08-31'",
      index: "shift_date",
    },
    {
      what: "история одного человека (баланс, честное распределение)",
      sql: "select * from shifts where employee_id = 3 and date >= '2026-08-01'",
      index: "shift_employee_date",
    },
    {
      what: "«мои обмены» на экране работника",
      sql: "select * from swap_requests where from_employee_id = 3 or to_employee_id = 3",
      index: "swap_",
    },
    {
      what: "висящие заявки на смену — теперь спрашиваются при каждом переносе даты",
      sql: "select * from swap_requests where status = 'pending' and (from_shift_id = 5 or to_shift_id = 5)",
      index: "swap_",
    },
    {
      what: "журнал «кто что менял», по страницам",
      sql: "select * from audit_log order by created_at desc, id desc limit 50",
      index: "audit_created",
    },
    {
      what: "открытые слоты выходного дня",
      sql: "select * from vacant_slots where date >= '2026-08-01'",
      index: "vacant_slot_date",
    },
    {
      what: "живые передачи (тик каждые пять минут)",
      sql: "select * from handovers where status in ('offered', 'fanned')",
      index: "handover_status",
    },
    {
      what: "передачи по смене (удаление смены)",
      sql: "select * from handovers where shift_id = 1",
      index: "handover_shift",
    },
    {
      what: "передачи по больничному (удаление/правка больничного)",
      sql: "select * from handovers where sick_entry_id = 1",
      index: "handover_sick_entry",
    },
    {
      what: "назначения выходного по смене",
      sql: "select * from weekend_assignments where shift_id = 1",
      index: "weekend_assignment_shift",
    },
    {
      what: "назначения выходного по сотруднику (bootstrap)",
      sql: "select * from weekend_assignments where employee_id = 1",
      index: "weekend_assignment_employee",
    },
    {
      what: "опросы сотрудника",
      sql: "select * from poll_recipients where employee_id = 1",
      index: "poll_recipient_employee",
    },
    {
      what: "заказы сотрудника",
      sql: "select * from food_order_recipients where employee_id = 1",
      index: "food_order_recipient_employee",
    },
    {
      what: "пункты чек-листа",
      sql: "select * from checklist_items where checklist_id = 1",
      index: "checklist_item_checklist",
    },
    {
      what: "блюда места",
      sql: "select * from food_menu_items where place_id = 1",
      index: "food_menu_item_place",
    },
  ];

  for (const { what, sql, index } of cases) {
    it(what, () => {
      const plan = planFor(sql);
      expect(plan).toContain("USING INDEX");
      expect(plan).toContain(index);
      // Ни одного шага, читающего таблицу МИМО индекса. Формулировка именно такая,
      // потому что `SCAN audit_log USING INDEX audit_created` — это не полный скан,
      // а обход индекса в нужном порядке: журналу нужны верхние пятьдесят строк, и
      // на пятидесятой обход кончается. Плохо выглядит только «SCAN» без индекса.
      const bareScans = plan.split(" | ").filter((step) => step.startsWith("SCAN ") && !step.includes("USING INDEX"));
      expect(bareScans).toEqual([]);
    });
  }

  it("журнал больше не сортируется во временном b-tree", () => {
    // Именно это и стоило дорого: не поиск строк, а сортировка всей таблицы
    // ради пятидесяти верхних.
    expect(planFor("select * from audit_log order by created_at desc, id desc limit 50")).not.toContain("TEMP B-TREE");
  });
});

describe("urgent branch: ждущие больничные на реалистичной базе", () => {
  it("запрос тика идёт по частичному индексу, а не по shift_date, когда почти все строки в прошлом", () => {
    const { db, sqlite } = openDb(":memory:");
    runMigrations(db, sqlite);
    // About the live spread: ~2000 rows, nearly all in the past, a handful pending. Without
    // this, `date <= horizon` matches most of the table and the planner prefers `shift_date`.
    const rows = Array.from({ length: 2000 }, (_, i) => {
      const day = new Date(Date.UTC(2026, 0, 1) + (i % 270) * 86_400_000).toISOString().slice(0, 10);
      const pending = i % 400 === 0;
      return {
        date: day,
        category: pending ? ("sick_leave" as const) : i % 7 === 0 ? ("vacation" as const) : ("shift" as const),
        ...(pending ? { approvalRequestedAt: new Date(1_790_000_000_000) } : {}),
      };
    });
    for (let i = 0; i < rows.length; i += 200) db.insert(shifts).values(rows.slice(i, i + 200)).run();
    // No ANALYZE on purpose: the live database has no statistics either, and that is exactly
    // where the planner picked `shift_date` (measured on a copy of it).

    const { sql, params } = pendingWithinQuery(db, "2026-09-20", "2026-09-25").toSQL();
    const plan = (sqlite.prepare(`explain query plan ${sql}`).all(...params) as { detail: string }[]).map((r) => r.detail);
    sqlite.close();
    expect(plan).toEqual(["SEARCH shifts USING INDEX shift_pending_approval (approval_requested_at>?)"]);
    expect(plan).toEqual([expect.stringContaining("USING INDEX shift_pending_approval")]);
  });
});

