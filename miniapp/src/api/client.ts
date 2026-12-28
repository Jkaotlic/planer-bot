import { createEmployeesApi, createReadApi, createTransport } from "@planer/client";
import { readInitData } from "./init-data";
import type { AnnouncementRecipient, RecipientGroupView, SickApprovalRow } from "@planer/shared";
export type { SickApprovalRow } from "@planer/shared";
import type { ShiftCountsReport, AdminShortfall, CoverageAcks } from "@planer/shared";
// Импорт для собственного использования ниже (`PollView`, `ApiClient`) плюс
// реэкспорт: те же формы, что и у сервера (`GET /api/polls`,
// `POST /api/polls/:id/vote`), — опрос считает и правами, и сроком закрытия
// сервер, а не мини-апп заново.
import type { TeamAudience, PollChoice, PlaceInput } from "@planer/shared";
export type { TeamAudience, PollChoice, PollTally } from "@planer/shared";
export type { PlaceInput } from "@planer/shared";
// Ответы ручек опросов, заказов, мест и адресатов — в shared с 2026-10-06: их же
// читает консоль, а две копии одной формы разъезжаются молча.
import type { AudienceCandidate, CreatePollInput, OrderView, PlaceView, PollRemindResult, PollView } from "@planer/shared";
export type { AudienceCandidate, OrderView, PlaceView, PollRemindResult, PollView } from "@planer/shared";
import type {
  AdminEmployeeDto,
  ChecklistDelivery,
  CreateEmployeeResponse,
  EntryRangeSkip,
  EntryRangeMode,
  PaymentRow,
  ScheduleEntryDto,
  TeamScheduleResponse,
  TemplateDto,
  StartTab,
  CalendarDayDto,
  CalendarDayMarkResult,
  QrSavedStyle,
  QrStyle,
} from "@planer/shared";
// Реэкспорт, а не копия: строка списка отметок описана в shared, потому что её
// одинаково читают сервер и оба админских экрана.
export type { PaymentRow };
// Тот же довод: строка календаря описана в контракте, и мини-апп берёт её оттуда.
export type { CalendarDayDto, CalendarDayMarkResult };
import type { Category, TemplateAccent } from "../categories";
import {
  mockAcceptSwap,
  mockCancelSwap,
  mockDeclineSwap,
  mockGetMe,
  mockSetRemindersEnabled,
  mockSetStartTab,
  mockSetQrStyle,
  mockSendQrToMe,
  mockSetSelfScheduleEnabled,
  mockSetPreferredName,
  mockGetCalendarLink,
  mockCreateCalendarLink,
  mockDeleteCalendarLink,
  mockGetMyShifts,
  mockGetSwaps,
  mockGetTeamSchedule,
  mockProposeSwap,
  mockGetWeekendSlots,
  mockExpressInterest,
  mockWithdrawInterest,
  mockGetWeekendOffers,
  mockConfirmOffer,
  mockDeclineOffer,
  mockGetTemplates,
  mockCreateEntry,
  mockCreateEntryRange,
  mockGetMyChecklists,
  mockMarkChecklistItem,
  mockGetChecklists,
  mockGetChecklistDay,
  mockCreateChecklist,
  mockPatchChecklist,
  mockDeleteChecklist,
  mockRemoveChecklistDoc,
  mockUploadChecklistDoc,
  mockSetChecklistTemplates,
  mockAddChecklistItem,
  mockUpdateChecklistItem,
  mockRemoveChecklistItem,
  mockReorderChecklistItem,
  mockCreateEntries,
  mockUpdateEntry,
  mockDeleteEntry,
  mockCreateSelfEntry,
  mockUpdateSelfEntry,
  mockDeleteSelfEntry,
  mockOfferHandover,
  mockSkipHandover,
  mockGetMyHandoverDrafts,
  mockGetAdminWeekendSlots,
  mockPostSlot,
  mockAssignSlot,
  mockUnassignSlot,
  mockCloseSlot,
  mockGetPayroll,
  mockGetPayrollCsv,
  mockGetShiftCounts,
  mockGetJournal,
  mockGetBirthdays,
  mockGetBirthdayPreview,
  mockSaveBirthdayRound,
  mockGetCollections,
  mockCreateCollection,
  mockGetCollectionPreview,
  mockSaveCollection,
  mockSendCollection,
  mockSetCollectionClosed,
  mockSetCollectionPaid,
  mockGetCollectionPayments,
  mockSetCollectionPaymentFor,
  mockRemindUnpaid,
  mockDeleteCollection,
  mockGetMyCollections,
  mockGetAdminShortfall,
  mockGetCoverageAcks,
  mockGetTemplateRoles,
  mockGetTemplateQueue,
  mockSetRotationUnit,
  mockSaveTemplateRoles,
  mockSetTemplateChecklists,
  mockSetTemplateCoverage,
  mockSetTemplateReminder,
  mockSetReminderHour,
  mockSetHolidaysAuto,
  mockRefreshHolidays,
  mockSetCalendarDay,
  mockGetRosterCsv,
  mockPreviewRosterImport,
  mockApplyRosterImport,
  mockGetSettings,
  mockSetSwapsLock,
  mockGetNoticePrefs,
  mockSetNoticePref,
  mockSendAnnouncement,
  mockGetAnnouncementRecipients,
  mockGetRecipientGroups,
  mockCreateRecipientGroup,
  mockSaveRecipientGroup,
  mockDeleteRecipientGroup,
  mockGetTeamAudience,
  mockGetPolls,
  mockGetPoll,
  mockCreatePoll,
  mockVotePoll,
  mockClosePoll,
  mockCancelPoll,
  mockRemindPollSilent,
  mockGetFoodPlaces,
  mockSaveFoodPlace,
  mockArchiveFoodPlace,
  mockGetOrders,
  mockGetOrder,
  mockCreateOrder,
  mockAddOrderItem,
  mockSetOrderItemQty,
  mockRemoveOrderItem,
  mockDeclineOrder,
  mockCloseOrder,
  mockCancelOrder,
  mockSetOrderPaid,
  mockSetOrderPaymentFor,
  mockRemindOrderUnpaid,
  mockGetBugReports,
  mockResolveBugReport,
  mockGetSickApprovals,
  mockApproveSickLeave,
  mockRejectSickLeave,
  employeesMock,
} from "./mock";

/**
 * Запись графика: смена, дежурство или (возможно многодневное) отсутствие.
 *
 * Это DTO из контракта плюс одно поле сверху. Раньше форма была объявлена здесь
 * своими словами и успела разойтись с сервером: `unrecognisedCode` значился
 * необязательным, хотя сервер отдаёт его всегда, пусть и `null`.
 */
export type Shift = ScheduleEntryDto & {
  /**
   * Не поле сервера: мини-апп приклеивает имя сам, соединяя записи с ростером
   * из того же ответа `/api/team/schedule` (id -> displayName).
   * Заполняет только `getTeamSchedule`; у `getMyShifts` остаётся `undefined`,
   * потому что там каждая запись и так принадлежит спрашивающему.
   */
  employeeName?: string;
};

export interface TeamEmployee {
  id: number;
  displayName: string;
  rosterOrder: number | null;
  /** The EFFECTIVE value (`shared/access.ts`'s `canSwap`) — always `true` for
   *  an observer even if the underlying flag in the database is off. The
   *  propose-swap candidate list must not offer them, and the "Обменять"
   *  screen shouldn't count them as a duplicate. */
  excludedFromSwaps: boolean;
}

/** Свои смены. `calendar` необязателен: старый сервер его не шлёт, и мини-апп
 *  из кэша тоже не обязан его ждать — пусто значит «ничего не помечать». */
export interface MyShifts {
  shifts: Shift[];
  today: string;
  calendar?: { date: string; kind: "holiday" | "workday"; note: string | null }[];
}

export interface TeamSchedule {
  employees: TeamEmployee[];
  shifts: Shift[];
  /** Праздники и рабочие субботы недели — из того же ответа сервера. */
  calendar: CalendarDayDto[];
}

export interface Me {
  id: number;
  /** «Фамилия Имя» as the roster has it — for lists and columns. */
  displayName: string;
  /** What to greet this person with: their Telegram first name when we know it.
   *  Never derive this from `displayName` — see `addressOf` in @planer/shared. */
  address: string;
  /** What they typed into «Как ко мне обращаться». Null → `address` came from
   *  Telegram or from the roster. */
  preferredName: string | null;
  isAdmin: boolean;
  /** Their own shift-reminder switch. */
  remindersEnabled: boolean;
  /** С какой вкладки открывать приложение. `null` — «Смены», как было всегда. */
  startTab: StartTab | null;
  /** Последний выбранный стиль QR-кода. Необязателен: старый сервер поля не шлёт —
   *  тогда экран открывается на «Классике», как и у того, кто ещё не выбирал. */
  qrStyle?: QrSavedStyle | null;
  /** Admin's global «Обменять» switch — the screen must grey the button out
   *  rather than show it live and get refused on tap. */
  swapsLocked: boolean;
  /** Admin took this person specifically out of swaps — always `true` here for
   *  an observer, even if the underlying flag in the database is off: this is
   *  the EFFECTIVE value (`shared/access.ts`'s `canSwap`), and the UI never has
   *  to know the role exists to grey the «Обменять» button out for one. */
  excludedFromSwaps: boolean;
  /** Роль «Наблюдатель»: смотрит график, ведёт свой (если включил тумблер),
   *  шлёт анонсы — вне раздачи, обменов и передачи смен. См. `access.ts`. */
  isObserver: boolean;
  /** Личный тумблер наблюдателя «Веду свой график сам». У обычного работника
   *  всегда `false` — сервер не читает эту колонку для чужой роли. */
  selfScheduleEnabled: boolean;
  /** Видна ли этому человеку вкладка «Анонс» — `isAdmin || isObserver`
   *  (`canAnnounce` в `access.ts`), уже посчитано сервером, чтобы клиент не
   *  дублировал правило. */
  canAnnounce: boolean;
  /** Часовой пояс команды (IANA) — по нему считаются даты, пришедшие меткой времени.
   *  Необязателен: старый сервер поля не шлёт, тогда считается по поясу устройства. */
  teamTz?: string;
}

export type SwapStatus = "pending" | "accepted" | "declined" | "cancelled" | "expired";

/** Which side of the swap the current user is on. */
export type SwapDirection = "incoming" | "outgoing";

/** Just enough of a shift to render in a swap card — no id, since the two
 * sides of a swap request always resolve back to their own `Shift` via
 * `fromShiftId`/`toShiftId` on the server; the UI only needs to *display* them. */
export interface SwapShiftSummary {
  date: string;
  start: string | null;
  end: string | null;
  title: string | null;
  /** Смена это или дежурство. С 2026-08-10 меняться можно и дежурствами, а
   *  `title` у части записей пуст — тогда назвать вид записи можно только по
   *  категории, и карточка иначе молчала бы именно там, где решение и
   *  принимается. */
  category: Category;
}

/**
 * A swap request enriched for display: shift times and the counterparty's
 * name, framed from the current user's point of view (`yourShift` /
 * `theirShift`) regardless of who initiated it.
 *
 * `GET /api/swaps` returns exactly this enriched shape server-side (it joins
 * shifts + employees). `yourShift`/`theirShift` are `null` only in the edge
 * case where the referenced shift row was deleted after the swap was created.
 */
export interface SwapRequest {
  id: number;
  direction: SwapDirection;
  status: SwapStatus;
  message: string | null;
  createdAt: string;
  counterpartyName: string;
  /** The shift the current user gives up in this swap. */
  yourShift: SwapShiftSummary | null;
  /** The shift the current user receives in exchange. */
  theirShift: SwapShiftSummary | null;
}

export type WeekendSlotStatus = "open" | "assigned" | "closed";

/** A vacant weekend/holiday slot an admin opened for volunteers. */
export interface VacantSlot {
  id: number;
  date: string;
  start: string;
  end: string;
  title: string | null;
  location: string | null;
  note: string | null;
  status: WeekendSlotStatus;
}

/** An open slot: whether the current user raised their hand, and who is already going. */
export interface WeekendSlotView {
  slot: VacantSlot;
  interested: boolean;
  assignees: { employeeId: number; name: string; status: string }[];
}

export type WeekendOfferStatus = "offered" | "confirmed" | "declined";

/** A weekend-work offer addressed to the current user: the slot, and the assignment's state. */
export interface WeekendOffer {
  assignment: { id: number; status: WeekendOfferStatus; hours: number };
  slot: VacantSlot;
}

// --- Admin-only types (the "Админ" tab) --------------------------------------
// Ported verbatim from the desktop console's client (`admin/src/api/client.ts`)
// so the mini-app admin surface speaks the exact same shapes as the web one.

/**
 * Работник — DTO из контракта.
 *
 * Форма была объявлена здесь своими словами; на переезде выяснилось, что три
 * ручки домена её не выполняли — отдавали ряд таблицы и не отдавали `address`,
 * который тут объявлен `string`. Теперь тип один на сервер и на оба фронта.
 */
export type Employee = AdminEmployeeDto;

/** A saved shift preset the add-entry form can offer, with Friday-shortened times. */
/**
 * Пресет смены — форма из контракта, с одним сужением.
 *
 * Поля брались отсюда же до переезда на `@planer/client`, но два из них врали:
 * `fridayStart`/`fridayEnd` объявлялись `string`, а колонка в базе допускает
 * `null` — то есть первый же пресет без пятничных часов уронил бы экран.
 *
 * `accent` наоборот сужен против контракта: сервер отдаёт строку намеренно
 * (новый цвет в базе не должен ронять контракт), а экраны индексируют по нему
 * палитру, и им нужен именно перечислимый тип.
 */
export interface Template extends Omit<TemplateDto, "accent"> {
  accent: TemplateAccent;
}

/** Ответ создания работника: он сам, токен приглашения и готовая ссылка. */
export type CreateEmployeeResult = CreateEmployeeResponse;

/** Body for creating (or patching) a schedule entry — mirrors the server's `createEntrySchema`. */
export interface NewEntryInput {
  date: string;
  category: Category;
  start?: string;
  end?: string;
  /** `null` у правки — «полосы больше нет»: пропущенное поле сервер читает как «не менять». */
  endDate?: string | null;
  templateId?: number;
  /** `null` — запись без человека; у правки так снимается назначенный (пропущенное поле — «не менять»). */
  employeeId?: number | null;
  /** `null` у правки снимает место: пропущенное поле сервер читает как «не менять». */
  location?: string | null;
  /** `null` clears the stored title (e.g. switching a preset shift to custom times). */
  title?: string | null;
}

/**
 * «Расставить с какого по какое» — зеркало `NewEntryRangeInput` консоли.
 *
 * Отдельный вход, а не `NewEntryInput` с двумя датами: у обычной записи
 * `endDate` означает полосу отсутствия, а здесь `to` — «до какого дня
 * расставлять». Одно поле в двух смыслах читалось бы неправильно ровно там, где
 * ошибка дороже всего.
 */
export interface NewEntryRangeInput {
  employeeId: number;
  from: string;
  to: string;
  category: Category;
  start?: string;
  end?: string;
  templateId?: number;
  location?: string | null;
  title?: string | null;
  includeWeekends?: boolean;
  /**
   * Что делать с занятым днём: `fill` пропускает, `rewrite` переписывает.
   *
   * Необязательное, и умолчание на сервере — `fill`: тело без режима шлёт уже
   * выкаченный мини-апп, а молча получить перезапись вместо расстановки — худшее,
   * чем может кончиться эта ручка.
   */
  mode?: EntryRangeMode;
  /**
   * Заменить отпуск, больничный и командировку там, где встанет запись. На
   * сервере умолчание «нет»: молча снести отпуск — худший исход этой ручки.
   */
  replaceAbsences?: boolean;
  /**
   * Заменить только это отсутствие — путь правки одного отпуска. Остальные
   * отсутствия в диапазоне сервер пропустит: форма о них не знает, и срезать
   * их молча значило бы снести отпуск, о котором предпросмотр промолчал.
   */
  replaceAbsenceEntryId?: number;
}

/** Пункт чек-листа. */
export interface ChecklistItem {
  id: number;
  title: string;
  /** Пояснение: как именно проверять. */
  note: string | null;
}

/** Один чек-лист глазами того, кто его сегодня проходит. */
export interface MyChecklistView {
  id: number;
  name: string;
  note: string | null;
  docUrl: string | null;
  /** Имя файла, который бот прислал в чат. Самого файла у мини-аппа нет. */
  docName: string | null;
  items: ChecklistItem[];
  markedItemIds: number[];
}

/**
 * Чек-листы на день.
 *
 * Список, а не один: у человека в день бывают две записи разных видов, и каждая
 * приносит свою процедуру. Пустой — значит сегодня проходить нечего.
 */
export interface MyChecklists {
  date: string;
  checklists: MyChecklistView[];
}

/**
 * Сводка «кто сегодня проходит этот чек-лист и дойдёт ли до него сообщение».
 *
 * Зеркало консольной: вопрос «придёт ли дежурному» задают в том же экране, где
 * список настраивают, и гонять за ответом в браузер незачем.
 */
export interface ChecklistDay {
  date: string;
  people: {
    employeeId: number;
    displayName: string;
    checklistId: number;
    checklistName: string;
    done: number;
    total: number;
    /** Начало смены — момент, в который уходит сообщение. `null` у смены «своим временем». */
    start: string | null;
    delivery: ChecklistDelivery;
    /** Час, в который сообщение ушло, по часам команды. `null` — ещё не уходило. */
    sentAt: string | null;
  }[];
}

/** Чек-лист целиком — для админского экрана. */
export interface Checklist {
  id: number;
  name: string;
  note: string | null;
  docUrl: string | null;
  docName: string | null;
  hasDoc: boolean;
  items: ChecklistItem[];
  templateIds: number[];
}

export interface EntryRangeResult {
  created: Shift[];
  /** Записи, которые перезапись заменила на месте. У расстановки всегда пусто. */
  updated: Shift[];
  skipped: EntryRangeSkip[];
  /** Дни, из которых вырезано отсутствие. Необязательное: сервер до замены его не шлёт. */
  replacedAbsence?: string[];
  notified: NotifyReach;
}

/**
 * Тело самозаписи работника — зеркало `selfEntryBody` из `my-entries.ts`.
 *
 * `employeeId` здесь нет, и это не упущение: сервер берёт его из токена, а
 * поля, которого нет в схеме, не подставишь. Объединение по категории, а не
 * `NewEntryInput`: та принимает `templateId`, `employeeId` и все семь категорий,
 * и любое её будущее расширение молча расширило бы права работника.
 */
export type SelfEntryInput =
  | { category: "sick_leave"; date: string; endDate?: string | null }
  | { category: "offsite"; date: string; start: string; end: string; title: string; location?: string | null }
  // Собственная смена наблюдателя — третья форма, зеркалит `shiftBody` на
  // сервере. Без `title`: смена не мероприятие, называть её нечем и незачем.
  | { category: "shift"; date: string; start: string; end: string; location?: string | null };

/**
 * Смена, оставшаяся без человека из-за больничного, и кому её можно предложить.
 *
 * Кандидатов считает сервер: экран, предлагающий коллегу, которому сервер
 * откажет, — дефект, который человек встречает уже после нажатия.
 */
export interface HandoverDraft {
  id: number;
  /** «Ср 12 авг · 09:00–18:00 · День» — той же функцией, что и во всех письмах. */
  shiftLine: string;
  candidates: { id: number; displayName: string }[];
}

/** До скольких из скольких дошло письмо о правке графика. */
export interface NotifyReach {
  delivered: number;
  intended: number;
}

/** Что настраивается на экране «Настройки»: замок обменов и час напоминаний. */
export interface AdminSettings {
  swapsLocked: boolean;
  /** ISO-строка или null, если тумблер ни разу не трогали. */
  swapsLockUpdatedAt: string | null;
  swapsLockUpdatedBy: string | null;
  /** Во сколько накануне уходят напоминания о завтрашней смене, «ЧЧ:ММ». */
  reminderHour: string;
  reminderHourUpdatedBy: string | null;
  /** Тянет ли бот производственный календарь сам. */
  holidaysAuto: boolean;
  /** Что уже загружено, по годам — для строки «2026: 22 дня, обновлено …». */
  holidays: HolidayYearView[];
}

/** Один загруженный год календаря на экране настроек. */
export interface HolidayYearView {
  year: number;
  refreshedAt: string;
  source: "xmlcalendar" | "bundled";
  days: number;
}

/** Итог кнопки «Обновить сейчас» по одному году. */
export interface HolidayRefreshYear {
  year: number;
  status: "ok" | "missing" | "error" | "bundled";
  added: number;
  removed: number;
}

/** Итог переключения замка: что стало, и какой ценой (кому дошло уведомление). */
export interface SwapLockResult {
  locked: boolean;
  cancelled: number;
  delivered: number;
  intended: number;
}

/** Один вид админского письма и его тумблер — экран «Настройки» → «Что мне писать». */
export interface NoticePref {
  kind: string;
  title: string;
  hint: string;
  enabled: boolean;
}

export interface NoticePrefs {
  kinds: NoticePref[];
}

/** Зеркалит `ANNOUNCEMENT_TEXT_MAX` из `server/src/announcements/announcement-service.ts`.
 *  Не импортируется оттуда: тот модуль тянет `grammy`, серверную зависимость,
 *  которой не место в бандле мини-аппа. Разойдись значения — счётчик соврёт на
 *  пару символов, но 400 всё равно решает сервер; здесь только подсказка. */
export const ANNOUNCEMENT_TEXT_MAX = 2000;

/** Кому уйдёт анонс: вся команда или выбранные id — контракт `POST /api/announcements`. */
export type AnnouncementAudience = "all" | number[];

/**
 * Кому реально ушло и кто не получил ничего — отчёт после отправки.
 *
 * `unreachable` — только активные без Telegram, поимённо: это ныне работающие
 * люди, и админ должен узнать, кто именно не привязан. Архивные — числом в
 * `archivedCount`, без имени: отчёт про рассылку не место, где всплывает, кто
 * из бывших сотрудников был выбран получателем (решение от 2026-09-25).
 */
export interface AnnouncementResult {
  delivered: number;
  intended: number;
  unreachable: string[];
  archivedCount: number;
}

/** Один потенциальный адресат — контракт `GET /api/announcements/recipients`.
 *  Без телефонов и инвайт-токенов: экрану «Анонс» нужны ровно имя и «дойдёт ли». */
// Тип общий с сервером: роль нужна кнопкам «Админам» / «Работникам».
export type { AnnouncementRecipient, RecipientGroupView } from "@planer/shared";

/** Один багрепорт списком — ради этого экрана и заводилась таблица: в чате
 *  сообщение тонет за сутки, здесь остаётся, пока его не отметят «Разобрал». */
export interface BugReportRow {
  id: number;
  authorName: string;
  text: string;
  createdAt: string;
  resolvedAt: string | null;
  resolvedByName: string | null;
}

/** One interested worker for a slot, with their confirmed-this-month count driving the fairness hint. */
export interface SlotInterest {
  employeeId: number;
  name: string;
  confirmedThisMonth: number;
  /** Times they volunteered for a slot that went to someone else — breaks ties in their favour. */
  passedOver: number;
  /** Отпуск/больничный/командировка, накрывающие день слота, или null. Пометка, а
   *  не запрет: назначить можно, но админ должен это видеть. */
  absence: Category | null;
}


/** Someone already put on a slot (a slot can need several people). */
export interface SlotAssignee {
  assignmentId: number;
  employeeId: number;
  name: string;
  status: "offered" | "confirmed";
}

/** An open slot plus its interested workers (ranked fairest-first) and who's already on it. */
export interface AdminSlotView {
  slot: VacantSlot;
  interested: SlotInterest[];
  assignees: SlotAssignee[];
}

export interface NewSlotInput {
  date: string;
  start: string;
  end: string;
  title?: string;
  location?: string;
  note?: string;
}

/** One confirmed weekend-work record for the payroll ledger. */
export interface PayrollRow {
  employeeId: number;
  employeeName: string;
  date: string;
  hours: number;
}

/** A preset plus who may take it and who asked for it. An empty pool means everyone. */
export interface TemplateRolesView {
  templateId: number;
  name: string;
  category: Category;
  accent: TemplateAccent;
  /** Employee ids allowed to take this preset. Empty = everyone. */
  pool: number[];
  /** employeeId -> weight. Present means "asked for this kind". */
  preference: Record<number, number>;
  /** Чек-лист, который проходит дежурный этого вида смены. `null` — никакого. */
  checklistIds: number[];
  /** Норма дня, Пн..Вс: сколько людей нужно. Ноль значит «не считаем». */
  coverage: number[];
  /** «remainder» — вид берёт всех оставшихся, и нормы у него нет по смыслу. */
  fillMode?: "count" | "remainder";
  /** Слать ли напоминание накануне тому, у кого завтра смена этого вида. */
  sendReminder: boolean;
  /** Свой текст напоминания. `null` — стандартная формулировка по типу смены. */
  reminderText: string | null;
}

/** One person's place in the queue for a kind of shift, already worded for display. */
export interface RotationTurnView {
  employeeId: number;
  displayName: string;
  daysSince: number | null;
  /** "Лапин (3 недели назад)" — ready to print. */
  label: string;
}

export interface TemplateQueue {
  templateId: number;
  rotationUnit: "day" | "week";
  asOf: string;
  queue: RotationTurnView[];
}

/** «Кто сколько отдежурил» — тип общий с сервером: форма отчёта живёт в shared. */
export type { ShiftCountsReport, ShiftCountsRow } from "@planer/shared";

/** One line of the «кто когда что менял» history. */
export interface JournalEvent {
  id: number;
  type: string;
  createdAt: string;
  actorName: string | null;
  payload: unknown;
}

export interface JournalPage {
  total: number;
  limit: number;
  offset: number;
  availableTypes: string[];
  /** Everyone who has ever been the actor of an event — only real actors, not the
   *  whole roster — so the person filter offers only people who actually did something. */
  availableActors: { id: number; displayName: string }[];
  events: JournalEvent[];
}

/** Сбор денег: раунд ДР — заводится системой из даты рождения — или сбор,
 *  заведённый админом руками по любому поводу. */
export interface Collection {
  id: number;
  kind: "birthday" | "custom";
  employeeId: number | null;
  year: number | null;
  celebratedOn: string | null;
  title: string | null;
  eventDate: string | null;
  deadline: string | null;
  amountPerPerson: number | null;
  totalGoal: number | null;
  collectUrl: string | null;
  messageText: string | null;
  closedAt: string | null;
  scheduledSendOn: string | null;
  scheduleNotifiedAt: string | null;
  autoSendOn: string | null;
  autoSentAt: string | null;
  sentAt: string | null;
  sentCount: number;
  sendCount: number;
  /** Группа адресатов: null — вся команда. После первой рассылки не меняется. */
  recipientGroupId: number | null;
  createdAt: string;
}

/** Строка списка сборов: сама запись плюс всё, что сервер уже посчитал. */
export interface CollectionRow {
  collection: Collection;
  personName: string | null;
  title: string;
  status: "pending" | "ready" | "sent";
  active: boolean;
}

/** Ровно то, что уйдёт команде, и кому именно — до того, как что-то ушло. */
export interface CollectionPreview {
  id: number;
  kind: "birthday" | "custom";
  title: string;
  personName: string | null;
  employeeId: number | null;
  collectUrl: string | null;
  message: string;
  recipients: { employeeId: number; displayName: string }[];
  /** Имя группы адресатов (и удалённой тоже — блокер называет её по имени); null — вся команда. */
  recipientGroupName: string | null;
  /** Почему рассылка сейчас невозможна, или null, если возможна. */
  blocker: string | null;
  sendCount: number;
  lastSentAt: string | null;
}

/** Всё, что может задать админ при заведении кастомного сбора. */
export interface NewCollectionInput {
  title: string;
  employeeId?: number | null;
  eventDate?: string | null;
  deadline?: string | null;
  amountPerPerson?: number | null;
  totalGoal?: number | null;
  collectUrl?: string | null;
  messageText?: string | null;
  scheduledSendOn?: string | null;
  recipientGroupId?: number | null;
}

/** Правка сбора: отсутствующий ключ значит «оставить как есть».
 *
 *  `autoSendOn` — не поле создания (`NewCollectionInput`): его не задают при
 *  заведении кастомного сбора, только тумблером на уже существующем раунде ДР. */
/**
 * `armAutoSend` — только для раунда дня рождения: «включи автоотправку
 * обратно», без готовой даты. Дату всегда считает сервер по командному «сейчас»
 * (`asOf`) — клиент, вычисливший её сам браузерными часами, однажды поставил
 * бы дату не по той временной зоне (баг из ledger).
 */
export type CollectionPatch = Partial<NewCollectionInput> & { autoSendOn?: string | null; armAutoSend?: boolean };

/** Активный сбор глазами работника — то, что видно во вкладке «Команда». */
export interface WorkerCollection {
  id: number;
  title: string;
  personName: string | null;
  collectUrl: string | null;
  amountPerPerson: number | null;
  totalGoal: number | null;
  deadline: string | null;
  eventDate: string | null;
  /** Своя галочка: «я перевёл». */
  paid: boolean;
  /** «Отметились 7 из 12» — счёт по тем, кому ушла рассылка. */
  paidCount: number;
  recipientCount: number;
}

export interface UpcomingBirthday {
  employeeId: number;
  displayName: string;
  /** "MM-DD" as stored. */
  birthDate: string;
  /** "5 августа". */
  birthDateLabel: string;
  celebratedOn: string;
  daysUntil: number;
  campaign: Collection | null;
}

/**
 * Всё, что нужно при открытии, одним ответом.
 *
 * Не «ещё один способ прочитать то же» — а способ не платить за семь соединений.
 * Мини-апп открывают через облачный релей KeenDNS, у которого измеренное
 * TLS-рукопожатие 1.5–6.8 с на каждое новое соединение и только HTTP/1.1.
 */
export interface Bootstrap {
  me: Me;
  myShifts: MyShifts;
  teamSchedule: TeamSchedule;
  templates: Template[];
  swaps: SwapRequest[];
  weekendSlots: WeekendSlotView[];
  weekendOffers: WeekendOffer[];
}

export interface ApiClient {
  getBootstrap(from: string, to: string): Promise<Bootstrap>;
  getMe(): Promise<Me>;
  /** Turns this person's own shift reminders on or off. */
  setRemindersEnabled(enabled: boolean): Promise<boolean>;
  /** Стартовая вкладка. `null` — вернуть к «Сменам». */
  setStartTab(tab: StartTab | null): Promise<StartTab | null>;
  /** Запомнить форму и цвет QR-кода — ими же бот рисует присланные ссылки. */
  setQrStyle(style: QrSavedStyle): Promise<QrSavedStyle>;
  /** «Прислать мне в бота»: бот присылает картинку в личку. Сервер заодно запоминает стиль. */
  sendQrToMe(text: string, style: QrStyle): Promise<void>;
  /** Тумблер наблюдателя «Веду свой график сам» — 403 у обычного работника,
   *  сервер проверяет `isObserver` сам, экран сюда его и не подпускает. */
  setSelfScheduleEnabled(enabled: boolean): Promise<boolean>;
  /** `null` clears it and hands the greeting back to Telegram's name. */
  setPreferredName(preferredName: string | null): Promise<{ preferredName: string | null; address: string }>;
  /** `null` — подписка выключена. Не приходит в bootstrap намеренно (см.
   *  CalendarSection) — грузится отдельным запросом при открытии раздела. */
  getCalendarLink(): Promise<string | null>;
  /** Заводит новый токен (и для «Подключить», и для «Сменить ссылку») —
   *  старая ссылка после этого отвечает 404. */
  createCalendarLink(): Promise<string>;
  deleteCalendarLink(): Promise<void>;
  getMyShifts(): Promise<MyShifts>;
  getTeamSchedule(from: string, to: string): Promise<TeamSchedule>;
  getSwaps(): Promise<SwapRequest[]>;
  /** `notified` — дошло ли письмо второй стороне (нет Telegram, бот заблокирован → false). */
  proposeSwap(fromShiftId: number, toShiftId: number, message?: string): Promise<SwapRequest & { notified: boolean }>;
  acceptSwap(id: number): Promise<void>;
  declineSwap(id: number): Promise<void>;
  cancelSwap(id: number): Promise<void>;
  /**
   * Больничный или мероприятие себе. Отказ приезжает `Error`'ом с русской фразой
   * правила. Вместе с записью возвращаются смены, оставшиеся без человека, —
   * форма спрашивает про них вторым шагом.
   */
  createSelfEntry(input: SelfEntryInput): Promise<{ entry: Shift; handovers: HandoverDraft[] }>;
  updateSelfEntry(id: number, input: SelfEntryInput): Promise<Shift>;
  deleteSelfEntry(id: number): Promise<void>;
  /** «Предложить Игорю» — адресно одному коллеге. */
  offerHandover(handoverId: number, toEmployeeId: number): Promise<void>;
  /** «Потом» — сразу всем свободным, чтобы смена не осталась молча на больном. */
  skipHandover(handoverId: number): Promise<void>;
  /** Черновики передачи после ОК админа — вход по кнопке из бота. */
  getMyHandoverDrafts(): Promise<HandoverDraft[]>;
  getWeekendSlots(): Promise<WeekendSlotView[]>;
  expressInterest(slotId: number): Promise<void>;
  withdrawInterest(slotId: number): Promise<void>;
  getWeekendOffers(): Promise<WeekendOffer[]>;
  confirmOffer(id: number): Promise<void>;
  declineOffer(id: number): Promise<void>;

  // --- Admin-only (the "Админ" tab) -----------------------------------------
  // Only ever called from `AdminScreen` when `me.isAdmin` is true. The server
  // guards every one of these with `requireAdmin`, so a non-admin session gets
  // a 403 even if the client somehow invoked them.
  getAdminEmployees(): Promise<Employee[]>;
  createEmployee(name: string): Promise<CreateEmployeeResult>;
  archiveEmployee(id: number): Promise<void>;
  restoreEmployee(id: number): Promise<void>;
  setEmployeeAdmin(id: number, isAdmin: boolean): Promise<void>;
  renameEmployee(id: number, displayName: string): Promise<void>;
  setEmployeePreferredName(id: number, preferredName: string | null): Promise<void>;
  /** `null` clears the birthday. */
  setBirthDate(id: number, birthDate: string | null): Promise<void>;
  /** Sets one or both exclusion flags. Turning on `excludedFromSwaps` cancels
   *  this person's open swap requests and notifies them — the caller doesn't
   *  need to do anything else for that to happen. */
  setEmployeeRestrictions(id: number, patch: { excludedFromAssignment?: boolean; excludedFromSwaps?: boolean }): Promise<void>;
  /** Роль «Наблюдатель»: смотрит график, ведёт свой, шлёт анонсы — вне
   *  раздачи, обменов и передачи смен. Снятие роли не переписывает
   *  `excludedFromAssignment`/`excludedFromSwaps` — админ должен видеть, куда
   *  человек вернётся. */
  setEmployeeObserver(id: number, isObserver: boolean): Promise<void>;
  /** Move a worker to `position` (1-based). The server renumbers the rest. */
  reorderEmployee(id: number, position: number): Promise<Employee[]>;
  /** (Re)issue the invite link for a worker who hasn't linked Telegram yet. */
  getEmployeeInvite(id: number, regenerate?: boolean): Promise<{ inviteToken: string; inviteLink: string | null }>;
  unlinkEmployee(id: number): Promise<{ employee: Employee; inviteToken: string; inviteLink: string | null }>;
  getTemplates(): Promise<Template[]>;
  createEntry(input: NewEntryInput): Promise<{ entry: Shift; notified: NotifyReach }>;
  createEntryRange(input: NewEntryRangeInput): Promise<EntryRangeResult>;
  getMyChecklists(date: string): Promise<MyChecklists>;
  markChecklistItem(date: string, itemId: number, done: boolean): Promise<{ checklistId: number; markedItemIds: number[] }>;
  getChecklists(): Promise<Checklist[]>;
  /**
   * Без даты — намеренно: «сегодня» считает сервер по часовому поясу команды.
   * Дата браузера сдвинула бы границу дня у того, кто открыл мини-апп в другом
   * поясе, — и сводка показала бы вчерашних дежурных.
   */
  getChecklistDay(date?: string): Promise<ChecklistDay>;
  createChecklist(name: string): Promise<Checklist>;
  patchChecklist(id: number, patch: { name?: string; note?: string | null; docUrl?: string | null }): Promise<Checklist>;
  deleteChecklist(id: number): Promise<Checklist[]>;
  removeChecklistDoc(id: number): Promise<Checklist>;
  /** Приложить файл инструкции. Второй путь — прислать его боту командой /instruction. */
  uploadChecklistDoc(id: number, file: File): Promise<Checklist>;
  setChecklistTemplates(id: number, templateIds: number[]): Promise<Checklist>;
  addChecklistItem(checklistId: number, title: string): Promise<Checklist>;
  updateChecklistItem(itemId: number, patch: { title?: string; note?: string | null }): Promise<Checklist>;
  removeChecklistItem(itemId: number): Promise<Checklist>;
  /** Переставить пункт на позицию `to` (с нуля) — как в консоли. */
  reorderChecklistItem(itemId: number, to: number): Promise<Checklist>;
  /** Одним запросом вместо цикла — «Заполнить неделю» писала бы письмо на каждый
   *  день иначе. Один POST, одно письмо на человека независимо от числа дней. */
  createEntries(inputs: NewEntryInput[]): Promise<{ created: number; notified: NotifyReach }>;
  updateEntry(id: number, input: NewEntryInput): Promise<{ entry: Shift; notified: NotifyReach }>;
  deleteEntry(id: number): Promise<{ notified: NotifyReach }>;
  getAdminWeekendSlots(): Promise<AdminSlotView[]>;
  /** The slot, plus how many of the team the «нужен человек» broadcast reached —
   *  only people who linked Telegram can be told at all. */
  postSlot(input: NewSlotInput): Promise<VacantSlot & { delivered: number; intended: number }>;
  /** `notified: false` — письмо назначенному не дошло; `undefined` — письма не было (повтор). */
  assignSlot(slotId: number, employeeId: number): Promise<{ notified?: boolean }>;
  unassignSlot(assignmentId: number): Promise<void>;
  /** «Набрали, закрыть»: слот перестаёт принимать «Хочу», назначенные выходят.
   *  `toldOff` — скольким желающим без назначения ушло «уже набрали». */
  closeSlot(slotId: number): Promise<{ toldOff: number }>;
  getPayroll(from: string, to: string): Promise<PayrollRow[]>;
  getPayrollCsv(from: string, to: string): Promise<string>;
  getShiftCounts(from: string, to: string): Promise<ShiftCountsReport>;
  getJournal(params: { types?: string[]; actor?: number; from?: string; to?: string; limit?: number; offset?: number }): Promise<JournalPage>;
  getBirthdays(): Promise<UpcomingBirthday[]>;
  getBirthdayPreview(employeeId: number): Promise<CollectionPreview>;
  /** Сохраняет раунд ДР; на первом сохранении он и заводится. */
  saveBirthdayRound(employeeId: number, patch: CollectionPatch): Promise<Collection>;
  getCollections(): Promise<CollectionRow[]>;
  createCollection(input: NewCollectionInput): Promise<Collection>;
  getCollectionPreview(id: number): Promise<CollectionPreview>;
  saveCollection(id: number, patch: CollectionPatch): Promise<Collection>;
  /** Рассылает команде. Подтверждение — на вызывающем. */
  sendCollection(id: number): Promise<{ delivered: number; intended: number; round: number }>;
  setCollectionClosed(id: number, closed: boolean): Promise<Collection>;
  /** Своя галочка «я перевёл» — вкладка «Команда». */
  setCollectionPaid(id: number, paid: boolean): Promise<{ paid: boolean; paidCount: number; recipientCount: number }>;
  /** Кто отметился, кого ждём — поимённо, только для админа. */
  getCollectionPayments(id: number): Promise<{ rows: PaymentRow[]; paidCount: number; total: number }>;
  /** Галочка за другого: сдавал наличкой в руки. */
  setCollectionPaymentFor(id: number, employeeId: number, paid: boolean): Promise<{ rows: PaymentRow[]; paidCount: number; total: number }>;
  /** Дожим по неотметившимся — письмо уходит только им. */
  remindUnpaid(id: number): Promise<{ delivered: number; intended: number }>;
  deleteCollection(id: number): Promise<void>;
  /** Активные чужие сборы, уже разосланные команде — вкладка «Команда». Не для админов-скринов. */
  getMyCollections(): Promise<WorkerCollection[]>;
  /** Нехватка на 7 дней от сегодня — для метки на вкладке, а не для экрана графика. */
  getAdminShortfall(): Promise<AdminShortfall>;
  /** Даты диапазона (до 31 дня) с отметкой «Знаю про дату» — экран графика считает их закрытыми. */
  getCoverageAcks(from: string, to: string): Promise<CoverageAcks>;
  getTemplateRoles(): Promise<TemplateRolesView[]>;
  getTemplateQueue(templateId: number): Promise<TemplateQueue>;
  setRotationUnit(templateId: number, rotationUnit: "day" | "week"): Promise<void>;
  saveTemplateRoles(templateId: number, pool: number[], preference: Record<number, number>): Promise<void>;
  setTemplateChecklists(templateId: number, checklistIds: readonly number[]): Promise<void>;
  setTemplateCoverage(templateId: number, coverage: number[]): Promise<void>;
  /** Напоминание вида смены: слать ли и каким текстом. `null` — стандартный. */
  setTemplateReminder(templateId: number, sendReminder: boolean, reminderText: string | null): Promise<void>;
  getRosterCsv(from: string, to: string): Promise<string>;
  previewRosterImport(csv: string): Promise<RosterImportPreview>;
  applyRosterImport(csv: string, resolutions: RosterPersonResolution[], overwrite?: boolean): Promise<RosterImportSummary & { notified: NotifyReach }>;
  getSettings(): Promise<AdminSettings>;
  setSwapsLock(locked: boolean): Promise<SwapLockResult>;
  setReminderHour(hour: string): Promise<void>;
  setHolidaysAuto(enabled: boolean): Promise<void>;
  refreshHolidays(): Promise<HolidayRefreshYear[]>;
  /** Ручная отметка дня: выходной, рабочий или «как в календаре» (`null`). */
  setCalendarDay(date: string, kind: "holiday" | "workday" | null, note?: string | null): Promise<CalendarDayMarkResult>;
  getNoticePrefs(): Promise<NoticePrefs>;
  setNoticePref(kind: string, enabled: boolean): Promise<{ kind: string; enabled: boolean }>;
  /** Рассылает произвольный текст команде. Превью — на вызывающем: сервер его
   *  не даёт, текст анонса и так ровно тот, что напечатал админ или наблюдатель. */
  sendAnnouncement(text: string, audience: AnnouncementAudience): Promise<AnnouncementResult>;
  /** Кому уйдёт анонс «всем», глазами того, кто его пишет — для выбора адресатов. */
  getAnnouncementRecipients(): Promise<AnnouncementRecipient[]>;
  /** Группы адресатов: список читает любой вошедший (кнопки выбора в рассылках), правит только админ. */
  getRecipientGroups(): Promise<RecipientGroupView[]>;
  createRecipientGroup(input: { name: string; memberIds: number[] }): Promise<RecipientGroupView>;
  saveRecipientGroup(id: number, patch: { name?: string; memberIds?: number[] }): Promise<RecipientGroupView>;
  deleteRecipientGroup(id: number): Promise<void>;

  // --- Опросы («Заказы и опросы») --------------------------------------------
  /** Адресаты опроса и заказа еды — экран выбора «вся команда / на смене / вручную». */
  getTeamAudience(): Promise<AudienceCandidate[]>;
  /** Опросы: список своих — экран «Заказы и опросы». */
  getPolls(): Promise<PollView[]>;
  /** Один опрос — карточка перечитывает его после отказа действия. */
  getPoll(id: number): Promise<PollView>;
  /** Заводит опрос и сразу шлёт приглашения адресатам. */
  createPoll(input: CreatePollInput): Promise<{ poll: PollView; delivered: number; unreachable: string[]; deliveredToNobody?: boolean }>;
  /** Свой голос — «За» / «Против» / «Воздержался». */
  votePoll(id: number, choice: PollChoice): Promise<PollView>;
  /** «Набрали, закрыть»: приём голосов останавливается, итог уходит всем. */
  closePoll(id: number): Promise<PollView>;
  /** Отменяет опрос без итога — запускающему передумалось. */
  cancelPoll(id: number): Promise<PollView>;
  /** «Напомнить молчащим»: `silent` — знаменатель «D из N», как `unpaid` у заказа. */
  remindPollSilent(id: number): Promise<PollRemindResult>;

  // --- Места и меню («Заказы и опросы») --------------------------------------
  /** Места с меню — общие для всей команды, не только для смотрящего. */
  getFoodPlaces(): Promise<PlaceView[]>;
  /** `id: null` — заводит новое место, иначе правит существующее. */
  saveFoodPlace(id: number | null, input: PlaceInput): Promise<PlaceView>;
  /** Архивирует место — блюда с ним не удаляются, на них ссылаются заказы. */
  archiveFoodPlace(id: number): Promise<void>;

  // --- Заказы еды («Заказы и опросы») -----------------------------------------
  /** Заказы: список своих — экран «Заказы и опросы». */
  getOrders(): Promise<OrderView[]>;
  getOrder(id: number): Promise<OrderView>;
  /** Заводит заказ и сразу шлёт приглашения адресатам. */
  createOrder(input: { placeId: number | null; title?: string | null; allowCustom?: boolean; note: string | null; payHint: string | null; closesAt: string | null; closesTime?: string | null; audience: TeamAudience }): Promise<{ order: OrderView; delivered: number; unreachable: string[]; deliveredToNobody?: boolean }>;
  /** Своя позиция: из меню места или своим блюдом с ценой. */
  addOrderItem(id: number, input: { menuItemId: number } | { name: string; price: number; qty?: number }): Promise<OrderView>;
  setOrderItemQty(id: number, itemId: number, qty: number): Promise<OrderView>;
  removeOrderItem(id: number, itemId: number): Promise<OrderView>;
  /** «Не буду» — снимает свои позиции и отмечает отказ. */
  declineOrder(id: number): Promise<OrderView>;
  /** «Набрали, закрыть»: приём позиций останавливается, всем уходит «сдай». */
  closeOrder(id: number): Promise<OrderView>;
  /** Отменяет заказ без «сдай» — запускающему передумалось. */
  cancelOrder(id: number): Promise<OrderView>;
  /** Своя отметка «Я сдал» — только для того, кто должен. */
  setOrderPaid(id: number, paid: boolean): Promise<OrderView>;
  /** Галочка за другого: наличка в руки, ставит только запускающий/админ. */
  setOrderPaymentFor(id: number, employeeId: number, paid: boolean): Promise<OrderView>;
  /** Дожим по неотметившимся — письмо уходит только должникам. `unpaid` —
   *  знаменатель («D из N»), `unreachable` — кого не достучаться поимённо
   *  (без Telegram или бот заблокирован); может быть непустым даже при
   *  `delivered > 0`. */
  remindOrderUnpaid(id: number): Promise<{ delivered: number; unpaid: number; unreachable: string[] }>;

  getBugReports(status: "open" | "all"): Promise<BugReportRow[]>;
  /** Переключатель, а не одноразовое действие — как «Собрали, закрыть» у сборов. */
  resolveBugReport(id: number, resolved: boolean): Promise<{ id: number; resolvedAt: string | null }>;
  /** Больничные работников, ждущие ОК любого админа. */
  getSickApprovals(): Promise<SickApprovalRow[]>;
  /** 409 с текстом «Уже подтвердил(а) …», если другой админ успел раньше. */
  approveSickLeave(id: number): Promise<void>;
  /** Запись удаляется, работнику уходит письмо. */
  rejectSickLeave(id: number): Promise<void>;
}

/** One row of the uploaded file, and the active worker whose name matches it exactly. */
export interface RosterImportPerson {
  csvName: string;
  suggestedEmployeeId: number | null;
}

export interface RosterUnknownCell {
  name: string;
  date: string;
  code: string;
}

export interface RosterImportPreview {
  from: string;
  to: string;
  entryCount: number;
  people: RosterImportPerson[];
  unknowns: RosterUnknownCell[];
  /** Ready-made Russian naming the exact cells, or null when the file read cleanly.
   *  Unreadable cells are a warning, not a refusal — they import marked «?». */
  unknownsMessage: string | null;
  /** Cells written as '?': entries the matrix can't express, which the import leaves alone. */
  preservedCount: number;
  /** What the period already holds — non-zero means applying needs `overwrite`. */
  existingCount: number;
}

export type RosterPersonResolution =
  | { csvName: string; action: "create" }
  | { csvName: string; action: "rename"; employeeId: number };

export interface RosterImportSummary {
  employeesRenamed: number;
  employeesCreated: number;
  entriesInserted: number;
  entriesDeleted: number;
  cellsPreserved: number;
  /** Pending swaps this import invalidated — people had open requests on entries
   *  the file replaced, and were told so. */
  swapsExpired: number;
  unknowns: RosterUnknownCell[];
}

/** Exact shape of a `GET /api/swaps` row (server-enriched). `counterpartyName`
 * can be `null` if the counterparty employee row is gone; the client falls
 * back to a generic label so the UI's non-nullable `counterpartyName` holds. */
interface RawEnrichedSwap {
  id: number;
  status: SwapStatus;
  message: string | null;
  createdAt: string;
  direction: SwapDirection;
  counterpartyName: string | null;
  yourShift: SwapShiftSummary | null;
  theirShift: SwapShiftSummary | null;
}

interface SwapsResponse {
  swaps: RawEnrichedSwap[];
}

/** `POST /api/swaps` only echoes back the raw inserted row; the id is all this client needs from it. */
interface CreateSwapResponse {
  notified?: boolean;
  request: { id: number };
}

function toSwapRequest(raw: RawEnrichedSwap): SwapRequest {
  return {
    id: raw.id,
    direction: raw.direction,
    status: raw.status,
    message: raw.message,
    createdAt: raw.createdAt,
    counterpartyName: raw.counterpartyName ?? "Коллега",
    yourShift: raw.yourShift,
    theirShift: raw.theirShift,
  };
}

const API_BASE: string = import.meta.env.VITE_API_BASE ?? "";

let tokenPromise: Promise<string> | null = null;


/**
 * Сетевой сбой — это не ответ сервера, а его отсутствие: `fetch` бросает
 * `TypeError: Failed to fetch` (в Chrome) или «NetworkError…» (в Firefox), и
 * именно эта английская строка доезжала до человека — она кладётся в
 * `Error.message`, а экраны показывают его как есть. Повод дёрнуть эту ветку
 * будничный: рестарт сервера при выкладке или лифт с плохим интернетом.
 *
 * То же правило, что у `refusalText`: то, что читает человек, пишется
 * по-русски. Ответ сервера с кодом мы не трогаем — у него свои переводы.
 */
export const OFFLINE_MESSAGE = "Нет связи с сервером — проверь интернет и попробуй ещё раз.";

/**
 * Что сказать, когда сервер не принял пропуск.
 *
 * Починить его на месте клиент не может: `initData` приезжает с запуском вебвью
 * и больше не обновляется — SDK достаёт launch-параметры из хеша URL, а если их
 * там нет, то из sessionStorage той же сессии. Значит единственный выход —
 * открыть мини-апп заново, чтобы Telegram подписал новый пропуск. Раньше здесь
 * стояло «Auth failed with status 401»: ни причины, ни выхода, ни по-русски.
 */
export const AUTH_EXPIRED_MESSAGE = "Вход устарел. Закрой мини-апп и открой заново кнопкой «Меню» в чате с ботом.";

/**
 * Человека не привязали к сотруднику — переоткрытие этого не исправит.
 *
 * Сервер отвечает 403 `not_registered`, когда telegram id открывшего не найден
 * ни у одного сотрудника (или у архивного). Раньше на этом месте стояло
 * «сервер ответил 403. Попробуй ещё раз.» — совет, который не помогает никогда,
 * а человек в ответ жмёт кнопку по десять раз и решает, что бот сломан.
 */
export const NOT_REGISTERED_MESSAGE =
  "Твой Telegram ещё не привязан к сотруднику. Напиши админу — он пришлёт ссылку-приглашение.";

/** 429: счётчик сбрасывается временем, а не повторным нажатием. */
export const TOO_MANY_MESSAGE = "Слишком много запросов подряд. Подожди минуту и открой заново.";

/**
 * Запуск, в котором пропуска нет вовсе, — это не «пропуск устарел».
 *
 * Telegram документированно не кладёт `initData`, если мини-апп открыт из
 * кнопки ОБЫЧНОЙ клавиатуры. У части команды в чате до сих пор висит старая
 * раскладка, где «📋 Мои смены» была именно такой кнопкой: Telegram держит
 * reply-клавиатуру, пока бот не пришлёт новую, а тап по web_app-кнопке боту
 * ничего не шлёт — значит повода прислать новую у бота не возникает никогда.
 * Человек жмёт ту же на вид кнопку, что и коллега, и у него не работает.
 *
 * «Переоткрой» ему бесполезно: сколько ни жми ту же кнопку, подписи не
 * появится. Работают ровно два выхода, оба здесь и названы.
 */
export const NO_LAUNCH_DATA_MESSAGE =
  "Эта кнопка не передаёт вход в приложение. Открой мини-апп кнопкой «Меню» слева от поля ввода — " +
  "или отправь боту /start, он обновит кнопки.";

/** Что сказать на неуспешный ответ `/api/auth`. Разные беды — разные слова. */
export function refusalText(status: number, hadInitData = true): string {
  if (status === 401) return hadInitData ? AUTH_EXPIRED_MESSAGE : NO_LAUNCH_DATA_MESSAGE;
  if (status === 403) return NOT_REGISTERED_MESSAGE;
  if (status === 429) return TOO_MANY_MESSAGE;
  return `Не удалось войти: сервер ответил ${status}. Попробуй ещё раз.`;
}

async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch {
    throw new Error(OFFLINE_MESSAGE);
  }
}

// Срок относится и к чтению тела: fetch завершается сразу после заголовков,
// а релей может перестать передавать данные уже после них.
async function withOpeningDeadline<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    return await run(controller.signal);
  } catch (error) {
    if (controller.signal.aborted) throw new Error(OFFLINE_MESSAGE);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function requestToken(): Promise<string> {
  // Пропуск берётся `readInitData`, а не напрямую у SDK: на клиентах старше
  // Bot API 7.10 строгий разбор SDK падает целиком и не отдаёт ничего — см.
  // `init-data.ts`. Сервер проверяет подпись сам и в тех же полях не нуждается.
  // Пустая строка всё равно отправляется: сервер запишет отказ в лог вместе с
  // устройством, и станет видно, что человек упирается в мёртвую кнопку.
  const initData = readInitData();
  return withOpeningDeadline(async (signal) => {
    const res = await apiFetch(`${API_BASE}/api/auth`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ initData }),
      signal,
    });
    if (!res.ok) throw new Error(refusalText(res.status, initData.length > 0));
    const body = (await res.json()) as { token: string };
    return body.token;
  });
}

/**
 * Кеширует пропуск — но только удачный.
 *
 * `??=` запоминал и отклонённую обещалку тоже: один споткнувшийся запрос на
 * входе (лифт, рестарт сервера при выкладке) — и каждый следующий вызов
 * получал ту же ошибку, ни разу не попробовав заново. Человеку это выглядело
 * как «приложение сломалось насовсем».
 */
function authToken(): Promise<string> {
  tokenPromise ??= requestToken().catch((error: unknown) => {
    tokenPromise = null;
    throw error;
  });
  return tokenPromise;
}

/**
 * Запрос с пропуском, с одной повторной попыткой на 401.
 *
 * JWT живёт шесть часов, вебвью Telegram — дольше. Без этой повторной попытки
 * мини-апп после шести часов отвечал английским «Request to /api/me failed with
 * status 401» на каждое действие и не оживал уже никогда: токен сброшен не был,
 * новый никто не просил. Ради этой самой переавторизации окно `initData` и
 * растянули до суток — осталось её позвать.
 */
async function authorizedFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const send = async (token: string) =>
    apiFetch(`${API_BASE}${path}`, {
      ...init,
      headers: { ...init.headers, Authorization: `Bearer ${token}` },
    });

  const res = await send(await authToken());
  if (res.status !== 401) return res;

  tokenPromise = null;
  return send(await authToken());
}

/**
 * Тот же токен, но в виде, который понимает общий транспорт из `@planer/client`.
 *
 * Логика входа не переписана: `restoreInitData` + `initDataRaw` остались в
 * `requestToken` выше. Новое здесь только `clear` — до переезда мини-апп не
 * сбрасывал протухший токен вообще, и после 401 продолжал ходить с ним же.
 */
const tokenSource = {
  get: authToken,
  clear: () => {
    tokenPromise = null;
  },
};

const transport = createTransport({
  baseUrl: API_BASE,
  tokenSource,
  authExpiredMessage: AUTH_EXPIRED_MESSAGE,
});
const readApi = createReadApi(transport);
const employeesApi = createEmployeesApi(transport);

/**
 * Приклеивает имя работника к записи, соединяя её с ростером из того же ответа.
 *
 * Живёт здесь, а не в моке и не на сервере, по двум причинам. Сервер имени не
 * отдаёт — записи и ростер приезжают одним ответом, и join дешевле повторения
 * имени в каждой строке. А мок раньше запекал имя в фикстуру, из-за чего
 * dev-путь и живой путь расходились ровно тем полем, которого в контракте нет.
 * Теперь оба зовут это.
 */
function withEmployeeNames(schedule: TeamScheduleResponse): TeamSchedule {
  const nameById = new Map(schedule.employees.map((employee) => [employee.id, employee.displayName]));
  return {
    employees: schedule.employees,
    calendar: schedule.calendar,
    shifts: schedule.shifts.map((shift) => ({
      ...shift,
      employeeName: shift.employeeId != null ? nameById.get(shift.employeeId) : undefined,
    })),
  };
}

async function authorizedGet<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await authorizedFetch(path, init);
  if (!res.ok) throw new Error(await errorMessage(res));
  return (await res.json()) as T;
}

/** Reads `{error}` off a non-2xx JSON response, falling back to a generic message. */
async function errorMessage(res: Response): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  // Запасной текст по-русски: английская машинная строка доезжала до человека
  // как есть — экраны показывают `Error.message` без перевода.
  return body.error ?? `Не удалось выполнить запрос: сервер ответил ${res.status}.`;
}

async function authorizedPostJson<T>(path: string, payload: unknown): Promise<T> {
  const res = await authorizedFetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await errorMessage(res));
  return (await res.json()) as T;
}

/** A `{ok: true}`-shaped POST with no body (accept/decline/cancel). */
async function authorizedPostAction(path: string): Promise<void> {
  const res = await authorizedFetch(path, { method: "POST" });
  if (!res.ok) throw new Error(await errorMessage(res));
}

async function authorizedPatchJson<T>(path: string, payload: unknown): Promise<T> {
  const res = await authorizedFetch(path, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await errorMessage(res));
  return (await res.json()) as T;
}

async function authorizedPutJson<T>(path: string, payload: unknown): Promise<T> {
  const res = await authorizedFetch(path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await errorMessage(res));
  return (await res.json()) as T;
}

async function authorizedDelete<T>(path: string): Promise<T> {
  const res = await authorizedFetch(path, { method: "DELETE" });
  if (!res.ok) throw new Error(await errorMessage(res));
  return (await res.json()) as T;
}

/** Fetches and maps `GET /api/swaps` to the enriched UI shape. Shared by
 * `getSwaps` and `proposeSwap` (the latter re-fetches to get the freshly
 * created request's enriched view, since `POST /api/swaps` only echoes the raw row). */
async function fetchSwaps(): Promise<SwapRequest[]> {
  const { swaps } = await authorizedGet<SwapsResponse>("/api/swaps");
  return swaps.map(toSwapRequest);
}

export const realClient: ApiClient = {
  async getBootstrap(from, to) {
    const raw = await withOpeningDeadline((signal) => authorizedGet<{
      me: Me;
      myShifts: MyShifts;
      teamSchedule: TeamSchedule;
      templates: { templates: Template[] };
      swaps: { swaps: RawEnrichedSwap[] };
      weekendSlots: { slots: WeekendSlotView[] };
      weekendOffers: { offers: WeekendOffer[] };
    }>(`/api/bootstrap?from=${from}&to=${to}`, { signal }));
    // Части приходят в тех же обёртках, что у одиночных ручек, — распаковка
    // здесь, чтобы экраны видели ровно те же формы, что и раньше.
    return {
      me: raw.me,
      myShifts: raw.myShifts,
      teamSchedule: raw.teamSchedule,
      templates: raw.templates.templates,
      swaps: raw.swaps.swaps.map(toSwapRequest),
      weekendSlots: raw.weekendSlots.slots,
      weekendOffers: raw.weekendOffers.offers,
    };
  },

  getMe: () => authorizedGet<Me>("/api/me"),

  async setRemindersEnabled(enabled) {
    const res = await authorizedPatchJson<{ remindersEnabled: boolean }>("/api/me/settings", { remindersEnabled: enabled });
    return res.remindersEnabled;
  },

  async setStartTab(tab) {
    // Ответ маршрута — общий для всех личных настроек, и вкладки в нём нет: 200
    // и есть подтверждение, а отказ (вкладка не по роли) прилетел бы `Error`'ом.
    await authorizedPatchJson("/api/me/settings", { startTab: tab });
    return tab;
  },

  async setQrStyle(style) {
    // Подпись относится к одному коду, поэтому её не сохраняем как настройку.
    const { shape, color, logo } = style;
    const { qrStyle } = await authorizedPutJson<{ qrStyle: QrSavedStyle }>("/api/my/qr-style", { shape, color, logo });
    return qrStyle;
  },

  async sendQrToMe(text, style) {
    await authorizedPostJson<{ ok: true }>("/api/my/qr", { text, style });
  },

  async setSelfScheduleEnabled(enabled) {
    // `/api/me/settings` эхает обратно `remindersEnabled`/`preferredName`/`address`
    // — общий ответ на три разных поля, и `selfScheduleEnabled` среди них нет.
    // 200 здесь и есть подтверждение: отказ (не наблюдатель) пришёл бы `Error`'ом
    // из `authorizedPatchJson`, и до `return` дело не дошло бы.
    await authorizedPatchJson("/api/me/settings", { selfScheduleEnabled: enabled });
    return enabled;
  },

  setPreferredName: (preferredName) =>
    authorizedPatchJson<{ preferredName: string | null; address: string }>("/api/me/settings", { preferredName }),

  async getCalendarLink() {
    const { url } = await authorizedGet<{ url: string | null }>("/api/me/calendar");
    return url;
  },

  async createCalendarLink() {
    const { url } = await authorizedPostJson<{ url: string }>("/api/me/calendar", {});
    return url;
  },

  async deleteCalendarLink() {
    await authorizedDelete("/api/me/calendar");
  },

  // `from` не передаётся намеренно: сервер сам возьмёт сегодняшний день команды.
  getMyShifts: () => readApi.getMyShifts(),

  getTeamSchedule: async (from, to) => withEmployeeNames(await readApi.getTeamSchedule(from, to)),

  getSwaps: () => fetchSwaps(),

  async proposeSwap(fromShiftId, toShiftId, message) {
    const { request, notified } = await authorizedPostJson<CreateSwapResponse>("/api/swaps", {
      fromShiftId,
      toShiftId,
      message,
    });
    const swaps = await fetchSwaps();
    const created = swaps.find((s) => s.id === request.id);
    if (!created) throw new Error("Created swap request not found in /api/swaps response");
    // Старый сервер поля не знает — тогда не пугаем «не дошло».
    return { ...created, notified: notified ?? true };
  },

  acceptSwap: (id) => authorizedPostAction(`/api/swaps/${id}/accept`),
  declineSwap: (id) => authorizedPostAction(`/api/swaps/${id}/decline`),
  cancelSwap: (id) => authorizedPostAction(`/api/swaps/${id}/cancel`),

  async createSelfEntry(input) {
    const res = await authorizedPostJson<{ entry: Shift; handovers?: HandoverDraft[] }>("/api/my/entries", input);
    return { entry: res.entry, handovers: res.handovers ?? [] };
  },
  async offerHandover(handoverId, toEmployeeId) {
    await authorizedPostJson(`/api/my/handovers/${handoverId}/offer`, { toEmployeeId });
  },
  async getMyHandoverDrafts() {
    return (await authorizedGet<{ drafts: HandoverDraft[] }>("/api/my/handovers/drafts")).drafts;
  },
  async skipHandover(handoverId) {
    await authorizedPostJson(`/api/my/handovers/${handoverId}/skip`, {});
  },
  async updateSelfEntry(id, input) {
    const { entry } = await authorizedPatchJson<{ entry: Shift }>(`/api/my/entries/${id}`, input);
    return entry;
  },
  async deleteSelfEntry(id) {
    await authorizedDelete<{ ok: true }>(`/api/my/entries/${id}`);
  },

  async getWeekendSlots() {
    const { slots } = await authorizedGet<{ slots: WeekendSlotView[] }>("/api/weekend/slots");
    return slots;
  },
  expressInterest: (slotId) => authorizedPostAction(`/api/weekend/slots/${slotId}/interest`),
  withdrawInterest: async (slotId) => {
    await authorizedDelete(`/api/weekend/slots/${slotId}/interest`);
  },
  async getWeekendOffers() {
    const { offers } = await authorizedGet<{ offers: WeekendOffer[] }>("/api/weekend/offers");
    return offers;
  },
  confirmOffer: (id) => authorizedPostAction(`/api/weekend/offers/${id}/confirm`),
  declineOffer: (id) => authorizedPostAction(`/api/weekend/offers/${id}/decline`),

  // --- Admin-only ------------------------------------------------------------
  ...employeesApi,

  // `accent` сужается здесь: сервер типизирует его строкой, палитра экранов —
  // перечислением. Незнакомый цвет рисуется запасным, см. `categories.ts`.
  getTemplates: () => readApi.getTemplates() as Promise<Template[]>,

  createEntry: (input) => authorizedPostJson<{ entry: Shift; notified: NotifyReach }>("/api/admin/entries", input),

  createEntryRange: (input) => authorizedPostJson<EntryRangeResult>("/api/admin/entries/range", input),

  getMyChecklists: (date) => authorizedGet<MyChecklists>(`/api/my/checklist?date=${date}`),
  markChecklistItem: (date, itemId, done) =>
    authorizedPostJson<{ checklistId: number; markedItemIds: number[] }>("/api/my/checklist/mark", { date, itemId, done }),
  getChecklists: () => authorizedGet<{ checklists: Checklist[] }>("/api/admin/checklists").then((r) => r.checklists),
  getChecklistDay: (date) => authorizedGet<ChecklistDay>(`/api/admin/checklist/day${date ? `?date=${date}` : ""}`),
  createChecklist: (name) =>
    authorizedPostJson<{ checklist: Checklist }>("/api/admin/checklists", { name }).then((r) => r.checklist),
  patchChecklist: (id, patch) =>
    authorizedPatchJson<{ checklist: Checklist }>(`/api/admin/checklists/${id}`, patch).then((r) => r.checklist),
  deleteChecklist: (id) =>
    authorizedDelete<{ checklists: Checklist[] }>(`/api/admin/checklists/${id}`).then((r) => r.checklists),
  removeChecklistDoc: (id) =>
    authorizedDelete<{ checklist: Checklist }>(`/api/admin/checklists/${id}/doc`).then((r) => r.checklist),
  uploadChecklistDoc: async (id, file) => {
    const form = new FormData();
    form.append("file", file);
    // Без заголовка Content-Type: его ставит браузер вместе с boundary, и
    // заданный руками ломает разбор multipart на сервере. Через
    // `authorizedFetch`, как всё остальное: мимо него протухший токен давал
    // «Не удалось приложить файл» до перезапуска мини-аппа.
    const res = await authorizedFetch(`/api/admin/checklists/${id}/doc`, { method: "POST", body: form });
    if (!res.ok) {
      throw new Error(res.status === 413 ? "Файл больше 5 МБ — выбери поменьше" : "Не удалось приложить файл");
    }
    return (await res.json()).checklist as Checklist;
  },
  setChecklistTemplates: (id, templateIds) =>
    authorizedPutJson<{ checklist: Checklist }>(`/api/admin/checklists/${id}/templates`, { templateIds }).then((r) => r.checklist),
  addChecklistItem: (checklistId, title) =>
    authorizedPostJson<{ checklist: Checklist }>(`/api/admin/checklists/${checklistId}/items`, { title }).then((r) => r.checklist),
  updateChecklistItem: (itemId, patch) =>
    authorizedPatchJson<{ checklist: Checklist }>(`/api/admin/checklist/items/${itemId}`, patch).then((r) => r.checklist),
  removeChecklistItem: (itemId) =>
    authorizedDelete<{ checklist: Checklist }>(`/api/admin/checklist/items/${itemId}`).then((r) => r.checklist),
  reorderChecklistItem: (itemId, to) =>
    authorizedPostJson<{ checklist: Checklist }>(`/api/admin/checklist/items/${itemId}/order`, { to }).then((r) => r.checklist),
  createEntries: (inputs) =>
    authorizedPostJson<{ created: number; notified: NotifyReach }>("/api/admin/entries/bulk", { entries: inputs }),
  updateEntry: (id, input) =>
    authorizedPatchJson<{ entry: Shift; notified: NotifyReach }>(`/api/admin/entries/${id}`, input),
  deleteEntry: (id) => authorizedDelete<{ notified: NotifyReach }>(`/api/admin/entries/${id}`),


  async getAdminWeekendSlots() {
    const { slots } = await authorizedGet<{ slots: AdminSlotView[] }>("/api/admin/weekend/slots");
    return slots;
  },
  async postSlot(input) {
    const { slot, delivered, intended } = await authorizedPostJson<{ slot: VacantSlot; delivered: number; intended: number }>(
      "/api/admin/weekend/slots",
      input,
    );
    return { ...slot, delivered, intended };
  },
  async assignSlot(slotId, employeeId) {
    const res = await authorizedPostJson<{ notified?: boolean }>(`/api/admin/weekend/slots/${slotId}/assign`, { employeeId });
    return { notified: res?.notified };
  },
  async unassignSlot(assignmentId) {
    await authorizedPostJson(`/api/admin/weekend/assignments/${assignmentId}/unassign`, {});
  },
  async closeSlot(slotId) {
    const { toldOff } = await authorizedPostJson<{ ok: boolean; toldOff: number }>(`/api/admin/weekend/slots/${slotId}/close`, {});
    return { toldOff };
  },

  async getPayroll(from, to) {
    const q = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
    const { rows } = await authorizedGet<{ rows: PayrollRow[] }>(`/api/admin/weekend/payroll?${q}`);
    return rows;
  },
  async getPayrollCsv(from, to) {
    // Unlike every other admin call this returns raw CSV text, not JSON — the
    // screen wraps it in a Blob + download link (see `AdminWeekendScreen`).
    const q = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
    const res = await authorizedFetch(`/api/admin/weekend/payroll.csv?${q}`);
    if (!res.ok) throw new Error(await errorMessage(res));
    return res.text();
  },

  getShiftCounts(from, to) {
    const q = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
    return authorizedGet<ShiftCountsReport>(`/api/admin/reports/shift-counts?${q}`);
  },

  getJournal(params) {
    const q = new URLSearchParams();
    if (params.types?.length) q.set("types", params.types.join(","));
    if (params.actor != null) q.set("actor", String(params.actor));
    if (params.from) q.set("from", params.from);
    if (params.to) q.set("to", params.to);
    q.set("limit", String(params.limit ?? 30));
    q.set("offset", String(params.offset ?? 0));
    return authorizedGet<JournalPage>(`/api/admin/journal?${q.toString()}`);
  },

  async getBirthdays() {
    const { birthdays } = await authorizedGet<{ birthdays: UpcomingBirthday[] }>("/api/admin/birthdays");
    return birthdays;
  },

  getBirthdayPreview(employeeId) {
    return authorizedGet<CollectionPreview>(`/api/admin/birthdays/${employeeId}/preview`);
  },

  async saveBirthdayRound(employeeId, patch) {
    const { collection } = await authorizedPutJson<{ collection: Collection }>(`/api/admin/birthdays/${employeeId}`, patch);
    return collection;
  },

  async getCollections() {
    const { collections } = await authorizedGet<{ collections: CollectionRow[] }>("/api/admin/collections");
    return collections;
  },

  async createCollection(input) {
    const { collection } = await authorizedPostJson<{ collection: Collection }>("/api/admin/collections", input);
    return collection;
  },

  getCollectionPreview(id) {
    return authorizedGet<CollectionPreview>(`/api/admin/collections/${id}/preview`);
  },

  async saveCollection(id, patch) {
    const { collection } = await authorizedPutJson<{ collection: Collection }>(`/api/admin/collections/${id}`, patch);
    return collection;
  },

  sendCollection(id) {
    // `confirm: true` — сервер не примет рассылку без него, и это осознанно:
    // это единственный вызов, который пишет сразу всем коллегам.
    return authorizedPostJson<{ delivered: number; intended: number; round: number }>(
      `/api/admin/collections/${id}/send`, { confirm: true });
  },

  setCollectionPaid(id, paid) {
    return authorizedPostJson<{ paid: boolean; paidCount: number; recipientCount: number }>(
      `/api/collections/${id}/paid`, { paid });
  },

  getCollectionPayments(id) {
    return authorizedGet<{ rows: PaymentRow[]; paidCount: number; total: number }>(
      `/api/admin/collections/${id}/payments`);
  },

  setCollectionPaymentFor(id, employeeId, paid) {
    return authorizedPostJson<{ rows: PaymentRow[]; paidCount: number; total: number }>(
      `/api/admin/collections/${id}/payments/${employeeId}`, { paid });
  },

  remindUnpaid(id) {
    // `confirm: true` — как у `sendCollection`: сервер без него не примет, и это
    // осознанно, вызов пишет живым людям.
    return authorizedPostJson<{ delivered: number; intended: number }>(
      `/api/admin/collections/${id}/remind-unpaid`, { confirm: true });
  },

  async setCollectionClosed(id, closed) {
    const { collection } = await authorizedPostJson<{ collection: Collection }>(
      `/api/admin/collections/${id}/close`, { closed });
    return collection;
  },

  async deleteCollection(id) {
    await authorizedDelete(`/api/admin/collections/${id}`);
  },

  async getMyCollections() {
    const { collections } = await authorizedGet<{ collections: WorkerCollection[] }>("/api/collections");
    return collections;
  },

  getTemplateQueue(templateId) {
    return authorizedGet<TemplateQueue>(`/api/admin/templates/${templateId}/queue`);
  },

  getAdminShortfall() {
    return authorizedGet<AdminShortfall>("/api/admin/shortfall");
  },

  getCoverageAcks(from, to) {
    return authorizedGet<CoverageAcks>(`/api/admin/coverage-acks?from=${from}&to=${to}`);
  },

  async getTemplateRoles() {
    const { templates } = await authorizedGet<{ templates: TemplateRolesView[] }>("/api/admin/templates/roles");
    return templates;
  },

  async setRotationUnit(templateId, rotationUnit) {
    const res = await authorizedFetch(`/api/admin/templates/${templateId}/rotation`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rotationUnit }),
    });
    if (!res.ok) throw new Error(await errorMessage(res));
  },

  async saveTemplateRoles(templateId, pool, preference) {
    const res = await authorizedFetch(`/api/admin/templates/${templateId}/roles`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pool, preference }),
    });
    if (!res.ok) throw new Error(await errorMessage(res));
  },

  async setTemplateChecklists(templateId, checklistIds) {
    await authorizedPutJson(`/api/admin/templates/${templateId}/checklist`, { checklistIds: [...checklistIds] });
  },

  async setTemplateCoverage(templateId, coverage) {
    await authorizedPutJson(`/api/admin/templates/${templateId}/coverage`, { coverage });
  },

  async setTemplateReminder(templateId, sendReminder, reminderText) {
    await authorizedPutJson(`/api/admin/templates/${templateId}/reminder`, { sendReminder, reminderText });
  },

  async getRosterCsv(from, to) {
    const q = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
    const res = await authorizedFetch(`/api/admin/roster.csv?${q}`);
    if (!res.ok) throw new Error(await errorMessage(res));
    return res.text();
  },

  previewRosterImport: (csv) =>
    authorizedPostJson<RosterImportPreview>("/api/admin/roster/import/preview", { csv }),

  async applyRosterImport(csv, resolutions, overwrite = false) {
    const { summary, notified } = await authorizedPostJson<{ summary: RosterImportSummary; notified: NotifyReach }>(
      "/api/admin/roster/import/apply",
      { csv, resolutions, overwrite },
    );
    return { ...summary, notified };
  },

  getSettings: () => authorizedGet<AdminSettings>("/api/admin/settings"),
  setSwapsLock: (locked) => authorizedPutJson<SwapLockResult>("/api/admin/settings/swaps-lock", { locked }),
  async setReminderHour(hour) {
    await authorizedPutJson("/api/admin/settings/reminder-hour", { hour });
  },
  async setHolidaysAuto(enabled) {
    await authorizedPutJson("/api/admin/settings/holidays-auto", { enabled });
  },
  async refreshHolidays() {
    const { years } = await authorizedPostJson<{ years: HolidayRefreshYear[] }>("/api/admin/holidays/refresh", {});
    return years;
  },
  async setCalendarDay(date, kind, note = null) {
    // Снятая отметка приходит тем же телом с `kind: null` — сервер отвечает
    // про день после снятия: календарный праздник, если он под отметкой был,
    // иначе пустые поля.
    const row = await authorizedPutJson<{
      date: string;
      kind: "holiday" | "workday" | null;
      note: string | null;
      source: "auto" | "manual" | null;
      weekendLeftovers: number;
    }>(`/api/admin/calendar/${date}`, { kind, note });
    const day = row.kind === null || row.source === null ? null : { date: row.date, kind: row.kind, note: row.note, source: row.source };
    return { day, weekendLeftovers: row.weekendLeftovers };
  },
  getNoticePrefs: () => authorizedGet<NoticePrefs>("/api/me/notifications"),
  setNoticePref: (kind, enabled) =>
    authorizedPatchJson<{ kind: string; enabled: boolean }>("/api/me/notifications", { kind, enabled }),
  sendAnnouncement: (text, audience) =>
    authorizedPostJson<AnnouncementResult>("/api/announcements", { text, audience }),
  getRecipientGroups: () =>
    authorizedGet<{ groups: RecipientGroupView[] }>("/api/recipient-groups").then((r) => r.groups),
  createRecipientGroup: (input) =>
    authorizedPostJson<{ group: RecipientGroupView }>("/api/admin/recipient-groups", input).then((r) => r.group),
  saveRecipientGroup: (id, patch) =>
    authorizedPutJson<{ group: RecipientGroupView }>(`/api/admin/recipient-groups/${id}`, patch).then((r) => r.group),
  deleteRecipientGroup: async (id) => {
    await authorizedDelete<{ ok: true }>(`/api/admin/recipient-groups/${id}`);
  },
  async getAnnouncementRecipients() {
    const { recipients } = await authorizedGet<{ recipients: AnnouncementRecipient[] }>("/api/announcements/recipients");
    return recipients;
  },

  async getTeamAudience() {
    const { candidates } = await authorizedGet<{ candidates: AudienceCandidate[] }>("/api/team-audience");
    return candidates;
  },
  async getPolls() {
    const { polls } = await authorizedGet<{ polls: PollView[] }>("/api/polls");
    return polls;
  },
  async getPoll(id) {
    return (await authorizedGet<{ poll: PollView }>(`/api/polls/${id}`)).poll;
  },
  createPoll: (input) =>
    authorizedPostJson<{ poll: PollView; delivered: number; unreachable: string[]; deliveredToNobody?: boolean }>("/api/polls", input),
  async votePoll(id, choice) {
    return (await authorizedPostJson<{ poll: PollView }>(`/api/polls/${id}/vote`, { choice })).poll;
  },
  async closePoll(id) {
    return (await authorizedPostJson<{ poll: PollView }>(`/api/polls/${id}/close`, {})).poll;
  },
  async cancelPoll(id) {
    return (await authorizedPostJson<{ poll: PollView }>(`/api/polls/${id}/cancel`, {})).poll;
  },
  remindPollSilent(id) {
    return authorizedPostJson<PollRemindResult>(`/api/polls/${id}/remind`, {});
  },

  async getFoodPlaces() {
    return (await authorizedGet<{ places: PlaceView[] }>("/api/food-places")).places;
  },
  async saveFoodPlace(id, input) {
    const res = id == null
      ? await authorizedPostJson<{ place: PlaceView }>("/api/food-places", input)
      : await authorizedPutJson<{ place: PlaceView }>(`/api/food-places/${id}`, input);
    return res.place;
  },
  async archiveFoodPlace(id) {
    await authorizedDelete<{ ok: true }>(`/api/food-places/${id}`);
  },

  async getOrders() {
    return (await authorizedGet<{ orders: OrderView[] }>("/api/orders")).orders;
  },
  async getOrder(id) {
    return (await authorizedGet<{ order: OrderView }>(`/api/orders/${id}`)).order;
  },
  createOrder: (input) =>
    authorizedPostJson<{ order: OrderView; delivered: number; unreachable: string[]; deliveredToNobody?: boolean }>("/api/orders", input),
  async addOrderItem(id, input) {
    return (await authorizedPostJson<{ order: OrderView }>(`/api/orders/${id}/items`, input)).order;
  },
  async setOrderItemQty(id, itemId, qty) {
    return (await authorizedPatchJson<{ order: OrderView }>(`/api/orders/${id}/items/${itemId}`, { qty })).order;
  },
  async removeOrderItem(id, itemId) {
    return (await authorizedDelete<{ order: OrderView }>(`/api/orders/${id}/items/${itemId}`)).order;
  },
  async declineOrder(id) {
    return (await authorizedPostJson<{ order: OrderView }>(`/api/orders/${id}/decline`, {})).order;
  },
  async closeOrder(id) {
    return (await authorizedPostJson<{ order: OrderView }>(`/api/orders/${id}/close`, {})).order;
  },
  async cancelOrder(id) {
    return (await authorizedPostJson<{ order: OrderView }>(`/api/orders/${id}/cancel`, {})).order;
  },
  async setOrderPaid(id, paid) {
    return (await authorizedPostJson<{ order: OrderView }>(`/api/orders/${id}/paid`, { paid })).order;
  },
  async setOrderPaymentFor(id, employeeId, paid) {
    return (await authorizedPostJson<{ order: OrderView }>(`/api/orders/${id}/payments/${employeeId}`, { paid })).order;
  },
  remindOrderUnpaid(id) {
    return authorizedPostJson<{ delivered: number; unpaid: number; unreachable: string[] }>(`/api/orders/${id}/remind`, {});
  },

  async getBugReports(status) {
    const { reports } = await authorizedGet<{ reports: BugReportRow[] }>(`/api/admin/bug-reports?status=${status}`);
    return reports;
  },
  resolveBugReport: (id, resolved) =>
    authorizedPostJson<{ id: number; resolvedAt: string | null }>(`/api/admin/bug-reports/${id}/resolve`, { resolved }),
  async getSickApprovals() {
    const { approvals } = await authorizedGet<{ approvals: SickApprovalRow[] }>("/api/admin/sick-approvals");
    return approvals;
  },
  async approveSickLeave(id) {
    await authorizedPostJson(`/api/admin/sick-approvals/${id}/approve`, {});
  },
  async rejectSickLeave(id) {
    await authorizedPostJson(`/api/admin/sick-approvals/${id}/reject`, {});
  },
};

// Функцией, а не готовым объектом: в боевой сборке `import.meta.env.DEV` равен false и
// вызова нет, значит сборщик выбрасывает всю функцию вместе с моками. Объект со
// спредом (`...employeesMock`) он выбросить не мог — чтение свойств считал эффектом.
const createDevClient = (): ApiClient => ({
  async getBootstrap(from, to) {
    // Через СВОИ ЖЕ методы, а не напрямую в мок-функции. Иначе подмена одной
    // ручки (`vi.spyOn(apiClient, "getMyShifts")`) перестаёт влиять на старт, и
    // экранные тесты начинают видеть данные дев-ростера вместо своей фикстуры —
    // ровно это и случилось на четырёх тестах, когда старт стал одним запросом.
    const [me, myShifts, teamSchedule, templates, swaps, weekendSlots, weekendOffers] = await Promise.all([
      this.getMe(), this.getMyShifts(), this.getTeamSchedule(from, to), this.getTemplates(),
      this.getSwaps(), this.getWeekendSlots(), this.getWeekendOffers(),
    ]);
    return { me, myShifts, teamSchedule, templates, swaps, weekendSlots, weekendOffers };
  },

  getMe: () => mockGetMe(),
  setRemindersEnabled: (enabled) => mockSetRemindersEnabled(enabled),
  setStartTab: (tab) => mockSetStartTab(tab),
  setQrStyle: (style) => mockSetQrStyle(style),
  sendQrToMe: (text, style) => mockSendQrToMe(text, style),
  setSelfScheduleEnabled: (enabled) => mockSetSelfScheduleEnabled(enabled),
  setPreferredName: (preferredName) => mockSetPreferredName(preferredName),
  getCalendarLink: () => mockGetCalendarLink(),
  createCalendarLink: () => mockCreateCalendarLink(),
  deleteCalendarLink: () => mockDeleteCalendarLink(),
  getMyShifts: () => mockGetMyShifts(),
  getTeamSchedule: async (from, to) => withEmployeeNames(await mockGetTeamSchedule(from, to)),
  getSwaps: () => mockGetSwaps(),
  proposeSwap: async (fromShiftId, toShiftId, message) => ({ ...(await mockProposeSwap(fromShiftId, toShiftId, message)), notified: true }),
  acceptSwap: (id) => mockAcceptSwap(id),
  declineSwap: (id) => mockDeclineSwap(id),
  cancelSwap: (id) => mockCancelSwap(id),
  createSelfEntry: (input) => mockCreateSelfEntry(input),
  updateSelfEntry: (id, input) => mockUpdateSelfEntry(id, input),
  deleteSelfEntry: (id) => mockDeleteSelfEntry(id),
  offerHandover: (handoverId, toEmployeeId) => mockOfferHandover(handoverId, toEmployeeId),
  skipHandover: (handoverId) => mockSkipHandover(handoverId),
  getMyHandoverDrafts: () => mockGetMyHandoverDrafts(),
  getWeekendSlots: () => mockGetWeekendSlots(),
  expressInterest: (slotId) => mockExpressInterest(slotId),
  withdrawInterest: (slotId) => mockWithdrawInterest(slotId),
  getWeekendOffers: () => mockGetWeekendOffers(),
  confirmOffer: (id) => mockConfirmOffer(id),
  declineOffer: (id) => mockDeclineOffer(id),

  ...employeesMock,
  getTemplates: () => mockGetTemplates(),
  createEntry: (input) => mockCreateEntry(input),
  createEntryRange: (input) => mockCreateEntryRange(input),
  getMyChecklists: (date) => mockGetMyChecklists(date),
  markChecklistItem: (date, itemId, done) => mockMarkChecklistItem(date, itemId, done),
  getChecklists: () => mockGetChecklists(),
  getChecklistDay: (date) => mockGetChecklistDay(date),
  createChecklist: (name) => mockCreateChecklist(name),
  patchChecklist: (id, patch) => mockPatchChecklist(id, patch),
  deleteChecklist: (id) => mockDeleteChecklist(id),
  removeChecklistDoc: (id) => mockRemoveChecklistDoc(id),
  uploadChecklistDoc: (id, file) => mockUploadChecklistDoc(id, file),
  setChecklistTemplates: (id, templateIds) => mockSetChecklistTemplates(id, templateIds),
  addChecklistItem: (checklistId, title) => mockAddChecklistItem(checklistId, title),
  updateChecklistItem: (itemId, patch) => mockUpdateChecklistItem(itemId, patch),
  removeChecklistItem: (itemId) => mockRemoveChecklistItem(itemId),
  reorderChecklistItem: (itemId, to) => mockReorderChecklistItem(itemId, to),
  createEntries: (inputs) => mockCreateEntries(inputs),
  updateEntry: (id, input) => mockUpdateEntry(id, input),
  deleteEntry: (id) => mockDeleteEntry(id),
  getAdminWeekendSlots: () => mockGetAdminWeekendSlots(),
  postSlot: (input) => mockPostSlot(input),
  assignSlot: async (slotId, employeeId) => {
    await mockAssignSlot(slotId, employeeId);
    return { notified: true };
  },
  unassignSlot: (assignmentId) => mockUnassignSlot(assignmentId),
  closeSlot: (slotId) => mockCloseSlot(slotId),
  getPayroll: (from, to) => mockGetPayroll(from, to),
  getPayrollCsv: (from, to) => mockGetPayrollCsv(from, to),
  getShiftCounts: (from, to) => mockGetShiftCounts(from, to),
  getJournal: (params) => mockGetJournal(params),
  getBirthdays: () => mockGetBirthdays(),
  getBirthdayPreview: (employeeId) => mockGetBirthdayPreview(employeeId),
  saveBirthdayRound: (employeeId, patch) => mockSaveBirthdayRound(employeeId, patch),
  getCollections: () => mockGetCollections(),
  createCollection: (input) => mockCreateCollection(input),
  getCollectionPreview: (id) => mockGetCollectionPreview(id),
  saveCollection: (id, patch) => mockSaveCollection(id, patch),
  sendCollection: (id) => mockSendCollection(id),
  setCollectionClosed: (id, closed) => mockSetCollectionClosed(id, closed),
  setCollectionPaid: (id, paid) => mockSetCollectionPaid(id, paid),
  getCollectionPayments: (id) => mockGetCollectionPayments(id),
  setCollectionPaymentFor: (id, employeeId, paid) => mockSetCollectionPaymentFor(id, employeeId, paid),
  remindUnpaid: (id) => mockRemindUnpaid(id),
  deleteCollection: (id) => mockDeleteCollection(id),
  getMyCollections: () => mockGetMyCollections(),
  getAdminShortfall: () => mockGetAdminShortfall(),
  getCoverageAcks: (from, to) => mockGetCoverageAcks(from, to),
  getTemplateRoles: () => mockGetTemplateRoles(),
  getTemplateQueue: (templateId) => mockGetTemplateQueue(templateId),
  setRotationUnit: (templateId, unit) => mockSetRotationUnit(templateId, unit),
  saveTemplateRoles: (templateId, pool, preference) => mockSaveTemplateRoles(templateId, pool, preference),
  setTemplateChecklists: (templateId, checklistIds) => mockSetTemplateChecklists(templateId, checklistIds),
  setTemplateCoverage: (templateId, coverage) => mockSetTemplateCoverage(templateId, coverage),
  setTemplateReminder: (templateId, sendReminder, reminderText) => mockSetTemplateReminder(templateId, sendReminder, reminderText),
  getRosterCsv: (from, to) => mockGetRosterCsv(from, to),
  previewRosterImport: (csv) => mockPreviewRosterImport(csv),
  applyRosterImport: (csv, resolutions, overwrite) => mockApplyRosterImport(csv, resolutions, overwrite),
  getSettings: () => mockGetSettings(),
  setSwapsLock: (locked) => mockSetSwapsLock(locked),
  setReminderHour: (hour) => mockSetReminderHour(hour),
  setHolidaysAuto: (enabled) => mockSetHolidaysAuto(enabled),
  refreshHolidays: () => mockRefreshHolidays(),
  setCalendarDay: (date, kind, note) => mockSetCalendarDay(date, kind, note ?? null),
  getNoticePrefs: () => mockGetNoticePrefs(),
  setNoticePref: (kind, enabled) => mockSetNoticePref(kind, enabled),
  sendAnnouncement: (text, audience) => mockSendAnnouncement(text, audience),
  getAnnouncementRecipients: () => mockGetAnnouncementRecipients(),
  getRecipientGroups: () => mockGetRecipientGroups(),
  createRecipientGroup: (input) => mockCreateRecipientGroup(input),
  saveRecipientGroup: (id, patch) => mockSaveRecipientGroup(id, patch),
  deleteRecipientGroup: (id) => mockDeleteRecipientGroup(id),
  getTeamAudience: () => mockGetTeamAudience(),
  getPolls: () => mockGetPolls(),
  getPoll: (id) => mockGetPoll(id),
  createPoll: (input) => mockCreatePoll(input),
  votePoll: (id, choice) => mockVotePoll(id, choice),
  closePoll: (id) => mockClosePoll(id),
  cancelPoll: (id) => mockCancelPoll(id),
  remindPollSilent: (id) => mockRemindPollSilent(id),
  getFoodPlaces: () => mockGetFoodPlaces(),
  saveFoodPlace: (id, input) => mockSaveFoodPlace(id, input),
  archiveFoodPlace: (id) => mockArchiveFoodPlace(id),
  getOrders: () => mockGetOrders(),
  getOrder: (id) => mockGetOrder(id),
  createOrder: (input) => mockCreateOrder(input),
  addOrderItem: (id, input) => mockAddOrderItem(id, input),
  setOrderItemQty: (id, itemId, qty) => mockSetOrderItemQty(id, itemId, qty),
  removeOrderItem: (id, itemId) => mockRemoveOrderItem(id, itemId),
  declineOrder: (id) => mockDeclineOrder(id),
  closeOrder: (id) => mockCloseOrder(id),
  cancelOrder: (id) => mockCancelOrder(id),
  setOrderPaid: (id, paid) => mockSetOrderPaid(id, paid),
  setOrderPaymentFor: (id, employeeId, paid) => mockSetOrderPaymentFor(id, employeeId, paid),
  remindOrderUnpaid: (id) => mockRemindOrderUnpaid(id),
  getBugReports: (status) => mockGetBugReports(status),
  resolveBugReport: (id, resolved) => mockResolveBugReport(id, resolved),
  getSickApprovals: () => mockGetSickApprovals(),
  approveSickLeave: (id) => mockApproveSickLeave(id),
  rejectSickLeave: (id) => mockRejectSickLeave(id),
});

/**
 * In dev, short-circuits to realistic mock data so the app renders with no
 * backend running. In production, authenticates via Telegram initData and
 * talks to the real API at `VITE_API_BASE`.
 */
export const apiClient: ApiClient = import.meta.env.DEV ? createDevClient() : realClient;
