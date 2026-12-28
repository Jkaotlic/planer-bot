import { existsSync } from "node:fs";
import { InlineKeyboard, InputFile, type Bot } from "grammy";
import { checklistHasContent, checklistText, checklistsDueToday, clampTelegramText, isAbsentOn, linesWord } from "@planer/shared";
import type { Config } from "../config";
import { checklistDocumentUrl } from "../checklists/document";
import type { Db } from "../db/client";
import { activeChecklistItems, listMarksFor } from "../repo/checklist";
import { checklistIdsByTemplate, getChecklist, updateChecklist } from "../repo/checklists";
import { getEmployeeById } from "../repo/employees";
import { getShift, listEmployeeShiftsOverlapping, listShiftsOverlapping } from "../repo/shifts";
import { listActiveTemplates } from "../repo/templates";
import { addReminder, checklistDocKind, checklistKind, checklistUndeliverableKind, hasReminder, hasReminderByKind } from "../repo/reminders";
import { sendChecklistWidget } from "../bot/checklist-widget";
import { isPermanentSendFailure, isUnreachableChatError } from "../bot/notify";
import { safeErrorMessage } from "../util/safe-error";

/**
 * Утреннее сообщение дежурному с чек-листом.
 *
 * Шлётся не «утром по часам», а с началом смены человека: у дежурства 07:00, у
 * другого вида — своё время, и жёсткий час означал бы сообщение либо до прихода,
 * либо через два часа после. Тик крутится каждые пять минут, поэтому
 * дедупликация обязательна — без неё это два десятка сообщений за смену.
 *
 * Уходит независимо от личной галочки напоминаний — см. довод у проверки
 * `owner` ниже.
 *
 * Пунктов может не быть вовсе, и это не повод молчать: пояснение и приложенная
 * инструкция — уже полноценное сообщение дежурному, а список пунктов админ
 * заводит не всегда. Раньше условием была непустота списка, и у «Дежурств 47»,
 * где были и пояснение, и docx, не ушло ничего и никогда (2026-08-26).
 * Молчание осталось ровно для пустоты: ни пунктов, ни пояснения, ни файла —
 * рассылать нечего.
 */
export async function runChecklistTick(
  db: Db,
  bot: Bot,
  config: Config,
  now: { date: string; time: string },
): Promise<number> {
  const active = new Set(listActiveTemplates(db).map((t) => t.id));
  const byTemplate = new Map([...checklistIdsByTemplate(db)].filter(([templateId]) => active.has(templateId)));
  if (byTemplate.size === 0) return 0;

  const today = listShiftsOverlapping(db, now.date, now.date);
  let sent = 0;

  for (const shift of today) {
    const employeeId = shift.employeeId;
    if (employeeId == null) continue;
    // Отсутствующий не на этаже: смена, которую он отдаёт, до решения по
    // передаче остаётся на нём, но инструкция к обходу ему не нужна.
    if (isAbsentOn(today, employeeId, now.date)) continue;
    // Списки берутся у ЭТОЙ смены, а не «какие-нибудь сегодняшние»: у человека
    // в один день бывают две записи разных видов, и каждая приносит свои списки
    // в своё время. Их может быть несколько и у одного вида смены — общая
    // инструкция этажа и отдельная задача на ту же смену.
    for (const checklistId of checklistsDueToday([shift], byTemplate, now.date, employeeId)) {
    const list = getChecklist(db, checklistId);
    if (!list) continue;
    const items = activeChecklistItems(db, checklistId);
    const docUrl = checklistDocumentUrl(list.docUrl);
    const hasDoc = Boolean(docUrl || list.docFileId || list.docPath);
    if (!checklistHasContent({ items, note: list.note, hasDoc })) continue;

    // Смена ещё не началась — человек не на этаже, и проверять нечего.
    if (shift.start != null && now.time < shift.start) continue;
    // Смена уже кончилась — инструкция опоздала. Так бывает после обрыва сети:
    // 24.09.2026 чек-листы дошли в 12:36 вместо 07:00. Ночная смена (конец раньше
    // начала) до полуночи не кончается, её не трогаем.
    if (shift.start != null && shift.end != null && shift.end > shift.start && now.time >= shift.end) continue;
    const textKind = checklistKind(checklistId, now.date, employeeId);
    const docKind = checklistDocKind(checklistId, now.date, employeeId);
    const blockedKind = checklistUndeliverableKind(checklistId, now.date, employeeId);
    if (hasReminder(db, shift.id, textKind) || hasReminderByKind(db, textKind)) continue;
    // Telegram отказал насовсем (заблокировали бота) — повтор до полуночи
    // каждые пять минут ничего не изменит.
    if (hasReminder(db, shift.id, blockedKind) || hasReminderByKind(db, blockedKind)) continue;

    // Личная галочка «не пиши мне про смены» здесь НЕ проверяется, в отличие от
    // `runReminderTick`: вечернее напоминание — удобство, от которого человек
    // вправе отказаться, а чек-лист дежурного — рабочая инструкция на его смену.
    // Пока флаг был общим, трое выключили 🔕 под напоминанием и на месяц остались
    // без инструкций, ни разу об этом не узнав (2026-08-28).
    const owner = getEmployeeById(db, employeeId);
    if (!owner?.isActive || owner.telegramUserId == null) continue;
    // Список смен прочитан до первого обращения в Telegram. Пока шёл другой
    // документ, смену могли переназначить. Файл сам может уходить до двух минут.
    const stillAssigned = () => {
      const current = getShift(db, shift.id);
      const recipient = getEmployeeById(db, employeeId);
      if (!current || current.employeeId !== employeeId || !recipient?.isActive ||
          recipient.telegramUserId !== owner.telegramUserId) return false;
      if (current.date > now.date || (current.endDate ?? current.date) < now.date) return false;
      if (!checklistsDueToday([current], byTemplate, now.date, employeeId).includes(checklistId)) return false;
      if (isAbsentOn(listEmployeeShiftsOverlapping(db, employeeId, now.date, now.date), employeeId, now.date)) return false;
      return true;
    };
    if (!stillAssigned()) continue;

    const marked = listMarksFor(db, now.date, employeeId).map((m) => m.itemId);
    const settings = {
      note: list.note, docFileId: list.docFileId,
      docName: list.docName, docPath: list.docPath,
    };
    // Без пунктов заголовок «— на сегодня:» и «Сделано 0 из 0» обещали бы список,
    // которого в сообщении нет: на экране это читается как поломка, а не как
    // инструкция. Поэтому в таком сообщении остаются имя, пояснение и файл.
    const full = [
      items.length > 0 ? `${list.name} — на сегодня:` : list.name,
      "",
      ...(settings.note ? [settings.note, ""] : []),
      ...(items.length > 0 ? [checklistText(items, marked)] : []),
    ]
      .join("\n")
      .trimEnd();
    // Письмо длиннее 4096 знаков Telegram отвергает целиком, а 400 ниже считается
    // отказом «насовсем»: пояснение 1500 и два пункта с пояснениями по 1500 —
    // и дежурный не получал чек-лист вовсе, ни в этот тик, ни в следующие (аудит
    // 2026-10-26, H2). Поэтому письмо режется, а хвост говорит, где остальное.
    //
    // Хвост обещает мини-апп только при пунктах: экран отдаёт лишь списки с
    // пунктами (`/api/my/checklist`), и туда же ведёт кнопка «☑️ Отметить» — она
    // при пунктах есть всегда. Без пунктов звать некуда; через форму такое письмо
    // и не собрать (пояснение ≤ `CHECKLIST_NOTE_MAX`), только старой записью.
    const text = clampTelegramText(full, (n) =>
      items.length > 0 ? `…и ещё ${linesWord(n)} — полностью в мини-аппе` : `…не вошло в письмо: ещё ${linesWord(n)}`,
    );
    const kb = new InlineKeyboard();
    // «Отметить» — только когда есть что отмечать: карточка без пунктов пуста, и
    // кнопка обещала бы маршрут, которого нет — тот же довод, что и у `?screen=…`
    // ниже.
    //
    // `web_app`-кнопка в inline-клавиатуре, а не в обычной: из кнопки клавиатуры
    // Telegram не передаёт мини-аппу подпись, и вход падает с 401 — это уже
    // проходили 2026-08-12 (`keyboard.ts` носит тот же комментарий).
    // Без `?screen=…`: карточка чек-листа стоит первой на вкладке, которая
    // открывается по умолчанию, а параметр, которого `screenFromSearch` не
    // знает, обещал бы маршрут, которого нет.
    if (items.length > 0) kb.webApp("☑️ Отметить", `${config.publicUrl}/app/`);
    // Ссылка кнопкой, а не строкой в теле: в тексте она разворачивается превью и
    // отжимает сам список вниз, а нажать её всё равно надо отдельным касанием.
    if (docUrl) kb.url("📄 Инструкция", docUrl);

    const chatId = owner.telegramUserId;
    const caption = settings.docName ? `📄 ${settings.docName}` : "📄 Инструкция дежурного";
    /** Шлёт файл, если он есть; `true` — если что-то ушло. */
    const sendDoc = async (): Promise<boolean> => {
      const sendFromDisk = async (): Promise<boolean> => {
        if (!settings.docPath || !existsSync(settings.docPath)) return false;
        const posted = await bot.api.sendDocument(chatId, new InputFile(settings.docPath, settings.docName ?? undefined), {
          caption,
        });
        const fileId = posted?.document?.file_id;
        if (fileId && getChecklist(db, list.id)?.docPath === settings.docPath) {
          updateChecklist(db, list.id, { docFileId: fileId });
        }
        return true;
      };
      if (settings.docFileId) {
        try {
          await bot.api.sendDocument(chatId, settings.docFileId, { caption });
          return true;
        } catch (err) {
          // Если `file_id` протух, но файл лежит на диске — сбрасываем кэш и
          // повторяем отправку с диска, чтобы дежурный не остался без инструкции.
          if (isUnreachableChatError(err) || !isPermanentSendFailure(err) || !settings.docPath || !existsSync(settings.docPath)) {
            throw err;
          }
          console.warn(`runChecklistTick: docFileId rejected for checklist ${list.id}, falling back to disk`);
          updateChecklist(db, list.id, { docFileId: null });
          return await sendFromDisk();
        }
      }
      return await sendFromDisk();
    };

    try {
      // Документ первым: он контекст к списку, а не сноска после него. Один раз
      // в день — своей пометкой: если файл ушёл, а текст упал, следующий тик
      // повторял файл, и при мигающей сети дежурный получал пачку одинаковых docx.
      try {
        if (!hasReminder(db, shift.id, docKind) && !hasReminderByKind(db, docKind) && (await sendDoc()) && getShift(db, shift.id)) {
          addReminder(db, shift.id, docKind);
        }
      } catch (err) {
        // Недоступный чат (403/chat not found) пробрасываем: следом нет смысла
        // слать текст тому же закрытому чату. Отвергнутый файл (протухший file_id)
        // не должен отнимать у дежурного список.
        if (isUnreachableChatError(err) || !isPermanentSendFailure(err)) throw err;
        console.error(`runChecklistTick: shift ${shift.id}, чек-лист ${checklistId}: файл отвергнут:`, safeErrorMessage(err));
      }
      // Клавиатура прикладывается, только если в ней есть кнопки: пустой
      // `inline_keyboard` — это разметка ради разметки.
      const markup = kb.inline_keyboard.flat().length > 0 ? { reply_markup: kb } : undefined;
      if (!stillAssigned()) continue;
      const widgetSent = config.checklistWidgetEnabled && items.length > 0
        && await sendChecklistWidget(bot, db, config, chatId, { employeeId, checklistId, date: now.date }, kb, text);
      if (!widgetSent) {
        if (!stillAssigned()) continue;
        await bot.api.sendMessage(chatId, text, markup);
      }
      if (getShift(db, shift.id)) addReminder(db, shift.id, textKind);
      sent += 1;
    } catch (err) {
      // Глушим до полуночи только недоступный чат: поправимый 400 (например,
      // битая ссылка в кнопке) должен уйти на следующем тике после правки.
      if (isUnreachableChatError(err) && getShift(db, shift.id)) addReminder(db, shift.id, blockedKind);
      // Одна неудача не должна оставить без чек-листа ни остальных дежурных, ни
      // остальные списки этого же: тот же довод, что у `runReminderTick`.
      // Сетевой сбой пометки не ставит — следующий тик попробует снова, и это
      // правильно: чек-лист нужен в начале смены, а не назавтра.
      console.error(`runChecklistTick: shift ${shift.id}, чек-лист ${checklistId} skipped:`, safeErrorMessage(err));
    }
    }
  }

  return sent;
}
