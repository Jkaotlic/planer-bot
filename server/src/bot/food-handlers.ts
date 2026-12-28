import { InlineKeyboard, type Bot, type Context } from "grammy";
import { closesLetterLabel, formatKg, formatMoney, isOpenAt, pollChoiceSchema, TELEGRAM_TEXT_SAFE_MAX } from "@planer/shared";
import type { Config } from "../config";
import type { Db } from "../db/client";
import type { Employee } from "../db/schema";
import { teamNow } from "../util/team-time";
import { safeErrorMessage } from "../util/safe-error";
import { recordAudit } from "../repo/audit";
import {
  castVote, getPoll, listPollsFor, pollView, canManage, recordTelegramPollAnswer, recordTelegramPollState, telegramPollResultText,
} from "../polls/poll-service";
import { pollKeyboard, pollTextFor } from "../polls/poll-messenger";
import { addMenuItem, declineOrder, getOrder, itemsOf, listOrdersFor, removeLastItem, type RemovedStep } from "../orders/order-service";
import { setOrderPaid, unpaidDebtors } from "../orders/order-payment-service";
import { inBackground } from "./background";
import { notifyUser } from "./notify";
import { orderKeyboard, orderMenu, orderTextFor, payDoneKeyboard, remindUnpaid } from "../orders/order-messenger";
import { closeOrderWithMessages, closePollWithMessages } from "../food/food-close";
import { deliverFoodCloseMessages } from "../food/food-close-delivery";

export interface FoodHandlerDeps {
  db: Db;
  config: Config;
  acting(tgId: number): { ok: true; me: Employee } | { ok: false; text: string };
  actsAsAdmin(me: Employee, tgId: number): boolean;
}

/**
 * Вход в мини-апп — только inline-кнопками: из обычной клавиатуры Telegram не
 * отдаёт `initData`, и форма падала бы с 401 (см. `mainKeyboard`). Маршрут —
 * в query, а не во фрагменте: фрагмент Telegram занимает под `initData`.
 */
export function servicesMenuKeyboard(publicUrl: string): InlineKeyboard {
  return new InlineKeyboard()
    // First: the screen this button is named after. The rest are the shortcuts people already use daily.
    .webApp("🧰 Открыть Сервисы", `${publicUrl}/app/?screen=services`)
    .row()
    .webApp("🍱 Новый заказ", `${publicUrl}/app/?screen=orders&new=order`)
    .webApp("🗳 Новый опрос", `${publicUrl}/app/?screen=orders&new=poll`)
    .row()
    .webApp("📋 Заказы и опросы", `${publicUrl}/app/?screen=orders`);
}

/**
 * Массовая рассылка из обработчика кнопки — в фоне, без `await`.
 *
 * Один процесс держит и API, и long-polling, а grammY разбирает апдейты
 * строго по одному: обработчик, который ждёт итог опроса на всю команду
 * (десятки вызовов Telegram, до двадцати секунд каждый на плохой сети),
 * держит кнопки всех людей — так однажды кнопки молчали восемь минут (см.
 * `api-timeouts.ts`). Тап отвечает сразу, волна идёт следом; её отказ —
 * только в лог: состояние в базе уже записано, а повторный тап не
 * разошлёт второй раз (закрытие — условный UPDATE).
 */
/**
 * Ответ на «↩️ Убрать»: что снято и что осталось. У кг — вес шага и остаток весом,
 * как в ответе на тап «＋» (человек набирает килограммы, а не шаги).
 */
export function undoAnswer(r: RemovedStep): string {
  const kg = r.unit === "kg" && r.stepGrams != null;
  const step = kg ? ` ${formatKg(r.stepGrams!)} кг` : "";
  const tail = r.qtyLeft <= 0
    ? "(убрал совсем)"
    : `(осталось ${kg ? `${formatKg(r.qtyLeft * r.stepGrams!)} кг` : `×${r.qtyLeft}`})`;
  return fitName(r.name, (name) => `− ${name}${step} ${tail}`);
}

/** Ответ на тап «＋»: что добавлено, сколько теперь и сумма строки. У кг — вес, а не шаги. */
export function addAnswer(i: { name: string; unit: "pcs" | "kg"; stepGrams: number | null; qty: number; price?: number }): string {
  const amount = i.unit === "kg" && i.stepGrams ? `${formatKg(i.qty * i.stepGrams)} кг` : `×${i.qty}`;
  const sum = i.price != null ? ` · ${formatMoney(i.price * i.qty)}` : "";
  return fitName(i.name, (name) => `＋ ${name} (${amount}${sum})`);
}

/**
 * Предел Telegram на текст ответа на тап. Длиннее — `answerCallbackQuery`
 * падает, и человек видит вечные часики вместо ответа. Имя блюда (до 200
 * знаков) одно доходит до предела, поэтому режется именно оно: количество в
 * хвосте — то, ради чего ответ и нужен.
 */
const CALLBACK_ANSWER_MAX = 200;

function fitName(name: string, frame: (name: string) => string): string {
  if (frame(name).length <= CALLBACK_ANSWER_MAX) return frame(name);
  // По кодовым точкам, а не по `slice`: эмодзи в имени не рвётся пополам.
  const chars = Array.from(name);
  while (chars.length > 0 && frame(`${chars.join("")}…`).length > CALLBACK_ANSWER_MAX) chars.pop();
  return frame(`${chars.join("")}…`);
}

async function safeEdit(fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (err) {
    console.error("bot: cosmetic edit failed:", safeErrorMessage(err));
  }
}

/**
 * Кнопки опросов и заказов еды.
 *
 * Вынесено из `bot.ts`, который и так больше полутора тысяч строк, но правила
 * те же: сервисные функции (`castVote`, `closePoll`) сами проверяют «закрыто
 * ли» и «тебе ли» в одном порядке что тут, что в HTTP-ручках — здесь только
 * транслируется их отказ в ответ на тап. Посторонний с пересланной кнопкой
 * получает тот же текст отказа, что вернул бы сервис.
 *
 * Подключается ДО общего `callback_query:data` в `createBot`: тот отвечает
 * «Кнопка устарела» на всё, что до него не поймали.
 */
export function installFoodHandlers(bot: Bot, deps: FoodHandlerDeps): { sendServicesMenu(ctx: Context): Promise<void> } {
  const { db, config, acting, actsAsAdmin } = deps;
  const viewerOf = (me: Employee, tgId: number) => ({ id: me.id, isAdmin: actsAsAdmin(me, tgId) });

  async function sendServicesMenu(ctx: Context): Promise<void> {
    const from = ctx.from;
    if (!from) return;
    const who = acting(from.id);
    if (!who.ok) {
      await ctx.reply(who.text === "Ты не в системе" ? "Сначала отправь /start." : `${who.text}.`);
      return;
    }
    const now = teamNow(config.teamTz);
    const open = listPollsFor(db, viewerOf(who.me, from.id), now).filter((p) => p.open);
    const orders = listOrdersFor(db, viewerOf(who.me, from.id), now).filter((o) => o.open);
    // Срок — письменным видом (`closesLetterLabel`), а не экранным `closes` из вида:
    // ответ остаётся в чате, и «до завтра» к утру соврало бы.
    const due = (closesAt: string | null) => {
      const label = closesLetterLabel(closesAt, now.date);
      return label ? ` (${label})` : "";
    };
    const rows = [
      ...orders.map((o) => `${o.title ? "🛒" : "🍱"} ${o.creatorName}: ${o.title ?? o.placeName ?? "заказ без меню"}${due(o.closesAt)}`),
      ...open.map((p) => `🗳 ${p.question}${due(p.closesAt)}`),
    ];
    const compose = (shown: number) => {
      const rest = rows.length - shown;
      const fold = rest > 0 ? [`…и ещё ${rest} — все в «📋 Заказы и опросы» (кнопка ниже)`] : [];
      const lines = rows.length === 0 ? ["Сейчас ничего не идёт."] : ["Сейчас идёт:", ...rows.slice(0, shown), ...fold];
      return [
        "🧰 Сервисы: заказы и опросы, QR-код.",
        "",
        ...lines,
        "",
        // The bot has drawn QR codes for links since 2026-09-04; this is where people learn it.
        "QR-код можно и здесь: пришли ссылку — отвечу картинкой.",
      ].join("\n");
    };
    // Одно письмо не длиннее `TELEGRAM_TEXT_SAFE_MAX`: по 20 сборов и опросов с названиями
    // на потолке — больше 10 000 знаков, и Telegram отверг бы ответ целиком, кнопка
    // «Сервисы» молчала бы. Хвост сворачивается; «📋 Заказы и опросы» под этим же письмом
    // открывает экран, который печатает те же `listOrdersFor`/`listPollsFor` полностью.
    // Строк не больше сорока — перебор с конца дешевле арифметики длин.
    let shown = rows.length;
    while (shown > 0 && compose(shown).length > TELEGRAM_TEXT_SAFE_MAX) shown -= 1;
    await ctx.reply(compose(shown), { reply_markup: servicesMenuKeyboard(config.publicUrl) });
  }

  /**
   * После любого тапа письмо перерисовывается целиком: текст «Твой заказ» и
   * кнопки. Правка — косметика (`safeEdit`): ответ всплывашкой уже сказал,
   * что случилось, даже если письмо удалено.
   *
   * Заказ читается здесь, после ответа на тап, и проверяется заново: пока
   * Telegram отвечал, приём мог закрыться (кнопка запускающего, тик), и
   * отправитель уже мог погасить кнопки. Правка с клавиатурой вернула бы
   * их закрытому заказу. Тап записан до закрытия, поэтому «Твой заказ»
   * правдив — меняем только текст, а без клавиатуры Telegram её снимает.
   * Тот же приём, что у голоса в опросе.
   */
  async function redrawOrder(ctx: Context, orderId: number, me: Employee): Promise<void> {
    const order = getOrder(db, orderId);
    if (!order) return;
    const now = teamNow(config.teamTz);
    if (!isOpenAt(order, now)) {
      await safeEdit(() => ctx.editMessageText(orderTextFor(db, order, me.id, now.date)));
      return;
    }
    await safeEdit(() => ctx.editMessageText(orderTextFor(db, order, me.id, now.date), {
      reply_markup: orderKeyboard(order, orderMenu(db, order), config.publicUrl, order.createdBy === me.id),
    }));
  }

  bot.on("poll_answer", (ctx) => {
    const { poll_id, user, option_ids } = ctx.pollAnswer;
    if (!user || user.is_bot) return;
    recordTelegramPollAnswer(db, poll_id, user.id, option_ids, teamNow(config.teamTz));
  });

  bot.on("poll", (ctx) => {
    if (ctx.poll.is_closed) recordTelegramPollState(db, ctx.poll);
  });

  bot.callbackQuery(/^poll:v:(\d+):(for|against|abstain)$/, async (ctx) => {
    const who = acting(ctx.from.id);
    if (!who.ok) { await ctx.answerCallbackQuery({ text: who.text }); return; }
    const poll = getPoll(db, Number(ctx.match[1]));
    if (!poll) { await ctx.answerCallbackQuery({ text: "Опрос удалён." }); return; }
    const choice = pollChoiceSchema.parse(ctx.match[2]);
    const now = teamNow(config.teamTz);
    const result = castVote(db, poll, who.me.id, choice, now);
    if (!result.ok) { await ctx.answerCallbackQuery({ text: result.error }); return; }
    await ctx.answerCallbackQuery({ text: "Голос принят ✓" });
    // Перечитать после `await`: пока Telegram отвечал на тап, опрос мог
    // закрыться (кнопка запускающего, тик), и `finishPollMessages` уже погасил
    // кнопки. Правка по старому объекту вернула бы их закрытому опросу.
    // Голос записан до закрытия, поэтому текст «Твой голос» правдив — меняем
    // только его, а клавиатуру не передаём: без неё Telegram её снимает.
    const fresh = getPoll(db, poll.id) ?? poll;
    const nowAfter = teamNow(config.teamTz);
    if (!isOpenAt(fresh, nowAfter)) {
      await safeEdit(() => ctx.editMessageText(pollTextFor(db, fresh, who.me.id, nowAfter.date)));
      return;
    }
    const manage = pollView(db, fresh, viewerOf(who.me, ctx.from.id), nowAfter)?.canManage ?? false;
    await safeEdit(() => ctx.editMessageText(pollTextFor(db, fresh, who.me.id, nowAfter.date), {
      reply_markup: pollKeyboard(fresh.id, choice, manage && fresh.createdBy === who.me.id),
    }));
  });

  bot.callbackQuery(/^poll:r:(\d+)$/, async (ctx) => {
    const who = acting(ctx.from.id);
    if (!who.ok) { await ctx.answerCallbackQuery({ text: who.text }); return; }
    const poll = getPoll(db, Number(ctx.match[1]));
    const view = poll ? pollView(db, poll, viewerOf(who.me, ctx.from.id), teamNow(config.teamTz)) : null;
    if (!poll || !view) { await ctx.answerCallbackQuery({ text: "Этот опрос тебе не приходил." }); return; }
    if (view.telegram) {
      await ctx.answerCallbackQuery();
      // Длинный список вариантов не помещается во всплывашку Telegram.
      await ctx.api.sendMessage(ctx.from.id, telegramPollResultText(db, poll), { protect_content: true });
      return;
    }
    const t = view.tally;
    // Всплывашка, а не письмо: итог «на сейчас» нужен на секунду, а чат и так
    // получит полный итог с именами при закрытии.
    await ctx.answerCallbackQuery({
      text: `За ${t.for.length} · Против ${t.against.length} · Воздержались ${t.abstain.length} · Молчат ${t.silent.length}`,
      show_alert: true,
    });
  });

  bot.callbackQuery(/^poll:close:(\d+)$/, async (ctx) => {
    const who = acting(ctx.from.id);
    if (!who.ok) { await ctx.answerCallbackQuery({ text: who.text }); return; }
    const poll = getPoll(db, Number(ctx.match[1]));
    if (!poll) { await ctx.answerCallbackQuery({ text: "Опрос удалён." }); return; }
    const result = closePollWithMessages(db, poll, viewerOf(who.me, ctx.from.id), "closed", teamNow(config.teamTz));
    if (!result.ok) { await ctx.answerCallbackQuery({ text: result.error }); return; }
    // Итог уже в очереди. Пробуем отправить сразу даже при просроченном тапе.
    await ctx.answerCallbackQuery({ text: "Опрос закрыт, итог рассылаю" }).catch((err) => {
      console.error("bot: poll close answer failed:", safeErrorMessage(err));
    });
    inBackground("poll close fan-out", deliverFoodCloseMessages(db, bot, `poll:${poll.id}`));
  });

  bot.callbackQuery(/^order:add:(\d+):(\d+)$/, async (ctx) => {
    const who = acting(ctx.from.id);
    if (!who.ok) { await ctx.answerCallbackQuery({ text: who.text }); return; }
    const order = getOrder(db, Number(ctx.match[1]));
    if (!order) { await ctx.answerCallbackQuery({ text: "Заказ удалён." }); return; }
    const result = addMenuItem(db, order, who.me.id, Number(ctx.match[2]), teamNow(config.teamTz));
    if (!result.ok) { await ctx.answerCallbackQuery({ text: result.error }); return; }
    const last = itemsOf(db, order.id)
      .filter((i) => i.employeeId === who.me.id && i.menuItemId === Number(ctx.match[2]))
      .sort((a, b) => b.changeSeq - a.changeSeq || b.id - a.id)[0];
    // У кг-позиции «×3» ничего не говорит человеку — он набирает вес, а не шаги.
    await ctx.answerCallbackQuery({ text: last ? addAnswer(last) : "Добавил" });
    await redrawOrder(ctx, order.id, who.me);
  });

  bot.callbackQuery(/^order:undo:(\d+)$/, async (ctx) => {
    const who = acting(ctx.from.id);
    if (!who.ok) { await ctx.answerCallbackQuery({ text: who.text }); return; }
    const order = getOrder(db, Number(ctx.match[1]));
    if (!order) { await ctx.answerCallbackQuery({ text: "Заказ удалён." }); return; }
    const result = removeLastItem(db, order, who.me.id, teamNow(config.teamTz));
    if (!result.ok) { await ctx.answerCallbackQuery({ text: result.error }); return; }
    // Кнопка снимает шаг с последней ТРОНУТОЙ позиции, а не с последнего тапа (см.
    // `removeLastItem`), — поэтому ответ называет, что именно снято: безликое «Убрал»
    // оставило бы человека гадать, туда ли попало.
    await ctx.answerCallbackQuery({ text: undoAnswer(result.removed) });
    await redrawOrder(ctx, order.id, who.me);
  });

  bot.callbackQuery(/^order:no:(\d+)$/, async (ctx) => {
    const who = acting(ctx.from.id);
    if (!who.ok) { await ctx.answerCallbackQuery({ text: who.text }); return; }
    const order = getOrder(db, Number(ctx.match[1]));
    if (!order) { await ctx.answerCallbackQuery({ text: "Заказ удалён." }); return; }
    const result = declineOrder(db, order, who.me.id, teamNow(config.teamTz));
    if (!result.ok) { await ctx.answerCallbackQuery({ text: result.error }); return; }
    await ctx.answerCallbackQuery({ text: "Понял, без тебя" });
    await redrawOrder(ctx, order.id, who.me);
  });

  bot.callbackQuery(/^order:close:(\d+)$/, async (ctx) => {
    const who = acting(ctx.from.id);
    if (!who.ok) { await ctx.answerCallbackQuery({ text: who.text }); return; }
    const order = getOrder(db, Number(ctx.match[1]));
    if (!order) { await ctx.answerCallbackQuery({ text: "Заказ удалён." }); return; }
    const result = closeOrderWithMessages(db, order, viewerOf(who.me, ctx.from.id), "closed");
    if (!result.ok) { await ctx.answerCallbackQuery({ text: result.error }); return; }
    // Сводка уходит тому, кто собирал заказ, а
    // закрыть может ещё и админ — за него самого. «У тебя в чате» врало бы
    // админу, закрывшему чужой приём: сводка появится не у него.
    await ctx.answerCallbackQuery({
      text: who.me.id === order.createdBy ? "Приём закрыт. Отправляю сводку" : "Приём закрыт. Отправляю сводку тому, кто собирал заказ",
    }).catch((err) => {
      console.error("bot: order close answer failed:", safeErrorMessage(err));
    });
    inBackground("order close fan-out", deliverFoodCloseMessages(db, bot, `order:${order.id}`));
  });

  bot.callbackQuery(/^order:paid:(\d+)$/, async (ctx) => {
    const who = acting(ctx.from.id);
    if (!who.ok) { await ctx.answerCallbackQuery({ text: who.text }); return; }
    const order = getOrder(db, Number(ctx.match[1]));
    if (!order) { await ctx.answerCallbackQuery({ text: "Заказ удалён." }); return; }
    // Повторный тап не снимает галочку — как у сборов: снять можно в мини-аппе,
    // а случайный второй тап по медленной сети не должен стирать «сдал».
    const result = setOrderPaid(db, order, who.me.id, viewerOf(who.me, ctx.from.id), true);
    if (!result.ok) { await ctx.answerCallbackQuery({ text: result.error }); return; }
    await ctx.answerCallbackQuery({ text: "Отметил ✓" });
    await safeEdit(() => ctx.editMessageReplyMarkup({ reply_markup: payDoneKeyboard(order.id) }));
  });

  // Рассылка «Напомнить» не мгновенная: второй тап, пока первая волна ещё
  // идёт (например, по медленной сети), не должен запускать вторую — тот же
  // человек получил бы два одинаковых письма подряд. Ключ — id заказа, не
  // глобальный флаг: дожим по одному заказу не блокирует дожим по другому.
  const remindInFlight = new Set<number>();

  bot.callbackQuery(/^order:remind:(\d+)$/, async (ctx) => {
    const who = acting(ctx.from.id);
    if (!who.ok) { await ctx.answerCallbackQuery({ text: who.text }); return; }
    const order = getOrder(db, Number(ctx.match[1]));
    if (!order) { await ctx.answerCallbackQuery({ text: "Заказ удалён." }); return; }
    if (!canManage(order, viewerOf(who.me, ctx.from.id))) {
      await ctx.answerCallbackQuery({ text: "Напомнить может только тот, кто собирает заказ." });
      return;
    }
    if (order.cancelledAt != null) { await ctx.answerCallbackQuery({ text: "Заказ отменён — напоминать не о чем." }); return; }
    // Та же проверка, что и в HTTP-ручке: дожим до закрытия отправил бы «сдай»
    // раньше письма-сводки — человек ещё не видел, сколько должен.
    if (order.closedAt == null) { await ctx.answerCallbackQuery({ text: "Сначала закрой приём." }); return; }
    if (remindInFlight.has(order.id)) { await ctx.answerCallbackQuery({ text: "Уже напоминаю — подожди." }); return; }
    // «Все сдали» известно до волны — отвечаем сразу, без рассылки и без
    // письма-итога, которое тут ничего бы не добавило.
    if (unpaidDebtors(db, order).length === 0) { await ctx.answerCallbackQuery({ text: "Все уже сдали 🎉" }); return; }
    remindInFlight.add(order.id);
    const tapperTg = ctx.from.id;
    // Всплывашку Telegram показывает один раз на тап, а волна идёт в фоне
    // (`inBackground`) — поэтому сейчас «Напоминаю…», а «D из N» с поимённым
    // «Не дошло» — отдельным письмом тому, кто нажал, когда волна дошла.
    // Замок снимается в `finally` самой волны, а не обработчика: иначе он
    // отпускался бы раньше, чем ушло первое письмо.
    // Отказ ответа (тап старше 15 минут) не должен оставить замок висеть:
    // он уже выставлен, а снимает его только волна ниже.
    await ctx.answerCallbackQuery({ text: "Напоминаю…" }).catch((err) => {
      console.error("bot: remind answer failed:", safeErrorMessage(err));
    });
    inBackground("order remind fan-out", (async () => {
      try {
        const { delivered, unpaid, unreachable } = await remindUnpaid(bot, db, order);
        recordAudit(db, "order_reminded", who.me.id, { orderId: order.id, delivered, unreachable: unreachable.length });
        const base = `Напомнил: ${delivered} из ${unpaid}`;
        await notifyUser(bot, tapperTg, unreachable.length > 0 ? `${base}. Не дошло: ${unreachable.join(", ")}` : base);
      } finally {
        remindInFlight.delete(order.id);
      }
    })());
  });

  return { sendServicesMenu };
}
