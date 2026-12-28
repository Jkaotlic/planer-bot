import { Hono } from "hono";
import { z } from "zod";
import type { Bot } from "grammy";
import {
  dateStr,
  timeStr,
  eachDayIso,
  selfEntryRefusal,
  selfEntryEditRefusal,
  canAddOwnShifts,
  EMPTY_CALENDAR,
  sickSpanIntersection,
  ENTRY_LOCATION_MAX,
  ENTRY_TITLE_MAX,
  tooLongText,
} from "@planer/shared";
import type { Config } from "../../config";
import type { Db } from "../../db/client";
import { createShift, getShift, updateShift, deleteShift, expirePendingSwapsForShift, listShiftsOverlapping } from "../../repo/shifts";
import { getEmployeeById } from "../../repo/employees";
import { listPendingSwapsForShift } from "../../repo/swaps";
import type { Handover, SwapRequest } from "../../db/schema";
import { recordAudit } from "../../repo/audit";
import { teamNow } from "../../util/team-time";
import { entryAuditPayload, nameOf, swapAuditPayload } from "../../util/message-lines";
import { entryTimesError, entryDateError, entryRangeError, entryInvalidBody } from "../entry-schema";
import { dayAfterLine } from "../../schedule/day-summary";
import { notifyAdmins, notifyUser, swapExpiredText } from "../../bot/notify";
import {
  selfEntryCreatedText,
  selfEntryUpdatedText,
  selfEntryDeletedText,
} from "../../schedule/self-entry-notice";
import {
  cancelHandoversForEntryDb,
  detachHandoversFromEntry,
  notifyCancelledHandovers,
  type CancelledHandover,
  startHandovers,
  type HandoverDeps,
} from "../../handover/handover-service";
import {
  editClosedRequest,
  announcePendingDateEdit,
  reconcilePendingDateEditDb,
  requestApproval,
  requestApprovalDb,
  sendApprovalRequest,
  sickApprovalDeps,
  takeRequestOutOfPending,
  type SickApprovalDeps,
} from "../../sick-approval/sick-approval-service";
import { createHandoverMessenger } from "../../handover/handover-messenger";
import { handoverDraftViews } from "./my-handovers";
import { type Env, requireAuth } from "../middleware";

/**
 * Two shapes, one per category, and `employeeId` is in NEITHER.
 *
 * It comes from the token instead. Not «ignored» and not «overwritten» —
 * absent, so there is nothing to smuggle a colleague's id through. «Кому» is the
 * single field separating this from the admin route, and a worker booking a sick
 * leave for somebody else is the whole risk of the feature.
 *
 * Narrow schemas rather than `createEntrySchema.partial()`: that one accepts
 * `templateId`, `employeeId` and all seven categories, so any future widening of
 * the admin schema would silently widen what a worker may write. Presets are the
 * admin's tool; an event is named by the words the person types.
 */
const sickBody = z.object({
  category: z.literal("sick_leave"),
  date: dateStr,
  endDate: dateStr.nullish(),
});

const eventBody = z.object({
  category: z.literal("offsite"),
  date: dateStr,
  start: timeStr,
  end: timeStr,
  title: z.string().trim().min(1).max(ENTRY_TITLE_MAX, tooLongText("Название", ENTRY_TITLE_MAX)),
  location: z.string().trim().max(ENTRY_LOCATION_MAX, tooLongText("Место", ENTRY_LOCATION_MAX)).nullish(),
});

const shiftBody = z.object({
  category: z.literal("shift"),
  date: dateStr,
  start: timeStr,
  end: timeStr,
  location: z.string().trim().max(ENTRY_LOCATION_MAX, tooLongText("Место", ENTRY_LOCATION_MAX)).nullish(),
});

const selfEntryBody = z.discriminatedUnion("category", [sickBody, eventBody, shiftBody]);

/** Entry rows this feature writes; the fields the two forms can produce. */
type SelfEntryBody = z.infer<typeof selfEntryBody>;

/** The row shape both write paths hand to the database, per category. */
function rowFor(body: SelfEntryBody) {
  if (body.category === "sick_leave") {
    return {
      category: "sick_leave" as const,
      date: body.date,
      // `null`, not `undefined`: dropping «по какое» has to actually shorten a
      // sick leave, and `undefined` would leave the old value in place on update.
      endDate: body.endDate ?? null,
      start: null,
      end: null,
      title: null,
      location: null,
    };
  }
  if (body.category === "shift") {
    return {
      category: "shift" as const,
      date: body.date,
      endDate: null,
      start: body.start,
      end: body.end,
      // Пресет и метка нечитанной клетки сбрасываются: админ, поправивший свою
      // смену через «Мои записи», задал новые часы вручную, и старый шаблон
      // иначе оставил бы прежнее имя в сетке и выгрузке.
      templateId: null,
      unrecognisedCode: null,
      title: null,
      location: body.location ?? null,
    };
  }
  return {
    category: "offsite" as const,
    date: body.date,
    endDate: null,
    start: body.start,
    end: body.end,
    title: body.title,
    location: body.location ?? null,
  };
}

/** Worker-owned writes: sick leave and events, on oneself and nobody else. */
export function createMyEntryRoutes(deps: { db: Db; config: Config; bot?: Bot }): Hono<Env> {
  const { db, config, bot } = deps;
  const routes = new Hono<Env>();

  /** Собирается на каждый вызов: мессенджер читает базу, а она живёт дольше. */
  const handoverDeps = (): HandoverDeps => ({ db, config, messenger: createHandoverMessenger(bot ?? null, db) });

  const approvalDeps = (): SickApprovalDeps => sickApprovalDeps(bot ?? null, db, config);

  /** Every day the entry covers that still holds something ELSE. */
  function riskLines(employeeId: number, entry: { id: number; date: string; endDate: string | null }): string[] {
    return eachDayIso(entry.date, entry.endDate ?? entry.date)
      .map((date) => dayAfterLine(db, { employeeId, date, keepSilentForEntryId: entry.id, voice: "admins" }))
      .filter((line): line is string => line !== null);
  }

  /** Category-vs-times, category-vs-date and range coherence — the entry's own rules. */
  function shapeError(body: SelfEntryBody): string | null {
    const row = rowFor(body);
    // Пустой календарь намеренно: единственное правило «категория ↔ дата» — про
    // «работу в выходной», а её работник себе не ставит (`isSelfWritable`).
    return entryTimesError(row) ?? entryDateError(row, EMPTY_CALENDAR) ?? entryRangeError(row);
  }

  routes.post("/api/my/entries", requireAuth(db, config.jwtSecret), async (c) => {
    const parsed = selfEntryBody.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json(entryInvalidBody(parsed.error.issues), 400);
    const body = parsed.data;
    const employeeId = c.get("auth").employeeId;
    const today = teamNow(config.teamTz).date;

    const me = getEmployeeById(db, employeeId);
    if (!me) return c.json({ error: "not_found" }, 404);
    const ownShifts = canAddOwnShifts(me);
    // 403, а не 400: тумблер выключен — значит, право есть, но спит, и экран
    // должен предложить его включить, а не сказать «так нельзя вообще».
    // Работник сюда не попадает: у него нет роли, и его отобьёт `selfEntryRefusal`
    // словами «Такую запись ставит админ» — тем же 400, что и до этой правки.
    if (body.category === "shift" && !me.isAdmin && me.isObserver && !ownShifts) {
      return c.json({ error: "Свой график выключен — включи его в настройках" }, 403);
    }

    // `admin` — из базы, а не из тела: флаг снимает сроки и виды целиком (его
    // правило 2026-10-15 «админы меняют что и когда захотят»), и брать его из
    // запроса значило бы отдать это право любому, кто допишет поле.
    const refusal = selfEntryRefusal(body, today, { ownShifts, admin: me.isAdmin });
    if (refusal) return c.json({ error: refusal }, 400);
    const shape = shapeError(body);
    if (shape) return c.json({ error: shape }, 400);

    if (body.category === "sick_leave") {
      const end = body.endDate ?? body.date;
      const overlap = listShiftsOverlapping(db, body.date, end).some(
        (s) => s.employeeId === employeeId && s.category === "sick_leave",
      );
      if (overlap) return c.json({ error: "На эти даты у тебя уже стоит больничный" }, 409);
    }

    const created = createShift(db, { ...rowFor(body), employeeId });
    recordAudit(db, "self_entry_created", employeeId, entryAuditPayload(db, created));
    // An admin approves their own sick leave by booking it — nobody asks oneself for an «ОК».
    // Everyone else, observers included (spec item 4), waits for one admin.
    const needsOk = created.category === "sick_leave" && !me.isAdmin;
    // The request REPLACES the old notice (spec item 17): one letter, not two.
    const entry = needsOk ? await requestApproval(approvalDeps(), created) : created;
    if (bot && !needsOk) {
      // Один и тот же поступок, но разные потоки: у наблюдателя это «человек
      // ведёт свой график», у работника — «работник выпал из смены».
      const noticeKind = me.isObserver ? "observer_entries" : "self_entries";
      // Только больничный и мероприятие освобождают чужую работу — своя смена
      // наблюдателя ничего не освобождает, и строка «а на этот день оставалось…»
      // там означала бы неправду.
      const lines = entry.category === "shift" ? [] : riskLines(employeeId, entry);
      await notifyAdmins(bot, db, noticeKind, selfEntryCreatedText(nameOf(db, employeeId) ?? "Работник", entry, lines));
    }
    // Наблюдатель выведен из передачи смен целиком: предлагать его смену
    // команде некому и незачем, а его больничный никакой чужой работы не
    // освобождает.
    //
    // Иначе — только больничный: мероприятие 14:00–16:00 смену 09:00–18:00 не
    // освобождает, и предлагать её кому-то значило бы снять с человека работу,
    // которую он и не собирался пропускать.
    //
    // A pending sick leave hands nothing over until the «ОК» (spec item 7).
    const handovers =
      entry.category === "sick_leave" && !me.isObserver && !needsOk
        ? await startHandovers(handoverDeps(), { sickEntry: entry, employeeId })
        : [];
    return c.json({ entry, handovers: handoverDraftViews(db, handovers), pending: needsOk }, 201);
  });

  routes.patch("/api/my/entries/:id", requireAuth(db, config.jwtSecret), async (c) => {
    const parsed = selfEntryBody.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json(entryInvalidBody(parsed.error.issues), 400);
    const body = parsed.data;
    const employeeId = c.get("auth").employeeId;
    const existing = getShift(db, Number(c.req.param("id")));
    // A stranger's entry and a missing one get the same answer. Confirming that
    // somebody else's entry exists is not this worker's business, and `403` here
    // would confirm exactly that.
    if (!existing || existing.employeeId !== employeeId) return c.json({ error: "not_found" }, 404);
    // The category is not editable: sick leave and event differ in every field,
    // and «я не болею, я на конференции» is a different record, not an edit.
    if (existing.category !== body.category) return c.json({ error: "Вид записи менять нельзя" }, 400);

    const me = getEmployeeById(db, employeeId);
    if (!me) return c.json({ error: "not_found" }, 404);
    const ownShifts = canAddOwnShifts(me);
    if (body.category === "shift" && !me.isAdmin && me.isObserver && !ownShifts) {
      return c.json({ error: "Свой график выключен — включи его в настройках" }, 403);
    }

    const today = teamNow(config.teamTz).date;
    // BOTH rules, and this is not belt-and-braces. `selfEntryEditRefusal` asks
    // whether the OLD record may still be touched; `selfEntryRefusal` asks where
    // it is being moved TO. With only the first, an entry ending today could be
    // dragged a year out; with only the second, a sick leave that ended last
    // month could be rewritten as long as the new dates look fine.
    const editRefusal = selfEntryEditRefusal(existing, today, { ownShifts, admin: me.isAdmin });
    if (editRefusal) return c.json({ error: editRefusal }, 400);
    const moveRefusal = selfEntryRefusal(body, today, { ownShifts, admin: me.isAdmin, existingDate: existing.date });
    if (moveRefusal) return c.json({ error: moveRefusal }, 400);
    const shape = shapeError(body);
    if (shape) return c.json({ error: shape }, 400);

    // Decided BEFORE anything else: `existing` is the only record of the old span and of
    // whether the request was still open.
    const wasPending = existing.approvalRequestedAt != null;
    const approval = approvalDeps();
    const change = db.transaction(() => {
      const before = entryAuditPayload(db, existing);
      const tradeChanged =
        existing.category === "shift" &&
        body.category === "shift" &&
        (existing.date !== body.date || existing.start !== body.start || existing.end !== body.end);
      const swapsBefore = tradeChanged
        ? listPendingSwapsForShift(db, existing.id).map((request) => ({ request, payload: swapAuditPayload(db, request) }))
        : [];
      const updated = updateShift(db, existing.id, rowFor(body));
      if (!updated) return null;
      const expiredSwaps = tradeChanged ? expirePendingSwapsForShift(db, existing.id) : [];
      const expiredIds = new Set(expiredSwaps.map((r) => r.id));
      const expiredList = swapsBefore.filter((item) => expiredIds.has(item.request.id));
      for (const { payload } of expiredList) recordAudit(db, "swap_expired", employeeId, payload);
      recordAudit(db, "self_entry_updated", employeeId, { before, after: entryAuditPayload(db, updated) });
      if (updated.category !== "sick_leave") {
        return { updated, cancelled: [], pendingEdit: null, requested: null, expiredList };
      }

      // Сохраняем новые даты, отменяем передачи выпавших дней и меняем запрос
      // на ОК до отправки сообщений. Иначе отказ админа успевал вернуть дни,
      // которые человек уже снял, пока Telegram принимал письмо об отмене.
      const covered = eachDayIso(updated.date, updated.endDate ?? updated.date);
      const cancelled = cancelHandoversForEntryDb(db, updated.id, covered);
      const pendingEdit = wasPending ? reconcilePendingDateEditDb(db, existing, updated) : null;
      const oldDays = new Set(eachDayIso(existing.date, existing.endDate ?? existing.date));
      const extended = covered.some((date) => !oldDays.has(date));
      const requested = !wasPending && extended && !me.isAdmin
        ? requestApprovalDb(approval, updated, sickSpanIntersection(existing, updated))
        : null;
      return { updated, cancelled, pendingEdit, requested, expiredList };
    });
    if (!change) return c.json({ error: "not_found" }, 404);
    const { updated, cancelled, pendingEdit, requested, expiredList } = change;
    if (bot) {
      for (const { request, payload } of expiredList) {
        for (const side of [request.fromEmployeeId, request.toEmployeeId]) {
          const tg = getEmployeeById(db, side)?.telegramUserId ?? null;
          if (tg != null) await notifyUser(bot, tg, swapExpiredText(payload, "shift_changed"));
        }
      }
    }
    await notifyCancelledHandovers(handoverDeps(), cancelled);

    // Set when a withdrawn extension also shortened the approved span: the admins' letter is
    // closed, so they would otherwise never learn the approved days got fewer.
    let noticeBefore: typeof existing | null = null;
    let startedHandovers: Handover[] = [];
    if (pendingEdit) {
      await announcePendingDateEdit(approval, pendingEdit);
      if (pendingEdit.kind === "withdrawn") {
        const approvedSpan = { date: existing.approvedDate!, endDate: existing.approvedEndDate };
        const approvedSize = eachDayIso(approvedSpan.date, approvedSpan.endDate ?? approvedSpan.date).length;
        const newSize = eachDayIso(updated.date, updated.endDate ?? updated.date).length;
        if (newSize < approvedSize) noticeBefore = { ...existing, date: approvedSpan.date, endDate: approvedSpan.endDate };
      }
    } else if (requested) {
      await sendApprovalRequest(approval, requested);
    } else if (updated.category === "sick_leave" && !me.isObserver) {
      const current = getShift(db, updated.id);
      if (current?.category === "sick_leave" && current.approvalRequestedAt == null && current.employeeId === employeeId) {
        startedHandovers = await startHandovers(handoverDeps(), { sickEntry: current, employeeId });
      }
    }
    // A pending or re-asked sick leave already has its one letter (the request).
    if (bot && ((!wasPending && !requested) || noticeBefore)) {
      // См. комментарий у POST: тот же выбор вида по роли, тот же повод.
      const noticeKind = me.isObserver ? "observer_entries" : "self_entries";
      const lines = updated.category === "shift" ? [] : riskLines(employeeId, updated);
      await notifyAdmins(
        bot,
        db,
        noticeKind,
        selfEntryUpdatedText(nameOf(db, employeeId) ?? "Работник", noticeBefore ?? existing, getShift(db, updated.id) ?? updated, lines),
      );
    }
    return c.json({
      entry: getShift(db, updated.id) ?? updated,
      ...(startedHandovers.length > 0 ? { handovers: handoverDraftViews(db, startedHandovers) } : {}),
    });
  });

  routes.delete("/api/my/entries/:id", requireAuth(db, config.jwtSecret), async (c) => {
    const employeeId = c.get("auth").employeeId;
    // Read it before it is gone — the journal has to be able to say what went.
    const existing = getShift(db, Number(c.req.param("id")));
    if (!existing || existing.employeeId !== employeeId) return c.json({ error: "not_found" }, 404);
    const me = getEmployeeById(db, employeeId);
    if (!me) return c.json({ error: "not_found" }, 404);
    const ownShifts = canAddOwnShifts(me);
    const refusal = selfEntryEditRefusal(existing, teamNow(config.teamTz).date, { ownShifts, admin: me.isAdmin });
    if (refusal) return c.json({ error: refusal }, 400);

    // Normally empty here: only `sick_leave`, `offsite` and (for a self-scheduling
    // observer) `shift` reach this line, and none of the three is swappable, so no
    // pending swap can point at one. Not ASSUMED empty, though — an admin
    // re-categorising a shift that already carried a pending swap makes it
    // reachable, and the admin delete route handles it. Two delete paths treating
    // one swap differently is the same class of defect as two journals.
    // Гасим ДО удаления записи: `cancelHandoversForEntry` читает смены, чтобы
    // назвать их в письме «выходить не нужно», а после `deleteShift` называть
    // будет нечего.
    //
    // Оба вызова — БЕЗУСЛОВНО, не под `!me.isObserver`. Роль закрывает ЗАПУСК
    // лестницы (см. POST), а не её уборку: отвязка от `sickEntryId` — гигиена
    // внешнего ключа, а не правило роли (без неё `deleteShift` отвечает
    // `invalid_reference` для ЛЮБОЙ записи с висящей передачей, кем бы её
    // владелец ни был), а письмо «выходить не нужно» — долг перед теми, кому
    // уже разослали веер, и этот долг не аннулируется чужим повышением до
    // наблюдателя. Раньше оба вызова были под гейтом — это ломало удаление
    // именно того больничного, что подняло лестницу, пока человек ещё был
    // обычным работником, а потом стал наблюдателем: `deleteShift` падал на
    // FK, потому что отвязка молча пропускалась вместе с остальным блоком.
    const wasPending = existing.category === "sick_leave" && existing.approvalRequestedAt != null;
    // A pending request: the whole database part (leave «pending», cancel and detach hand-overs, and
    // below the delete itself) runs before the first await, like a reject's. Letters are edited from
    // the snapshot afterwards, so a restart cannot strand a half-deleted row.
    // Вся работа с БД — в одной транзакции до первого await (в том числе для
    // уже одобренного больничного): сбой во время рассылки в Telegram не оставит
    // в базе больничный, о снятии которого коллеги уже получили письмо.
    const removal = db.transaction(() => {
      const closing = wasPending
        ? takeRequestOutOfPending(
            db,
            existing,
            `🗑 Больничного уже нет — ${nameOf(db, employeeId) ?? "работник"} снял(а) сам(а)`,
          )
        : null;
      let cancelledNow: CancelledHandover[] = [];
      if (existing.category === "sick_leave") {
        cancelledNow = cancelHandoversForEntryDb(db, existing.id, []);
        // Затем отвязать: `sickEntryId` — внешний ключ, и `deleteShift` без этого
        // отвечает `invalid_reference`. Строки передач остаются как история.
        detachHandoversFromEntry(db, existing.id);
      }
      const linesBefore = new Map(listPendingSwapsForShift(db, existing.id).map((r) => [r.id, swapAuditPayload(db, r)]));
      const { deleted, expiredSwaps } = deleteShift(db, existing.id);
      if (!deleted) return null;
      recordAudit(db, "self_entry_deleted", employeeId, entryAuditPayload(db, existing));
      for (const request of expiredSwaps) {
        recordAudit(db, "swap_expired", employeeId, linesBefore.get(request.id) ?? swapAuditPayload(db, request));
      }
      return { closing, cancelledNow, linesBefore, expiredSwaps };
    });
    if (!removal) return c.json({ error: "not_found" }, 404);
    const { closing, cancelledNow, linesBefore, expiredSwaps } = removal;
    if (closing) await editClosedRequest(approvalDeps(), closing);
    await notifyCancelledHandovers(handoverDeps(), cancelledNow);

    for (const request of expiredSwaps as SwapRequest[]) {
      const payload = linesBefore.get(request.id) ?? swapAuditPayload(db, request);
      if (!bot) continue;
      for (const side of [request.fromEmployeeId, request.toEmployeeId]) {
        const tg = getEmployeeById(db, side)?.telegramUserId ?? null;
        if (tg != null) await notifyUser(bot, tg, swapExpiredText(payload, "entry_deleted"));
      }
    }

    // The request letter already told the admins; its final edit said the sick leave is gone.
    if (bot && !wasPending) {
      // См. комментарий у POST: тот же выбор вида по роли, тот же повод.
      const noticeKind = me.isObserver ? "observer_entries" : "self_entries";
      await notifyAdmins(bot, db, noticeKind, selfEntryDeletedText(nameOf(db, employeeId) ?? "Работник", existing));
    }
    return c.json({ ok: true });
  });

  return routes;
}
