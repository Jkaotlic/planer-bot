import { Hono, type Context } from "hono";
import type { Bot } from "grammy";
import { z } from "zod";
import {
  FOOD_CLOSE_HORIZON_DAYS, FOOD_NOTE_MAX, FOOD_QTY_MAX, FOOD_TEXT_MAX, qtyLimitText, dateStr, isFutureClose, isWithinCloseHorizon, orderItemInputSchema, teamAudienceSchema, timeStr,
} from "@planer/shared";
import type { Config } from "../../config";
import type { Db } from "../../db/client";
import { recordAudit } from "../../repo/audit";
import { getEmployeeById } from "../../repo/employees";
import { resolveAudience } from "../../team/audience";
import { teamNow } from "../../util/team-time";
import { canManage } from "../../polls/poll-service";
import { requireAuth, type Env } from "../middleware";
import { jsonBody } from "../json-body";
import { getPlaceView } from "../../orders/place-service";
import {
  addCustomItem, addMenuItem, createOrder, declineOrder, getOrder, hasRecentSameOrder, itemsOf, listOrdersFor,
  orderRecipientRows, orderView, removeItem, setItemQty,
} from "../../orders/order-service";
import { setOrderPaid } from "../../orders/order-payment-service";
import { redrawOrderMessage, remindUnpaid, sendOrderInvites } from "../../orders/order-messenger";
import { closeOrderWithMessages } from "../../food/food-close";
import { deliverFoodCloseMessages } from "../../food/food-close-delivery";

/** Мини-апп показывает текст ошибки как есть — код «not_found» человеку ничего не скажет. */
const NOT_FOUND = "Заказ не найден.";

const optionalText = z.string().trim().max(FOOD_NOTE_MAX).nullable().transform((s) => (s ? s : null));
const createSchema = z.object({
  placeId: z.number().int().positive().nullable(),
  title: z.string().trim().max(FOOD_TEXT_MAX).nullable().optional().transform((s) => (s ? s : null)),
  allowCustom: z.boolean().optional().default(true),
  note: optionalText,
  payHint: optionalText,
  // `closesTime` — прежнее поле: вкладка мини-аппа, открытая до выкатки, шлёт его.
  closesAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/)
    // Регэксп пропускает 31 сентября; `dateStr` проверяет настоящий календарь.
    .refine((s) => dateStr.safeParse(s.slice(0, 10)).success, "Такой даты нет.").nullable().optional(),
  closesTime: timeStr.nullable().optional(),
  audience: teamAudienceSchema,
}).strict().refine((b) => !(b.closesAt && b.closesTime), { message: "Срок — одним полем." });

/**
 * Заказ еды. Запускает любой работник, деньги сдают ему — так он решил
 * (2026-09-29). Видимость и права — в сервисе; здесь коды: «не видишь» — 404,
 * «видишь, но нельзя» — 409 с причиной.
 */
export function createOrderRoutes(deps: { db: Db; config: Config; bot?: Bot }): Hono<Env> {
  const { db, config, bot } = deps;
  const app = new Hono<Env>();
  const auth = requireAuth(db, config.jwtSecret);
  /**
   * Рассылки, которые идут прямо сейчас: создание — «кто + место», дожим — id
   * заказа. Рассылка идёт внутри запроса; релей обрывает долгий ответ, человек
   * жмёт ещё раз — и команда получила бы заказ или «сдай» дважды. Тот же
   * замок, что `announcementsInFlight` в app.ts.
   */
  const createsInFlight = new Set<string>();
  const remindsInFlight = new Set<number>();
  const viewerOf = (c: { get(k: "auth"): { employeeId: number; isAdmin: boolean } }) => ({ id: c.get("auth").employeeId, isAdmin: c.get("auth").isAdmin });

  /** Заказ, который смотрящий вправе видеть, — или null (→ 404). */
  function visible(c: Context<Env>, connection: Db = db) {
    const order = getOrder(connection, Number(c.req.param("id")));
    const viewer = viewerOf(c);
    const now = teamNow(config.teamTz);
    return order && orderView(connection, order, viewer, now) ? { order, viewer, now } : null;
  }

  /**
   * Ответ после правки своих позиций — и заодно перерисовка письма в чате,
   * которое печатает «Твой заказ». Письмо — косметика: ответ её не ждёт
   * (см. `redrawOrderMessage`).
   */
  function afterOwnEdit(c: { json(body: unknown): Response }, v: NonNullable<ReturnType<typeof visible>>) {
    if (bot) void redrawOrderMessage(bot, db, v.order, v.viewer.id, v.now, config.publicUrl);
    return c.json({ order: orderView(db, v.order, v.viewer, v.now) });
  }

  function editOwnItem(
    c: Context<Env>,
    edit: (tx: Db, current: NonNullable<ReturnType<typeof visible>>) => Response | undefined,
  ): Response {
    // Тело уже прочитано. Закрытие или дедлайн могли наступить за это время.
    const result = db.transaction((tx) => {
      const current = visible(c, tx);
      if (!current) return c.json({ error: NOT_FOUND }, 404);
      return edit(tx, current) ?? current;
    });
    return result instanceof Response ? result : afterOwnEdit(c, result);
  }

  app.get("/api/orders", auth, (c) => c.json({ orders: listOrdersFor(db, viewerOf(c), teamNow(config.teamTz)) }));

  app.post("/api/orders", auth, async (c) => {
    const parsed = createSchema.safeParse(await jsonBody(c));
    if (!parsed.success) return c.json({ error: "Проверь место, срок и адресатов.", issues: parsed.error.issues }, 400);
    // Сбор без меню и без своих позиций — пустая комната: ни выбрать, ни вписать.
    if (parsed.data.placeId == null && !parsed.data.allowCustom) {
      return c.json({ error: "Без меню нужны свои позиции — иначе заказать будет нечего." }, 400);
    }
    const now = teamNow(config.teamTz);
    // Время без даты у заказа — по-прежнему сегодня, а не «ближайшее», как у опроса
    // (`closesAtFromTime`): у формы заказа есть поле даты, и завтрашний срок ставят
    // им, а прошедшее сегодняшнее время ловит отказ ниже.
    const closesTime = parsed.data.closesTime ?? null;
    const closesAt = parsed.data.closesAt ?? (closesTime ? `${now.date}T${closesTime}` : null);
    // Срок в прошлом рождает заказ уже закрытым: письма уйдут с погашенными
    // кнопками, а тап откажет «Приём закрыт» — человек так и не поймёт, что
    // заказ вообще был его. Проверка — до отправки (`isFutureClose`).
    if (!isFutureClose(closesAt, now)) return c.json({ error: "Время уже прошло — поставь позже или оставь пустым." }, 400);
    // Дальше горизонта — почти наверняка опечатка в дате (2027 вместо 2026), а заказ
    // с таким сроком висел бы в «Сейчас идёт» и ждал.
    if (!isWithinCloseHorizon(closesAt, now.date)) return c.json({ error: `Срок — не дальше ${FOOD_CLOSE_HORIZON_DAYS} дней.` }, 400);
    if (!bot) return c.json({ error: "Бот не запущен — рассылка недоступна" }, 503);
    const viewer = viewerOf(c);
    const place = parsed.data.placeId == null ? null : getPlaceView(db, parsed.data.placeId);
    if (parsed.data.placeId != null && !place) return c.json({ error: "Такого места больше нет." }, 409);
    // То же, что выше для «без места»: место без активных блюд при запрете своих позиций — тоже пустая комната.
    if (place && place.menu.length === 0 && !parsed.data.allowCustom) {
      return c.json({ error: "Без меню нужны свои позиции — иначе заказать будет нечего." }, 400);
    }
    const { reachable, copies, unreachable } = resolveAudience(db, parsed.data.audience, viewer.id, now.date);
    if (reachable.length < 2) return c.json({ error: "Некому отправить: в списке никого, кроме тебя." }, 409);
    // Название — часть ключа, как и в `hasRecentSameOrder`: «Икра» и «Вода» из одного
    // места — два сбора. Пустое название схема уже свела к null, и null = null.
    const key = `${viewer.id}\u0000${parsed.data.placeId ?? "none"}\u0000${parsed.data.title ?? ""}`;
    if (createsInFlight.has(key)) return c.json({ error: "Рассылка уже идёт — подожди." }, 409);
    // Замок живёт только пока идёт рассылка; повтор ПОСЛЕ неё (ответ потерялся
    // по дороге, а письма дошли) ловит окно по базе.
    if (hasRecentSameOrder(db, viewer.id, parsed.data.placeId, parsed.data.title)) {
      return c.json({ error: "Такой уже разослан пару минут назад — проверь чат." }, 409);
    }
    createsInFlight.add(key);
    let order: ReturnType<typeof createOrder>;
    let delivered: number;
    try {
      order = createOrder(db, {
        createdBy: viewer.id, placeId: parsed.data.placeId, title: parsed.data.title, allowCustom: parsed.data.allowCustom, note: parsed.data.note, payHint: parsed.data.payHint,
        closesAt, recipientIds: reachable.map((e) => e.id), copyIds: copies.map((e) => e.id),
      });
      delivered = await sendOrderInvites(bot, db, order, now, config.publicUrl);
    } finally {
      createsInFlight.delete(key);
    }
    recordAudit(db, "order_created", viewer.id, { orderId: order.id, placeName: place?.name ?? null, title: order.title, recipients: reachable.length, delivered });
    // Ни одно письмо не дошло до коллег — сбор всё равно остаётся: он уже в базе, его видно в
    // мини-аппе, а откат после частично ушедшей рассылки опаснее. Но экран должен сказать
    // это прямо, а не «Заказ отправлен»: иначе организатор ждёт ответов, которых не будет.
    // Считаются только коллеги: своё письмо создатель получает почти всегда, и с ним
    // «дошло 1» означало бы «дошло себе», а ответов от себя не ждут.
    const colleagues = orderRecipientRows(db, order.id).filter((r) => r.employeeId !== viewer.id && !r.isCopy);
    const deliveredToNobody = colleagues.length > 0 && colleagues.every((r) => r.messageId == null);
    // «Отправлено коллегам: N» — по той же причине без своего письма: оно обещало бы
    // на один ответ больше. Журнал выше хранит все письма — рядом с ним `recipients`
    // тоже считает создателя.
    const deliveredToColleagues = colleagues.filter((r) => r.messageId != null).length;
    return c.json({ order: orderView(db, order, viewer, now), delivered: deliveredToColleagues, unreachable, deliveredToNobody }, 201);
  });

  app.get("/api/orders/:id", auth, (c) => {
    const v = visible(c);
    return v ? c.json({ order: orderView(db, v.order, v.viewer, v.now) }) : c.json({ error: NOT_FOUND }, 404);
  });

  app.post("/api/orders/:id/items", auth, async (c) => {
    const parsed = orderItemInputSchema.safeParse(await jsonBody(c));
    return editOwnItem(c, (tx, current) => {
      if (!parsed.success) return c.json({ error: "Проверь блюдо и цену (целые рубли, до 100 000).", issues: parsed.error.issues }, 400);
      const { order, viewer, now } = current;
      const input = parsed.data;
      const result = "menuItemId" in input
        ? addMenuItem(tx, order, viewer.id, input.menuItemId, now)
        : addCustomItem(tx, order, viewer.id, input, now);
      if (!result.ok) return c.json({ error: result.error }, 409);
    });
  });

  app.patch("/api/orders/:id/items/:itemId", auth, async (c) => {
    const { qty } = await jsonBody(c);
    const itemId = Number(c.req.param("itemId"));
    return editOwnItem(c, (tx, { order, viewer, now }) => {
      if (typeof qty !== "number" || !Number.isInteger(qty) || qty < 1) {
        return c.json({ error: `Количество — от 1 до ${FOOD_QTY_MAX}.` }, 400);
      }
      if (qty > FOOD_QTY_MAX) {
        // У кг — вес, у штук — штуки. Единицу чужой позиции не раскрываем.
        const own = itemsOf(tx, order.id).find((item) => item.id === itemId && item.employeeId === viewer.id);
        return c.json({ error: qtyLimitText(own ?? {}) }, 400);
      }
      const result = setItemQty(tx, order, viewer.id, itemId, qty, now);
      if (!result.ok) return c.json({ error: result.error }, 409);
    });
  });

  app.delete("/api/orders/:id/items/:itemId", auth, (c) => {
    const v = visible(c);
    if (!v) return c.json({ error: NOT_FOUND }, 404);
    const result = removeItem(db, v.order, v.viewer.id, Number(c.req.param("itemId")), v.now);
    if (!result.ok) return c.json({ error: result.error }, 409);
    return afterOwnEdit(c, v);
  });

  app.post("/api/orders/:id/decline", auth, (c) => {
    const v = visible(c);
    if (!v) return c.json({ error: NOT_FOUND }, 404);
    const result = declineOrder(db, v.order, v.viewer.id, v.now);
    if (!result.ok) return c.json({ error: result.error }, 409);
    return afterOwnEdit(c, v);
  });

  app.post("/api/orders/:id/paid", auth, async (c) => {
    const body = await jsonBody(c);
    const v = visible(c);
    if (!v) return c.json({ error: NOT_FOUND }, 404);
    if (typeof body.paid !== "boolean") return c.json({ error: "Не понял отметку." }, 400);
    const result = setOrderPaid(db, v.order, v.viewer.id, v.viewer, body.paid);
    if (!result.ok) return c.json({ error: result.error }, 409);
    return c.json({ order: orderView(db, v.order, v.viewer, v.now) });
  });

  /** Галочка за другого: обед часто сдают наличкой в руки. */
  app.post("/api/orders/:id/payments/:employeeId", auth, async (c) => {
    const body = await jsonBody(c);
    const v = visible(c);
    if (!v) return c.json({ error: NOT_FOUND }, 404);
    if (typeof body.paid !== "boolean") return c.json({ error: "Не понял отметку." }, 400);
    const payerId = Number(c.req.param("employeeId"));
    if (!Number.isInteger(payerId)) return c.json({ error: "Не тот человек." }, 400);
    const result = setOrderPaid(db, v.order, payerId, v.viewer, body.paid);
    if (!result.ok) return c.json({ error: result.error }, 409);
    // Аудит — только когда что-то реально поменялось: повторный тап по уже
    // стоящей (или уже снятой) галочке не событие, а идемпотентный no-op.
    if (payerId !== v.viewer.id && result.changed) {
      recordAudit(db, "order_payment_marked", v.viewer.id, { orderId: v.order.id, payerId, payerName: getEmployeeById(db, payerId)?.displayName ?? null, paid: body.paid });
    }
    return c.json({ order: orderView(db, v.order, v.viewer, v.now) });
  });

  app.post("/api/orders/:id/remind", auth, async (c) => {
    const v = visible(c);
    if (!v) return c.json({ error: NOT_FOUND }, 404);
    if (!canManage(v.order, v.viewer)) return c.json({ error: "Напомнить может только тот, кто собирает заказ." }, 409);
    if (v.order.cancelledAt != null) return c.json({ error: "Заказ отменён — напоминать не о чем." }, 409);
    if (v.order.closedAt == null) return c.json({ error: "Сначала закрой приём." }, 409);
    if (!bot) return c.json({ error: "Бот не запущен — рассылка недоступна" }, 503);
    if (remindsInFlight.has(v.order.id)) return c.json({ error: "Рассылка уже идёт — подожди." }, 409);
    remindsInFlight.add(v.order.id);
    let outcome: Awaited<ReturnType<typeof remindUnpaid>>;
    try {
      outcome = await remindUnpaid(bot, db, v.order);
    } finally {
      remindsInFlight.delete(v.order.id);
    }
    recordAudit(db, "order_reminded", v.viewer.id, { orderId: v.order.id, delivered: outcome.delivered, unreachable: outcome.unreachable.length });
    return c.json(outcome);
  });

  for (const action of ["close", "cancel"] as const) {
    app.post(`/api/orders/:id/${action}`, auth, async (c) => {
      const v = visible(c);
      if (!v) return c.json({ error: NOT_FOUND }, 404);
      const result = closeOrderWithMessages(db, v.order, v.viewer, action === "close" ? "closed" : "cancelled");
      if (!result.ok) return c.json({ error: result.error }, 409);
      const fresh = getOrder(db, v.order.id)!;
      if (bot) await deliverFoodCloseMessages(db, bot, `order:${fresh.id}`);
      return c.json({ order: orderView(db, fresh, v.viewer, v.now) });
    });
  }

  return app;
}
