import { eachDayIso, tallyShiftCounts, waitsForCover, type ShiftCountsReport } from "@planer/shared";
import type { Db } from "../db/client";
import { shiftTemplates } from "../db/schema";
import { listActive } from "../repo/employees";
import { listShiftsOverlapping } from "../repo/shifts";

export type { ShiftCountsReport, ShiftCountsRow } from "@planer/shared";
// CSV живёт в shared рядом с подсчётом: его же отдаёт мок консоли.
export { shiftCountsCsv } from "@planer/shared";

/**
 * «Кто сколько отдежурил». Сам подсчёт — в shared (`tallyShiftCounts`): его же
 * зовут моки обеих морд, и три копии правила «что куда относится» разъехались бы.
 *
 * Берём `listShiftsOverlapping` (видим многодневные, начавшиеся до `from`) и
 * разворачиваем каждую запись по фактическим дням внутри `[from, to]`,
 * исключая дни, когда смена ждёт замены (`waitsForCover`). Включаем и
 * архивные шаблоны, чтобы старые периоды не теряли названия и группы.
 */
export function buildShiftCountsReport(db: Db, from: string, to: string): ShiftCountsReport {
  const overlapping = listShiftsOverlapping(db, from, to);
  const allTemplates = db.select().from(shiftTemplates).all();
  const entries = overlapping.flatMap((entry) => {
    const start = entry.date > from ? entry.date : from;
    const end = (entry.endDate ?? entry.date) < to ? (entry.endDate ?? entry.date) : to;
    if (start > end) return [];
    return eachDayIso(start, end)
      .filter((day) => !waitsForCover(entry, overlapping, day))
      .map(() => entry);
  });
  return tallyShiftCounts({
    from,
    to,
    entries,
    templates: allTemplates.map((t) => ({ id: t.id, name: t.name, category: t.category, accent: t.accent ?? null })),
    employees: listActive(db),
  });
}
