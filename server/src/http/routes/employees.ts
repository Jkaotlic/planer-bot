import { and, eq, isNull } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import type { Bot } from "grammy";
import { Hono } from "hono";
import {
  type AdminEmployeeDto,
  type AdminEmployeeResponse,
  type AdminEmployeesResponse,
  type CreateEmployeeResponse,
  type EmployeeInviteResponse,
  type EmployeesResponse,
  type UnlinkEmployeeResponse,
  PREFERRED_NAME_MAX,
  EMPLOYEE_NAME_MAX,
  tooLongText,
  addressOf,
  canSwap,
  isAbsence,
  isBirthDate,
  normalizePreferredName,
} from "@planer/shared";
import { notifyUser, swapExpiredText } from "../../bot/notify";
import { deleteShift, listShiftsByEmployee } from "../../repo/shifts";
import { cancelHandoversForEntryDb, cancelLiveHandoversOfEmployeeDb, detachHandoversFromEntry, fanOut, notifyCancelledHandovers, type CancelledHandover } from "../../handover/handover-service";
import { getHandover, listOffersWaitingOn } from "../../repo/handovers";
import { editClosedRequest, sickApprovalDeps, takeRequestOutOfPending, type ClosedRequest } from "../../sick-approval/sick-approval-service";
import { getVacantSlot, listAssignmentsForEmployee, removeAllInterestOf } from "../../repo/weekend";
import { unassign } from "../../weekend/weekend-service";
import { refreshAdminCommands } from "../../bot/bot";
import type { Config } from "../../config";
import type { Db } from "../../db/client";
import { collections, foodOrders, swapRequests, type Employee as EmployeeRow } from "../../db/schema";
import { closeOrderWithMessages } from "../../food/food-close";
import { deliverFoodCloseMessages } from "../../food/food-close-delivery";
import { recordAudit } from "../../repo/audit";
import {
  archiveEmployee,
  countActiveAdmins,
  createEmployee,
  findActiveByDisplayName,
  getEmployeeById,
  listActive,
  listForAdmin,
  renameEmployee,
  reorderEmployee,
  restoreEmployee,
  setBirthDate,
  setEmployeeAdmin,
  setEmployeeObserver,
  setEmployeeRestrictions,
  setInviteToken,
  setPreferredName,
  unlinkTelegramAccount,
} from "../../repo/employees";
import { cancelSwapsForEmployeeTx, pendingSwapsForEmployee } from "../../swap/swap-lock";
import { buildExclusionNotices } from "../../swap/swap-lock-notice";
import { teamNow } from "../../util/team-time";
import { type Env, requireAdmin, requireAuth } from "../middleware";
import { jsonBody, jsonObjectBody } from "../json-body";

/** Said at every door that could put two identical ФИО in the active list. Names the
 *  row already holding it, because the fix is to rename one of the two. */
function nameTakenError(taken: string): string {
  return `«${taken}» уже есть в списке. График файлом сверяется по ФИО, поэтому двух одинаковых быть не может — ` +
    `добавьте отчество или инициал, чтобы их было видно врозь.`;
}

/**
 * Работник в том виде, в каком его отдаёт контракт.
 *
 * Одна функция на все ручки домена намеренно: до неё список полей существовал в
 * виде `{ ...employee }` в двух местах, и вместе с нужными десятью полями
 * уезжали ещё девять колонок ряда — включая `inviteToken`, ключ привязки чужого
 * телеграма. Добавить поле в ответ теперь можно только здесь, и `satisfies` на
 * вызывающей стороне сверит его со схемой.
 */
function toAdminEmployee(employee: EmployeeRow): AdminEmployeeDto {
  return {
    id: employee.id,
    displayName: employee.displayName,
    preferredName: employee.preferredName,
    address: addressOf(employee),
    isAdmin: employee.isAdmin,
    isActive: employee.isActive,
    telegramUserId: employee.telegramUserId,
    birthDate: employee.birthDate,
    excludedFromAssignment: employee.excludedFromAssignment,
    excludedFromSwaps: employee.excludedFromSwaps,
    isObserver: employee.isObserver,
    selfScheduleEnabled: employee.selfScheduleEnabled,
    remindersEnabled: employee.remindersEnabled,
    botBlockedAt: employee.botBlockedAt?.toISOString() ?? null,
  };
}

/** Работники: список для всех, карточка и права — для админа. */
export function createEmployeesRoutes(deps: { db: Db; config: Config; bot?: Bot }): Hono<Env> {
  const { db, config, bot } = deps;
  const routes = new Hono<Env>();

  routes.get("/api/employees", requireAuth(db, config.jwtSecret), (c) =>
    c.json({
      employees: listActive(db).map((e) => ({ id: e.id, displayName: e.displayName })),
    } satisfies EmployeesResponse),
  );

  // `address` is computed, not stored: the admin card shows what the bot will
  // actually say, so it is obvious whose greeting still needs setting.
  //
  // Поля перечислены, а не спреднуты. Раньше здесь стоял `{ ...employee }` с
  // предупреждением «не сужать: экран работников читает оба флага исключений» —
  // флаги на месте, а вместе с ними уезжали ещё девять колонок ряда, включая
  // `inviteToken`: ключ, которым чужой телеграм привязывается к работнику.
  // Ни одну из девяти не объявляет тип `Employee` ни одного из фронтов.
  // Что отдаётся, теперь решает `adminEmployeeSchema`, а не форма таблицы.
  routes.get("/api/admin/employees", requireAdmin(db, config.jwtSecret), (c) =>
    c.json({ employees: listForAdmin(db).map(toAdminEmployee) } satisfies AdminEmployeesResponse),
  );

  routes.post("/api/admin/employees", requireAdmin(db, config.jwtSecret), async (c) => {
    const body = await jsonBody(c);
    const trimmedName = typeof body.displayName === "string" ? body.displayName.trim() : "";
    if (!trimmedName) {
      return c.json({ error: "displayName is required" }, 400);
    }
    if (trimmedName.length > EMPLOYEE_NAME_MAX) return c.json({ error: tooLongText("Имя", EMPLOYEE_NAME_MAX) }, 400);
    const clash = findActiveByDisplayName(db, trimmedName);
    if (clash) return c.json({ error: nameTakenError(clash.displayName) }, 409);
    const inviteToken = randomBytes(16).toString("hex");
    const employee = createEmployee(db, { displayName: trimmedName, inviteToken });
    recordAudit(db, "employee_created", c.get("auth").employeeId, {
      employeeId: employee.id, displayName: employee.displayName,
    });
    const inviteLink = config.botUsername ? `https://t.me/${config.botUsername}?start=${inviteToken}` : null;
    // Токен приглашения отдаётся здесь намеренно и отдельным полем — админ только
    // что завёл человека и должен получить ссылку. А вот внутри `employee` он
    // ехал вторым, незамеченным путём, вместе с восемью прочими колонками ряда.
    return c.json({ employee: toAdminEmployee(employee), inviteToken, inviteLink } satisfies CreateEmployeeResponse, 201);
  });

  // Rename a worker, set their birthday, and/or flip their two restriction flags.
  // Any field on its own is a valid edit; sending none of them is not, so an
  // empty body can't silently no-op.
  //
  // `employee_updated` (name/birthday/«обращение») and `employee_restrictions_changed`
  // (the two flags) are two different journal rows on purpose: one PATCH touching
  // both kinds writes both — that is the truth about what the admin did. Order
  // matters below and is not stylistic: every DB write (the fields, the flags, the
  // swap cancellations) happens synchronously first; the `await` messaging for the
  // swaps flag runs afterwards, from what those writes returned. The `races` lens
  // already caught a double broadcast in this codebase from a status guard written
  // *after* a loop of awaits — see `setSwapLock`.
  routes.patch("/api/admin/employees/:id", requireAdmin(db, config.jwtSecret), async (c) => {
    const id = Number(c.req.param("id"));
    const body = await jsonBody(c);
    const hasName = body.displayName !== undefined;
    const hasBirthday = body.birthDate !== undefined;
    const hasPreferred = body.preferredName !== undefined;
    const hasExcludedAssignment = body.excludedFromAssignment !== undefined;
    const hasExcludedSwaps = body.excludedFromSwaps !== undefined;
    const hasObserver = body.isObserver !== undefined;
    if (!hasName && !hasBirthday && !hasPreferred && !hasExcludedAssignment && !hasExcludedSwaps && !hasObserver) {
      return c.json({ error: "displayName is required" }, 400);
    }

    if (hasName && (typeof body.displayName !== "string" || body.displayName.trim().length === 0)) {
      return c.json({ error: "displayName is required" }, 400);
    }
    // Имя стоит почти в каждом письме бота — потолок тот же, что при заведении.
    if (hasName && (body.displayName as string).length > EMPLOYEE_NAME_MAX) {
      return c.json({ error: tooLongText("Имя", EMPLOYEE_NAME_MAX) }, 400);
    }
    // null clears it — nobody is obliged to give a birthday.
    if (hasBirthday && body.birthDate !== null && (typeof body.birthDate !== "string" || !isBirthDate(body.birthDate))) {
      return c.json({ error: "birthDate должен быть в виде ММ-ДД, например 05-08" }, 400);
    }
    const preferred = hasPreferred ? normalizePreferredName(body.preferredName) : null;
    if (preferred && !preferred.ok) {
      return c.json({ error: `Обращение — не длиннее ${PREFERRED_NAME_MAX} символов` }, 400);
    }
    if (hasExcludedAssignment && typeof body.excludedFromAssignment !== "boolean") {
      return c.json({ error: "excludedFromAssignment должен быть true или false" }, 400);
    }
    if (hasExcludedSwaps && typeof body.excludedFromSwaps !== "boolean") {
      return c.json({ error: "excludedFromSwaps должен быть true или false" }, 400);
    }
    if (hasObserver && typeof body.isObserver !== "boolean") {
      return c.json({ error: "isObserver должен быть true или false" }, 400);
    }

    let employee = getEmployeeById(db, id);
    if (!employee) return c.json({ error: "not_found" }, 404);
    // Snapshot before the edit: without it a rename leaves no trace — the journal
    // would carry only the new name, with the old one gone from everywhere. A
    // separate snapshot for the two flags — they get their own journal row.
    const beforeEdit = { displayName: employee.displayName, birthDate: employee.birthDate, preferredName: employee.preferredName };
    const beforeRestrictions = { excludedFromAssignment: employee.excludedFromAssignment, excludedFromSwaps: employee.excludedFromSwaps };
    if (hasName) {
      const clash = findActiveByDisplayName(db, body.displayName as string, id);
      if (clash) return c.json({ error: nameTakenError(clash.displayName) }, 409);
    }
    if (hasName || hasBirthday || hasPreferred) {
      db.transaction((tx) => {
        if (hasName) employee = renameEmployee(tx, id, (body.displayName as string).trim()) ?? employee;
        if (hasBirthday) employee = setBirthDate(tx, id, body.birthDate as string | null) ?? employee;
        if (preferred?.ok) employee = setPreferredName(tx, id, preferred.value) ?? employee;
      });
      recordAudit(db, "employee_updated", c.get("auth").employeeId, {
        employeeId: id,
        before: beforeEdit,
        after: { displayName: employee.displayName, birthDate: employee.birthDate, preferredName: employee.preferredName },
      });
    }

    if (hasExcludedAssignment || hasExcludedSwaps || hasObserver) {
      const restrictionsPatch: { excludedFromAssignment?: boolean; excludedFromSwaps?: boolean } = {};
      if (hasExcludedAssignment) restrictionsPatch.excludedFromAssignment = body.excludedFromAssignment as boolean;
      if (hasExcludedSwaps) restrictionsPatch.excludedFromSwaps = body.excludedFromSwaps as boolean;
      // Отдельный снимок: роль — не одна из двух галочек-ограничений, у неё
      // своя строка журнала (см. коммент к `setEmployeeObserver`).
      const beforeObserver = employee.isObserver;

      // `canSwap` (shared/src/access.ts) — единственное место, которое решает,
      // может ли человек предложить или принять обмен: `!isObserver &&
      // !excludedFromSwaps`. Роль и галочка — две РАЗНЫЕ причины закрыть
      // обмены, но обе ведут в ОДНО следствие, и гашение висящих заявок обязано
      // идти по следствию, а не по одной из причин. Иначе выдача роли
      // человеку с открытой заявкой оставляла бы зомби-заявку: отменить
      // нельзя (эта сторона теперь наблюдатель), а принять — тоже нельзя (та
      // же причина с другой стороны).
      const couldSwapBefore = canSwap({ isObserver: beforeObserver, excludedFromSwaps: beforeRestrictions.excludedFromSwaps });
      // Итоговое значение каждого входа после этого PATCH — не то, что лежит
      // в базе сейчас, а то, что там окажется: поле, которого не было в теле,
      // остаётся прежним.
      const willBeObserver = hasObserver ? (body.isObserver as boolean) : beforeObserver;
      const willExcludeFromAssignment = hasExcludedAssignment
        ? (body.excludedFromAssignment as boolean)
        : beforeRestrictions.excludedFromAssignment;
      const losesAssignmentAccess =
        (willBeObserver && !beforeObserver) ||
        (willExcludeFromAssignment && !beforeRestrictions.excludedFromAssignment);
      const willExcludeFromSwapsFlag = hasExcludedSwaps ? (body.excludedFromSwaps as boolean) : beforeRestrictions.excludedFromSwaps;
      const couldSwapAfter = canSwap({ isObserver: willBeObserver, excludedFromSwaps: willExcludeFromSwapsFlag });
      const losesSwapAccess = couldSwapBefore && !couldSwapAfter;
      const swapAccessChanged = couldSwapBefore !== couldSwapAfter;

      const { pending, payloads: cancelledPayloads } = losesSwapAccess
        ? pendingSwapsForEmployee(db, id)
        : { pending: [], payloads: [] };

      let cancelledHandovers: CancelledHandover[] = [];
      let unassignedWeekend = 0;
      db.transaction((tx) => {
        if (hasExcludedAssignment || hasExcludedSwaps) employee = setEmployeeRestrictions(tx, id, restrictionsPatch) ?? employee;
        if (losesSwapAccess) cancelSwapsForEmployeeTx(tx, pending);
        if (hasObserver) employee = setEmployeeObserver(tx, id, body.isObserver as boolean) ?? employee;
        if (willBeObserver && !beforeObserver) {
          cancelledHandovers = cancelLiveHandoversOfEmployeeDb(tx, id);
        }
        if (losesAssignmentAccess) {
          const today = teamNow(config.teamTz).date;
          for (const assignment of listAssignmentsForEmployee(tx, id)) {
            if (assignment.status !== "offered") continue;
            const res = unassign(tx, assignment.id);
            if (res.ok) unassignedWeekend += 1;
          }
          removeAllInterestOf(tx, id, today);
        }
      });
      if (cancelledHandovers.length > 0) {
        await notifyCancelledHandovers(sickApprovalDeps(bot ?? null, db, config), cancelledHandovers, { byAdmin: true });
      }
      void unassignedWeekend;

      const afterRestrictions = { excludedFromAssignment: employee.excludedFromAssignment, excludedFromSwaps: employee.excludedFromSwaps };
      const swapsChanged = beforeRestrictions.excludedFromSwaps !== afterRestrictions.excludedFromSwaps;
      const restrictionsChanged = swapsChanged || beforeRestrictions.excludedFromAssignment !== afterRestrictions.excludedFromAssignment;

      // Written only when a flag actually changed value — a rename-only PATCH,
      // or one resending the flags' current values, must not add a row here.
      if (restrictionsChanged) {
        recordAudit(db, "employee_restrictions_changed", c.get("auth").employeeId, {
          employeeId: id,
          displayName: employee.displayName,
          before: beforeRestrictions,
          after: afterRestrictions,
        });
      }

      // Своя строка журнала, тем же правилом «пишем только реальную смену»:
      // повторная отправка того же значения не должна плодить записи.
      if (hasObserver && employee.isObserver !== beforeObserver) {
        recordAudit(db, "employee_observer_changed", c.get("auth").employeeId, {
          employeeId: id,
          displayName: employee.displayName,
          before: beforeObserver,
          after: employee.isObserver,
        });
      }

      // The assignment flag is deliberately silent — see `buildExclusionNotices`.
      // Уведомление идёт по факту смены ДОСТУПА к обменам (`swapAccessChanged`),
      // а не по одной лишь галочке — иначе выдача роли гасила бы заявки молча,
      // и «тебе закрыли обмены» узнавали бы только по журналу задним числом.
      if (swapAccessChanged && employee.isActive) {
        const others = listActive(db).filter((e) => e.id !== id);
        const notices = buildExclusionNotices({
          excluded: !couldSwapAfter,
          person: { id, telegramUserId: employee.telegramUserId },
          others,
          cancelled: cancelledPayloads,
        });
        if (bot) {
          for (const notice of notices) {
            await notifyUser(bot, notice.telegramUserId, notice.text);
          }
        }
      }
    }

    return c.json({ employee: toAdminEmployee(employee) } satisfies AdminEmployeeResponse);
  });

  // Move a worker to a position in the list. The number is what the admin sees
  // (1 = first), and the server renumbers everyone so the column stays contiguous.
  routes.post("/api/admin/employees/:id/order", requireAdmin(db, config.jwtSecret), async (c) => {
    const id = Number(c.req.param("id"));
    const body = await jsonBody(c);
    if (typeof body.position !== "number" || !Number.isFinite(body.position)) {
      return c.json({ error: "position (number) required" }, 400);
    }
    const before = getEmployeeById(db, id);
    const employees = reorderEmployee(db, id, body.position);
    if (!employees) return c.json({ error: "not_found" }, 404);
    const after = employees.find((employee) => employee.id === id)!;
    recordAudit(db, "employee_reordered", c.get("auth").employeeId, {
      employeeId: id,
      displayName: after.displayName,
      from: before?.rosterOrder ?? null,
      to: after.rosterOrder,
    });
    return c.json({ employees: employees.map(toAdminEmployee) } satisfies AdminEmployeesResponse);
  });

  // Guarded exactly like the /role demote below: archiving an admin reaches the same
  // "no active admin left" dead end, and — unlike a demote — there is no undo button
  // for it anywhere in the app.
  routes.post("/api/admin/employees/:id/archive", requireAdmin(db, config.jwtSecret), async (c) => {
    const id = Number(c.req.param("id"));
    const target = getEmployeeById(db, id);
    if (!target) return c.json({ error: "not_found" }, 404);
    if (!target.isActive) {
      return c.json({ error: `«${target.displayName}» уже в архиве` }, 400);
    }
    if (target.isAdmin && countActiveAdmins(db) <= 1) {
      return c.json({ error: "last_admin" }, 400);
    }
    const today = teamNow(config.teamTz).date;
    const actorId = c.get("auth").employeeId;

    // Хвосты — до самой архивации (решение владельца от 2026-09-28). Раньше
    // архивация только снимала человека со смен: висящий обмен оставался
    // зомби-заявкой у второй стороны, предложение выходного — живым, а будущий
    // отпуск — «ничьим» отпуском в графике.
    //
    // 1. Висящие обмены — гаснут (`expired`, как у всех путей с `swap_expired`:
    //    отменял не он и не вторая сторона), второй стороне письмо. Описание
    //    снимаем ДО записи: оно называет смены такими, какими о них договаривались.
    const { pending, payloads } = pendingSwapsForEmployee(db, id);
    // Всё — одной транзакцией (вложенные станут точками сохранения): сбой
    // посередине иначе гасил обмен молча — без письма и журнала, — а человек
    // оставался в команде. Письма и журнал — после, когда всё записано.
    // A pending sick leave deleted below has a request out to every admin, and its fan-out may be
    // live: both are closed inside the transaction (database only), the letters go out afterwards —
    // the same split as the admin DELETE, so the ОК buttons never outlive the row.
    const closedRequests: ClosedRequest[] = [];
    const cancelledHandovers: CancelledHandover[] = [];
    const done = db.transaction(() => {
      for (const request of pending) {
        db.update(swapRequests).set({ status: "expired", resolvedAt: new Date() }).where(eq(swapRequests.id, request.id)).run();
      }
      // 2. Назначения на выходные с сегодня — сняты вместе с записью в графике;
      //    отклики «Хочу» на открытые слоты — тоже.
      let unassignedWeekend = 0;
      for (const assignment of listAssignmentsForEmployee(db, id)) {
        const slot = getVacantSlot(db, assignment.slotId);
        if (!slot || slot.date < today || assignment.status === "declined") continue;
        if (unassign(db, assignment.id).ok) unassignedWeekend += 1;
      }
      removeAllInterestOf(db, id, today);
      // 3. Отсутствия, которые ещё не начались, — удалены: отпуск ушедшего без
      //    человека не значит ничего. Идущее сейчас не трогаем — его начало в
      //    прошлом, и укорачивать его без решения админа незачем.
      let removedAbsences = 0;
      for (const entry of listShiftsByEmployee(db, id)) {
        if (!isAbsence(entry.category)) continue;
        // Идущий больничный не удаляем, но если он всё ещё ждёт «ОК» — снимаем
        // заявку, иначе админам продолжат приходить напоминания и живые кнопки.
        if (entry.date < today) {
          if (entry.category === "sick_leave" && entry.approvalRequestedAt != null) {
            const closed = takeRequestOutOfPending(db, entry, "🗑 Больничного уже нет — сотрудника убрали в архив");
            if (closed) closedRequests.push(closed);
          }
          continue;
        }
        if (entry.category === "sick_leave") {
          const closed = takeRequestOutOfPending(db, entry, "🗑 Больничного уже нет — сотрудника убрали в архив");
          if (closed) closedRequests.push(closed);
          // Передачу, которую тут перевесит на идущий больничный, погасит проход ниже.
          cancelledHandovers.push(...cancelHandoversForEntryDb(db, entry.id, []));
          detachHandoversFromEntry(db, entry.id);
        }
        if (deleteShift(db, entry.id).deleted) removedAbsences += 1;
      }
      // Остальные живые передачи — по идущему больничному, который мы не трогаем, и
      // перевешенные на него с удалённых выше — гаснут тем же админским «отбоем»: их смены
      // ниже уходят в «Не назначено». Перевешенная гаснет только здесь, поэтому письмо одно.
      cancelledHandovers.push(...cancelLiveHandoversOfEmployeeDb(db, id));
      // 4. Открытые заказы еды, где уходящий был организатором, — закрываем,
      // чтобы не зависали с кнопками у команды.
      const openOwnedOrders = db
        .select()
        .from(foodOrders)
        .where(and(eq(foodOrders.createdBy, id), isNull(foodOrders.closedAt), isNull(foodOrders.cancelledAt)))
        .all();
      const closedOrderIds: number[] = [];
      for (const order of openOwnedOrders) {
        const res = closeOrderWithMessages(db, order, { id: actorId, isAdmin: true }, "closed");
        if (res.ok) closedOrderIds.push(order.id);
      }
      // 4b. Неразосланные открытые ДР-раунды уходящего закрываем, чтобы не
      // висели в «Идут сборы» без смысла.
      db.update(collections)
        .set({ closedAt: new Date() })
        .where(
          and(
            eq(collections.kind, "birthday"),
            eq(collections.employeeId, id),
            eq(collections.sendCount, 0),
            isNull(collections.closedAt),
          ),
        )
        .run();
      // 5. Рабочие смены с сегодня — «Не назначено», как и раньше.
      const freedShifts = listShiftsByEmployee(db, id).filter((s) => s.date >= today).length;
      const archived = archiveEmployee(db, id, today);
      return { archived, unassignedWeekend, removedAbsences, freedShifts, closedOrderIds };
    });
    const { unassignedWeekend, removedAbsences, freedShifts, closedOrderIds } = done;
    const employee = done.archived;
    if (!employee) return c.json({ error: "not_found" }, 404);
    if (bot) {
      for (const orderId of closedOrderIds) {
        await deliverFoodCloseMessages(db, bot, `order:${orderId}`);
      }
    }
    recordAudit(db, "employee_archived", actorId, {
      employeeId: id, displayName: employee.displayName, freedShifts, expiredSwaps: pending.length, removedAbsences, unassignedWeekend,
    });
    for (const payload of payloads) recordAudit(db, "swap_expired", actorId, payload);
    const approvalDeps = sickApprovalDeps(bot ?? null, db, config);
    for (const closed of closedRequests) await editClosedRequest(approvalDeps, closed);
    await notifyCancelledHandovers(approvalDeps, cancelledHandovers, { byAdmin: true });
    // Личные предложения смен, ждавшие его ответа, — сразу веером остальным. Взять смену
    // архивный уже не может (`canSwap`), а тик ждал бы его молчания `handoverFanHours`:
    // часы, потерянные на смене, которая скоро. Веер — тот же, что пускает тик, с тем же
    // безличным текстом; ему самому ничего — `handoverCandidates` архивных не видит.
    // Перечитываем перед каждым: пока уходил веер предыдущего, дающий мог выбрать другого.
    for (const offer of listOffersWaitingOn(db, id)) {
      const current = getHandover(db, offer.id);
      if (current?.status === "offered" && current.offeredToEmployeeId === id) await fanOut(approvalDeps, offer.id);
    }
    if (bot) {
      for (const request of pending) {
        const other = request.fromEmployeeId === id ? request.toEmployeeId : request.fromEmployeeId;
        const tg = getEmployeeById(db, other)?.telegramUserId;
        const payload = payloads.find((p) => p.requestId === request.id);
        if (tg != null && payload) await notifyUser(bot, tg, swapExpiredText(payload, "employee_archived"));
      }
    }
    // The archived admin keeps `isAdmin`, so without this the `/admin` entry stays in his menu until
    // the next server restart (`publishBotCommands` skips archived people).
    if (bot && target.isAdmin && target.telegramUserId != null) {
      await refreshAdminCommands(bot, target.telegramUserId, false);
    }
    return c.json({ ok: true, freedShifts, expiredSwaps: pending.length, removedAbsences, unassignedWeekend });
  });

  routes.post("/api/admin/employees/:id/restore", requireAdmin(db, config.jwtSecret), async (c) => {
    const id = Number(c.req.param("id"));
    // While he was in the archive somebody took his ФИО. Bringing him back would put
    // two identical rows in the roster export — say so instead, and let the admin
    // decide which of the two gets renamed.
    const archived = getEmployeeById(db, id);
    if (archived) {
      const clash = findActiveByDisplayName(db, archived.displayName, id);
      if (clash) return c.json({ error: nameTakenError(clash.displayName) }, 409);
    }
    const employee = restoreEmployee(db, id);
    if (!employee) return c.json({ error: "not_found" }, 404);
    recordAudit(db, "employee_restored", c.get("auth").employeeId, { employeeId: id, displayName: employee.displayName });
    // Mirror of the archive: the admin menu comes back with the person, not at the next restart.
    if (bot && employee.isAdmin && employee.telegramUserId != null) {
      await refreshAdminCommands(bot, employee.telegramUserId, true);
    }
    return c.json({ ok: true });
  });

  // Promote a worker to admin, or remove admin rights. Guarded so the team
  // can never demote its last admin and lock everyone out.
  routes.post("/api/admin/employees/:id/role", requireAdmin(db, config.jwtSecret), async (c) => {
    const id = Number(c.req.param("id"));
    const body = await jsonBody(c);
    if (typeof body.isAdmin !== "boolean") return c.json({ error: "isAdmin (boolean) required" }, 400);
    const target = getEmployeeById(db, id);
    if (!target) return c.json({ error: "not_found" }, 404);
    // Раньше: демоут архивного админа мог упереться в last_admin по чужой
    // причине (countActiveAdmins их не считает — реальному последнему активному
    // админу ничего не грозило), а промоут архивного в админы проходил
    // безусловно — запись в никуда, войти он всё равно не мог. Та же проверка,
    // что уже стоит у записей и распределения: с архивным целевым человеком
    // ничего не меняем, пока его не восстановили.
    if (!target.isActive) {
      return c.json({ error: `«${target.displayName}» в архиве — восстановите его, прежде чем менять права` }, 400);
    }
    if (body.isAdmin && target.telegramUserId == null) {
      return c.json({ error: `Сначала «${target.displayName}» должен привязать Telegram по ссылке-приглашению` }, 400);
    }
    if (!body.isAdmin && target.isAdmin && target.telegramUserId != null && countActiveAdmins(db) <= 1) {
      return c.json({ error: "last_admin" }, 400);
    }
    const employee = setEmployeeAdmin(db, id, body.isAdmin);
    recordAudit(db, "employee_admin_changed", c.get("auth").employeeId, {
      employeeId: id,
      displayName: employee?.displayName ?? target.displayName,
      isAdmin: body.isAdmin,
    });
    // Меню команд обновляем сразу, а не ждём рестарта сервера — иначе новый
    // админ увидел бы `/admin` в списке только после следующего деплоя.
    if (bot && target.telegramUserId != null && target.isAdmin !== body.isAdmin) {
      await refreshAdminCommands(bot, target.telegramUserId, body.isAdmin);
    }
    // Единственная ручка домена без `satisfies`: `setEmployeeAdmin` объявлен
    // возвращающим `Employee | undefined`, и `undefined` сохраняется как было —
    // ряд под этим id читался двумя операторами выше, better-sqlite3 синхронный,
    // так что ветка недостижима, но менять тело ответа заодно с формой незачем.
    // Форму держит тип `toAdminEmployee` и контрактный тест этой ручки.
    return c.json({ employee: employee && toAdminEmployee(employee) });
  });

  // (Re)issue an invite link for a worker who hasn't linked their Telegram yet —
  // lets an admin re-show the link or replace a broken/lost one. `regenerate`
  // forces a fresh token (invalidating any previously shared link).
  routes.post("/api/admin/employees/:id/invite", requireAdmin(db, config.jwtSecret), async (c) => {
    const id = Number(c.req.param("id"));
    const body = await jsonObjectBody(c);
    if (!body) return c.json({ error: "Тело запроса должно быть объектом JSON" }, 400);
    const emp = getEmployeeById(db, id);
    if (!emp) return c.json({ error: "not_found" }, 404);
    if (emp.telegramUserId != null) return c.json({ error: "already_linked" }, 400);
    // An archived row can't be claimed (see `linkTelegramAccount`), so handing out a
    // link for one is handing out a dead end. Restore them first.
    if (!emp.isActive) return c.json({ error: "archived" }, 400);
    let inviteToken = emp.inviteToken;
    if (!inviteToken || body.regenerate === true) {
      inviteToken = randomBytes(16).toString("hex");
      setInviteToken(db, id, inviteToken);
    }
    const inviteLink = config.botUsername ? `https://t.me/${config.botUsername}?start=${inviteToken}` : null;
    // Токен сюда не попадает намеренно: это действующий ключ к учётной записи, а
    // журнал открыт всем админам. Важен факт выдачи и то, что прежняя ссылка умерла.
    recordAudit(db, "employee_invite_issued", c.get("auth").employeeId, {
      employeeId: id, displayName: emp.displayName, regenerated: body.regenerate === true,
    });
    return c.json({ inviteToken, inviteLink } satisfies EmployeeInviteResponse);
  });

  // Отвязать Telegram (человек сменил аккаунт или ушёл с чужим телефоном):
  // сбрасываем привязку и сразу выдаём свежую ссылку-приглашение.
  routes.post("/api/admin/employees/:id/unlink", requireAdmin(db, config.jwtSecret), async (c) => {
    const id = Number(c.req.param("id"));
    const target = getEmployeeById(db, id);
    if (!target) return c.json({ error: "not_found" }, 404);
    if (target.telegramUserId == null) return c.json({ error: "not_linked" }, 400);
    if (target.isActive && target.isAdmin && countActiveAdmins(db) <= 1) {
      return c.json({ error: "last_admin" }, 400);
    }
    const prevTg = target.telegramUserId;
    const inviteToken = randomBytes(16).toString("hex");
    const updated = unlinkTelegramAccount(db, id, inviteToken);
    if (!updated) return c.json({ error: "not_found" }, 404);
    recordAudit(db, "employee_unlinked", c.get("auth").employeeId, {
      employeeId: id, displayName: updated.displayName,
    });
    if (bot && target.isAdmin) {
      await refreshAdminCommands(bot, prevTg, false);
    }
    const inviteLink = config.botUsername ? `https://t.me/${config.botUsername}?start=${inviteToken}` : null;
    return c.json({ employee: toAdminEmployee(updated), inviteToken, inviteLink } satisfies UnlinkEmployeeResponse);
  });

  return routes;
}
