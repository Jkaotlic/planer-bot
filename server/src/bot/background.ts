import type { Context } from "grammy";
import { safeErrorMessage } from "../util/safe-error";

/**
 * Многоадресная рассылка из обработчика кнопки — в фоне, без `await`.
 *
 * Один процесс держит и API, и long-polling, а grammY разбирает апдейты
 * строго по одному: обработчик, который ждёт волну писем (десятки вызовов
 * Telegram, до 20 секунд каждый на плохой сети), держит кнопки всех людей.
 */
export function inBackground(label: string, work: Promise<unknown>): void {
  void work.catch((err) => console.error(`bot: ${label} failed:`, safeErrorMessage(err)));
}

/**
 * Ответ на нажатие кнопки, который не должен ронять обработчик после записи
 * в БД: просроченный `query is too old` или обрыв ответа не отменяют ни аудит,
 * ни уведомления коллегам.
 */
export async function safeAnswer(
  ctx: Context,
  opts?: Parameters<Context["answerCallbackQuery"]>[0],
  label = "callback answer",
): Promise<void> {
  try {
    await ctx.answerCallbackQuery(opts);
  } catch (err) {
    console.error(`bot: ${label} failed:`, safeErrorMessage(err));
  }
}
