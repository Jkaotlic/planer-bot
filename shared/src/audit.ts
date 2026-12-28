import { categoryLabel, type EntryCategory } from "./category";
import { parseISODate, weekdayShort } from "./week-dates";

/**
 * Каждый тип события, который сервер умеет записывать в `audit_log`.
 *
 * Единственный список на весь проект: сервер типизирует им `recordAudit`, оба
 * консоля — таблицу описателей и (Задачи 7–8) выпадающий фильтр по типу
 * события. Добавил тип сюда, но не добавил описание — `tsc` красный. Раньше
 * эту роль исполняли два зеркальных теста и два дубля `TYPE_LABELS`, и консоли
 * всё равно разъезжались.
 *
 * Массив, а не просто объявление типа: `AuditType` выводится из него же
 * (`(typeof AUDIT_TYPES)[number]`), так что тест на полноту таблицы
 * описателей может реально перебрать все 35 значений в рантайме, а не
 * сверять два списка, набранных руками в разных местах.
 */
export const AUDIT_TYPES = [
  "entry_created", "entry_updated", "entry_deleted",
  // Отдельно от админских `entry_*` намеренно: админ, читающий журнал, должен
  // различать «я это поставил» и «человек поставил себе сам», иначе строка не
  // отвечает на первый же вопрос, который к ней возникает.
  "self_entry_created", "self_entry_updated", "self_entry_deleted",
  // Решение админа по больничному работника: в журнале отвечает на «кто разрешил
  // (или не разрешил) передачу смен», и `entry_*` этого не скажет.
  "sick_leave_approved", "sick_leave_rejected",
  "swap_proposed", "swap_accepted", "swap_declined",
  "swap_cancelled", "swap_expired", "swap_auto_cancelled",
  "swaps_lock_changed",
  // Отдельно от `swap_*`: обмен — это сделка двух людей, а передача — смена,
  // оставшаяся без человека. Один тип на оба случая не отвечал бы на первый
  // вопрос, который к строке возникает.
  "handover_offered", "handover_declined", "handover_fanned",
  "handover_taken", "handover_escalated", "handover_cancelled", "handover_unassigned",
  "distribution_applied", "entries_range_created", "entries_range_rewritten", "roster_import",
  "employee_created", "employee_updated", "employee_reordered",
  "employee_archived", "employee_restored", "employee_admin_changed", "employee_unlinked",
  "employee_restrictions_changed", "employee_observer_changed",
  "employee_invite_issued", "settings_changed", "notice_prefs_changed",
  "template_roles_changed", "template_rotation_changed", "template_checklist_changed",
  "template_coverage_changed", "template_reminder_changed",
  // Час рассылки — не `settings_changed`: тот тип про замок обменов, и одна
  // строка на две разные ручки не отвечала бы, что именно поменяли.
  "reminder_hour_changed",
  "weekend_slot_created", "weekend_slot_closed", "weekend_assigned", "weekend_unassigned",
  "weekend_interest", "weekend_interest_withdrawn", "weekend_offer_confirmed", "weekend_offer_declined",
  "birthday_sent", "birthday_admin_notice", "birthday_schedule_notice",
  "birthday_campaign_updated",
  "collection_created", "collection_updated", "collection_sent",
  "collection_closed", "collection_deleted", "collection_payment_marked",
  "collection_reminded", "collection_auto_send_failed", "collection_link_set",
  "reminder_undeliverable", "reminders_dispatched", "coverage_advice_sent", "coverage_acknowledged",
  "shift_acknowledged", "shift_ack_admin_report",
  "holidays_refreshed", "holidays_refresh_failed", "holidays_auto_changed", "calendar_day_set",
  "announcement_sent",
  // Опросы и заказы еды запускает любой работник, а не админ — журнал должен
  // отвечать «кто это разослал всей команде», если рассылка кому-то помешала.
  "poll_created", "poll_closed", "poll_cancelled", "poll_reminded",
  "food_place_changed",
  "recipient_group_changed",
  "order_created", "order_closed", "order_cancelled",
  "order_payment_marked", "order_reminded",
  "checklist_completed", "checklist_doc_changed", "checklist_changed",
  "bug_report_created", "bug_report_resolved",
] as const;

export type AuditType = (typeof AUDIT_TYPES)[number];

/**
 * События, у которых в payload лежит `employeeId` виновника торжества.
 *
 * На этот список опирается правило «сбор, где ты виновник, не показывается
 * тебе нигде»: журнал вычитает из выдачи строки, где `employeeId` совпал со
 * смотрящим. Список отдельный, а не «все, что начинается с birthday_»:
 * префикс — это соглашение об именах, а не гарантия того, что в payload есть
 * нужное поле.
 */
export const HONOUREE_AUDIT_TYPES: readonly AuditType[] = [
  "birthday_sent", "birthday_admin_notice", "birthday_schedule_notice",
  "birthday_campaign_updated",
  "collection_created", "collection_updated", "collection_sent",
  "collection_closed", "collection_deleted", "collection_payment_marked",
  "collection_reminded", "collection_auto_send_failed", "collection_link_set",
];

export interface AuditView {
  /** Одиночный символ — опознавательный знак строки в ленте. */
  icon: string;
  /** «Изменена смена» — что произошло, одной фразой. */
  title: string;
  /** Подробности, по строке на факт. Может быть пустым. */
  lines: string[];
}

type Describer = (payload: Record<string, unknown>) => Omit<AuditView, "icon"> & { icon?: string };

const monthDay = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long" });
const momentFormatters = new Map<string, Intl.DateTimeFormat>();
function momentFormatter(timeZone?: string): Intl.DateTimeFormat {
  const key = timeZone ?? "";
  let fmt = momentFormatters.get(key);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("ru-RU", {
      day: "numeric",
      month: "long",
      hour: "2-digit",
      minute: "2-digit",
      ...(timeZone ? { timeZone } : {}),
    });
    momentFormatters.set(key, fmt);
  }
  return fmt;
}

/** «5 августа, 14:32» — журнал читают по «когда», поэтому дата ведёт. */
export function formatAuditMoment(iso: string, timeZone?: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return momentFormatter(timeZone).format(date);
}

/** Нейтральные подписи типов событий для выпадающего фильтра в журнале. */
export function auditTypeFilterLabel(type: string): string {
  const overrides: Record<string, string> = {
    notice_prefs_changed: "Настройки уведомлений админа",
    employee_invite_issued: "Ссылка-приглашение",
    employee_admin_changed: "Права администратора",
    employee_observer_changed: "Роль «Наблюдатель»",
    employee_restrictions_changed: "Ограничения работника",
    employee_unlinked: "Отвязка Telegram",
    swaps_lock_changed: "Блокировка обменов",
    holidays_auto_changed: "Автообновление праздников",
    checklist_doc_changed: "Файл инструкции чек-листа",
    checklist_changed: "Изменение чек-листа",
    recipient_group_changed: "Группа адресатов",
    food_place_changed: "Место и меню",
  };
  return overrides[type] ?? describeAuditEvent({ type, payload: {} }).title;
}

/** Месяц вокруг `today` — период, на котором открывается отчёт «кто сколько». */
export function auditMonthRange(today: string): { from: string; to: string } {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const pad = (n: number) => String(n).padStart(2, "0");
  return { from: `${year}-${pad(month)}-01`, to: `${year}-${pad(month)}-${pad(last)}` };
}

// ——— мелкие форматтеры, общие для описателей ———

const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

/** «ср 12 августа». Некорректную дату отдаёт как есть — врать не о чем. */
function dayLabel(iso: unknown): string {
  const s = str(iso);
  if (!s) return "без даты";
  const date = parseISODate(s);
  if (Number.isNaN(date.getTime())) return s;
  return `${weekdayShort(s).toLowerCase()} ${monthDay.format(date)}`;
}

/**
 * Имя работника из payload'а, а если его там нет — номер.
 *
 * Старые записи имени не несут (его начали писать позже), и достраивать его
 * текущим состоянием базы нельзя: человека могли переименовать, и журнал начал
 * бы рассказывать про прошлое сегодняшними словами.
 */
function personLabel(payload: Record<string, unknown>, nameKey = "employeeName", idKey = "employeeId"): string {
  return str(payload[nameKey]) ?? (num(payload[idKey]) != null ? `работник #${num(payload[idKey])}` : "неизвестно кто");
}

/** «Аня · пн 24 августа — ср 26 августа» и «Дежурство 10:00–19:00 · 2 поставлено · 1 заменена». */
function rangeLines(p: Record<string, unknown>): string[] {
  return [
    `${personLabel(p)} · ${dayLabel(p.from)} — ${dayLabel(p.to)}`,
    [
      str(p.label) ?? "запись",
      `${num(p.created) ?? 0} поставлено`,
      // Ноль строкой не пишется ни у заменённых, ни у пропущенных: «пропущено 0» —
      // это шум, который читается как «что-то всё-таки не встало».
      num(p.updated) ? `${num(p.updated)} заменено` : null,
      // Отдельным числом от заменённых смен: смена переписана на месте, а
      // отпуск из этих дней ушёл — читатель журнала ищет именно его.
      // «дн.», а не склонение: строка про любой вид отсутствия, и счёт важнее слова.
      num(p.absenceDaysReplaced) ? `отсутствие заменено: ${num(p.absenceDaysReplaced)} дн.` : null,
      num(p.skipped) ? `пропущено ${num(p.skipped)}` : null,
    ].filter(Boolean).join(" · "),
  ];
}

/** «День 09:00–18:00» или «Весь день» — как запись выглядит человеку. */
function entryLabel(entry: Record<string, unknown>): string {
  const title = str(entry.title);
  const start = str(entry.start);
  const end = str(entry.end);
  const time = start && end ? `${start}–${end}` : "Весь день";
  return title ? `${title} ${time}` : time;
}

/** «ср 12 августа» или «ср 12 августа — чт 20 августа» для многодневной записи. */
function spanLabel(entry: Record<string, unknown>): string {
  const end = str(entry.endDate);
  return end ? `${dayLabel(entry.date)} — ${dayLabel(end)}` : dayLabel(entry.date);
}

/** «смена» / «отпуск» / … — чтобы заголовок назывался тем, что произошло. */
function categoryWord(entry: Record<string, unknown>): string {
  const category = str(entry.category);
  if (!category || !(category in CATEGORY_GENDER)) return "запись";
  return categoryLabel(category as EntryCategory).toLowerCase();
}

/**
 * Род главного слова каждой категории — для согласования «Добавлена смена», но
 * «Добавлено дежурство».
 *
 * Таблицей, а не по последней букве: «Дежурство» и «Выездное мероприятие»
 * средние, а «Работа в выходной» женского рода при мужском окончании — любая
 * эвристика по хвосту строки ошибается как минимум трижды из семи.
 */
const CATEGORY_GENDER: Record<EntryCategory, "m" | "f" | "n"> = {
  shift: "f", vacation: "m", sick_leave: "m", duty: "n",
  offsite: "n", business_trip: "f", weekend_work: "f",
};

const VERB = {
  created: { m: "Добавлен", f: "Добавлена", n: "Добавлено" },
  updated: { m: "Изменён", f: "Изменена", n: "Изменено" },
  deleted: { m: "Удалён", f: "Удалена", n: "Удалено" },
} as const;

/** «Изменена смена» / «Изменено дежурство» / «Изменён отпуск». */
function entryTitle(verb: keyof typeof VERB, entry: Record<string, unknown>): string {
  const category = str(entry.category);
  const gender = category && category in CATEGORY_GENDER ? CATEGORY_GENDER[category as EntryCategory] : "f";
  return `${VERB[verb][gender]} ${categoryWord(entry)}`;
}

/**
 * Строки передачи смены: чья смена, какая — и кому, если адресат есть.
 *
 * У веера адресата нет, и строки про него не пишется вовсе: пустое «кому: —»
 * читалось бы как потерянные данные, а не как «предложено всем».
 */
function handoverView(p: Record<string, unknown>): string[] {
  const lines = [`${personLabel(p, "fromName", "fromEmployeeId")} · ${str(p.shiftLine) ?? "—"}`];
  const to = str(p.toName);
  if (to) lines.push(`кому: ${to}`);
  return lines;
}

function entryView(entry: Record<string, unknown>): string[] {
  return [`${personLabel(entry)} · ${spanLabel(entry)}`, entryLabel(entry)];
}

/**
 * Строки правки записи: кто, когда, и что именно поменялось.
 *
 * Вынесено из таблицы описателей, когда у правки появился второй тип
 * (`self_entry_updated`): оставить логику внутри `entry_updated` значило бы
 * завести её вторую копию строчкой ниже.
 */
function entryUpdatedLines(p: Record<string, unknown>): string[] {
  const before = obj(p.before);
  const after = obj(p.after);
  const lines = [`${personLabel(after)} · ${spanLabel(after)}`];
  if (num(before.employeeId) !== num(after.employeeId)) {
    lines.push(`работник: ${personLabel(before)} → ${personLabel(after)}`);
  }
  if (spanLabel(before) !== spanLabel(after)) {
    lines.push(`день: ${spanLabel(before)} → ${spanLabel(after)}`);
  }
  if (entryLabel(before) !== entryLabel(after)) {
    lines.push(`было: ${entryLabel(before)}`, `стало: ${entryLabel(after)}`);
  }
  return lines;
}

function swapLines(p: Record<string, unknown>): string[] {
  return [
    `${personLabel(p, "fromName", "fromEmployeeId")} отдаёт: ${str(p.fromShift) ?? "—"}`,
    `${personLabel(p, "toName", "toEmployeeId")} отдаёт: ${str(p.toShift) ?? "—"}`,
  ];
}

/** Пять выходных событий отличаются только заголовком и значком. */
function weekendView(p: Record<string, unknown>, icon: string, title: string) {
  return { icon, title, lines: [personLabel(p), str(p.slot) ?? `слот #${num(p.slotId) ?? "?"}`] };
}

/**
 * `rotationUnit` в payload'е — сырой enum БД (`server/src/db/schema.ts`), а
 * не текст для показа: `"day" | "week"`. Без перевода строка журнала съезжает
 * на английский посреди русской фразы.
 */
function rotationLabel(v: unknown): string {
  const s = str(v);
  if (s === "week") return "по неделям";
  if (s === "day") return "по дням";
  return "—";
}

// ——— таблица описателей ———
// `Partial` снят: с этого момента полноту стережёт компилятор, а не зеркальный
// тест в каждом консоле.
/** Как вкладка старта читается в журнале; `null` — «Смены», как было всегда. */
const START_TAB_LABEL: Record<string, string> = {
  mine: "«Смены»", team: "«Команда»", team_week: "«Команда · неделя»", swaps: "«Обмены»",
  weekend: "«Выходные»", collections: "«Сборы»", admin: "«Админ»",
};

const DESCRIBERS: Record<AuditType, Describer> = {
  entry_created: (p) => ({ icon: "＋", title: entryTitle("created", p), lines: entryView(p) }),
  entry_deleted: (p) => ({ icon: "🗑", title: entryTitle("deleted", p), lines: entryView(p) }),
  entry_updated: (p) => ({ icon: "✎", title: entryTitle("updated", obj(p.after)), lines: entryUpdatedLines(p) }),

  // Иконка одна на все три: 🙋 — «это сделал сам работник», и именно это
  // отличает их от админских строк выше.
  self_entry_created: (p) => ({ icon: "🙋", title: "Записал(а) себе сам(а)", lines: entryView(p) }),
  self_entry_updated: (p) => ({ icon: "🙋", title: "Поправил(а) свою запись сам(а)", lines: entryUpdatedLines(p) }),
  self_entry_deleted: (p) => ({ icon: "🙋", title: "Снял(а) свою запись сам(а)", lines: entryView(p) }),
  sick_leave_approved: (p) => ({ icon: "✅", title: "Больничный подтверждён", lines: entryView(p) }),
  sick_leave_rejected: (p) => ({ icon: "❌", title: "Больничный отклонён", lines: entryView(p) }),

  swap_proposed: (p) => ({ icon: "🔁", title: "Предложен обмен", lines: swapLines(p) }),
  swap_accepted: (p) => ({ icon: "🔁", title: "Обмен состоялся", lines: swapLines(p) }),
  swap_declined: (p) => ({ icon: "🔁", title: "Обмен отклонён", lines: swapLines(p) }),
  swap_cancelled: (p) => ({ icon: "🔁", title: "Обмен отменён", lines: swapLines(p) }),
  swap_expired: (p) => ({ icon: "🔁", title: "Обмен стал неактуален", lines: swapLines(p) }),
  swap_auto_cancelled: (p) => ({ icon: "🔁", title: "Обмен отменён автоматически", lines: swapLines(p) }),

  handover_offered: (p) => ({ icon: "🤝", title: "Смена предложена коллеге", lines: handoverView(p) }),
  handover_declined: (p) => ({ icon: "✖", title: "Коллега не может выйти", lines: handoverView(p) }),
  handover_fanned: (p) => ({ icon: "📣", title: "Смена предложена всем свободным", lines: handoverView(p) }),
  handover_taken: (p) => ({ icon: "✅", title: "Смену забрали", lines: handoverView(p) }),
  handover_escalated: (p) => ({ icon: "⚠️", title: "Смена без человека — нужно решение", lines: handoverView(p) }),
  handover_cancelled: (p) => ({ icon: "↩", title: "Передача больше не нужна", lines: handoverView(p) }),
  handover_unassigned: (p) => ({ icon: "🕳", title: "Смену никто не взял — снята с заболевшего", lines: handoverView(p) }),

  swaps_lock_changed: (p) => ({
    icon: "🔒",
    title: p.locked === true ? "Обмены смен закрыты" : "Обмены смен открыты",
    lines: [
      ...(p.locked === true ? [`отменено заявок: ${num(p.cancelled) ?? 0}`] : []),
      `дошло до ${num(p.delivered) ?? 0} из ${num(p.intended) ?? 0}`,
    ],
  }),

  // Писателей у этого типа больше нет — честную раздачу сняли 2026-08-24. Рендер
  // остаётся: в проде лежат записи, сделанные ею, и журнал за прошлые месяцы не
  // должен превратиться в «неизвестное событие».
  distribution_applied: (p) => ({
    icon: "⚖",
    title: "Смены распределены честно",
    lines: [`${dayLabel(p.from)} — ${dayLabel(p.to)}`, `${num(p.count) ?? 0} смен расставлено`],
  }),
  // Одна строка на всю расстановку, а не по строке на день: тридцать
  // `entry_created` подряд сделали бы журнал и ленту нечитаемыми на день вперёд.
  // Тот же довод и тот же вид, что у `distribution_applied` строкой выше.
  entries_range_created: (p) => ({
    icon: "📅",
    title: "Расставлено диапазоном",
    lines: rangeLines(p),
  }),
  // Отдельный тип, а не флаг внутри `entries_range_created`: заголовок «Расставлено
  // диапазоном» про неделю, где четыре смены были заменены, соврал бы ленте, которую
  // команда читает как историю своего графика. Число заменённых — главное в строке,
  // потому что это единственная необратимая её часть.
  entries_range_rewritten: (p) => ({
    icon: "📅",
    title: "Переписано диапазоном",
    lines: rangeLines(p),
  }),
  roster_import: (p) => ({
    icon: "📥",
    title: "Загружен график из CSV",
    lines: [
      [
        `${num(p.entriesInserted) ?? 0} записей`,
        num(p.employeesCreated) ? `${num(p.employeesCreated)} человек добавлено` : null,
        num(p.employeesRenamed) ? `${num(p.employeesRenamed)} переименовано` : null,
      ].filter(Boolean).join(" · "),
      ...(num(p.unknowns) ? [`${num(p.unknowns)} имён не опознано`] : []),
    ],
  }),

  employee_created: (p) => ({ icon: "👤", title: "Добавлен работник", lines: [personLabel(p, "displayName")] }),
  employee_archived: (p) => ({ icon: "📦", title: "Работник архивирован", lines: [personLabel(p, "displayName")] }),
  employee_unlinked: (p) => ({ icon: "🔌", title: "Отвязан Telegram", lines: [personLabel(p, "displayName")] }),
  employee_restored: (p) => ({
    icon: "📦",
    title: "Работник восстановлен",
    lines: [personLabel(p, "displayName"), ...(str(p.via) ? ["через список админов"] : [])],
  }),
  employee_admin_changed: (p) => ({
    icon: "🔑",
    title: "Изменены права админа",
    lines: [`${personLabel(p, "displayName")} — ${p.isAdmin === true ? "теперь админ" : "больше не админ"}`],
  }),
  employee_reordered: (p) => ({
    icon: "↕",
    title: "Изменён порядок людей",
    lines: [personLabel(p, "displayName"), `${num(p.from) ?? "—"} → ${num(p.to) ?? "—"}`],
  }),
  employee_invite_issued: (p) => ({
    icon: "🔗",
    title: p.regenerated === true ? "Перевыпущена ссылка-приглашение" : "Выдана ссылка-приглашение",
    // Самой ссылки здесь нет и быть не должно: это действующий ключ к учётной записи.
    lines: [personLabel(p, "displayName"), ...(p.regenerated === true ? ["прежняя ссылка больше не работает"] : [])],
  }),
  employee_updated: (p) => {
    const before = obj(p.before);
    const after = obj(p.after);
    const lines: string[] = [];
    if (str(before.displayName) !== str(after.displayName)) {
      lines.push(`имя: ${str(before.displayName) ?? "—"} → ${str(after.displayName) ?? "—"}`);
    }
    if (str(before.birthDate) !== str(after.birthDate)) {
      lines.push(`день рождения: ${str(before.birthDate) ?? "не указан"} → ${str(after.birthDate) ?? "не указан"}`);
    }
    if (str(before.preferredName) !== str(after.preferredName)) {
      lines.push(`обращение: ${str(before.preferredName) ?? "по умолчанию"} → ${str(after.preferredName) ?? "по умолчанию"}`);
    }
    // Старые записи несут только состояние «после» — их и показываем.
    if (lines.length === 0) lines.push(personLabel(p, "displayName"));
    else lines.unshift(str(after.displayName) ?? personLabel(p, "displayName"));
    return { icon: "👤", title: "Изменены данные работника", lines };
  },
  employee_restrictions_changed: (p) => {
    const before = obj(p.before);
    const after = obj(p.after);
    const word = (value: unknown) => (value === true ? "не участвует" : "участвует");
    const lines = [personLabel(p, "displayName")];
    if (before.excludedFromAssignment !== after.excludedFromAssignment) {
      lines.push(`назначения: ${word(before.excludedFromAssignment)} → ${word(after.excludedFromAssignment)}`);
    }
    if (before.excludedFromSwaps !== after.excludedFromSwaps) {
      lines.push(`обмены: ${word(before.excludedFromSwaps)} → ${word(after.excludedFromSwaps)}`);
    }
    return { icon: "🚦", title: "Изменены ограничения работника", lines };
  },
  // Отдельно от `employee_restrictions_changed`: роль — не галочка, которую
  // ставит админ по случаю, а утверждение о человеке, из которого следует всё
  // остальное. Строка журнала обязана называть это переменой роли, а не
  // «ограничением».
  employee_observer_changed: (p) => ({
    icon: "🧭",
    title: p.after === true ? "Назначена роль «Наблюдатель»" : "Роль «Наблюдатель» снята",
    lines: [personLabel(p, "displayName")],
  }),
  settings_changed: (p) => {
    const lines = [personLabel(p, "displayName")];
    if (typeof p.remindersEnabled === "boolean") {
      lines.push(p.remindersEnabled ? "напоминания включены" : "напоминания выключены");
    }
    if (p.preferredName !== undefined) {
      lines.push(`обращение: ${str(p.preferredName) ?? "по умолчанию"}`);
    }
    if (p.startTab !== undefined) {
      lines.push(`открывать с вкладки: ${START_TAB_LABEL[str(p.startTab) ?? ""] ?? "«Смены»"}`);
    }
    if (typeof p.selfScheduleEnabled === "boolean") {
      lines.push(p.selfScheduleEnabled ? "ведёт график сам" : "больше не ведёт график сам");
    }
    return { icon: "⚙", title: "Работник изменил настройки", lines };
  },

  // Отдельно от `settings_changed`: на вопрос «почему админ перестал получать
  // письма» должна отвечать строка журнала, а не догадка.
  notice_prefs_changed: (p) => ({
    icon: "🔕",
    title: p.enabled ? "Включил(а) себе уведомления" : "Выключил(а) себе уведомления",
    lines: [String(p.title ?? p.kind ?? "")],
  }),

  template_roles_changed: (p) => ({
    icon: "🎚",
    title: "Изменено «кто что может»",
    lines: [
      str(p.templateName) ?? `пресет #${num(p.templateId) ?? "?"}`,
      `${num(p.poolSize) ?? 0} допущено · ${num(p.preferred) ?? 0} с приоритетом`,
    ],
  }),
  template_checklist_changed: (p) => ({
    icon: "☑️",
    title: str(p.checklistName) ? "Виду смены назначен чек-лист" : "С вида смены снят чек-лист",
    lines: [
      [str(p.templateName) ?? `пресет #${num(p.templateId) ?? "?"}`, str(p.checklistName)].filter(Boolean).join(" → "),
    ],
  }),
  template_rotation_changed: (p) => ({
    icon: "🎚",
    title: "Изменена очередь",
    lines: [str(p.templateName) ?? `пресет #${num(p.templateId) ?? "?"}`, `шаг: ${rotationLabel(p.rotationUnit)}`],
  }),
  template_coverage_changed: (p) => ({
    icon: "📊",
    title: "Изменена норма дня",
    lines: [str(p.templateName) ?? `пресет #${num(p.templateId) ?? "?"}`, `Пн..Вс: ${str(p.coverage) ?? "?"}`],
  }),
  template_reminder_changed: (p) => ({
    icon: "🔔",
    title: "Изменено напоминание о смене",
    lines: [
      str(p.templateName) ?? `пресет #${num(p.templateId) ?? "?"}`,
      p.sendReminder === true ? "напоминаем накануне" : "не напоминаем",
      p.hasText === true ? "свой текст" : "текст по умолчанию",
    ],
  }),
  reminder_hour_changed: (p) => ({
    icon: "⏰",
    title: "Изменён час напоминаний",
    lines: [`напоминания уходят в ${str(p.hour) ?? "?"}`],
  }),

  weekend_slot_created: (p) => ({
    icon: "📣",
    title: "Открыта смена на выходной",
    lines: [str(p.slot) ?? `слот #${num(p.slotId) ?? "?"}`, `предложено ${num(p.delivered) ?? 0} из ${num(p.intended) ?? 0}`],
  }),
  weekend_assigned: (p) => weekendView(p, "🎯", "Выходная смена назначена"),
  weekend_unassigned: (p) => weekendView(p, "↩", "Назначение на выходной снято"),
  weekend_slot_closed: (p) => weekendView(p, "✅", "Выходную смену набрали — закрыта"),
  weekend_interest: (p) => weekendView(p, "🙋", "Отклик на выходную смену"),
  weekend_interest_withdrawn: (p) => weekendView(p, "↩", "Отозвал(а) отклик на выходную смену"),
  weekend_offer_confirmed: (p) => weekendView(p, "✅", "Выходная смена подтверждена"),
  weekend_offer_declined: (p) => weekendView(p, "🚫", "От выходной смены отказались"),

  birthday_sent: (p) => ({
    icon: "🎂",
    title: "Разослан сбор на день рождения",
    lines: [personLabel(p, "displayName"), `доставлено ${num(p.delivered) ?? 0} из ${num(p.intended) ?? 0}`],
  }),
  birthday_admin_notice: (p) => ({
    icon: "🎂",
    title: "Напоминание админам о дне рождения",
    lines: [personLabel(p, "displayName"), `через ${num(p.daysUntil) ?? 0} дн. · дошло до ${num(p.delivered) ?? 0}`],
  }),
  birthday_schedule_notice: (p) => ({
    icon: "🎂",
    title: "Напоминание админам о сборе",
    lines: [personLabel(p, "displayName"), `сбор на ${dayLabel(p.scheduledSendOn)} · дошло до ${num(p.delivered) ?? 0}`],
  }),
  birthday_campaign_updated: (p) => {
    const lines = [personLabel(p, "displayName")];
    if (p.scheduledSendOn !== undefined) lines.push(`напомнить: ${str(p.scheduledSendOn) ? dayLabel(p.scheduledSendOn) : "не напоминать"}`);
    if (p.collectUrl !== undefined) lines.push(str(p.collectUrl) ? "ссылка на сбор изменена" : "ссылка на сбор убрана");
    // Сам текст поздравления в журнал не копируется — здесь только факт правки.
    if (p.messageText !== undefined) lines.push(str(p.messageText) ? "текст изменён" : "текст сброшен на стандартный");
    return { icon: "🎂", title: "Изменён сбор на день рождения", lines };
  },

  collection_created: (p) => ({
    icon: "💰",
    title: "Заведён сбор",
    lines: [str(p.title) ?? "сбор", ...(str(p.personName) ? [`виновник: ${str(p.personName)}`] : [])],
  }),
  collection_updated: (p) => {
    const lines = [str(p.title) ?? "сбор"];
    if (p.collectUrl !== undefined) lines.push(str(p.collectUrl) ? "ссылка на сбор изменена" : "ссылка на сбор убрана");
    if (p.deadline !== undefined) lines.push(`скинуться до: ${str(p.deadline) ? dayLabel(p.deadline) : "без срока"}`);
    if (p.scheduledSendOn !== undefined) {
      lines.push(`напомнить: ${str(p.scheduledSendOn) ? dayLabel(p.scheduledSendOn) : "не напоминать"}`);
    }
    // Сам текст письма в журнал не копируется — здесь только факт правки.
    if (p.messageText !== undefined) lines.push(str(p.messageText) ? "текст изменён" : "текст сброшен на стандартный");
    if (p.autoSendOn !== undefined) {
      const was = p.autoSendOnBefore === undefined ? "" : ` (было: ${str(p.autoSendOnBefore) ? dayLabel(p.autoSendOnBefore) : "выключена"})`;
      lines.push(`автоотправка: ${str(p.autoSendOn) ? dayLabel(p.autoSendOn) : "выключена"}${was}`);
    }
    return { icon: "💰", title: "Изменён сбор", lines };
  },
  collection_sent: (p) => {
    // `round` — как есть, без подмены отсутствия/нуля на 1: подмена маскировала
    // бы, что раунда в payload не было вовсе, а строка «рассылка №…» и так не
    // рисуется без положительного раунда — подставлять его незачем.
    const round = num(p.round);
    const delivered = num(p.delivered) ?? 0;
    const intended = num(p.intended) ?? 0;
    // `delivered === 0` — это провал доставки (обрыв сети или неверная
    // рассылка), а не «разослан»: «Разослан сбор — доставлено 0 из 2» читался
    // как успех и прятал происшествие в ленте, где его должны заметить.
    const failed = delivered === 0;
    // «0 из 0» не отвечает на вопрос, который у строки возникает первым — а
    // кому вообще пытались отправить: адресатов не было вовсе, это не то же
    // самое, что «были, но не дошло».
    const failureLine = intended === 0 ? "некому было отправлять" : `не дошло ни до кого (0 из ${intended})`;
    return {
      icon: "💰",
      title: failed ? "Сбор не разослан" : round && round > 1 ? "Напоминание о сборе" : "Разослан сбор",
      lines: [
        str(p.title) ?? "сбор",
        ...(round && round > 1 ? [`рассылка №${round}`] : []),
        failed ? failureLine : `доставлено ${delivered} из ${intended}`,
      ],
    };
  },
  collection_link_set: (p) => ({
    icon: "🔗",
    title: "Ссылка на сбор вставлена",
    lines: [
      str(p.collectUrl) ?? "ссылка",
      str(p.autoSendOn) ? `бот разошлёт ${dayLabel(p.autoSendOn)}` : "автоотправка выключена",
    ],
  }),
  collection_auto_send_failed: (p) => ({
    icon: "⚠️",
    title: "Сбор не разослался сам",
    lines: [str(p.title) ?? "сбор", str(p.reason) ?? "причина неизвестна"],
  }),
  collection_reminded: (p) => ({
    icon: "⏰",
    title: "Дожим по сбору",
    lines: [
      str(p.title) ?? "сбор",
      `не отметились: ${num(p.intended) ?? 0}`,
      `доставлено ${num(p.delivered) ?? 0}`,
    ],
  }),
  collection_payment_marked: (p) => ({
    icon: "💰",
    title: "Отметка о сдаче",
    lines: [
      str(p.title) ?? "сбор",
      `${str(p.payerName) ?? "человек"} — ${p.paid === false ? "отметка снята" : "сдал"}`,
    ],
  }),
  collection_closed: (p) => ({
    icon: "💰",
    title: p.closed === false ? "Сбор открыт заново" : "Сбор закрыт",
    lines: [str(p.title) ?? "сбор"],
  }),
  collection_deleted: (p) => ({
    icon: "🗑",
    title: "Удалён сбор",
    lines: [str(p.title) ?? "сбор"],
  }),

  reminder_undeliverable: (p) => ({
    icon: "🚫",
    title: "Напоминание не дошло — бот заблокирован",
    lines: [personLabel(p, "displayName"), `код ответа ${num(p.errorCode) ?? "—"}`],
  }),
  reminders_dispatched: (p) => ({
    icon: "🔔",
    title: "Разосланы напоминания на завтра",
    lines: [`на ${dayLabel(p.forDate)}`, `${num(p.sent) ?? 0} из ${num(p.considered) ?? 0} человек`],
  }),
  shift_acknowledged: (p) => ({
    icon: "✅",
    title: "Смена подтверждена",
    lines: [personLabel(p, "displayName"), `${dayLabel(p.date)} · ${str(p.timeRange) ?? "—"}`],
  }),
  shift_ack_admin_report: (p) => ({
    icon: "⚠️",
    title: "Админам ушла сводка неподтверждённых смен",
    lines: [`на ${dayLabel(p.mondayDate)}`, `не подтвердили: ${num(p.missing) ?? 0}`],
  }),
  holidays_refreshed: (p) => ({
    icon: "📅",
    title: `Загружен календарь праздников на ${num(p.year) ?? "?"}`,
    lines: [
      `${num(p.added) ?? 0} дней`,
      p.source === "bundled" ? "источник: зашитая копия" : "источник: xmlcalendar.ru",
    ],
  }),
  holidays_refresh_failed: (p) => ({
    icon: "⚠️",
    title: `Календарь на ${num(p.year) ?? "?"} не загрузился`,
    lines: [str(p.message) ?? "без подробностей"],
  }),
  holidays_auto_changed: (p) => ({
    icon: "📅",
    title: p.enabled ? "Праздники берутся из календаря" : "Автозагрузка праздников выключена",
    lines: [],
  }),
  calendar_day_set: (p) => ({
    icon: "📅",
    title:
      p.kind === "holiday" ? "День отмечен выходным"
      : p.kind === "workday" ? "День отмечен рабочим"
      : "Ручная отметка дня снята",
    lines: [dayLabel(p.date), ...(str(p.note) ? [str(p.note)!] : [])],
  }),
  coverage_acknowledged: (p) => ({
    icon: "✓",
    title: "Пробел в графике отмечен «знаю»",
    lines: [`совет больше не напоминает про ${dayLabel(p.date)}`],
  }),
  coverage_advice_sent: (p) => ({
    icon: "💡",
    title: "Админам ушёл совет про пробелы в графике",
    lines: [`${dayLabel(p.from)} — ${dayLabel(p.to)}`, `дней с пробелами: ${num(p.days) ?? 0}`],
  }),

  announcement_sent: (p) => ({
    icon: "📣",
    title: "Разослано объявление",
    lines: [
      String(p.text ?? ""),
      `Кому: ${p.audience === "all" ? "всей команде" : "выбранным"} · дошло ${num(p.delivered) ?? 0} из ${num(p.intended) ?? 0}`,
    ],
  }),

  poll_created: (p) => ({ icon: "🗳", title: "Запущен опрос", lines: [str(p.question) ?? "—", `адресатов: ${num(p.recipients) ?? 0}`] }),
  poll_closed: (p) => ({ icon: "🗳", title: "Опрос закрыт", lines: [str(p.question) ?? "—"] }),
  poll_cancelled: (p) => ({ icon: "🗳", title: "Опрос отменён", lines: [str(p.question) ?? "—"] }),
  poll_reminded: (p) => ({ icon: "🔔", title: "Напоминание молчащим об опросе", lines: [str(p.question) ?? "—", `дошло: ${num(p.delivered) ?? 0}`] }),

  recipient_group_changed: (p) => ({ icon: "👥", title: `Группа адресатов ${str(p.action) ?? "изменена"}`, lines: [str(p.name) ?? "—", ...(str(p.oldName) ? [`было: ${str(p.oldName)}`] : []), `людей: ${num(p.members) ?? 0}`] }),
  food_place_changed: (p) => ({ icon: "🍱", title: "Изменено место для заказа еды", lines: [str(p.name) ?? "—", str(p.action) ?? ""] }),

  order_created: (p) => ({ icon: "🍱", title: "Запущен заказ еды", lines: [str(p.placeName) ?? "без меню", `адресатов: ${num(p.recipients) ?? 0}`] }),
  order_closed: (p) => ({ icon: "🍱", title: "Приём заказа закрыт", lines: [str(p.placeName) ?? "без меню", `итого: ${num(p.total) ?? 0} ₽`] }),
  order_cancelled: (p) => ({ icon: "🍱", title: "Заказ еды отменён", lines: [str(p.placeName) ?? "без меню"] }),
  order_payment_marked: (p) => ({
    icon: "💸",
    title: p.paid === true ? "Отмечено: сдал(а) за заказ еды" : "Снята отметка о сдаче за заказ еды",
    lines: [str(p.payerName) ?? "—"],
  }),
  order_reminded: (p) => ({ icon: "⏰", title: "Напоминание о деньгах за заказ еды", lines: [`дошло: ${num(p.delivered) ?? 0}`] }),

  // Одна строка на пройденный чек-лист, а не на каждый тап: интересен факт
  // «прошёл», а по строке на пункт журнал утопило бы на день вперёд.
  checklist_completed: (p) => ({
    icon: "☑️",
    title: "Чек-лист пройден",
    lines: [
      `${personLabel(p)} · ${dayLabel(p.date)}`,
      [str(p.checklistName), `${num(p.total) ?? 0} ${pluralItems(num(p.total) ?? 0)}`].filter(Boolean).join(" · "),
    ],
  }),

  checklist_changed: (p) => ({
    icon: "☑️",
    title: p.action === "deleted" ? "Удалён чек-лист" : "Заведён чек-лист",
    lines: [str(p.name) ?? "чек-лист"],
  }),
  checklist_doc_changed: (p) => ({
    icon: "📄",
    title: p.attached === true ? "Приложена инструкция дежурного" : "Снята инструкция дежурного",
    lines: [str(p.fileName) ?? "файл"],
  }),

  bug_report_created: (p) => ({ icon: "🐞", title: "Сообщение о проблеме", lines: [String(p.text ?? "")] }),
  bug_report_resolved: (p) => ({
    icon: "🐞",
    title: p.resolved ? "Проблема разобрана" : "Проблема снова открыта",
    lines: [String(p.text ?? "")],
  }),
};

/** «1 пункт / 2 пункта / 5 пунктов». */
function pluralItems(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 14) return "пунктов";
  if (mod10 === 1) return "пункт";
  if (mod10 >= 2 && mod10 <= 4) return "пункта";
  return "пунктов";
}

/**
 * Событие журнала словами.
 *
 * Тип, которого нет в таблице (строка из старой базы, событие из будущей
 * версии), не прячется: заголовком становится сырой тип, а телом —
 * форматированный payload. Потерять запись хуже, чем показать её некрасиво.
 */
export function describeAuditEvent(event: { type: string; payload: unknown }): AuditView {
  const describe = DESCRIBERS[event.type as AuditType];
  if (!describe) {
    return { icon: "•", title: event.type, lines: [JSON.stringify(event.payload ?? null, null, 2)] };
  }
  const view = describe(obj(event.payload));
  return { icon: view.icon ?? "•", title: view.title, lines: view.lines };
}
