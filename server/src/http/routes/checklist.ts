import { checklistByTemplate, checklistsFor, markChecklistItem } from "../../checklists/mark";
import { Hono } from "hono";
import { z } from "zod";
import {
  CHECKLIST_DOC_URL_MAX,
  CHECKLIST_ITEM_TITLE_MAX,
  CHECKLIST_NAME_MAX,
  CHECKLIST_NOTE_MAX,
  checklistDelivery,
  checklistHasContent,
  dateStr,
  isAbsentOn,
} from "@planer/shared";
import type { Config } from "../../config";
import type { Db } from "../../db/client";
import {
  activeChecklistItems,
  createChecklistItem,
  deactivateChecklistItem,
  getChecklistItem,
  listMarksFor,
  listMarksOnDate,
  reorderChecklistItem,
  updateChecklistItem,
} from "../../repo/checklist";
import {
  createChecklist,
  deleteChecklist,
  getChecklist,
  listChecklists,
  setChecklistTemplates,
  templateIdsOf,
  updateChecklist,
} from "../../repo/checklists";
import { listShiftsOverlapping } from "../../repo/shifts";
import { listActiveTemplates } from "../../repo/templates";
import { getEmployeeById } from "../../repo/employees";
import { recordAudit } from "../../repo/audit";
import { checklistKind, reminderSentAt } from "../../repo/reminders";
import { teamNow, teamTimeAt } from "../../util/team-time";
import { requireAdmin, requireAuth, type Env } from "../middleware";
import { checklistDocumentUrl, MAX_DOC_BYTES, removeChecklistDoc, safeDocName, setChecklistDocument, writeChecklistDoc } from "../../checklists/document";

const nameSchema = z.object({ name: z.string().trim().min(1).max(CHECKLIST_NAME_MAX) });
const titleSchema = z.object({ title: z.string().trim().min(1).max(CHECKLIST_ITEM_TITLE_MAX) });

/**
 * Правка пункта: подпись и/или пояснение, любое поле по отдельности.
 *
 * Потолок пояснения — CHECKLIST_NOTE_MAX (2000), тот же, что у багрепорта: текст уезжает в сообщение
 * Telegram, у которого предел 4096 на всё вместе со списком пунктов.
 */
const itemPatchSchema = z
  .object({ title: z.string().trim().min(1).max(CHECKLIST_ITEM_TITLE_MAX).optional(), note: z.string().max(CHECKLIST_NOTE_MAX).nullish() })
  .refine((v) => v.title !== undefined || v.note !== undefined, { message: "нечего менять" });

/** Имя и инструкция чек-листа. Файла здесь нет — он приезжает от Telegram через бота. */
const checklistPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(CHECKLIST_NAME_MAX).optional(),
    note: z.string().max(CHECKLIST_NOTE_MAX).nullish(),
    docUrl: z.string().trim().max(CHECKLIST_DOC_URL_MAX).nullish(),
  })
  .refine((v) => v.name !== undefined || v.note !== undefined || v.docUrl !== undefined, { message: "нечего менять" });

/** Наружу отдаём всё, кроме `docFileId` и пути на диске: это внутренние ключи к файлу, фронтам они не нужны. */
function checklistView(db: Db, id: number) {
  const list = getChecklist(db, id);
  if (!list) return null;
  // Погашенный вид смены в «кому положен» показывать нечего: смен такого вида
  // не ставят, и строка обещала бы рассылку, которой не будет.
  const activeTemplateIds = new Set(listActiveTemplates(db).map((t) => t.id));
  return {
    id: list.id,
    name: list.name,
    note: list.note,
    docUrl: list.docUrl,
    docName: list.docName,
    // Файл есть, если он лежит на диске ИЛИ уже закэширован в Telegram: до
    // первой рассылки второго ещё нет, а показать «приложен» надо сразу.
    hasDoc: list.docFileId != null || list.docPath != null,
    items: activeChecklistItems(db, list.id).map((item) => ({ id: item.id, title: item.title, note: item.note })),
    templateIds: templateIdsOf(db, list.id).filter((templateId) => activeTemplateIds.has(templateId)),
  };
}

export function createChecklistRoutes(db: Db, config: Config) {
  const app = new Hono<Env>();
  const allViews = () => listChecklists(db).map((list) => checklistView(db, list.id)!);

  // ——— чек-листы целиком: только админ ———

  app.get("/api/admin/checklists", requireAdmin(db, config.jwtSecret), (c) => c.json({ checklists: allViews() }));

  app.post("/api/admin/checklists", requireAdmin(db, config.jwtSecret), async (c) => {
    const parsed = nameSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: "invalid", issues: parsed.error.issues }, 400);
    const created = createChecklist(db, parsed.data.name);
    recordAudit(db, "checklist_changed", c.get("auth").employeeId, { name: created.name, action: "created" });
    return c.json({ checklist: checklistView(db, created.id) }, 201);
  });

  app.patch("/api/admin/checklists/:id", requireAdmin(db, config.jwtSecret), async (c) => {
    const id = Number(c.req.param("id"));
    const parsed = checklistPatchSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: "invalid", issues: parsed.error.issues }, 400);
    if (parsed.data.docUrl && !checklistDocumentUrl(parsed.data.docUrl)) {
      return c.json({ error: "Ссылка на инструкцию должна начинаться с https://, http:// или tg:// и содержать адрес" }, 400);
    }
    if (!getChecklist(db, id)) return c.json({ error: "not_found" }, 404);
    updateChecklist(db, id, parsed.data);
    return c.json({ checklist: checklistView(db, id) });
  });

  app.delete("/api/admin/checklists/:id", requireAdmin(db, config.jwtSecret), (c) => {
    const id = Number(c.req.param("id"));
    const list = getChecklist(db, id);
    if (list) {
      deleteChecklist(db, id);
      removeChecklistDoc(list.docPath);
      recordAudit(db, "checklist_changed", c.get("auth").employeeId, { name: list.name, action: "deleted" });
    }
    return c.json({ checklists: allViews() });
  });

  /**
   * Приложить файл инструкции из браузера.
   *
   * `docFileId` при этом обнуляется: он кэш ТОГО файла, и оставленный означал бы,
   * что дежурным продолжает уходить прежний документ — под новым именем.
   */
  app.post("/api/admin/checklists/:id/doc", requireAdmin(db, config.jwtSecret), async (c) => {
    const id = Number(c.req.param("id"));
    if (!getChecklist(db, id)) return c.json({ error: "not_found" }, 404);

    const body = await c.req.parseBody().catch(() => null);
    if (!body) return c.json({ error: "Не удалось прочитать файл — пришли multipart/form-data с полем «file»" }, 400);
    const file = body.file;
    if (!(file instanceof File)) return c.json({ error: "Пришли файл полем «file»" }, 400);
    if (file.size === 0) return c.json({ error: "Файл пустой" }, 400);
    if (file.size > MAX_DOC_BYTES) {
      return c.json({ error: `Файл больше ${Math.round(MAX_DOC_BYTES / 1024 / 1024)} МБ — его будут качать полчаса` }, 413);
    }

    const name = safeDocName(file.name);
    const bytes = new Uint8Array(await file.arrayBuffer());
    // Пока загружался файл, чек-лист могли удалить или уже приложить другой файл.
    const list = getChecklist(db, id);
    if (!list) return c.json({ error: "not_found" }, 404);
    const path = writeChecklistDoc(config.docsDir, id, bytes);
    setChecklistDocument(db, list, { docPath: path, docName: name, docFileId: null });
    recordAudit(db, "checklist_doc_changed", c.get("auth").employeeId, {
      fileName: name, attached: true, checklistName: list.name,
    });
    return c.json({ checklist: checklistView(db, id) });
  });

  /** Снять приложенный файл — и с диска тоже, иначе каталог копит ничьи файлы. */
  app.delete("/api/admin/checklists/:id/doc", requireAdmin(db, config.jwtSecret), (c) => {
    const id = Number(c.req.param("id"));
    const list = getChecklist(db, id);
    if (!list) return c.json({ error: "not_found" }, 404);
    setChecklistDocument(db, list, { docFileId: null, docName: null, docPath: null });
    recordAudit(db, "checklist_doc_changed", c.get("auth").employeeId, {
      fileName: list.docName, attached: false, checklistName: list.name,
    });
    return c.json({ checklist: checklistView(db, id) });
  });

  /**
   * Кому положен этот чек-лист — списком видов смен.
   *
   * Здесь, а не только на «Видах смен»: «скоп смен» — это вопрос к чек-листу
   * («кто его проходит»), и отвечать на него, обходя девять карточек пресетов,
   * значит спрашивать девять раз вместо одного. На «Видах смен» та же привязка
   * остаётся с другой стороны — там она свойство пресета.
   */
  app.put("/api/admin/checklists/:id/templates", requireAdmin(db, config.jwtSecret), async (c) => {
    const id = Number(c.req.param("id"));
    if (!getChecklist(db, id)) return c.json({ error: "not_found" }, 404);
    const parsed = z.object({ templateIds: z.array(z.number().int()) }).safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: "invalid", issues: parsed.error.issues }, 400);

    // Запрос говорит только про свой список и чужих строк не видит вовсе: до
    // 2026-09-01 назначение вида смены второму чек-листу молча отнимало его у
    // первого. Погашенные пресеты отсеиваются — id из старой вкладки завёл бы
    // связь на вид смены, которого больше нет.
    const active = new Set(listActiveTemplates(db).map((t) => t.id));
    const filtered = parsed.data.templateIds.filter((templateId) => active.has(templateId));
    const list = getChecklist(db, id)!;
    setChecklistTemplates(db, id, filtered);
    recordAudit(db, "checklist_changed", c.get("auth").employeeId, {
      name: list.name, action: "templates_updated", templateIds: filtered,
    });
    return c.json({ checklist: checklistView(db, id) });
  });

  // ——— пункты ———

  app.post("/api/admin/checklists/:id/items", requireAdmin(db, config.jwtSecret), async (c) => {
    const checklistId = Number(c.req.param("id"));
    if (!getChecklist(db, checklistId)) return c.json({ error: "not_found" }, 404);
    const parsed = titleSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: "invalid", issues: parsed.error.issues }, 400);
    createChecklistItem(db, checklistId, parsed.data.title);
    return c.json({ checklist: checklistView(db, checklistId) }, 201);
  });

  app.patch("/api/admin/checklist/items/:id", requireAdmin(db, config.jwtSecret), async (c) => {
    const parsed = itemPatchSchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: "invalid", issues: parsed.error.issues }, 400);
    const item = updateChecklistItem(db, Number(c.req.param("id")), parsed.data);
    if (!item) return c.json({ error: "not_found" }, 404);
    return c.json({ checklist: item.checklistId != null ? checklistView(db, item.checklistId) : null });
  });

  app.post("/api/admin/checklist/items/:id/order", requireAdmin(db, config.jwtSecret), async (c) => {
    const parsed = z.object({ to: z.number().int().min(0) }).safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: "invalid", issues: parsed.error.issues }, 400);
    const item = getChecklistItem(db, Number(c.req.param("id")));
    if (!item?.checklistId) return c.json({ error: "not_found" }, 404);
    reorderChecklistItem(db, item.checklistId, item.id, parsed.data.to);
    return c.json({ checklist: checklistView(db, item.checklistId) });
  });

  // Гасит, а не удаляет: на пункт ссылаются вчерашние отметки, а история «что
  // проверяли в августе» — ровно то, ради чего чек-лист заводят.
  app.delete("/api/admin/checklist/items/:id", requireAdmin(db, config.jwtSecret), (c) => {
    const item = getChecklistItem(db, Number(c.req.param("id")));
    if (!item?.checklistId) return c.json({ error: "not_found" }, 404);
    deactivateChecklistItem(db, item.id);
    return c.json({ checklist: checklistView(db, item.checklistId) });
  });

  /** Сводка на день: кому что положено и сколько отмечено. */
  app.get("/api/admin/checklist/day", requireAdmin(db, config.jwtSecret), (c) => {
    const date = dateStr.safeParse(c.req.query("date")).data ?? teamNow(config.teamTz).date;
    const byTemplate = checklistByTemplate(db);
    const marks = listMarksOnDate(db, date);

    const seen = new Set<string>();
    const dayShifts = listShiftsOverlapping(db, date, date);
    // Строка на каждый список, а не на человека: дежурному с 07:00 положены и
    // общая инструкция этажа, и отдельная задача на ту же смену, и «ушло/не
    // ушло» у них своё.
    const people = dayShifts.flatMap((shift) => {
      const employeeId = shift.employeeId;
      if (employeeId == null || shift.templateId == null) return [];
      return (byTemplate.get(shift.templateId) ?? []).flatMap((checklistId) => {
      const key = `${employeeId}:${checklistId}`;
      if (seen.has(key)) return [];

      const owner = getEmployeeById(db, employeeId);
      // Многодневная запись — один ряд `shifts` на весь диапазон, и «ушло»
      // спрашивается за КОНКРЕТНЫЙ запрошенный день, а не за весь диапазон разом.
      const sentAt = reminderSentAt(db, shift.id, checklistKind(checklistId, date, employeeId));
      // Отсутствующий не на этаже: тик ему не шлёт (если не успел до болезни).
      if (isAbsentOn(dayShifts, employeeId, date) && sentAt == null) return [];
      // Архив может оставить прошлую многодневную смену. Показываем факт
      // доставки, но бот больше не отправляет новые инструкции её владельцу.
      if (owner?.isActive === false && sentAt == null) return [];
      seen.add(key);

      const items = activeChecklistItems(db, checklistId);
      const itemIds = new Set(items.map((item) => item.id));
      const done = marks.filter((m) => m.employeeId === employeeId && itemIds.has(m.itemId)).length;
      const list = getChecklist(db, checklistId);
      return [{
        employeeId,
        displayName: owner?.displayName ?? `работник #${employeeId}`,
        checklistId,
        checklistName: list?.name ?? "чек-лист",
        done,
        total: items.length,
        // Во сколько уйдёт — начало смены, а не «утро»: сообщение привязано к
        // выходу человека, и у дежурства с восьми это восемь.
        start: shift.start ?? null,
        // Час, в который сообщение действительно ушло, — по часам команды.
        // Ровно этим и отвечают на «уходило сегодня или нет».
        sentAt: sentAt == null ? null : teamTimeAt(sentAt, config.teamTz),
        // Считается теми же правилами, что и рассылка, — иначе экран обещал бы
        // администратору не то, что делает бот.
        delivery: checklistDelivery({
          sends: checklistHasContent({
            items,
            note: list?.note,
            hasDoc: Boolean(checklistDocumentUrl(list?.docUrl ?? null) || list?.docFileId || list?.docPath),
          }),
          alreadySent: sentAt != null,
          hasTelegram: owner?.telegramUserId != null && owner?.botBlockedAt == null,
        }),
      }];
      });
    });

    return c.json({ date, people });
  });

  // ——— свой чек-лист: любой работник, но только свой ———

  /**
   * `employeeId` берётся из подписи и в теле его нет ВООБЩЕ — ни здесь, ни в
   * отметке. Приняв его из тела, ручка позволила бы отметиться за коллегу.
   */
  app.get("/api/my/checklist", requireAuth(db, config.jwtSecret), (c) => {
    const employeeId = c.get("auth").employeeId;
    const date = dateStr.safeParse(c.req.query("date")).data ?? teamNow(config.teamTz).date;
    const marked = listMarksFor(db, date, employeeId).map((m) => m.itemId);

    const checklists = checklistsFor(db, date, employeeId).flatMap((id) => {
      const list = getChecklist(db, id);
      if (!list) return [];
      const items = activeChecklistItems(db, id);
      const docUrl = checklistDocumentUrl(list.docUrl);
      const hasDoc = Boolean(docUrl || list.docFileId || list.docPath);
      // Отдаём любой чек-лист с содержимым — в том числе инструкцию без пунктов.
      if (!checklistHasContent({ items, note: list.note, hasDoc })) return [];
      return [{
        id: list.id,
        name: list.name,
        note: list.note,
        docUrl,
        // Имя файла, а не сам файл: документ приходит в чат от бота, и экран
        // должен сказать, где его искать, а не притворяться, что покажет сам.
        docName: list.docName,
        items: items.map((item) => ({ id: item.id, title: item.title, note: item.note })),
        markedItemIds: items.filter((item) => marked.includes(item.id)).map((item) => item.id),
      }];
    });

    return c.json({ date, checklists });
  });

  app.post("/api/my/checklist/mark", requireAuth(db, config.jwtSecret), async (c) => {
    const parsed = z
      .object({ date: dateStr, itemId: z.number().int(), done: z.boolean() })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: "invalid", issues: parsed.error.issues }, 400);
    const employeeId = c.get("auth").employeeId;
    const result = markChecklistItem(db, { ...parsed.data, employeeId }, teamNow(config.teamTz).date);
    return "error" in result ? c.json(result, 400) : c.json(result);
  });

  return app;
}
