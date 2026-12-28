import { initDataRaw, restoreInitData } from "@telegram-apps/sdk-react";
import { AuthRequiredError, OFFLINE_MESSAGE, createEmployeesApi, createReadApi, createTransport } from "@planer/client";
export type { CalendarDayDto, CalendarDayMarkResult };

import type { AnnouncementRecipient, RecipientGroupView, SickApprovalRow } from "@planer/shared";
// Опросы, заказы еды и места — те же ответы и правила, что у мини-аппа (спека
// 2026-10-06): типы общие из shared, чтобы две морды не разошлись в форме.
import type {
  AudienceCandidate, CreatePollInput, FoodSendReport, OrderRemindResult, OrderView, PlaceInput, PlaceView, PollChoice, PollRemindResult, PollView, TeamAudience,
} from "@planer/shared";
export type {
  AudienceCandidate, FoodSendReport, OrderRemindResult, OrderView, PlaceInput, PlaceView, PollChoice, PollRemindResult, PollView, TeamAudience,
} from "@planer/shared";
export type { SickApprovalRow } from "@planer/shared";
import type { ShiftCountsReport, AdminShortfall, CoverageAcks } from "@planer/shared";
import type {
  AdminEmployeeDto,
  ChecklistDelivery,
  CreateEmployeeResponse,
  EntryCategory,
  EntryRangeSkip,
  EntryRangeMode,
  PaymentRow,
  ScheduleEntryDto,
  TemplateAccent,
  TemplateDto,
  CalendarDayDto,
  CalendarDayMarkResult,
} from "@planer/shared";
// Реэкспорт, а не копия: строка списка отметок описана в shared, потому что её
// одинаково читают сервер и оба админских экрана.
export type { PaymentRow };
import {
  employeesMock,
  mockCreateEntry,
  mockCreateEntryRange,
  mockCreateEntries,
  mockGetChecklists,
  mockCreateChecklist,
  mockPatchChecklist,
  mockDeleteChecklist,
  mockSetChecklistTemplates,
  mockAddChecklistItem,
  mockUpdateChecklistItem,
  mockRemoveChecklistDoc,
  mockUploadChecklistDoc,
  mockRemoveChecklistItem,
  mockReorderChecklistItem,
  mockGetChecklistDay,
  mockUpdateEntry,
  mockDeleteEntry,
  mockGetEvents,
  mockGetTeamSchedule,
  mockGetDayCalendar,
  mockGetTemplates,
  mockGetWeekendSlots,
  mockPostSlot,
  mockAssignSlot,
  mockUnassignSlot,
  mockCloseSlot,
  mockGetPayroll,
  mockGetPayrollCsv,
  mockGetRosterCsv,
  mockGetShiftCounts,
  mockGetShiftCountsCsv,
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
  mockPreviewRosterImport,
  mockApplyRosterImport,
  mockGetSettings,
  mockSetSwapsLock,
  mockSetHolidaysAuto,
  mockRefreshHolidays,
  mockSetCalendarDay,
  mockGetNoticePrefs,
  mockSetNoticePref,
  foodMock,
  mockGetAnnouncementRecipients,
  mockGetRecipientGroups,
  mockCreateRecipientGroup,
  mockSaveRecipientGroup,
  mockDeleteRecipientGroup,
  mockSendAnnouncement,
  mockGetBugReports,
  mockResolveBugReport,
  mockGetSickApprovals,
  mockApproveSickLeave,
  mockRejectSickLeave,
} from "./mock";

/**
 * Работник — DTO из контракта.
 *
 * Форма была объявлена здесь своими словами и не знала `preferredName`, хотя
 * сервер его отдаёт. Теперь тип один на сервер и на оба фронта, и консоль, как
 * и мини-апп, показывает и правит обращение в карточке работника.
 */
export type Employee = AdminEmployeeDto;

/** A single scheduled entry: a work shift, duty, or a (possibly multi-day) absence. */
/**
 * Запись графика — DTO из контракта.
 *
 * Форма была объявлена здесь своими словами и успела разойтись с сервером:
 * `unrecognisedCode` значился необязательным, хотя сервер отдаёт его всегда,
 * пусть и `null`. `location` тут не было вовсе — см. находку в ledger.
 */
export type Shift = ScheduleEntryDto;

/** A saved preset the add-panel can offer, with Friday-shortened times. */
/**
 * Пресет смены — форма из контракта, с одним сужением.
 *
 * `sortOrder` в контракте есть, а здесь его раньше не было: консоль поле не
 * читает, порядок ей приходит уже отсортированным (`repo/templates.ts` — 
 * `orderBy(sortOrder)`). Теперь оно просто есть и остаётся непрочитанным.
 *
 * `accent` наоборот сужен против контракта: сервер отдаёт строку намеренно
 * (новый цвет в базе не должен ронять контракт), а палитре нужен перечислимый тип.
 */
export interface Template extends Omit<TemplateDto, "accent"> {
  accent: TemplateAccent;
}

/**
 * Строка ленты «События» — сырое событие журнала плюс уже посчитанное «когда».
 *
 * Словами его называет `describeAuditEvent` из `@planer/shared` в самой ленте, а
 * не этот слой: своя форматилка здесь уже была и умела ровно один тип, которого
 * в `AUDIT_TYPES` не существует, — все остальные события печатались сырым типом
 * из базы. Один описатель на журнал и на ленту закрывает этот способ разъехаться.
 *
 * `timeLabel` считается тут, потому что он относительный («14 минут назад») и
 * зависит от момента запроса, а не от события.
 */
export interface FeedEvent {
  id: number;
  type: string;
  payload: unknown;
  /** Кто это сделал, или null у события бота — лента подписывает такое «система». */
  actorName: string | null;
  /** Human-readable relative/absolute time, e.g. "2 часа назад". */
  timeLabel: string;
}

/** Ответ создания работника: он сам, токен приглашения и готовая ссылка. */
export type CreateEmployeeResult = CreateEmployeeResponse;

export interface NewEntryInput {
  date: string;
  category: EntryCategory;
  start?: string;
  end?: string;
  /** `null` у правки — «полосы больше нет»: пропущенное поле сервер читает как «не менять». */
  endDate?: string | null;
  templateId?: number;
  /** `null` — запись без человека («— не назначен —»); у правки так же снимается назначенный. */
  employeeId?: number | null;
  location?: string | null;
  /** `null` clears the stored title (e.g. switching a preset shift to custom times). */
  title?: string | null;
}

/**
 * «Расставить с какого по какое».
 *
 * Отдельный вход, а не `NewEntryInput` с двумя датами: у обычной записи
 * `endDate` означает полосу отсутствия, а здесь `to` — «до какого дня
 * расставлять». Одно поле в двух смыслах читалось бы неправильно ровно там,
 * где ошибка дороже всего.
 */
export interface NewEntryRangeInput {
  employeeId: number;
  from: string;
  to: string;
  category: EntryCategory;
  start?: string;
  end?: string;
  templateId?: number;
  location?: string | null;
  title?: string | null;
  /** Брать ли субботу и воскресенье. К «Работе в выходной» не относится — у неё своё правило. */
  includeWeekends?: boolean;
  /**
   * Что делать с занятым днём: `fill` пропускает, `rewrite` переписывает.
   *
   * Необязательное, и умолчание на сервере — `fill`: тело без режима шлёт уже
   * выкаченная консоль, а молча получить перезапись вместо расстановки — худшее,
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

export interface EntryRangeResult {
  created: Shift[];
  /** Записи, которые перезапись заменила на месте. У расстановки всегда пусто. */
  updated: Shift[];
  skipped: EntryRangeSkip[];
  /** Дни, из которых вырезано отсутствие. Необязательное: сервер до замены его не шлёт. */
  replacedAbsence?: string[];
  notified: NotifyReach;
}

/** Пункт чек-листа. */
export interface ChecklistItem {
  id: number;
  title: string;
  /** Пояснение: как именно проверять. */
  note: string | null;
}

/**
 * Чек-лист целиком: имя, инструкция, пункты и виды смен, которые его проходят.
 *
 * Именованный, а не единственный: у дежурного с семи и у дежурного с восьми
 * проверки разные. «Скоп смен» — это `templateIds`.
 *
 * `hasDoc` вместо идентификатора файла: тот — ключ к файлу в Telegram, консоли
 * он не нужен, а наружу отдавать ключи незачем.
 */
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

/** Сводка «кто сегодня какой чек-лист проходит, дойдёт ли до него сообщение и сколько отмечено». */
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

export type WeekendSlotStatus = "open" | "assigned" | "closed";

/** A vacant weekend/holiday slot opened for volunteers. */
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

/** Один багрепорт списком — контракт `GET /api/admin/bug-reports`. Форма
 *  скопирована из `miniapp/src/api/client.ts` дословно: два разных DTO под
 *  одну серверную ручку разъехались бы и остались незамеченными. */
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
  absence: EntryCategory | null;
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

/** One confirmed weekend-work record for payroll. */
export interface PayrollRow {
  employeeId: number;
  employeeName: string;
  date: string;
  hours: number;
}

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
  /** Cells the file marks '?': real entries the CSV can't express, which the import
   *  steps around instead of recreating (weekend work, one-off custom times). */
  preservedCount: number;
  /** How many entries the period already holds. Non-zero means applying needs `overwrite`. */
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

/** A preset plus who may take it and who asked for it. An empty pool means everyone. */
export interface TemplateRolesView {
  templateId: number;
  name: string;
  category: EntryCategory;
  accent: TemplateAccent;
  /** Employee ids allowed to take this preset. Empty = everyone. */
  pool: number[];
  /** employeeId -> weight. Present means "asked for this kind". */
  preference: Record<number, number>;
  /** Чек-лист, который проходит дежурный этого вида смены. `null` — никакого. */
  checklistIds: number[];
  /** Слать ли напоминание накануне тому, у кого завтра смена этого вида. */
  sendReminder: boolean;
  /** Свой текст напоминания. `null` — стандартная формулировка по типу смены. */
  reminderText: string | null;
  /** Норма дня, Пн..Вс: сколько людей нужно. Ноль значит «не считаем». */
  coverage: number[];
  /** «remainder» — вид берёт всех оставшихся, и нормы у него нет по смыслу. */
  fillMode?: "count" | "remainder";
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
  /** Only the types actually present in the log, so the filter offers real options. */
  availableTypes: string[];
  /** Only the people who actually authored a logged event — not the whole roster. */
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

/** Правка сбора: отсутствующий ключ значит «оставить как есть». */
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

/** До скольких из скольких дошло письмо о правке графика. */
export interface NotifyReach {
  delivered: number;
  intended: number;
}

/** Состояние общего замка обменов сменами — экран «Настройки». */
export interface AdminSettings {
  swapsLocked: boolean;
  /** Во сколько накануне уходят напоминания о завтрашней смене, «ЧЧ:ММ». */
  reminderHour: string;
  reminderHourUpdatedBy: string | null;
  /** ISO-строка или null, если тумблер ни разу не трогали. */
  swapsLockUpdatedAt: string | null;
  swapsLockUpdatedBy: string | null;
  /** Тянет ли бот производственный календарь сам. */
  holidaysAuto: boolean;
  /** Что уже загружено, по годам — для строки «2026: 22 дн., обновлено …». */
  holidays: HolidayYearView[];
}

/** Один загруженный год календаря на экране настроек. Зеркало мини-аппа. */
export interface HolidayYearView {
  year: number;
  refreshedAt: string;
  source: "xmlcalendar" | "bundled";
  days: number;
}

/** Один вид админского письма и его тумблер — «Настройки» → «Что мне писать». */
export interface NoticePref {
  kind: string;
  title: string;
  hint: string;
  enabled: boolean;
}

export interface NoticePrefs {
  kinds: NoticePref[];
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

/** Зеркалит `ANNOUNCEMENT_TEXT_MAX` из `server/src/announcements/announcement-service.ts`.
 *  Не импортируется оттуда: тот модуль тянет `grammy`, серверную зависимость, которой
 *  не место в бандле консоли. Разойдись значения — счётчик соврёт на пару символов,
 *  но 400 всё равно решает сервер; здесь только подсказка. Само число и это же
 *  рассуждение уже есть в `miniapp/src/api/client.ts` — константа не общая (нет в
 *  `@planer/shared`), поэтому продублирована так же, как её продублировал мини-апп. */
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
 *  Без телефонов и инвайт-токенов: экрану «Анонсы» нужны ровно имя и «дойдёт ли». */
// Тип общий с сервером: роль нужна кнопкам «Админам» / «Работникам».
export type { AnnouncementRecipient, RecipientGroupView } from "@planer/shared";

/**
 * Кто вошёл в консоль — ровно столько, сколько нужно подписи в сайдбаре.
 *
 * Консоль этого не спрашивала вовсе и подписывалась ПЕРВЫМ активным админом из
 * ростера: при двух админах в футере стояло чужое имя. Ручка `/api/me` на
 * сервере была всё это время, ей пользовался только мини-апп.
 */
export interface Viewer {
  id: number;
  displayName: string;
  address: string;
  /** Командная дата сервера (`YYYY-MM-DD`). Необязательна: старый сервер поля не шлёт —
   *  тогда консоль считает «сегодня» по часам браузера, как раньше. */
  teamToday?: string;
  /** Часовой пояс команды (IANA), там же. */
  teamTz?: string;
}

export interface ApiClient {
  getMe(): Promise<Viewer>;
  getEmployees(): Promise<Employee[]>;
  getTeamSchedule(from: string, to: string): Promise<Shift[]>;
  /** Праздники и рабочие субботы недели — из того же ответа, что и записи. */
  getDayCalendar(from: string, to: string): Promise<CalendarDayDto[]>;
  getTemplates(): Promise<Template[]>;
  getEvents(): Promise<FeedEvent[]>;
  createEntry(input: NewEntryInput): Promise<{ entry: Shift; notified: NotifyReach }>;
  createEntryRange(input: NewEntryRangeInput): Promise<EntryRangeResult>;
  /** Одним запросом вместо цикла — «Заполнить неделю» писала бы письмо на каждый
   *  день иначе. Один POST, одно письмо на человека независимо от числа дней. */
  createEntries(inputs: NewEntryInput[]): Promise<{ created: number; notified: NotifyReach }>;
  getChecklists(): Promise<Checklist[]>;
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
  reorderChecklistItem(itemId: number, to: number): Promise<Checklist>;
  getChecklistDay(date: string): Promise<ChecklistDay>;
  updateEntry(id: number, input: NewEntryInput): Promise<{ entry: Shift; notified: NotifyReach }>;
  deleteEntry(id: number): Promise<{ notified: NotifyReach }>;
  createEmployee(name: string): Promise<CreateEmployeeResult>;
  archiveEmployee(id: number): Promise<void>;
  restoreEmployee(id: number): Promise<void>;
  setEmployeeAdmin(id: number, isAdmin: boolean): Promise<void>;
  renameEmployee(id: number, displayName: string): Promise<void>;
  /** Как бот зовёт человека. `null` — снова «по умолчанию» (`addressOf`). */
  setEmployeePreferredName(id: number, preferredName: string | null): Promise<void>;
  /** `null` clears the birthday. */
  setBirthDate(id: number, birthDate: string | null): Promise<void>;
  /** Sets one or both exclusion flags. Turning on `excludedFromSwaps` cancels
   *  this person's open swap requests and notifies them — the caller doesn't
   *  need to do anything else for that to happen. */
  setEmployeeRestrictions(id: number, patch: { excludedFromAssignment?: boolean; excludedFromSwaps?: boolean }): Promise<void>;
  /** Роль «Наблюдатель»: смотрит график, ведёт свой (если включил тумблер), шлёт
   *  анонсы — вне раздачи, обменов и передачи смен. Снятие роли не трогает
   *  `excludedFrom*` выше — они остаются такими же, как были до неё. */
  setEmployeeObserver(id: number, isObserver: boolean): Promise<void>;
  /** Move a worker to `position` (1-based). The server renumbers the rest. */
  reorderEmployee(id: number, position: number): Promise<Employee[]>;
  /** (Re)issue the invite link for a worker who hasn't linked Telegram yet. */
  getEmployeeInvite(id: number, regenerate?: boolean): Promise<{ inviteToken: string; inviteLink: string | null }>;
  unlinkEmployee(id: number): Promise<{ employee: Employee; inviteToken: string; inviteLink: string | null }>;
  getWeekendSlots(): Promise<AdminSlotView[]>;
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
  getRosterCsv(from: string, to: string): Promise<string>;
  getShiftCounts(from: string, to: string): Promise<ShiftCountsReport>;
  getShiftCountsCsv(from: string, to: string): Promise<string>;
  getJournal(params: { types?: string[]; actor?: number; from?: string; to?: string; limit?: number; offset?: number }): Promise<JournalPage>;
  /**
   * `asOf` — командная дата, которой сервер посчитал список (`teamNow`, если
   * консоль не передала свою). Экран берёт её вместо часов браузера для всего,
   * что зависит от «сегодня» в этих карточках — баг из ledger: админ в другом
   * часовом поясе видел статусы и минимум даты по своим часам, а не по команде.
   */
  getBirthdays(): Promise<{ asOf: string; birthdays: UpcomingBirthday[] }>;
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
  previewRosterImport(csv: string): Promise<RosterImportPreview>;
  applyRosterImport(csv: string, resolutions: RosterPersonResolution[], overwrite?: boolean): Promise<RosterImportSummary & { notified: NotifyReach }>;
  getSettings(): Promise<AdminSettings>;
  setSwapsLock(locked: boolean): Promise<SwapLockResult>;
  setReminderHour(hour: string): Promise<void>;
  setHolidaysAuto(enabled: boolean): Promise<void>;
  refreshHolidays(): Promise<HolidayRefreshYear[]>;
  /** Ручная отметка дня: выходной, рабочий или «как в календаре» (`null`). */
  setCalendarDay(date: string, kind: "holiday" | "workday" | null, note?: string | null): Promise<CalendarDayMarkResult>;
  /** Какие письма получает этот админ — адресат из токена, чужие не выключить. */
  getNoticePrefs(): Promise<NoticePrefs>;
  setNoticePref(kind: string, enabled: boolean): Promise<{ kind: string; enabled: boolean }>;
  /** Кому уйдёт анонс, глазами того, кто его пишет — сервер уже исключил
   *  самого отправителя и архивных. */
  getAnnouncementRecipients(): Promise<AnnouncementRecipient[]>;
  /** Группы адресатов: список читает любой вошедший (кнопки выбора в рассылках), правит только админ. */
  getRecipientGroups(): Promise<RecipientGroupView[]>;
  createRecipientGroup(input: { name: string; memberIds: number[] }): Promise<RecipientGroupView>;
  saveRecipientGroup(id: number, patch: { name?: string; memberIds?: number[] }): Promise<RecipientGroupView>;
  deleteRecipientGroup(id: number): Promise<void>;
  // --- «Заказы и опросы»: те же ручки, что у мини-аппа --------------------------
  /** Адресаты опроса и заказа еды — выбор «на смене / все / вручную». */
  getTeamAudience(): Promise<AudienceCandidate[]>;
  /** Опросы, которые этот админ запустил или куда его позвали, — как в мини-аппе у него же. */
  getPolls(): Promise<PollView[]>;
  /** Один опрос — карточка перечитывает его после отказа действия. */
  getPoll(id: number): Promise<PollView>;
  /** Заводит опрос и сразу шлёт приглашения адресатам. */
  createPoll(input: CreatePollInput): Promise<{ poll: PollView } & FoodSendReport>;
  votePoll(id: number, choice: PollChoice): Promise<PollView>;
  /** «Закрыть и разослать итог». Админ может и чужой — так решено ещё для мини-аппа. */
  closePoll(id: number): Promise<PollView>;
  cancelPoll(id: number): Promise<PollView>;
  /** «Напомнить молчащим»: `silent` — знаменатель «D из N», как `unpaid` у заказа. */
  remindPollSilent(id: number): Promise<PollRemindResult>;
  /** Места с меню — общие для всей команды. */
  getFoodPlaces(): Promise<PlaceView[]>;
  /** `id: null` — новое место, иначе правка существующего. */
  saveFoodPlace(id: number | null, input: PlaceInput): Promise<PlaceView>;
  /** В архив: блюда остаются, на них ссылаются старые заказы. */
  archiveFoodPlace(id: number): Promise<void>;
  /** Заказы, которые этот админ собирает или куда его позвали. */
  getOrders(): Promise<OrderView[]>;
  getOrder(id: number): Promise<OrderView>;
  createOrder(input: {
    placeId: number | null; title: string | null; allowCustom: boolean; note: string | null; payHint: string | null;
    // `YYYY-MM-DDTHH:MM` по команде, когда выбрана дата; без даты уходит только `closesTime`
    // («сегодня» достраивает сервер по командным часам, а не по часам браузера).
    closesAt: string | null; closesTime?: string | null; audience: TeamAudience;
  }): Promise<{ order: OrderView } & FoodSendReport>;
  /** Своя позиция: из меню места или своим блюдом с ценой. */
  addOrderItem(id: number, input: { menuItemId: number } | { name: string; price: number; qty?: number }): Promise<OrderView>;
  setOrderItemQty(id: number, itemId: number, qty: number): Promise<OrderView>;
  removeOrderItem(id: number, itemId: number): Promise<OrderView>;
  /** «Не буду» — снимает свои позиции и отмечает отказ. */
  declineOrder(id: number): Promise<OrderView>;
  /** «Закрыть приём»: всем уходит «сдай» с именем того, кто собирает. */
  closeOrder(id: number): Promise<OrderView>;
  cancelOrder(id: number): Promise<OrderView>;
  /** Своя отметка «Я сдал». */
  setOrderPaid(id: number, paid: boolean): Promise<OrderView>;
  /** Галочка за другого: наличка в руки — запускающий или админ. */
  setOrderPaymentFor(id: number, employeeId: number, paid: boolean): Promise<OrderView>;
  /** Дожим по неотметившимся: `unpaid` — знаменатель «D из N». */
  remindOrderUnpaid(id: number): Promise<OrderRemindResult>;
  /** Рассылает объявление команде или выбранным. Подтверждение — на
   *  вызывающем, тот же узор, что у `sendCollection`. */
  sendAnnouncement(text: string, audience: AnnouncementAudience): Promise<AnnouncementResult>;
  getBugReports(status: "open" | "all"): Promise<BugReportRow[]>;
  resolveBugReport(id: number, resolved: boolean): Promise<{ id: number; resolvedAt: string | null }>;
  /** Больничные работников, ждущие ОК любого админа. */
  getSickApprovals(): Promise<SickApprovalRow[]>;
  /** 409 с текстом «Уже подтвердил(а) …», если другой админ успел раньше. */
  approveSickLeave(id: number): Promise<void>;
  /** Запись удаляется, работнику уходит письмо. */
  rejectSickLeave(id: number): Promise<void>;
}

/** Raw shape of a `GET /api/admin/events` row — an audit-log entry, not yet
 * formatted for the "События" feed (see `toFeedEvent` below). */
interface RawAdminEvent {
  id: number;
  type: string;
  createdAt: string;
  actorName: string | null;
  payload: unknown;
}

interface EventsResponse {
  events: RawAdminEvent[];
}

/** 1/2/5-style Russian plural picker, e.g. `pluralRu(3, "час", "часа", "часов")` -> "часа". */
function pluralRu(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

/** "5 минут назад" / "3 часа назад" / "вчера, 18:40" / "3 дня назад" / "14 июля", relative to now. */
function formatRelativeRu(iso: string): string {
  const then = new Date(iso);
  const diffMin = Math.floor((Date.now() - then.getTime()) / 60_000);
  if (diffMin < 1) return "только что";
  if (diffMin < 60) return `${diffMin} ${pluralRu(diffMin, "минуту", "минуты", "минут")} назад`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours} ${pluralRu(diffHours, "час", "часа", "часов")} назад`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return `вчера, ${then.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })}`;
  if (diffDays < 7) return `${diffDays} ${pluralRu(diffDays, "день", "дня", "дней")} назад`;
  return then.toLocaleDateString("ru-RU", { day: "numeric", month: "long" });
}

/** Готовая строка ленты: событие как есть плюс «когда», словами. */
function toFeedEvent(raw: RawAdminEvent): FeedEvent {
  return { id: raw.id, type: raw.type, payload: raw.payload, actorName: raw.actorName, timeLabel: formatRelativeRu(raw.createdAt) };
}

const API_BASE: string = import.meta.env.VITE_API_BASE ?? "";

/** Thrown when the console has no valid session — the UI shows a login prompt. */
// `AuthRequiredError` и `OFFLINE_MESSAGE` переехали в пакет; реэкспорт — чтобы
// у экранов, которые их ловят и показывают, не поменялись импорты.
export { AuthRequiredError, OFFLINE_MESSAGE };

const ADMIN_TOKEN_KEY = "adminToken";

/**
 * Two ways to sign into the console:
 *  - **Browser**: the bot's /admin command hands out a link ending in
 *    `#token=<jwt>`; we stash it in localStorage and strip it from the URL.
 *  - **Inside Telegram**: fall back to validating Telegram initData.
 */
let memoryToken: string | null = null;

function captureHashToken(): void {
  if (typeof location === "undefined") return;
  const m = location.hash.match(/token=([^&]+)/);
  if (!m) return;
  const token = decodeURIComponent(m[1]!);
  memoryToken = token;
  try {
    localStorage.setItem(ADMIN_TOKEN_KEY, token);
  } catch {
    /* localStorage unavailable (private mode) — keep token in memory for this tab */
  }
  // Don't leave the JWT sitting in the address bar / history.
  history.replaceState(null, "", location.pathname + location.search);
}
captureHashToken();

function storedToken(): string | null {
  try {
    return localStorage.getItem(ADMIN_TOKEN_KEY) ?? memoryToken;
  } catch {
    return memoryToken;
  }
}

/** Drops the cached session so the next call re-authenticates (or prompts login). */
function clearAuth(): void {
  tokenPromise = null;
  memoryToken = null;
  try {
    localStorage.removeItem(ADMIN_TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

let tokenPromise: Promise<string> | null = null;


async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init);
  } catch {
    throw new Error(OFFLINE_MESSAGE);
  }
}

async function requestToken(): Promise<string> {
  const browserToken = storedToken();
  if (browserToken) return browserToken;

  let initData = "";
  try {
    restoreInitData();
    initData = initDataRaw() ?? "";
  } catch {
    // No launch params (opened in a plain browser without a login link).
  }
  if (!initData) {
    throw new AuthRequiredError("Требуется вход");
  }
  const res = await apiFetch(`${API_BASE}/api/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ initData }),
  });
  if (!res.ok) {
    throw new AuthRequiredError(`Auth failed with status ${res.status}`);
  }
  const body = (await res.json()) as { token: string };
  return body.token;
}

/** Fetches (and caches) the session JWT, authenticating exactly once. */
function authToken(): Promise<string> {
  if (!tokenPromise) {
    tokenPromise = requestToken().catch((err) => {
      tokenPromise = null;
      throw err;
    });
  }
  return tokenPromise;
}

/**
 * Тот же вход, но в виде, который понимает общий транспорт из `@planer/client`.
 *
 * Ничего не переписано: оба способа входа — `#token=` из ссылки бота и
 * Telegram initData — остались в `requestToken`/`storedToken` выше, а `clear`
 * это прежний `clearAuth`, который чистит и `tokenPromise`, и localStorage.
 */
const tokenSource = { get: authToken, clear: clearAuth };

const transport = createTransport({ baseUrl: API_BASE, tokenSource });
const readApi = createReadApi(transport);
const employeesApi = createEmployeesApi(transport);

const inFlightWeekSchedule = new Map<string, ReturnType<typeof readApi.getTeamSchedule>>();
function fetchWeekScheduleOnce(from: string, to: string): ReturnType<typeof readApi.getTeamSchedule> {
  const key = `${from}:${to}`;
  const existing = inFlightWeekSchedule.get(key);
  if (existing) return existing;
  const pending = readApi.getTeamSchedule(from, to).finally(() => {
    inFlightWeekSchedule.delete(key);
  });
  inFlightWeekSchedule.set(key, pending);
  return pending;
}

/** Reads `{error}` off a non-2xx JSON response, falling back to a generic message. */
async function errorMessage(res: Response): Promise<string> {
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  return body.error ?? `Не удалось выполнить запрос: сервер ответил ${res.status}.`;
}

/** Maps a failed response to an error, turning 401 into a session-expired `AuthRequiredError`. */
async function toError(path: string, res: Response): Promise<Error> {
  if (res.status === 401 || res.status === 403) {
    clearAuth();
    return new AuthRequiredError("Сессия истекла — войди заново");
  }
  void path;
  return new Error(await errorMessage(res));
}

async function authorizedGet<T>(path: string): Promise<T> {
  const token = await authToken();
  const res = await apiFetch(`${API_BASE}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw await toError(path, res);
  }
  return (await res.json()) as T;
}

async function authorizedPostJson<T>(path: string, payload: unknown): Promise<T> {
  const token = await authToken();
  const res = await apiFetch(`${API_BASE}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw await toError(path, res);
  }
  return (await res.json()) as T;
}

async function authorizedPutJson<T>(path: string, payload: unknown): Promise<T> {
  const token = await authToken();
  const res = await apiFetch(`${API_BASE}${path}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw await toError(path, res);
  }
  return (await res.json()) as T;
}

async function authorizedPatchJson<T>(path: string, payload: unknown): Promise<T> {
  const token = await authToken();
  const res = await apiFetch(`${API_BASE}${path}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw await toError(path, res);
  }
  return (await res.json()) as T;
}

async function authorizedDelete<T>(path: string): Promise<T> {
  const token = await authToken();
  const res = await apiFetch(`${API_BASE}${path}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw await toError(path, res);
  }
  return (await res.json()) as T;
}

/** Экспортируется ради теста про сетевой сбой — в приложение уходит `apiClient` ниже. */
export const realClient: ApiClient = {
  getMe: () => authorizedGet<Viewer>("/api/me"),

  getEmployees: () => employeesApi.getAdminEmployees(),

  // Дедупликация в полёте: `App.tsx` запрашивает `getTeamSchedule` и
  // `getDayCalendar` одновременно в `Promise.all` — обе ходят в одну ручку
  // `/api/team/schedule`, и без общего промиса на каждую неделю улетало два HTTP-запроса.
  async getTeamSchedule(from, to) {
    const { shifts } = await fetchWeekScheduleOnce(from, to);
    return shifts;
  },
  async getDayCalendar(from, to) {
    const { calendar } = await fetchWeekScheduleOnce(from, to);
    return calendar;
  },

  // `accent` сужается здесь: сервер типизирует его строкой намеренно, а палитре
  // консоли нужен перечислимый тип.
  getTemplates: () => readApi.getTemplates() as Promise<Template[]>,

  // Ростер здесь больше не запрашивается: имена нужны были одной ветке про
  // обмен, которой не существовало, а лента опрашивается каждую минуту — это
  // был лишний круг к серверу на каждый тик.
  async getEvents() {
    const { events } = await authorizedGet<EventsResponse>("/api/admin/events");
    return events.map(toFeedEvent);
  },

  createEntry: (input) => authorizedPostJson<{ entry: Shift; notified: NotifyReach }>("/api/admin/entries", input),

  createEntryRange: (input) => authorizedPostJson<EntryRangeResult>("/api/admin/entries/range", input),

  createEntries: (inputs) =>
    authorizedPostJson<{ created: number; notified: NotifyReach }>("/api/admin/entries/bulk", { entries: inputs }),

  getChecklists: () => authorizedGet<{ checklists: Checklist[] }>("/api/admin/checklists").then((r) => r.checklists),
  createChecklist: (name) =>
    authorizedPostJson<{ checklist: Checklist }>("/api/admin/checklists", { name }).then((r) => r.checklist),
  patchChecklist: (id, patch) =>
    authorizedPatchJson<{ checklist: Checklist }>(`/api/admin/checklists/${id}`, patch).then((r) => r.checklist),
  deleteChecklist: (id) =>
    authorizedDelete<{ checklists: Checklist[] }>(`/api/admin/checklists/${id}`).then((r) => r.checklists),
  removeChecklistDoc: (id) =>
    authorizedDelete<{ checklist: Checklist }>(`/api/admin/checklists/${id}/doc`).then((r) => r.checklist),
  uploadChecklistDoc: async (id, file) => {
    const token = await authToken();
    const form = new FormData();
    form.append("file", file);
    // Без заголовка Content-Type: его ставит браузер вместе с boundary, и
    // заданный руками ломает разбор multipart на сервере.
    const res = await apiFetch(`${API_BASE}/api/admin/checklists/${id}/doc`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        throw await toError(`/api/admin/checklists/${id}/doc`, res);
      }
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
  getChecklistDay: (date) => authorizedGet<ChecklistDay>(`/api/admin/checklist/day?date=${date}`),

  updateEntry: (id, input) =>
    authorizedPatchJson<{ entry: Shift; notified: NotifyReach }>(`/api/admin/entries/${id}`, input),

  deleteEntry: (id) => authorizedDelete<{ notified: NotifyReach }>(`/api/admin/entries/${id}`),

  // Методы перечислены, а не спреднуты: у консоли этот домен уже своего имени
  // ручке (`getEmployees` вместо `getAdminEmployees`). Общий слой несёт
  // объединение, консоль берёт своё.
  createEmployee: (name) => employeesApi.createEmployee(name),
  archiveEmployee: (id) => employeesApi.archiveEmployee(id),
  restoreEmployee: (id) => employeesApi.restoreEmployee(id),
  setEmployeeAdmin: (id, isAdmin) => employeesApi.setEmployeeAdmin(id, isAdmin),
  reorderEmployee: (id, position) => employeesApi.reorderEmployee(id, position),
  setBirthDate: (id, birthDate) => employeesApi.setBirthDate(id, birthDate),
  renameEmployee: (id, displayName) => employeesApi.renameEmployee(id, displayName),
  setEmployeePreferredName: (id, preferredName) => employeesApi.setEmployeePreferredName(id, preferredName),
  setEmployeeRestrictions: (id, patch) => employeesApi.setEmployeeRestrictions(id, patch),
  setEmployeeObserver: (id, isObserver) => employeesApi.setEmployeeObserver(id, isObserver),
  getEmployeeInvite: (id, regenerate) => employeesApi.getEmployeeInvite(id, regenerate),
  unlinkEmployee: (id) => employeesApi.unlinkEmployee(id),

  async getWeekendSlots() {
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
    const token = await authToken();
    const q = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
    const res = await apiFetch(`${API_BASE}/api/admin/weekend/payroll.csv?${q}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw await toError("/api/admin/weekend/payroll.csv", res);
    return res.text();
  },

  async getRosterCsv(from, to) {
    const token = await authToken();
    const q = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
    const res = await apiFetch(`${API_BASE}/api/admin/roster.csv?${q}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw await toError("/api/admin/roster.csv", res);
    return res.text();
  },

  getShiftCounts(from, to) {
    const q = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
    return authorizedGet<ShiftCountsReport>(`/api/admin/reports/shift-counts?${q}`);
  },

  async getShiftCountsCsv(from, to) {
    const token = await authToken();
    const q = `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
    const path = `/api/admin/reports/shift-counts.csv?${q}`;
    const res = await apiFetch(`${API_BASE}${path}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw await toError(path, res);
    return res.text();
  },

  getJournal(params) {
    const q = new URLSearchParams();
    if (params.types?.length) q.set("types", params.types.join(","));
    if (params.actor != null) q.set("actor", String(params.actor));
    if (params.from) q.set("from", params.from);
    if (params.to) q.set("to", params.to);
    q.set("limit", String(params.limit ?? 50));
    q.set("offset", String(params.offset ?? 0));
    return authorizedGet<JournalPage>(`/api/admin/journal?${q.toString()}`);
  },

  getBirthdays() {
    return authorizedGet<{ asOf: string; birthdays: UpcomingBirthday[] }>("/api/admin/birthdays");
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
    const token = await authToken();
    const path = `/api/admin/templates/${templateId}/rotation`;
    const res = await apiFetch(`${API_BASE}${path}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ rotationUnit }),
    });
    if (!res.ok) throw await toError(path, res);
  },

  async saveTemplateRoles(templateId, pool, preference) {
    await authorizedPutJson(`/api/admin/templates/${templateId}/roles`, { pool, preference });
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

  async setReminderHour(hour) {
    await authorizedPutJson("/api/admin/settings/reminder-hour", { hour });
  },

  previewRosterImport(csv) {
    return authorizedPostJson<RosterImportPreview>("/api/admin/roster/import/preview", { csv });
  },

  async applyRosterImport(csv, resolutions, overwrite = false) {
    const { summary, notified } = await authorizedPostJson<{ summary: RosterImportSummary; notified: NotifyReach }>(
      "/api/admin/roster/import/apply",
      { csv, resolutions, overwrite },
    );
    return { ...summary, notified };
  },

  getSettings() {
    return authorizedGet<AdminSettings>("/api/admin/settings");
  },

  setSwapsLock(locked) {
    return authorizedPutJson<SwapLockResult>("/api/admin/settings/swaps-lock", { locked });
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

  getRecipientGroups: () =>
    authorizedGet<{ groups: RecipientGroupView[] }>("/api/recipient-groups").then((r) => r.groups),
  createRecipientGroup: (input) =>
    authorizedPostJson<{ group: RecipientGroupView }>("/api/admin/recipient-groups", input).then((r) => r.group),
  saveRecipientGroup: (id, patch) =>
    authorizedPutJson<{ group: RecipientGroupView }>(`/api/admin/recipient-groups/${id}`, patch).then((r) => r.group),
  deleteRecipientGroup: async (id) => {
    await authorizedDelete<{ ok: true }>(`/api/admin/recipient-groups/${id}`);
  },
  async getTeamAudience() {
    return (await authorizedGet<{ candidates: AudienceCandidate[] }>("/api/team-audience")).candidates;
  },
  async getPolls() {
    return (await authorizedGet<{ polls: PollView[] }>("/api/polls")).polls;
  },
  async getPoll(id) {
    return (await authorizedGet<{ poll: PollView }>(`/api/polls/${id}`)).poll;
  },
  createPoll: (input) => authorizedPostJson<{ poll: PollView } & FoodSendReport>("/api/polls", input),
  async votePoll(id, choice) {
    return (await authorizedPostJson<{ poll: PollView }>(`/api/polls/${id}/vote`, { choice })).poll;
  },
  async closePoll(id) {
    return (await authorizedPostJson<{ poll: PollView }>(`/api/polls/${id}/close`, {})).poll;
  },
  async cancelPoll(id) {
    return (await authorizedPostJson<{ poll: PollView }>(`/api/polls/${id}/cancel`, {})).poll;
  },
  remindPollSilent: (id) => authorizedPostJson<PollRemindResult>(`/api/polls/${id}/remind`, {}),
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
  createOrder: (input) => authorizedPostJson<{ order: OrderView } & FoodSendReport>("/api/orders", input),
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
  remindOrderUnpaid: (id) => authorizedPostJson<OrderRemindResult>(`/api/orders/${id}/remind`, {}),
  async getAnnouncementRecipients() {
    const { recipients } = await authorizedGet<{ recipients: AnnouncementRecipient[] }>("/api/announcements/recipients");
    return recipients;
  },

  sendAnnouncement: (text, audience) =>
    authorizedPostJson<AnnouncementResult>("/api/announcements", { text, audience }),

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
  getMe: async () => ({ id: 1, displayName: "Админов Админ", address: "Админ" }),

  getEmployees: () => employeesMock.getAdminEmployees(),
  getTeamSchedule: (from, to) => mockGetTeamSchedule(from, to),
  getDayCalendar: (from, to) => mockGetDayCalendar(from, to),
  getTemplates: () => mockGetTemplates(),
  getEvents: () => mockGetEvents(),
  createEntry: (input) => mockCreateEntry(input),
  createEntryRange: (input) => mockCreateEntryRange(input),
  createEntries: (inputs) => mockCreateEntries(inputs),
  getChecklists: () => mockGetChecklists(),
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
  getChecklistDay: (date) => mockGetChecklistDay(date),
  updateEntry: (id, input) => mockUpdateEntry(id, input),
  deleteEntry: (id) => mockDeleteEntry(id),
  createEmployee: (name) => employeesMock.createEmployee(name),
  archiveEmployee: (id) => employeesMock.archiveEmployee(id),
  restoreEmployee: (id) => employeesMock.restoreEmployee(id),
  setEmployeeAdmin: (id, isAdmin) => employeesMock.setEmployeeAdmin(id, isAdmin),
  renameEmployee: (id, displayName) => employeesMock.renameEmployee(id, displayName),
  setEmployeePreferredName: (id, preferredName) => employeesMock.setEmployeePreferredName(id, preferredName),
  setBirthDate: (id, birthDate) => employeesMock.setBirthDate(id, birthDate),
  setEmployeeRestrictions: (id, patch) => employeesMock.setEmployeeRestrictions(id, patch),
  setEmployeeObserver: (id, isObserver) => employeesMock.setEmployeeObserver(id, isObserver),
  reorderEmployee: (id, position) => employeesMock.reorderEmployee(id, position),
  getEmployeeInvite: (id, regenerate) => employeesMock.getEmployeeInvite(id, regenerate),
  unlinkEmployee: (id) => employeesMock.unlinkEmployee(id),
  getWeekendSlots: () => mockGetWeekendSlots(),
  postSlot: (input) => mockPostSlot(input),
  assignSlot: async (slotId, employeeId) => {
    await mockAssignSlot(slotId, employeeId);
    return { notified: true };
  },
  unassignSlot: (assignmentId) => mockUnassignSlot(assignmentId),
  closeSlot: (slotId) => mockCloseSlot(slotId),
  getPayroll: (from, to) => mockGetPayroll(from, to),
  getPayrollCsv: (from, to) => mockGetPayrollCsv(from, to),
  getRosterCsv: (from, to) => mockGetRosterCsv(from, to),
  getShiftCounts: (from, to) => mockGetShiftCounts(from, to),
  getShiftCountsCsv: (from, to) => mockGetShiftCountsCsv(from, to),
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
  getAdminShortfall: () => mockGetAdminShortfall(),
  getCoverageAcks: (from, to) => mockGetCoverageAcks(from, to),
  getTemplateRoles: () => mockGetTemplateRoles(),
  getTemplateQueue: (templateId) => mockGetTemplateQueue(templateId),
  setRotationUnit: (templateId, unit) => mockSetRotationUnit(templateId, unit),
  saveTemplateRoles: (templateId, pool, preference) => mockSaveTemplateRoles(templateId, pool, preference),
  setTemplateChecklists: (templateId, checklistIds) => mockSetTemplateChecklists(templateId, checklistIds),
  setTemplateCoverage: (templateId, coverage) => mockSetTemplateCoverage(templateId, coverage),
  setTemplateReminder: (templateId, sendReminder, reminderText) => mockSetTemplateReminder(templateId, sendReminder, reminderText),
  setReminderHour: (hour) => mockSetReminderHour(hour),
  previewRosterImport: (csv) => mockPreviewRosterImport(csv),
  applyRosterImport: (csv, resolutions, overwrite) => mockApplyRosterImport(csv, resolutions, overwrite),
  getSettings: () => mockGetSettings(),
  setSwapsLock: (locked) => mockSetSwapsLock(locked),
  setHolidaysAuto: (enabled) => mockSetHolidaysAuto(enabled),
  refreshHolidays: () => mockRefreshHolidays(),
  setCalendarDay: (date, kind, note) => mockSetCalendarDay(date, kind, note ?? null),
  getNoticePrefs: () => mockGetNoticePrefs(),
  setNoticePref: (kind, enabled) => mockSetNoticePref(kind, enabled),
  getAnnouncementRecipients: () => mockGetAnnouncementRecipients(),
  getRecipientGroups: () => mockGetRecipientGroups(),
  createRecipientGroup: (input) => mockCreateRecipientGroup(input),
  saveRecipientGroup: (id, patch) => mockSaveRecipientGroup(id, patch),
  deleteRecipientGroup: (id) => mockDeleteRecipientGroup(id),
  getTeamAudience: () => foodMock.getTeamAudience(),
  getPolls: () => foodMock.getPolls(),
  getPoll: (id) => foodMock.getPoll(id),
  createPoll: (input) => foodMock.createPoll(input),
  votePoll: (id, choice) => foodMock.votePoll(id, choice),
  closePoll: (id) => foodMock.closePoll(id),
  cancelPoll: (id) => foodMock.cancelPoll(id),
  remindPollSilent: (id) => foodMock.remindPollSilent(id),
  getFoodPlaces: () => foodMock.getFoodPlaces(),
  saveFoodPlace: (id, input) => foodMock.saveFoodPlace(id, input),
  archiveFoodPlace: (id) => foodMock.archiveFoodPlace(id),
  getOrders: () => foodMock.getOrders(),
  getOrder: (id) => foodMock.getOrder(id),
  createOrder: (input) => foodMock.createOrder(input),
  addOrderItem: (id, input) => foodMock.addOrderItem(id, input),
  setOrderItemQty: (id, itemId, qty) => foodMock.setOrderItemQty(id, itemId, qty),
  removeOrderItem: (id, itemId) => foodMock.removeOrderItem(id, itemId),
  declineOrder: (id) => foodMock.declineOrder(id),
  closeOrder: (id) => foodMock.closeOrder(id),
  cancelOrder: (id) => foodMock.cancelOrder(id),
  setOrderPaid: (id, paid) => foodMock.setOrderPaid(id, paid),
  setOrderPaymentFor: (id, employeeId, paid) => foodMock.setOrderPaymentFor(id, employeeId, paid),
  remindOrderUnpaid: (id) => foodMock.remindOrderUnpaid(id),
  sendAnnouncement: (text, audience) => mockSendAnnouncement(text, audience),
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
