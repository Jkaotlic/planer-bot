import { createEmployeesMock, createFoodMock, createReadMock } from "@planer/client";
import { ASSIGN_REFUSAL_TEXT, entriesClash, entryLineOf, takesPartInAssignment, weekendBusyRefusal, recipientGroupInputSchema, recipientGroupPatchSchema, RECIPIENT_GROUPS_MAX, QR_MAX_TEXT_LENGTH } from "@planer/shared";
import type { QrSavedStyle, QrStyle } from "@planer/shared";
import type { AdminShortfall, CoverageAcks, RecipientGroupView, SickApprovalRow, StartTab, TeamScheduleResponse } from "@planer/shared";
import type { Category } from "../categories";
import type {
  AdminSettings,
  CalendarDayDto,
  CalendarDayMarkResult,
  HolidayRefreshYear,
  AdminSlotView,
  Employee,
  Me,
  NewEntryInput,
  NewEntryRangeInput,
  EntryRangeResult,
  Checklist,
  ChecklistDay,
  MyChecklists,
  NewSlotInput,
  PayrollRow,
  RosterImportPreview,
  RosterImportSummary,
  RosterPersonResolution,
  TemplateRolesView,
  TemplateQueue,
  JournalEvent,
  JournalPage,
  Collection,
  CollectionRow,
  CollectionPreview,
  NewCollectionInput,
  CollectionPatch,
  NoticePrefs,
  AnnouncementAudience,
  AnnouncementResult,
  AnnouncementRecipient,
  BugReportRow,
  WorkerCollection,
  UpcomingBirthday,
  ShiftCountsReport,
  HandoverDraft,
  SelfEntryInput,
  Shift,
  SwapDirection,
  MyShifts,
  SwapLockResult,
  SwapRequest,
  SwapShiftSummary,
  SwapStatus,
  Template,
  VacantSlot,
  WeekendSlotView,
  WeekendOffer,
} from "./client";
import { addDays, mondayOf, toISODate } from "../lib/week";
import {
  rotationQueue,
  describeTurn,
  daysUntilBirthday,
  formatBirthDate,
  outgoingCollectionMessage,
  paymentProgress,
  collectionTitle,
  collectionStatus,
  isCollectionActive,
  isCollectionOverdue,
  compareCollections,
  selfEntryRefusal,
  selfEntryEditRefusal,
  ADMIN_NOTICE_KINDS,
  ADMIN_NOTICE_LABELS,
  planEntryRange,
  calendarFrom,
  entryRangeOccupancy,
  absenceDaysOf,
  replaceAbsenceTargetError,
  cutDaysFromSpan,
  isAbsence,
  REMINDER_HOUR_DEFAULT,
  validateReminderHour,
  autoSendDateFor,
  announcementRole,
  tallyShiftCounts,
} from "@planer/shared";
import { inviteLinkFor } from "../lib/bot";

/**
 * Realistic sample data for local development (see `client.ts`: every
 * `ApiClient` method short-circuits to this module when `import.meta.env.DEV`
 * is true). Dates are always computed relative to *this week's* Monday, so
 * the screens never go stale.
 */

// The dev caller is an admin so the "Админ" tab is reachable offline — the
// whole point of the mocks is to exercise every screen with no backend. In
// production `me.isAdmin` comes from the server, so this only affects dev.
export const MOCK_ME: Me = {
  id: 1,
  displayName: "Аня Смирнова",
  // Telegram's own first name — deliberately NOT derived from displayName, which
  // in the live roster is «Фамилия Имя». See `addressOf` in @planer/shared.
  address: "Аня",
  preferredName: null,
  isAdmin: true,
  remindersEnabled: true,
  swapsLocked: false,
  excludedFromSwaps: false,
  // Дев-мок всегда админ (см. комментарий выше) — наблюдателя тут не пощупать
  // руками, зато экран, скрытый и от админа, и от наблюдателя, виден сразу.
  isObserver: false,
  selfScheduleEnabled: false, startTab: null,
  qrStyle: { shape: "classic", color: "black" },
  canAnnounce: true,
};

/** DEV: стартовая вкладка живёт в том же `MOCK_ME`, что и остальные настройки. */
export async function mockSetStartTab(tab: StartTab | null): Promise<StartTab | null> {
  await delay(150);
  MOCK_ME.startTab = tab;
  return tab;
}

/** DEV: стиль QR-кода живёт в том же `MOCK_ME`, что и остальные настройки. */
export async function mockSetQrStyle(style: QrSavedStyle): Promise<QrSavedStyle> {
  await delay(150);
  const { shape, color, logo } = style;
  MOCK_ME.qrStyle = { shape, color, ...(logo ? { logo } : {}) };
  return MOCK_ME.qrStyle;
}

/**
 * DEV: «Прислать мне в бота». Без рисования: мок лежит в основном бандле, а
 * `qrcode` должен приезжать только с ленивым экраном (см. `qr-bundle.test.ts`).
 */
export async function mockSendQrToMe(text: string, style: QrStyle): Promise<void> {
  await delay(300);
  if (text.length > QR_MAX_TEXT_LENGTH) {
    throw new Error(`Слишком длинно для QR-кода: ${text.length} знаков, а помещается ${QR_MAX_TEXT_LENGTH}.`);
  }
  const { caption: _caption, ...saved } = style;
  MOCK_ME.qrStyle = saved;
}

export async function mockSetRemindersEnabled(enabled: boolean): Promise<boolean> {
  await delay(200);
  MOCK_ME.remindersEnabled = enabled;
  return enabled;
}

export async function mockSetSelfScheduleEnabled(enabled: boolean): Promise<boolean> {
  await delay(200);
  MOCK_ME.selfScheduleEnabled = enabled;
  return enabled;
}

export async function mockSetPreferredName(preferredName: string | null): Promise<{ preferredName: string | null; address: string }> {
  await delay(200);
  const value = preferredName?.trim() || null;
  MOCK_ME.preferredName = value;
  // Mirrors `addressOf`: chosen name, then Telegram's, then the roster's.
  MOCK_ME.address = value ?? "Аня";
  return { preferredName: value, address: MOCK_ME.address };
}

/**
 * Личная ICS-подписка. Отдельная переменная, не поле `MOCK_ME`: сервер тоже
 * не отдаёт этот токен в `/api/me` (см. CalendarSection) — мок держит ту же
 * форму, чтобы дев-путь не подсказывал того, чего не отдаёт прод.
 */
let mockCalendarUrl: string | null = null;

/** `?calendarError`/`?calendarLoadError` — тот же приём, что `?theme`/`?fs` в
 *  mockEnv.ts: ручной переключатель, чтобы посмотреть на отказ ручки без
 *  правки кода. Разные флаги на чтение и на запись — это два разных экрана
 *  (см. CalendarSection: отказ чтения красит «Повторить», отказ записи —
 *  ошибку рядом с кнопкой действия), и один сценарий не должен маскировать
 *  другой. */
function calendarErrorForced(): boolean {
  return typeof window !== "undefined" && new URLSearchParams(window.location.search).has("calendarError");
}

function calendarLoadErrorForced(): boolean {
  return typeof window !== "undefined" && new URLSearchParams(window.location.search).has("calendarLoadError");
}

export async function mockGetCalendarLink(): Promise<string | null> {
  await delay(150);
  if (calendarLoadErrorForced()) throw new Error("Сеть недоступна");
  return mockCalendarUrl;
}

export async function mockCreateCalendarLink(): Promise<string> {
  await delay(200);
  if (calendarErrorForced()) throw new Error("Сеть недоступна");
  mockCalendarUrl = `https://example.com/cal/${Math.random().toString(16).slice(2)}.ics`;
  return mockCalendarUrl;
}

export async function mockDeleteCalendarLink(): Promise<void> {
  await delay(150);
  mockCalendarUrl = null;
}

/**
 * In-memory roster shared by the worker screens (name lookups) and the admin
 * "Работники" screen (full rows). Mutated live by create/archive/restore so
 * both surfaces update without a reload. Ids 1–5 mirror the worker mock's
 * original PEOPLE map; id 6 exercises the archive list and id 7 the active
 * employee-without-shifts state.
 */
const EMPLOYEES: Employee[] = [
  { id: 1, displayName: "Аня Смирнова", isAdmin: true, isActive: true, telegramUserId: 100001, birthDate: "03-14", preferredName: null, address: "Аня Смирнова", excludedFromAssignment: false, excludedFromSwaps: false, isObserver: false, selfScheduleEnabled: false, remindersEnabled: true },
  // Живой пример погашенной кнопки в «Обмены» (см. `mockGetTeamSchedule` ниже,
  // которая теперь читает это же поле, а не отдельный список).
  { id: 2, displayName: "Игорь Петров", isAdmin: false, isActive: true, telegramUserId: 100002, birthDate: "08-05", preferredName: null, address: "Игорь Петров", excludedFromAssignment: false, excludedFromSwaps: true, isObserver: false, selfScheduleEnabled: false, remindersEnabled: true },
  { id: 3, displayName: "Марк Волков", isAdmin: false, isActive: true, telegramUserId: null, birthDate: null, preferredName: null, address: "Марк Волков", excludedFromAssignment: false, excludedFromSwaps: false, isObserver: false, selfScheduleEnabled: false, remindersEnabled: true },
  { id: 4, displayName: "Даша Кузнецова", isAdmin: false, isActive: true, telegramUserId: 100004, birthDate: "12-31", preferredName: null, address: "Даша Кузнецова", excludedFromAssignment: false, excludedFromSwaps: false, isObserver: false, selfScheduleEnabled: false, remindersEnabled: true },
  { id: 5, displayName: "Олег Соколов", isAdmin: false, isActive: true, telegramUserId: 100005, birthDate: null, preferredName: null, address: "Олег Соколов", excludedFromAssignment: false, excludedFromSwaps: false, isObserver: false, selfScheduleEnabled: false, remindersEnabled: true },
  { id: 6, displayName: "Света Орлова", isAdmin: false, isActive: false, telegramUserId: 100006, birthDate: null, preferredName: null, address: "Света Орлова", excludedFromAssignment: false, excludedFromSwaps: false, isObserver: false, selfScheduleEnabled: false, remindersEnabled: true },
  { id: 7, displayName: "Нина Белова", isAdmin: false, isActive: true, telegramUserId: 100007, birthDate: "02-29", preferredName: null, address: "Нина Белова", excludedFromAssignment: false, excludedFromSwaps: false, isObserver: false, selfScheduleEnabled: false, remindersEnabled: true },
];

function personName(employeeId: number): string {
  return EMPLOYEES.find((e) => e.id === employeeId)?.displayName ?? "Без имени";
}

const MONDAY = mondayOf(new Date());
/** ISO date for "Monday + offset days" of the current week. */
function dayIso(offsetFromMonday: number): string {
  return toISODate(addDays(MONDAY, offsetFromMonday));
}

interface EntryDraft {
  unrecognisedCode?: string | null;
  templateId?: number | null;
  date: string;
  start: string | null;
  end: string | null;
  endDate: string | null;
  category: Category;
  title: string | null;
  location?: string | null;
  employeeId: number | null;
  pending?: true;
}

let nextId = 1;
function entry(draft: EntryDraft): Shift {
  return {
    id: nextId++,
    employeeName: draft.employeeId != null ? personName(draft.employeeId) : undefined,
    ...draft,
    templateId: draft.templateId ?? null,
    location: draft.location ?? null,
    unrecognisedCode: draft.unrecognisedCode ?? null,
  };
}

// A full week across a six-person active roster (Пн=0 .. Вс=6). Аня (id 1) is the
// caller — her entries double as "my shifts" and appear in the team view.
// Mutable: the admin schedule screen's create/update/delete
// mutators operate on this same array so the team/my views reflect edits
// without a reload.
// Preset-backed entries carry their `templateId` (see TEMPLATES below), which is
// what colours them per-preset; the ones deliberately left without it — absences,
// a custom-place duty, an offsite — exercise the fallback to the category colour.
const ALL_ENTRIES: Shift[] = [
  // Пн
  entry({ templateId: 1, date: dayIso(0), start: "08:00", end: "17:00", endDate: null, category: "shift", title: "Утро", employeeId: 1 }),
  entry({ templateId: 1, date: dayIso(0), start: "08:00", end: "17:00", endDate: null, category: "shift", title: "Утро", employeeId: 2 }),
  entry({ templateId: 2, date: dayIso(0), start: "09:00", end: "18:00", endDate: null, category: "shift", title: "День", employeeId: 4 }),
  entry({
    templateId: 6,
    date: dayIso(0),
    start: "07:00",
    end: "16:00",
    endDate: null,
    category: "duty",
    title: "Дежурство с 07:00",
    employeeId: 3,
  }),
  entry({ templateId: 3, date: dayIso(0), start: "11:00", end: "20:00", endDate: null, category: "shift", title: "Вечер", employeeId: 5 }),
  entry({ date: dayIso(0), start: null, end: null, endDate: dayIso(2), category: "vacation", title: null, employeeId: 2 }),
  entry({
    templateId: 5,
    date: dayIso(0),
    start: "09:00",
    end: "18:00",
    endDate: dayIso(1),
    category: "duty",
    title: "Дежурство · Поклонка",
    location: "Поклонка",
    employeeId: 4,
  }),

  // Вт–Ср: Игорь в командировке (один интервал, показывается в оба дня)
  entry({ date: dayIso(1), start: null, end: null, endDate: dayIso(2), category: "business_trip", title: null, employeeId: 2 }),
  // Вт
  entry({ templateId: 2, date: dayIso(1), start: "12:00", end: "21:00", endDate: null, category: "shift", title: "День", employeeId: 3 }),
  entry({ templateId: 3, date: dayIso(1), start: "17:00", end: "23:00", endDate: null, category: "shift", title: "Вечер", employeeId: 5 }),
  entry({ templateId: 4, date: dayIso(1), start: "15:00", end: "23:00", endDate: null, category: "shift", title: "Ночь", employeeId: 1 }),

  // Ср
  entry({ templateId: 2, date: dayIso(2), start: "09:00", end: "18:00", endDate: null, category: "shift", title: "День", employeeId: 1 }),
  entry({ date: dayIso(2), start: "10:00", end: "19:00", endDate: null, category: "offsite", title: null, employeeId: 4 }),
  entry({ templateId: 5, date: dayIso(2), start: "09:00", end: "18:00", endDate: null, category: "duty", title: "Дежурство · Поклонка", location: "Поклонка", employeeId: 5 }),
  entry({ templateId: 2, date: dayIso(2), start: "09:00", end: "18:00", endDate: null, category: "shift", title: "День", employeeId: null }),
  // A cell a roster import could not read — exercises the grey «?» square. Real
  // imports produce these whenever the file says something like «Ко».
  entry({ date: dayIso(2), start: null, end: null, endDate: null, category: "shift", title: null, employeeId: 3, unrecognisedCode: "Ко" }),

  // Больничный, ждущий ОК: виден в «На подтверждение», в сетке — бледная «Б».
  entry({ date: dayIso(1), start: null, end: null, endDate: dayIso(2), category: "sick_leave", title: null, employeeId: 4, pending: true }),

  // Чт–Пт: Аня в отпуске (один интервал, показывается в оба дня)
  entry({ date: dayIso(3), start: null, end: null, endDate: dayIso(4), category: "vacation", title: null, employeeId: 1 }),
  // Чт: дежурство не по пресету — своё место, поэтому цвет категории
  entry({ date: dayIso(3), start: "09:00", end: "21:00", endDate: null, category: "duty", title: "Дежурство · Вавилова", employeeId: 3 }),
  entry({ templateId: 1, date: dayIso(3), start: "08:00", end: "17:00", endDate: null, category: "shift", title: "Утро", employeeId: 5 }),
  entry({ templateId: 7, date: dayIso(3), start: "09:00", end: "18:00", endDate: null, category: "duty", title: "Дежурство · Телефон", employeeId: 4 }),

  // Пт
  entry({ templateId: 2, date: dayIso(4), start: "09:00", end: "18:00", endDate: null, category: "shift", title: "День", employeeId: 2 }),
  entry({ templateId: 1, date: dayIso(4), start: "08:00", end: "17:00", endDate: null, category: "shift", title: "Утро", employeeId: 4 }),
  entry({ templateId: 8, date: dayIso(4), start: "09:00", end: "18:00", endDate: null, category: "duty", title: "Дежурство · Вавилова 19", location: "Вавилова 19", employeeId: 3 }),

  // Сб
  entry({ templateId: 3, date: dayIso(5), start: "11:00", end: "20:00", endDate: null, category: "shift", title: "Вечер", employeeId: 1 }),

  // Вс: Олег работает в выходной
  entry({ date: dayIso(6), start: "10:00", end: "18:00", endDate: null, category: "weekend_work", title: null, employeeId: 5 }),
];

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function endOf(s: Shift): string {
  return s.endDate ?? s.date;
}

function overlapsRange(s: Shift, from: string, to: string): boolean {
  return s.date <= to && endOf(s) >= from;
}

export async function mockGetMe(): Promise<Me> {
  await delay(150);
  return MOCK_ME;
}

/**
 * Мок домена read живёт в `@planer/client`, а состояние остаётся здесь.
 *
 * Так потому, что в `ALL_ENTRIES` и `EMPLOYEES` пишут ещё не переехавшие
 * домены — создание и правка записи, распределение, импорт ростера, — и экран
 * администратора рассчитывает, что правка сразу видна в графике. Массивы
 * передаются по ссылке, поэтому мутации остаются видимыми моку.
 *
 * Задержка ненулевая намеренно: в `npm run dev` она делает экраны честными.
 */
/**
 * Мок домена employees — над тем же массивом `EMPLOYEES`.
 *
 * Массив передаётся по ссылке, поэтому правки из «Работников» сразу видны и
 * моку `read` (график, «Команда»), и ещё не переехавшим доменам — отчётам,
 * выходным, сборам, дням рождения. Тот же довод, что и у `read`: пакет владеет
 * формой ответа, фронт — состоянием.
 *
 * `inviteLinkFor` приходит отсюда, потому что имя бота живёт в переменных
 * сборки мини-аппа, а не в пакете.
 */
const employeesMock = createEmployeesMock({ delayMs: 200, state: { employees: EMPLOYEES }, inviteLinkFor });
export { employeesMock };

const readMock = createReadMock({
  delayMs: 250,
  state: {
    get templates() {
      return TEMPLATES;
    },
    get entries() {
      return ALL_ENTRIES;
    },
    get employees() {
      return EMPLOYEES;
    },
    get meId() {
      return MOCK_ME.id;
    },
  },
});

export function mockGetMyShifts(): Promise<MyShifts> {
  return readMock.getMyShifts();
}

export async function mockGetTeamSchedule(from: string, to: string): Promise<TeamScheduleResponse> {
  const schedule = await readMock.getTeamSchedule(from, to);
  // Мок читает праздники из того же списка, что правит `mockSetCalendarDay`:
  // иначе отмеченный руками день не красился бы до перезагрузки страницы.
  return { ...schedule, calendar: mockCalendar.filter((day) => day.date >= from && day.date <= to) };
}

/**
 * In-memory "Обмены" store for local development. The real `GET /api/swaps`
 * returns bare rows with no shift times or counterparty names (see the
 * `SwapRequest` doc comment in `client.ts`) — enriching it server-side is
 * tracked as a follow-up, not done here. This mock instead keeps the fully
 * ENRICHED shape the UI actually renders, and every mutator below
 * (`mockProposeSwap`/`mockAcceptSwap`/`mockDeclineSwap`/`mockCancelSwap`)
 * updates it in place so the "Обмены" tab reflects changes live, without a
 * page reload.
 */

function findShiftById(id: number): Shift {
  const shift = ALL_ENTRIES.find((s) => s.id === id);
  if (!shift) throw new Error(`Unknown shift id ${id}`);
  return shift;
}

/** The one `category === "shift"` entry for this employee on this day — used only to seed realistic swap requests below. */
function shiftOf(employeeId: number, date: string): Shift {
  const shift = ALL_ENTRIES.find((s) => s.employeeId === employeeId && s.date === date && s.category === "shift");
  if (!shift) throw new Error(`No seed shift for employee ${employeeId} on ${date}`);
  return shift;
}

function toSummary(shift: Shift): SwapShiftSummary {
  return { date: shift.date, start: shift.start, end: shift.end, title: shift.title, category: shift.category };
}

let nextSwapId = 1;

/** Builds the enriched request as seen from `MOCK_ME`'s point of view (the mock only ever runs as Аня). */
function buildSwapRequest(input: {
  direction: SwapDirection;
  status: SwapStatus;
  message: string | null;
  createdAt: Date;
  counterpartyId: number;
  yourShift: Shift;
  theirShift: Shift;
}): SwapRequest {
  return {
    id: nextSwapId++,
    direction: input.direction,
    status: input.status,
    message: input.message,
    createdAt: input.createdAt.toISOString(),
    counterpartyName: personName(input.counterpartyId),
    yourShift: toSummary(input.yourShift),
    theirShift: toSummary(input.theirShift),
  };
}

// Seed: 1 incoming request (Игорь proposes to Аня) + 1 outgoing request
// (Аня proposed to Марк), both pending, so the "Обмены" tab has something to
// show from the first load.
const SWAPS: SwapRequest[] = [
  buildSwapRequest({
    direction: "incoming",
    status: "pending",
    message: "Смогу выйти в пятницу вместо тебя — подстрахуешь меня в субботу?",
    createdAt: new Date(Date.now() - 20 * 60 * 60 * 1000),
    counterpartyId: 2, // Игорь Петров
    yourShift: shiftOf(1, dayIso(5)), // Аня, Сб
    theirShift: shiftOf(2, dayIso(4)), // Игорь, Пт
  }),
  buildSwapRequest({
    direction: "outgoing",
    status: "pending",
    message: null,
    createdAt: new Date(Date.now() - 3 * 60 * 60 * 1000),
    counterpartyId: 3, // Марк Волков
    yourShift: shiftOf(1, dayIso(2)), // Аня, Ср
    theirShift: shiftOf(3, dayIso(1)), // Марк, Вт
  }),
];

export async function mockGetSwaps(): Promise<SwapRequest[]> {
  await delay(200);
  return [...SWAPS].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function mockProposeSwap(fromShiftId: number, toShiftId: number, message?: string): Promise<SwapRequest> {
  await delay(300);
  const fromShift = findShiftById(fromShiftId);
  const toShift = findShiftById(toShiftId);
  const request = buildSwapRequest({
    direction: "outgoing",
    status: "pending",
    message: message?.trim() ? message.trim() : null,
    createdAt: new Date(),
    counterpartyId: toShift.employeeId ?? MOCK_ME.id,
    yourShift: fromShift,
    theirShift: toShift,
  });
  SWAPS.unshift(request);
  return request;
}

function resolveSwap(id: number, status: SwapStatus): void {
  const index = SWAPS.findIndex((s) => s.id === id);
  if (index === -1) return;
  SWAPS[index] = { ...SWAPS[index]!, status };
}

export async function mockAcceptSwap(id: number): Promise<void> {
  await delay(250);
  resolveSwap(id, "accepted");
}

export async function mockDeclineSwap(id: number): Promise<void> {
  await delay(250);
  resolveSwap(id, "declined");
}

export async function mockCancelSwap(id: number): Promise<void> {
  await delay(250);
  resolveSwap(id, "cancelled");
}

/**
 * In-memory "Работа в выходные дни" (weekend marketplace) store for local development —
 * open vacant slots the caller (Аня) can raise a hand for, plus offers an
 * admin already addressed to her. Every mutator updates it in place so the
 * tab reflects taps live, mirroring the swaps mock above.
 */

interface SlotSeed {
  slot: VacantSlot;
  interestedIds: Set<number>;
  /** Who is already going — workers see this too, not just admins. */
  assignees: { employeeId: number; name: string; status: string }[];
}

const WEEKEND_SLOTS: SlotSeed[] = [
  {
    slot: { id: 101, date: dayIso(5), start: "10:00", end: "18:00", title: "Ярмарка выходного дня", location: "ТЦ Авиапарк", note: "Нужен один человек на стенд", status: "open" },
    interestedIds: new Set([3]),
    assignees: [{ employeeId: 5, name: personName(5), status: "confirmed" }],
  },
  {
    slot: { id: 102, date: dayIso(6), start: "11:00", end: "19:00", title: null, location: "Склад на Вавилова", note: null, status: "open" },
    interestedIds: new Set([1, 5]), // Аня уже записалась
    assignees: [],
  },
  {
    slot: { id: 103, date: dayIso(12), start: "09:00", end: "15:00", title: "Инвентаризация", location: null, note: "Полдня, оплата в двойном размере", status: "open" },
    interestedIds: new Set(),
    assignees: [],
  },
];

const OFFERS: WeekendOffer[] = [
  {
    assignment: { id: 501, status: "offered", hours: 8 },
    slot: { id: 104, date: dayIso(13), start: "10:00", end: "18:00", title: "Праздничная смена", location: "Главный офис", note: null, status: "assigned" },
  },
];

export async function mockGetWeekendSlots(): Promise<WeekendSlotView[]> {
  await delay(250);
  return WEEKEND_SLOTS.filter((s) => s.slot.status === "open").map((s) => ({
    slot: s.slot,
    interested: s.interestedIds.has(MOCK_ME.id),
    assignees: [...s.assignees],
  }));
}

export async function mockExpressInterest(slotId: number): Promise<void> {
  await delay(250);
  WEEKEND_SLOTS.find((s) => s.slot.id === slotId)?.interestedIds.add(MOCK_ME.id);
}

export async function mockWithdrawInterest(slotId: number): Promise<void> {
  await delay(250);
  WEEKEND_SLOTS.find((s) => s.slot.id === slotId)?.interestedIds.delete(MOCK_ME.id);
}

export async function mockGetWeekendOffers(): Promise<WeekendOffer[]> {
  await delay(200);
  return OFFERS.filter((o) => o.assignment.status !== "declined");
}

function setOfferStatus(id: number, status: WeekendOffer["assignment"]["status"]): void {
  const offer = OFFERS.find((o) => o.assignment.id === id);
  if (offer) offer.assignment = { ...offer.assignment, status };
}

export async function mockConfirmOffer(id: number): Promise<void> {
  await delay(250);
  setOfferStatus(id, "confirmed");
}

export async function mockDeclineOffer(id: number): Promise<void> {
  await delay(250);
  setOfferStatus(id, "declined");
}

/* ===========================================================================
 * Admin ("Админ" tab) mocks
 *
 * Mirrors `admin/src/api/mock.ts`, but reuses this module's existing roster
 * (`EMPLOYEES`) and schedule (`ALL_ENTRIES`) so the admin schedule edits show
 * up in the worker "Смены"/"Команда" views too — it's one shared dataset.
 * =========================================================================== */

// --- Работники --------------------------------------------------------------

// --- Расписание -------------------------------------------------------------

const TEMPLATES: readonly Template[] = [
  { id: 1, sortOrder: 1, name: "Утро", accent: "gold", start: "08:00", end: "17:00", fridayStart: "08:00", fridayEnd: "15:45", isLate: false, sendReminder: true, category: "shift", location: null },
  { id: 2, sortOrder: 2, name: "День", accent: "blue", start: "09:00", end: "18:00", fridayStart: "09:00", fridayEnd: "16:45", isLate: false, sendReminder: false, category: "shift", location: null },
  { id: 3, sortOrder: 3, name: "Вечер", accent: "violet", start: "11:00", end: "20:00", fridayStart: "12:00", fridayEnd: "20:00", isLate: true, sendReminder: false, category: "shift", location: null },
  { id: 4, sortOrder: 4, name: "Ночь", accent: "indigo", start: "15:00", end: "23:00", fridayStart: "16:00", fridayEnd: "23:00", isLate: true, sendReminder: true, category: "shift", location: null },
  { id: 5, sortOrder: 5, name: "Дежурство · Поклонка", accent: "teal", start: "09:00", end: "18:00", fridayStart: "09:00", fridayEnd: "16:45", isLate: false, sendReminder: true, category: "duty", location: "Поклонка" },
  { id: 6, sortOrder: 0, name: "Дежурство с 07:00", accent: "amber", start: "07:00", end: "16:00", fridayStart: "07:00", fridayEnd: "14:45", isLate: false, sendReminder: true, category: "duty", location: null },
  { id: 7, sortOrder: 6, name: "Дежурство · Телефон", accent: "rose", start: "09:00", end: "18:00", fridayStart: "09:00", fridayEnd: "16:45", isLate: false, sendReminder: true, category: "duty", location: null },
  { id: 8, sortOrder: 7, name: "Дежурство · Вавилова 19", accent: "green", start: "09:00", end: "18:00", fridayStart: "09:00", fridayEnd: "16:45", isLate: false, sendReminder: true, category: "duty", location: "Вавилова 19" },
];

export function mockGetTemplates(): Promise<Template[]> {
  return readMock.getTemplates() as Promise<Template[]>;
}

/** Реального `notifyEntryChange` в DEV-моке нет, поэтому «дошло до N из M» —
 *  по числу людей из `employeeIds`, у кого в моке есть телеграм. */
function mockReach(employeeIds: readonly number[]): { delivered: number; intended: number } {
  const unique = [...new Set(employeeIds)];
  const withTelegram = unique.filter((id) => EMPLOYEES.find((e) => e.id === id)?.telegramUserId != null);
  return { delivered: withTelegram.length, intended: unique.length };
}

export async function mockCreateEntry(input: NewEntryInput): Promise<{ entry: Shift; notified: { delivered: number; intended: number } }> {
  await delay(250);
  const created: Shift = {
    id: nextId++,
    date: input.date,
    start: input.start ?? null,
    end: input.end ?? null,
    endDate: input.endDate ?? null,
    category: input.category,
    title: input.title ?? null,
    location: input.location ?? null,
    templateId: input.templateId ?? null,
    employeeId: input.employeeId ?? null,
    unrecognisedCode: null,
    employeeName: input.employeeId != null ? personName(input.employeeId) : undefined,
  };
  ALL_ENTRIES.push(created);
  return { entry: created, notified: mockReach(input.employeeId != null ? [input.employeeId] : []) };
}

/**
 * Праздники DEV-мока: один день, чтобы экран было чем проверить руками.
 *
 * Живёт между вызовами, как и остальные переключатели мока: отметив день
 * рабочим, следующий `getTeamSchedule` отдаёт его уже таким.
 */
export const mockCalendar: { date: string; kind: "holiday" | "workday"; note: string | null; source: "auto" | "manual" }[] = [
  { date: "2026-06-12", kind: "holiday", note: "День России", source: "auto" },
];

export function mockDayCalendar() {
  return calendarFrom(mockCalendar);
}

/** DEV-рычаг автозагрузки: ведёт себя как настоящий между вызовами. */
let mockHolidaysAuto = true;

export async function mockSetHolidaysAuto(enabled: boolean): Promise<void> {
  await delay(150);
  mockHolidaysAuto = enabled;
}

export function mockHolidaysAutoValue(): boolean {
  return mockHolidaysAuto;
}

/** «Обновить сейчас» в DEV: год текущий загружен, следующий ещё не опубликован. */
export async function mockRefreshHolidays(): Promise<HolidayRefreshYear[]> {
  await delay(300);
  const year = new Date().getUTCFullYear();
  return [
    { year, status: "ok", added: mockCalendar.length, removed: 0 },
    { year: year + 1, status: "missing", added: 0, removed: 0 },
  ];
}

export async function mockSetCalendarDay(
  date: string,
  kind: "holiday" | "workday" | null,
  note: string | null,
): Promise<CalendarDayMarkResult> {
  await delay(150);
  const at = mockCalendar.findIndex((day) => day.date === date);
  if (at >= 0) mockCalendar.splice(at, 1);
  // Мок выходные смены не считает: предупреждение видно только с настоящим сервером.
  if (kind === null) return { day: null, weekendLeftovers: 0 };
  const row: CalendarDayDto = { date, kind, note, source: "manual" };
  mockCalendar.push(row);
  return { day: row, weekendLeftovers: 0 };
}

/**
 * Демо-расстановка диапазоном.
 *
 * Дни считает та же `planEntryRange`, что и сервер, а не своё похожее правило:
 * мок со своим счётом — второй источник правды, расходящийся с продом молча и
 * именно там, где демо показывают человеку.
 */
export async function mockCreateEntryRange(input: NewEntryRangeInput): Promise<EntryRangeResult> {
  await delay(300);
  // Занятость с ВИДОМ — та же `entryRangeOccupancy`, что на сервере: рабочую
  // запись перезапись заменит, отпуск оставит (или вырежет по флагу), а день с
  // двумя записями пропустит.
  const occupancy = entryRangeOccupancy(ALL_ENTRIES.filter((s) => s.employeeId === input.employeeId));
  const { occupied, work: holder, absence: absenceOn } = occupancy;
  // Замена одного отсутствия — те же проверки и те же слова, что у сервера.
  let replaceAbsenceDays: Set<string> | undefined;
  if (input.replaceAbsenceEntryId != null) {
    const refused = replaceAbsenceTargetError(ALL_ENTRIES.find((s) => s.id === input.replaceAbsenceEntryId), input.employeeId);
    if (refused) throw new Error(refused);
    replaceAbsenceDays = absenceDaysOf(occupancy, input.replaceAbsenceEntryId);
  }
  const mode = input.mode ?? "fill";
  const plan = planEntryRange({
    from: input.from,
    to: input.to,
    category: input.category,
    includeWeekends: input.includeWeekends ?? false,
    mode,
    replaceAbsences: input.replaceAbsences ?? false,
    replaceAbsenceDays,
    occupied,
    // DEV-мок живёт без базы: праздников у него нет, и выдумывать их нечем.
    calendar: mockDayCalendar(),
  });
  const span = isAbsence(input.category) && input.to !== input.from;
  const rewrites = new Set(plan.rewritten);
  const fields = (date: string) => ({
    date,
    endDate: span ? input.to : null,
    start: input.start ?? null,
    end: input.end ?? null,
    category: input.category,
    title: input.title ?? null,
    templateId: input.templateId ?? null,
    employeeId: input.employeeId,
  });

  // Отсутствие режется по тем же кускам, что на сервере: первый — та же
  // запись, остальные — новые с теми же полями, ничего не осталось — удаляется.
  const cutDays = new Map<Shift, string[]>();
  for (const date of plan.replacedAbsence) {
    const row = absenceOn.get(date)!;
    cutDays.set(row, [...(cutDays.get(row) ?? []), date]);
  }
  for (const [row, days] of cutDays) {
    const [first, ...rest] = cutDaysFromSpan(row, days);
    if (!first) {
      ALL_ENTRIES.splice(ALL_ENTRIES.indexOf(row), 1);
      continue;
    }
    Object.assign(row, first);
    for (const piece of rest) ALL_ENTRIES.push({ ...row, ...piece, id: nextId++ });
  }

  const created: Shift[] = [];
  const updated: Shift[] = [];
  for (const date of plan.days) {
    const existing = rewrites.has(date) ? holder.get(date) : undefined;
    if (!existing) {
      created.push(entry(fields(date)));
      continue;
    }
    Object.assign(existing, fields(date), { location: null, unrecognisedCode: null });
    updated.push(existing);
  }
  ALL_ENTRIES.push(...created);
  const touched = created.length + updated.length;
  return {
    created, updated, skipped: plan.skipped, replacedAbsence: plan.replacedAbsence,
    notified: mockReach(touched > 0 ? [input.employeeId] : []),
  };
}

/** Один запрос вместо цикла — DEV-мок отвечает так же, чтобы «Заполнить неделю»
 *  вело себя в разработке так же, как на живом сервере: одно письмо на человека,
 *  не письмо на каждый созданный день. */
export async function mockCreateEntries(inputs: NewEntryInput[]): Promise<{ created: number; notified: { delivered: number; intended: number } }> {
  await delay(300);
  const employeeIds: number[] = [];
  for (const input of inputs) {
    const created: Shift = {
      id: nextId++,
      date: input.date,
      start: input.start ?? null,
      end: input.end ?? null,
      endDate: input.endDate ?? null,
      category: input.category,
      title: input.title ?? null,
      location: input.location ?? null,
      templateId: input.templateId ?? null,
      employeeId: input.employeeId ?? null,
      unrecognisedCode: null,
      employeeName: input.employeeId != null ? personName(input.employeeId) : undefined,
    };
    ALL_ENTRIES.push(created);
    if (input.employeeId != null) employeeIds.push(input.employeeId);
  }
  return { created: inputs.length, notified: mockReach(employeeIds) };
}

export async function mockUpdateEntry(id: number, input: NewEntryInput): Promise<{ entry: Shift; notified: { delivered: number; intended: number } }> {
  await delay(250);
  const shift = ALL_ENTRIES.find((s) => s.id === id);
  if (!shift) throw new Error(`Unknown entry id ${id}`);
  shift.date = input.date;
  shift.category = input.category;
  shift.start = input.start ?? null;
  shift.end = input.end ?? null;
  shift.endDate = input.endDate ?? null;
  shift.title = input.title ?? null;
  shift.location = input.location ?? null;
  // Как сервер (`updateEntrySchema.partial`): пропущенное поле — «не менять»,
  // `null` — снять человека с записи.
  if (input.employeeId !== undefined) {
    shift.employeeId = input.employeeId;
    shift.employeeName = input.employeeId != null ? personName(input.employeeId) : undefined;
  }
  return { entry: shift, notified: mockReach(shift.employeeId != null ? [shift.employeeId] : []) };
}

export async function mockDeleteEntry(id: number): Promise<{ notified: { delivered: number; intended: number } }> {
  await delay(150);
  const index = ALL_ENTRIES.findIndex((s) => s.id === id);
  if (index === -1) return { notified: { delivered: 0, intended: 0 } };
  const [removed] = ALL_ENTRIES.splice(index, 1);
  return { notified: mockReach(removed?.employeeId != null ? [removed.employeeId] : []) };
}

/**
 * Самозапись работника в DEV-моке.
 *
 * Отказы считает та же `selfEntryRefusal` из `@planer/shared`, что и сервер, а
 * не список условий, набранный здесь заново: мок, который разрешает больше
 * настоящей ручки, врёт ровно про то, ради чего его открывают — про поведение
 * формы на отказе.
 *
 * Письма админам тут нет и быть не может: телеграма в DEV нет вовсе.
 */
/**
 * Смены, которые больничный оставляет без человека, — как их считает сервер.
 *
 * Кандидаты — активные, у кого в этот день ничего не стоит: то же правило, что
 * в `handoverCandidates`. Мок, показывающий занятого коллегу, врал бы ровно про
 * то, ради чего второй шаг формы и существует.
 */
function mockHandoverDrafts(input: SelfEntryInput, sickId: number): HandoverDraft[] {
  if (input.category !== "sick_leave") return [];
  const from = input.date;
  const to = input.endDate ?? input.date;
  return ALL_ENTRIES.filter(
    (entry) =>
      entry.employeeId === MOCK_ME.id &&
      entry.id !== sickId &&
      entry.category === "shift" &&
      entry.date >= from &&
      entry.date <= to,
  ).map((shift) => ({
    id: nextId++,
    shiftLine: `${shift.date} · ${shift.start ?? "весь день"}${shift.end ? `–${shift.end}` : ""} · ${shift.title ?? "Смена"}`,
    candidates: EMPLOYEES.filter(
      (employee) =>
        employee.isActive &&
        employee.id !== MOCK_ME.id &&
        !employee.excludedFromSwaps &&
        !ALL_ENTRIES.some((entry) => entry.employeeId === employee.id && entry.date === shift.date),
    ).map((employee) => ({ id: employee.id, displayName: employee.displayName })),
  }));
}

/** Мок черновиков после ОК админа: те же, что строит форма, по моему подтверждённому больничному. */
export async function mockGetMyHandoverDrafts(): Promise<HandoverDraft[]> {
  await delay(200);
  const sick = ALL_ENTRIES.find((e) => e.employeeId === MOCK_ME.id && e.category === "sick_leave" && !e.pending);
  return sick ? mockHandoverDrafts({ category: "sick_leave", date: sick.date, endDate: sick.endDate }, sick.id) : [];
}

export async function mockCreateSelfEntry(input: SelfEntryInput): Promise<{ entry: Shift; handovers: HandoverDraft[]; pending: boolean }> {
  await delay(250);
  const today = toISODate(new Date());
  const refusal = selfEntryRefusal(
    { category: input.category, date: input.date, endDate: input.category === "sick_leave" ? input.endDate : null },
    today,
    // Как сервер: роль снимает правила работника (`admin: me.isAdmin` в `my-entries.ts`).
    { admin: MOCK_ME.isAdmin },
  );
  if (refusal) throw new Error(refusal);
  const created: Shift = {
    id: nextId++,
    date: input.date,
    start: input.category === "offsite" ? input.start : null,
    end: input.category === "offsite" ? input.end : null,
    endDate: input.category === "sick_leave" ? (input.endDate ?? null) : null,
    category: input.category,
    title: input.category === "offsite" ? input.title : null,
    location: input.category === "offsite" ? (input.location ?? null) : null,
    templateId: null,
    employeeId: MOCK_ME.id,
    unrecognisedCode: null,
    employeeName: personName(MOCK_ME.id),
    // Мок повторяет сервер: свой больничный админ подтверждает сам, чужой ждёт ОК.
    ...(input.category === "sick_leave" && !MOCK_ME.isAdmin ? { pending: true as const } : {}),
  };
  ALL_ENTRIES.push(created);
  return { entry: created, handovers: created.pending ? [] : mockHandoverDrafts(input, created.id), pending: created.pending === true };
}

/** DEV-мок писем не шлёт — телеграма здесь нет вовсе; форма проверяется по факту вызова. */
export async function mockOfferHandover(_handoverId: number, _toEmployeeId: number): Promise<void> {
  await delay(200);
}

export async function mockSkipHandover(_handoverId: number): Promise<void> {
  await delay(200);
}

export async function mockUpdateSelfEntry(id: number, input: SelfEntryInput): Promise<Shift> {
  await delay(250);
  const today = toISODate(new Date());
  const shift = ALL_ENTRIES.find((s) => s.id === id && s.employeeId === MOCK_ME.id);
  // Чужая и несуществующая — один ответ, как на сервере: подтверждать, что
  // чужая запись существует, здесь тоже нечем.
  if (!shift) throw new Error("not_found");
  const editRefusal = selfEntryEditRefusal(shift, today, { admin: MOCK_ME.isAdmin });
  if (editRefusal) throw new Error(editRefusal);
  const moveRefusal = selfEntryRefusal(
    { category: input.category, date: input.date, endDate: input.category === "sick_leave" ? input.endDate : null },
    today,
    { admin: MOCK_ME.isAdmin },
  );
  if (moveRefusal) throw new Error(moveRefusal);
  if (shift.category !== input.category) throw new Error("Вид записи менять нельзя");

  shift.date = input.date;
  shift.endDate = input.category === "sick_leave" ? (input.endDate ?? null) : null;
  shift.start = input.category === "offsite" ? input.start : null;
  shift.end = input.category === "offsite" ? input.end : null;
  shift.title = input.category === "offsite" ? input.title : null;
  shift.location = input.category === "offsite" ? (input.location ?? null) : null;
  return shift;
}

export async function mockDeleteSelfEntry(id: number): Promise<void> {
  await delay(150);
  const index = ALL_ENTRIES.findIndex((s) => s.id === id && s.employeeId === MOCK_ME.id);
  if (index === -1) throw new Error("not_found");
  const refusal = selfEntryEditRefusal(ALL_ENTRIES[index]!, toISODate(new Date()), { admin: MOCK_ME.isAdmin });
  if (refusal) throw new Error(refusal);
  ALL_ENTRIES.splice(index, 1);
}

// --- Работа в выходные дни (admin) + учёт часов ------------------------------

let nextAdminSlotId = 300;
const ADMIN_SLOTS: AdminSlotView[] = [
  {
    slot: { id: 301, date: dayIso(5), start: "10:00", end: "18:00", title: "Ярмарка выходного дня", location: "ТЦ Авиапарк", note: "Нужен один человек на стенд", status: "open" },
    interested: [
      { employeeId: 3, name: personName(3), confirmedThisMonth: 0, passedOver: 2, absence: null },
      { employeeId: 2, name: personName(2), confirmedThisMonth: 1, passedOver: 0, absence: null },
      { employeeId: 5, name: personName(5), confirmedThisMonth: 2, passedOver: 0, absence: "vacation" },
    ],
    assignees: [],
  },
  {
    slot: { id: 302, date: dayIso(6), start: "11:00", end: "19:00", title: null, location: "Склад на Вавилова", note: null, status: "open" },
    interested: [
      { employeeId: 4, name: personName(4), confirmedThisMonth: 0, passedOver: 2, absence: null },
      { employeeId: 5, name: personName(5), confirmedThisMonth: 2, passedOver: 0, absence: null },
    ],
    assignees: [],
  },
  {
    slot: { id: 303, date: dayIso(12), start: "09:00", end: "15:00", title: "Инвентаризация", location: null, note: "Полдня, оплата в двойном размере", status: "open" },
    interested: [],
    assignees: [],
  },
];

/** Confirmed weekend work already logged — the payroll ledger backing the CSV export. */
const PAYROLL: PayrollRow[] = [
  { employeeId: 5, employeeName: personName(5), date: dayIso(-9), hours: 8 },
  { employeeId: 4, employeeName: personName(4), date: dayIso(-2), hours: 6 },
  { employeeId: 5, employeeName: personName(5), date: dayIso(-1), hours: 8 },
];

export async function mockGetAdminWeekendSlots(): Promise<AdminSlotView[]> {
  await delay(250);
  // Закрытые («набрали») админ видит до их даты — как на сервере.
  return ADMIN_SLOTS.filter((s) => s.slot.status === "open" || s.slot.status === "closed").map((s) => ({
    slot: s.slot,
    interested: [...s.interested].sort(
      (a, b) => a.confirmedThisMonth - b.confirmedThisMonth || b.passedOver - a.passedOver,
    ),
    assignees: [...s.assignees],
  }));
}

export async function mockPostSlot(input: NewSlotInput): Promise<VacantSlot & { delivered: number; intended: number }> {
  await delay(250);
  const slot: VacantSlot = {
    id: nextAdminSlotId++,
    date: input.date,
    start: input.start,
    end: input.end,
    title: input.title?.trim() ? input.title.trim() : null,
    location: input.location?.trim() ? input.location.trim() : null,
    note: input.note?.trim() ? input.note.trim() : null,
    status: "open",
  };
  ADMIN_SLOTS.unshift({ slot, interested: [], assignees: [] });
  // Not everybody in the demo roster linked Telegram — so the notice has
  // something to say about how far the call for volunteers got.
  const team = EMPLOYEES.filter((e) => e.isActive);
  return { ...slot, delivered: team.filter((e) => e.telegramUserId != null).length, intended: team.length };
}

let nextAssignmentId = 900;
/** Назначение → его запись в графике мока, чтобы снятие убирало ровно её. */
const WEEKEND_ENTRY_OF = new Map<number, number>();

/**
 * Как сервер (`assignSlot`): те же проверки в том же порядке и те же фразы
 * (`ASSIGN_REFUSAL_TEXT`, `weekendBusyRefusal` + `entryLineOf`), и запись
 * «Работа в выходной» в графике. Без этого dev-мок молча ставил человека поверх
 * его смены, а ветки отказа на экране нельзя было увидеть, не поднимая сервер.
 * Календаря мок не ведёт, поэтому `not_weekend` здесь не бывает.
 */
export async function mockAssignSlot(slotId: number, employeeId: number): Promise<void> {
  await delay(250);
  const view = ADMIN_SLOTS.find((s) => s.slot.id === slotId);
  if (!view) throw new Error(ASSIGN_REFUSAL_TEXT.not_found);
  if (view.slot.status === "closed") throw new Error(ASSIGN_REFUSAL_TEXT.not_open);
  if (view.slot.date < toISODate(new Date())) throw new Error(ASSIGN_REFUSAL_TEXT.slot_passed);
  const person = EMPLOYEES.find((e) => e.id === employeeId);
  if (!person?.isActive) throw new Error(ASSIGN_REFUSAL_TEXT.not_active);
  if (!takesPartInAssignment(person)) throw new Error(ASSIGN_REFUSAL_TEXT.excluded);
  if (!view.interested.some((i) => i.employeeId === employeeId)) throw new Error(ASSIGN_REFUSAL_TEXT.not_interested);
  // Повторное «Назначить» — ничего не меняет, как на сервере.
  if (view.assignees.some((a) => a.employeeId === employeeId)) return;
  // Отпуск — пометка, а не запрет (решение 2026-07-30); смена, включая ночь накануне, — запрет.
  const clash = ALL_ENTRIES.find((s) => s.employeeId === employeeId && !isAbsence(s.category) && entriesClash(s, view.slot));
  if (clash) throw new Error(weekendBusyRefusal(personName(employeeId), entryLineOf(clash)));

  const work = entry({
    date: view.slot.date,
    start: view.slot.start,
    end: view.slot.end,
    endDate: null,
    category: "weekend_work",
    title: view.slot.title ?? "Работа в выходной",
    location: view.slot.location,
    employeeId,
  });
  ALL_ENTRIES.push(work);
  const assignmentId = nextAssignmentId++;
  WEEKEND_ENTRY_OF.set(assignmentId, work.id);
  // The slot stays open — it may need more than one person.
  view.assignees.push({ assignmentId, employeeId, name: personName(employeeId), status: "offered" });
  // Mirror the real flow's eventual outcome for the demo ledger.
  const hours = slotDurationHours(view.slot.start, view.slot.end);
  PAYROLL.push({ employeeId, employeeName: personName(employeeId), date: view.slot.date, hours });
}

export async function mockUnassignSlot(assignmentId: number): Promise<void> {
  await delay(200);
  for (const view of ADMIN_SLOTS) {
    const i = view.assignees.findIndex((a) => a.assignmentId === assignmentId);
    if (i !== -1) {
      view.assignees.splice(i, 1);
      // Как сервер: снятие убирает и запись из графика.
      const entryId = WEEKEND_ENTRY_OF.get(assignmentId);
      const at = ALL_ENTRIES.findIndex((s) => s.id === entryId);
      if (at !== -1) ALL_ENTRIES.splice(at, 1);
      WEEKEND_ENTRY_OF.delete(assignmentId);
      return;
    }
  }
}

/**
 * Демо «Набрали, закрыть»: как сервер — статус closed, назначенные остаются,
 * «отбой» получают желающие без назначения. Повтор — ноль писем.
 */
export async function mockCloseSlot(slotId: number): Promise<{ toldOff: number }> {
  await delay(200);
  const view = ADMIN_SLOTS.find((s) => s.slot.id === slotId);
  if (!view || view.slot.status === "closed") return { toldOff: 0 };
  view.slot.status = "closed";
  const assigned = new Set(view.assignees.map((a) => a.employeeId));
  return { toldOff: view.interested.filter((p) => !assigned.has(p.employeeId)).length };
}

function slotDurationHours(start: string, end: string): number {
  const toMin = (hhmm: string) => Number(hhmm.split(":")[0]) * 60 + Number(hhmm.split(":")[1]);
  const startMin = toMin(start);
  let endMin = toMin(end);
  if (endMin <= startMin) endMin += 24 * 60;
  return (endMin - startMin) / 60;
}

export async function mockGetPayroll(from: string, to: string): Promise<PayrollRow[]> {
  await delay(200);
  return PAYROLL.filter((r) => r.date >= from && r.date <= to).sort(
    (a, b) => a.employeeName.localeCompare(b.employeeName) || a.date.localeCompare(b.date),
  );
}

function csvField(v: string): string {
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export async function mockGetPayrollCsv(from: string, to: string): Promise<string> {
  const rows = await mockGetPayroll(from, to);
  const lines = rows.map((r) => [csvField(r.employeeName), r.date, String(r.hours)].join(","));
  return ["Работник,Дата,Часы", ...lines].join("\n");
}

// --- Roster CSV (the ФИО × даты matrix) --------------------------------------
// DEV mirror of server/src/roster/*: enough behaviour that the upload screen can be
// exercised end to end with no backend — including the two cases that used to be
// dead ends, an unreadable code and a period that is already full.

/** DEV store for who may take each preset and who asked for it. Empty = everyone. */
const TEMPLATE_ROLES = new Map<number, { pool: number[]; preference: Record<number, number> }>();
/** DEV-хранилище нормы дня. Пусто — «не считаем», как и в базе по умолчанию. */
const TEMPLATE_COVERAGE = new Map<number, number[]>();

/** DEV: метка молчит — мок-график нехватку показывает плашкой на самом экране. */
export async function mockGetAdminShortfall(): Promise<AdminShortfall> {
  return { total: 0, firstDate: null };
}

/** DEV: отметок «Знаю про дату» нет. */
export async function mockGetCoverageAcks(_from: string, _to: string): Promise<CoverageAcks> {
  return { dates: [] };
}

export async function mockGetTemplateRoles(): Promise<TemplateRolesView[]> {
  await delay(180);
  return TEMPLATES.map((template) => ({
    templateId: template.id,
    name: template.name,
    category: template.category,
    accent: template.accent,
    pool: [...(TEMPLATE_ROLES.get(template.id)?.pool ?? [])],
    preference: { ...(TEMPLATE_ROLES.get(template.id)?.preference ?? {}) },
    checklistIds: CHECKLISTS.filter((l) => l.templateIds.includes(template.id)).map((l) => l.id),
    coverage: [...(TEMPLATE_COVERAGE.get(template.id) ?? [0, 0, 0, 0, 0, 0, 0])],
    sendReminder: template.sendReminder,
    reminderText: TEMPLATE_REMINDER_TEXT.get(template.id) ?? null,
  }));
}

export async function mockSetTemplateCoverage(templateId: number, coverage: number[]): Promise<void> {
  await delay(150);
  TEMPLATE_COVERAGE.set(templateId, [...coverage]);
}

/** DEV-хранилище своих текстов напоминания. Нет записи — стандартный текст. */
const TEMPLATE_REMINDER_TEXT = new Map<number, string>();

export async function mockSetTemplateReminder(
  templateId: number,
  sendReminder: boolean,
  reminderText: string | null,
): Promise<void> {
  await delay(150);
  const template = TEMPLATES.find((t) => t.id === templateId);
  if (template) template.sendReminder = sendReminder;
  // Пустой текст — это «вернуть стандартный», ровно как на сервере.
  if (reminderText?.trim()) TEMPLATE_REMINDER_TEXT.set(templateId, reminderText.trim());
  else TEMPLATE_REMINDER_TEXT.delete(templateId);
}

export async function mockSaveTemplateRoles(
  templateId: number,
  pool: number[],
  preference: Record<number, number>,
): Promise<void> {
  await delay(200);
  const active = new Set(EMPLOYEES.filter((e) => e.isActive).map((e) => e.id));
  const bad = [...new Set([...pool, ...Object.keys(preference).map(Number)])].filter((id) => !active.has(id));
  if (bad.length > 0) throw new Error(`неизвестные сотрудники: ${bad.join(", ")}`);
  TEMPLATE_ROLES.set(templateId, {
    pool: [...new Set(pool)],
    preference: Object.fromEntries(Object.entries(preference).filter(([, weight]) => weight > 0)),
  });
}

/** DEV rotation: same ordering rule as the server — newcomers first, then by how
 *  long ago somebody last held the preset. */
const ROTATION_UNITS = new Map<number, "day" | "week">();

export async function mockSetRotationUnit(templateId: number, rotationUnit: "day" | "week"): Promise<void> {
  await delay(150);
  ROTATION_UNITS.set(templateId, rotationUnit);
}

export async function mockGetTemplateQueue(templateId: number): Promise<TemplateQueue> {
  await delay(200);
  const unit = ROTATION_UNITS.get(templateId) ?? "day";
  const asOf = toISODate(new Date());
  const pool = new Set(TEMPLATE_ROLES.get(templateId)?.pool ?? []);
  const eligible = EMPLOYEES.filter((e) => e.isActive && (pool.size === 0 || pool.has(e.id)));

  const lastHeld = new Map<number, string>();
  for (const shift of ALL_ENTRIES) {
    if (shift.templateId !== templateId || shift.employeeId == null) continue;
    const seen = lastHeld.get(shift.employeeId);
    if (!seen || shift.date > seen) lastHeld.set(shift.employeeId, shift.date);
  }

  const queue = rotationQueue(
    eligible.map((employee) => ({
      employeeId: employee.id,
      displayName: employee.displayName,
      rosterOrder: EMPLOYEES.indexOf(employee),
      lastHeld: lastHeld.get(employee.id) ?? null,
    })),
    asOf,
  ).map((turn) => ({
    employeeId: turn.employeeId,
    displayName: turn.displayName,
    daysSince: turn.daysSince,
    label: describeTurn(turn, unit),
  }));

  return { templateId, rotationUnit: unit, asOf, queue };
}

// --- Отчёты и журнал ---------------------------------------------------------

const MOCK_JOURNAL_TYPES = ["entry_created", "entry_updated", "entry_deleted", "swap_accepted", "roster_import"];

// actorId rides along for filtering; it isn't part of the JournalEvent the API
// returns per row (the row only ever carries the resolved name).
const JOURNAL: (JournalEvent & { actorId: number | null })[] = Array.from({ length: 34 }, (_, index) => {
  const actor = EMPLOYEES[index % 3] ?? null;
  return {
    id: 1000 - index,
    type: MOCK_JOURNAL_TYPES[index % MOCK_JOURNAL_TYPES.length]!,
    createdAt: new Date(Date.now() - index * 3_600_000).toISOString(),
    actorName: actor?.displayName ?? null,
    actorId: actor?.id ?? null,
    payload: { entryId: 500 + index },
  };
});

export async function mockGetJournal(params: { types?: string[]; actor?: number; limit?: number; offset?: number }): Promise<JournalPage> {
  await delay(200);
  const types = params.types ?? [];
  const matching = JOURNAL.filter(
    (event) => (types.length === 0 || types.includes(event.type)) && (params.actor == null || event.actorId === params.actor),
  );
  const limit = params.limit ?? 30;
  const offset = params.offset ?? 0;
  const actorsById = new Map(JOURNAL.filter((e) => e.actorId != null).map((e) => [e.actorId!, e.actorName!]));
  const availableActors = [...actorsById.entries()]
    .map(([id, displayName]) => ({ id, displayName }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName, "ru"));
  return {
    total: matching.length,
    limit,
    offset,
    availableTypes: [...new Set(JOURNAL.map((e) => e.type))].sort(),
    availableActors,
    events: matching.slice(offset, offset + limit).map(({ actorId: _actorId, ...event }) => event),
  };
}

// --- Сборы (ДР и кастомные) --------------------------------------------------
// Мок считает предпросмотр, заголовок, статус и активность теми же функциями
// из @planer/shared, что и сервер (`outgoingCollectionMessage`, `collectionTitle`,
// `collectionStatus`, `isCollectionActive`, `compareCollections`) — иначе
// DEV-режим начнёт показывать не тот текст, который реально уйдёт в бою.

/** Сборы DEV-режима: живут в памяти вкладки, как и весь остальной мок. */
const COLLECTIONS: Collection[] = [];
let nextCollectionId = 1;

/**
 * Один живой сбор в DEV — иначе экран «Сборы» открывается пустым и посмотреть на
 * него глазами (карточку, кнопки, «Разослано · N») нельзя вовсе.
 *
 * Разосланный и открытый: именно в таком состоянии на карточке видно и «Открыть»,
 * и «Собрали», то есть ровно то, что чаще всего и правят.
 */
function seedCollection(patch: Partial<Collection>): void {
  COLLECTIONS.push({
    id: nextCollectionId++, kind: "custom", employeeId: null, year: null, celebratedOn: null,
    title: null, eventDate: null, deadline: null, amountPerPerson: null, totalGoal: null,
    collectUrl: null, messageText: null, closedAt: null, scheduledSendOn: null,
    scheduleNotifiedAt: null, autoSendOn: null, autoSentAt: null, sentAt: null, sentCount: 0, sendCount: 0,
    recipientGroupId: null, createdAt: new Date().toISOString(), ...patch,
  });
}
seedCollection({
  title: "Кофемашина в переговорку", collectUrl: "https://messenger.sberbank.ru/sl/xxxx",
  amountPerPerson: 500, sentCount: 27, sendCount: 1, sentAt: new Date().toISOString(),
});

function blankCollection(patch: Partial<Collection>): Collection {
  return {
    id: nextCollectionId++, kind: "custom", employeeId: null, year: null, celebratedOn: null,
    title: null, eventDate: null, deadline: null, amountPerPerson: null, totalGoal: null,
    collectUrl: null, messageText: null, closedAt: null, scheduledSendOn: null,
    scheduleNotifiedAt: null, autoSendOn: null, autoSentAt: null, sentAt: null, sentCount: 0, sendCount: 0,
    recipientGroupId: null, createdAt: new Date().toISOString(), ...patch,
  };
}

function findCollection(id: number): Collection | undefined {
  return COLLECTIONS.find((c) => c.id === id);
}

/**
 * Как `readableCollection` на сервере: сбор, у которого виновник — сам смотрящий,
 * не читается вообще, ни по id, ни в списке. «Сюрприз»-правило: единственный
 * человек, который не должен видеть свой сбор — именно он, включая случай, когда
 * он же и админ. Отдаём «not_found», а не отказ отдельным кодом — 403 подтвердил
 * бы, что сбор существует, а прятать нужно именно этот факт.
 */
function readableCollection(id: number): Collection | undefined {
  const collection = findCollection(id);
  if (!collection || collection.employeeId === MOCK_ME.id) return undefined;
  return collection;
}

/** Имя виновника, или null — для общего сбора или удалённого работника. */
function personNameOf(employeeId: number | null): string | null {
  if (employeeId == null) return null;
  return EMPLOYEES.find((e) => e.id === employeeId)?.displayName ?? null;
}

/** Кому ушла первая рассылка сбора: id сбора -> адресаты. */
const FROZEN_AUDIENCE = new Map<number, Set<number>>();

function mockRecipients(employeeId: number | null): { employeeId: number; displayName: string }[] {
  return EMPLOYEES.filter((e) => e.isActive && e.id !== employeeId && e.telegramUserId != null)
    .map((e) => ({ employeeId: e.id, displayName: e.displayName }));
}

/**
 * Отметки о сдаче: ключ `${collectionId}:${employeeId}` → чья рука поставила.
 *
 * Счёт считается через `paymentProgress` из `@planer/shared`, а не руками: мок,
 * который считает по-своему, показывает на дев-экране не то, что покажет прод.
 */
const PAYMENTS = new Map<string, number>();

function progressOf(collectionId: number) {
  const collection = findCollection(collectionId);
  const marks = [...PAYMENTS.entries()]
    .filter(([key]) => key.startsWith(`${collectionId}:`))
    .map(([key, markedBy]) => ({ employeeId: Number(key.split(":")[1]), markedBy }));
  return paymentProgress(mockRecipients(collection?.employeeId ?? null), marks);
}

export async function mockGetCollectionPayments(id: number) {
  await delay(200);
  const progress = progressOf(id);
  return { rows: progress.rows, paidCount: progress.paidCount, total: progress.total };
}

export async function mockSetCollectionPaymentFor(id: number, employeeId: number, paid: boolean) {
  await delay(200);
  if (paid) PAYMENTS.set(`${id}:${employeeId}`, MOCK_ME.id);
  else PAYMENTS.delete(`${id}:${employeeId}`);
  const progress = progressOf(id);
  return { rows: progress.rows, paidCount: progress.paidCount, total: progress.total };
}

export async function mockSetCollectionPaid(id: number, paid: boolean) {
  await delay(200);
  if (paid) PAYMENTS.set(`${id}:${MOCK_ME.id}`, MOCK_ME.id);
  else PAYMENTS.delete(`${id}:${MOCK_ME.id}`);
  const progress = progressOf(id);
  return { paid, paidCount: progress.paidCount, recipientCount: progress.total };
}

export async function mockRemindUnpaid(id: number) {
  await delay(400);
  const waiting = progressOf(id).unpaid.length;
  if (waiting === 0) throw new Error("Все уже отметились.");
  return { delivered: waiting, intended: waiting };
}

/** То, что реально уйдёт команде, и кому — теми же правилами, что у сервера. */
function previewOf(collection: Collection, today: string): CollectionPreview {
  const personName = personNameOf(collection.employeeId);
  const group = collection.recipientGroupId != null ? groupById(collection.recipientGroupId) : null;
  const groupName = collection.recipientGroupId != null ? groupNameById(collection.recipientGroupId) : null;
  // Группа решает только до первой рассылки, как на сервере.
  const groupDecides = collection.sendCount === 0 && collection.recipientGroupId != null;
  const members = groupDecides && group ? new Set(groupView(group).memberIds) : null;
  // После первой рассылки правда — зафиксированный список (как `collection_recipients`
  // на сервере); у сбора, разосланного «до фиксации», его нет — тогда вся команда.
  const frozen = collection.sendCount > 0 ? (FROZEN_AUDIENCE.get(collection.id) ?? null) : null;
  const recipients = mockRecipients(collection.employeeId).filter(
    (r) => (!members || members.has(r.employeeId)) && (!frozen || frozen.has(r.employeeId)),
  );
  const honouree = collection.employeeId != null ? EMPLOYEES.find((e) => e.id === collection.employeeId) : null;

  const message = outgoingCollectionMessage(
    {
      kind: collection.kind,
      title: collection.title,
      personName,
      birthDateLabel: honouree?.birthDate ?? null,
      eventDate: collection.eventDate,
      deadline: collection.deadline,
      amountPerPerson: collection.amountPerPerson,
      totalGoal: collection.totalGoal,
      collectUrl: collection.collectUrl,
    },
    collection.sendCount > 0 ? "reminder" : "first",
    collection.messageText,
  );

  let blocker: string | null = null;
  if (collection.closedAt) blocker = "Сбор закрыт — рассылать нечего.";
  // Та же правка, что и на сервере (`collection-service.ts`): после праздника
  // письмо «скидываемся на подарок» читается как ошибка, а сам раунд не
  // закрывается — деньги ещё доходят.
  else if (collection.kind === "birthday" && collection.celebratedOn != null && collection.celebratedOn < today) {
    blocker = "День рождения уже прошёл — рассылать поздно.";
  } else if (collection.kind === "birthday" && collection.sendCount > 0) {
    blocker = "Уже разослано — повторная отправка отключена.";
  } else if (!collection.collectUrl) blocker = "Нет ссылки на сбор — вставь её, прежде чем рассылать.";
  else if (groupDecides && !group) blocker = `Группа «${groupName ?? ""}» удалена — выбери другую.`;
  else if (groupDecides && recipients.length === 0) blocker = "Некому отправлять: в группе никого с Telegram.";
  else if (frozen && recipients.length === 0) blocker = "Некому отправлять: из адресатов сбора ни у кого нет Telegram.";
  else if (recipients.length === 0) blocker = "Некому отправлять: ни у кого из команды не привязан Telegram.";

  return {
    id: collection.id,
    kind: collection.kind,
    title: collectionTitle(collection, personName),
    personName,
    employeeId: collection.employeeId,
    collectUrl: collection.collectUrl,
    message,
    recipients,
    recipientGroupName: groupName,
    blocker,
    sendCount: collection.sendCount,
    lastSentAt: collection.sentAt,
  };
}

function rowOf(collection: Collection, today: string): CollectionRow {
  const personName = personNameOf(collection.employeeId);
  return {
    collection,
    personName,
    title: collectionTitle(collection, personName),
    status: collectionStatus(collection),
    active: isCollectionActive(collection, today),
  };
}

/** Применяет правку: та же логика заморозки повода/виновника после первой
 *  рассылки и то же окно дат напоминания, что у сервера. */
function applyPatch(collection: Collection, patch: CollectionPatch, today: string): void {
  // Сначала проверка, потом запись: отклонённая правка не должна оставить сбор
  // наполовину изменённым (например, с уже сменённой группой).
  const draft = { ...collection };
  applyPatchTo(draft, patch, today);
  Object.assign(collection, draft);
}

function applyPatchTo(collection: Collection, patch: CollectionPatch, today: string): void {
  const subjectTouched =
    (patch.title !== undefined && patch.title !== collection.title) ||
    (patch.employeeId !== undefined && patch.employeeId !== collection.employeeId);
  if (collection.sendCount > 0 && subjectTouched) {
    throw new Error("Сбор уже разослан — повод и виновника менять нельзя.");
  }

  if (patch.recipientGroupId !== undefined) {
    checkRecipientGroup(patch.recipientGroupId, collection.recipientGroupId);
    if (collection.sendCount > 0 && patch.recipientGroupId !== collection.recipientGroupId) {
      throw new Error("Сбор уже разослан — адресатов менять нельзя.");
    }
    collection.recipientGroupId = patch.recipientGroupId;
  }
  if (patch.title !== undefined) {
    const title = patch.title.trim();
    if (!title) throw new Error("Повод не может быть пустым");
    collection.title = title;
  }
  if (patch.employeeId !== undefined) {
    if (patch.employeeId != null && !EMPLOYEES.some((e) => e.id === patch.employeeId)) {
      throw new Error("Такого работника нет");
    }
    collection.employeeId = patch.employeeId;
  }
  if (patch.collectUrl !== undefined) {
    const url = patch.collectUrl?.trim() || null;
    if (url && !/^https?:\/\/\S+$/i.test(url)) throw new Error("Ссылка должна начинаться с http:// или https://");
    collection.collectUrl = url;
  }
  if (patch.messageText !== undefined) collection.messageText = patch.messageText?.trim() || null;
  if (patch.eventDate !== undefined) collection.eventDate = patch.eventDate ?? null;
  if (patch.deadline !== undefined) collection.deadline = patch.deadline ?? null;
  if (patch.amountPerPerson !== undefined) collection.amountPerPerson = patch.amountPerPerson ?? null;
  if (patch.totalGoal !== undefined) collection.totalGoal = patch.totalGoal ?? null;
  // Тумблер шлёт `null`, чтобы выключить, или флаг `armAutoSend`, чтобы включить
  // обратно, — без готовой даты: дату считает сервер (здесь — мок) сам, тем же
  // правилом, что и при вставке ссылки, а не браузер клиента (баг из ledger).
  // Те же условия, что у сервера (`arming` в app.ts): разосланный или закрытый
  // раунд не вооружаем — иначе тумблер обещал бы рассылку, которой не будет.
  if (patch.autoSendOn !== undefined) collection.autoSendOn = patch.autoSendOn ?? null;
  else if (patch.armAutoSend && collection.celebratedOn && collection.sendCount === 0 && collection.closedAt == null && !isCollectionOverdue(collection, today)) {
    collection.autoSendOn = autoSendDateFor(collection.celebratedOn, today);
  }
  if (patch.scheduledSendOn !== undefined) {
    const value = patch.scheduledSendOn ?? null;
    if (value !== null) {
      // Как на сервере: от сегодня и не позже края сбора — кроме повторной
      // отправки уже сохранённой даты, это не правка, а нажатие «сохранить».
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error("Дата должна быть в виде ГГГГ-ММ-ДД");
      if (value !== collection.scheduledSendOn && value < today) throw new Error("Дата напоминания уже прошла");
      const edge = collection.celebratedOn ?? collection.deadline ?? collection.eventDate;
      if (edge && value > edge) throw new Error("Напоминать после самого события уже поздно");
    }
    if (value !== collection.scheduledSendOn) collection.scheduleNotifiedAt = null;
    collection.scheduledSendOn = value;
  }
}

// --- Дни рождения -------------------------------------------------------------
// Раунд ДР живёт в той же таблице COLLECTIONS, что и кастомные сборы — сервер
// устроен так же (см. `server/src/birthdays/birthday-service.ts`).

function birthdayOccurrence(employee: Employee, today: string): { celebratedOn: string; year: number } | null {
  if (!employee.birthDate) return null;
  const days = daysUntilBirthday(employee.birthDate, today);
  if (days === null) return null;
  const celebratedOn = toISODate(addDays(new Date(`${today}T00:00:00Z`), days));
  return { celebratedOn, year: Number(celebratedOn.slice(0, 4)) };
}

function findBirthdayRound(employeeId: number, year: number): Collection | undefined {
  return COLLECTIONS.find((c) => c.kind === "birthday" && c.employeeId === employeeId && c.year === year);
}

/** GET не пишет: если раунда ещё нет, отдаёт черновик с `id: 0`, ничего не заводя.
 *  Строится напрямую, а не через `blankCollection` — иначе каждый непрочитанный
 *  предпросмотр съедал бы одно значение из общего счётчика `nextCollectionId`. */
function birthdayRoundDraft(employeeId: number, today: string): Collection | null {
  const employee = EMPLOYEES.find((e) => e.id === employeeId);
  if (!employee) return null;
  const occurrence = birthdayOccurrence(employee, today);
  if (!occurrence) return null;
  const existing = findBirthdayRound(employeeId, occurrence.year);
  if (existing) return existing;
  return {
    id: 0, kind: "birthday", employeeId, year: occurrence.year, celebratedOn: occurrence.celebratedOn,
    title: null, eventDate: null, deadline: null, amountPerPerson: null, totalGoal: null,
    collectUrl: null, messageText: null, closedAt: null, scheduledSendOn: null,
    scheduleNotifiedAt: null,
    // Вооружён сразу, как на сервере (`birthday-service.ts`): «за три дня бот
    // разошлёт» — правило дня рождения, а не отдельная настройка, которую
    // нужно не забыть включить.
    autoSendOn: autoSendDateFor(occurrence.celebratedOn, today),
    autoSentAt: null,
    sentAt: null, sentCount: 0, sendCount: 0,
    recipientGroupId: null,
    createdAt: new Date(0).toISOString(),
  };
}

/** Находит раунд этого года — или заводит его первым сохранением. */
function ensureBirthdayRound(employeeId: number, today: string): Collection | null {
  const employee = EMPLOYEES.find((e) => e.id === employeeId);
  if (!employee) return null;
  const occurrence = birthdayOccurrence(employee, today);
  if (!occurrence) return null;
  const existing = findBirthdayRound(employeeId, occurrence.year);
  if (existing) return existing;
  const created = blankCollection({
    kind: "birthday", employeeId, year: occurrence.year, celebratedOn: occurrence.celebratedOn,
    autoSendOn: autoSendDateFor(occurrence.celebratedOn, today),
  });
  COLLECTIONS.push(created);
  return created;
}

export async function mockGetBirthdays(): Promise<UpcomingBirthday[]> {
  await delay(200);
  const today = toISODate(new Date());
  // Сюрприз-правило: тикающий раз в неделю пуш видят все админы, кроме
  // именинника — даже когда именинник сам админ и смотрит список.
  return EMPLOYEES.filter((e) => e.isActive && e.birthDate && e.id !== MOCK_ME.id)
    .flatMap((employee) => {
      const occurrence = birthdayOccurrence(employee, today);
      const daysUntil = daysUntilBirthday(employee.birthDate!, today);
      if (!occurrence || daysUntil === null) return [];
      return [{
        employeeId: employee.id,
        displayName: employee.displayName,
        birthDate: employee.birthDate!,
        birthDateLabel: formatBirthDate(employee.birthDate!),
        celebratedOn: occurrence.celebratedOn,
        daysUntil,
        campaign: findBirthdayRound(employee.id, occurrence.year) ?? null,
      }];
    })
    .sort((a, b) => a.daysUntil - b.daysUntil || a.displayName.localeCompare(b.displayName, "ru"));
}

export async function mockGetBirthdayPreview(employeeId: number): Promise<CollectionPreview> {
  await delay(180);
  // Сюрприз-правило: «not_found», не отказ — 403 подтвердил бы, что для него
  // готовится раунд, а прятать нужно именно этот факт.
  if (employeeId === MOCK_ME.id) throw new Error("not_found");
  const today = toISODate(new Date());
  const draft = birthdayRoundDraft(employeeId, today);
  if (!draft) throw new Error("У этого работника не указан день рождения");
  return previewOf(draft, today);
}

export async function mockSaveBirthdayRound(employeeId: number, patch: CollectionPatch): Promise<Collection> {
  await delay(180);
  if (employeeId === MOCK_ME.id) throw new Error("not_found");
  // У раунда ДР нет повода на правку — он назван по имени именинника.
  if (patch.title !== undefined || patch.employeeId !== undefined) {
    throw new Error("У сбора на день рождения повод и виновник заданы датой рождения.");
  }
  const today = toISODate(new Date());
  const round = ensureBirthdayRound(employeeId, today);
  if (!round) throw new Error("У этого работника не указан день рождения");
  applyPatch(round, patch, today);
  return { ...round };
}

// --- Сборы: общий список и CRUD ----------------------------------------------

export async function mockGetCollections(): Promise<CollectionRow[]> {
  await delay(200);
  const today = toISODate(new Date());
  // Сюрприз-правило: как `listCollections` на сервере — свой собственный сбор
  // не виден вообще, даже в списке.
  return COLLECTIONS
    .filter((c) => c.employeeId !== MOCK_ME.id)
    .map((c) => rowOf(c, today))
    .sort((a, b) => compareCollections(a.collection, b.collection, today));
}

export async function mockCreateCollection(input: NewCollectionInput): Promise<Collection> {
  await delay(180);
  const title = input.title?.trim();
  if (!title) throw new Error("Повод обязателен");
  if (input.employeeId != null && !EMPLOYEES.some((e) => e.id === input.employeeId)) {
    throw new Error("Такого работника нет");
  }
  checkRecipientGroup(input.recipientGroupId ?? null, null);
  if (input.collectUrl) {
    const url = input.collectUrl.trim();
    if (url && !/^https?:\/\/\S+$/i.test(url)) throw new Error("Ссылка должна начинаться с http:// или https://");
  }
  const created = blankCollection({
    kind: "custom",
    title,
    employeeId: input.employeeId ?? null,
    eventDate: input.eventDate ?? null,
    deadline: input.deadline ?? null,
    amountPerPerson: input.amountPerPerson ?? null,
    totalGoal: input.totalGoal ?? null,
    collectUrl: input.collectUrl ?? null,
    messageText: input.messageText ?? null,
    scheduledSendOn: input.scheduledSendOn ?? null,
    recipientGroupId: input.recipientGroupId ?? null,
  });
  COLLECTIONS.push(created);
  return { ...created };
}

export async function mockGetCollectionPreview(id: number): Promise<CollectionPreview> {
  await delay(180);
  const collection = readableCollection(id);
  if (!collection) throw new Error("not_found");
  return previewOf(collection, toISODate(new Date()));
}

export async function mockSaveCollection(id: number, patch: CollectionPatch): Promise<Collection> {
  await delay(180);
  const collection = readableCollection(id);
  if (!collection) throw new Error("not_found");
  applyPatch(collection, patch, toISODate(new Date()));
  return { ...collection };
}

export async function mockSendCollection(id: number): Promise<{ delivered: number; intended: number; round: number }> {
  await delay(400);
  const collection = readableCollection(id);
  if (!collection) throw new Error("not_found");
  const preview = previewOf(collection, toISODate(new Date()));
  if (preview.blocker) throw new Error(preview.blocker);
  const delivered = preview.recipients.length;
  if (collection.sendCount === 0 && delivered > 0) {
    FROZEN_AUDIENCE.set(collection.id, new Set(preview.recipients.map((r) => r.employeeId)));
  }
  collection.sentAt = new Date().toISOString();
  collection.sentCount = delivered;
  collection.sendCount += 1;
  return { delivered, intended: preview.recipients.length, round: collection.sendCount };
}

export async function mockSetCollectionClosed(id: number, closed: boolean): Promise<Collection> {
  await delay(150);
  const collection = readableCollection(id);
  if (!collection) throw new Error("not_found");
  collection.closedAt = closed ? new Date().toISOString() : null;
  return { ...collection };
}

export async function mockDeleteCollection(id: number): Promise<void> {
  await delay(150);
  const collection = readableCollection(id);
  if (!collection) throw new Error("not_found");
  if (collection.kind === "birthday") throw new Error("Сбор на день рождения не удаляется.");
  if (collection.sendCount > 0) throw new Error("Сбор уже разослан — удалить нельзя.");
  COLLECTIONS.splice(COLLECTIONS.indexOf(collection), 1);
}

/** Что видит работник во вкладке «Команда»: чужие сборы, которые уже разосланы и ещё идут. */
export async function mockGetMyCollections(): Promise<WorkerCollection[]> {
  await delay(200);
  const today = toISODate(new Date());
  return COLLECTIONS
    .filter((c) => c.employeeId !== MOCK_ME.id && c.sendCount > 0 && isCollectionActive(c, today))
    .map((c) => {
      const personName = personNameOf(c.employeeId);
      const progress = progressOf(c.id);
      return {
        paid: progress.rows.some((r) => r.employeeId === MOCK_ME.id && r.paid),
        paidCount: progress.paidCount,
        recipientCount: progress.total,
        id: c.id,
        title: collectionTitle(c, personName),
        personName,
        collectUrl: c.collectUrl,
        amountPerPerson: c.amountPerPerson,
        totalGoal: c.totalGoal,
        deadline: c.deadline,
        eventDate: c.eventDate,
      };
    });
}

export async function mockGetShiftCounts(from: string, to: string): Promise<ShiftCountsReport> {
  await delay(220);
  // Тот же подсчёт, что на сервере: моку незачем держать свою копию правил.
  return tallyShiftCounts({
    from,
    to,
    entries: ALL_ENTRIES.filter((s) => s.date >= from && s.date <= to),
    templates: TEMPLATES.map((t) => ({ id: t.id, name: t.name, category: t.category, accent: t.accent ?? null })),
    employees: EMPLOYEES.filter((e) => e.isActive),
  });
}

const MOCK_ROSTER_CODES = new Set(["holiday", "k32", "k32-7", "k32-8", "k32-11", "k32-15", "dezh", "pokl", "v19", "rezerv", "otp", "event"]);
/** What the export writes for an entry the matrix can't express. Never "bad code". */
const MOCK_PRESERVE_CODE = "?";
const PRESET_NAME_TO_CODE: Record<string, string> = {
  "День": "k32", "Дежурство с 07:00": "k32-7", "Утро": "k32-8", "Вечер": "k32-11",
  "Ночь": "k32-15", "Дежурство · Телефон": "dezh", "Дежурство · Поклонка": "pokl",
  "Дежурство · Вавилова 19": "v19",
};

function mockRuDate(iso: string): string {
  return `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
}

function mockIsoDate(value: string): string {
  const match = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(value.trim());
  if (!match) throw new Error(`Некорректная дата в CSV: ${value}`);
  return `${match[3]}-${match[2]}-${match[1]}`;
}

/** Only entries the codec can write back are the import's to replace. */
function mockRosterCode(shift: Shift): string {
  const byPreset = TEMPLATES.find((t) => t.id === shift.templateId);
  const code = byPreset ? PRESET_NAME_TO_CODE[byPreset.name] : undefined;
  if (code) return code;
  if (shift.category === "vacation") return "otp";
  if (shift.category === "business_trip") return "event";
  return MOCK_PRESERVE_CODE;
}

export async function mockGetRosterCsv(from: string, to: string): Promise<string> {
  await delay(200);
  const dates: string[] = [];
  for (let d = from; d <= to; d = toISODate(addDays(new Date(`${d}T00:00:00Z`), 1))) dates.push(d);
  const rows = EMPLOYEES.filter((e) => e.isActive).map((e) => {
    const codes = dates.map((date) => {
      const covering = ALL_ENTRIES.find((s) => s.employeeId === e.id && s.date <= date && endOf(s) >= date);
      return covering ? mockRosterCode(covering) : "holiday";
    });
    return [e.displayName, ...codes].join(";");
  });
  return [["", ...dates.map(mockRuDate)].join(";"), ...rows].join("\r\n");
}

function mockParseRoster(csv: string) {
  const lines = csv.replace(/^﻿/, "").split(/\r\n|\r|\n/).filter(Boolean);
  const dates = (lines[0]?.split(";") ?? []).slice(1).map(mockIsoDate);
  if (dates.length === 0) throw new Error("В CSV нет дат");
  const people = lines.slice(1).map((line, index) => {
    const cells = line.split(";");
    const name = cells[0]?.trim() ?? "";
    if (cells.length - 1 !== dates.length) {
      throw new Error(`строка ${index + 2}${name ? ` («${name}»)` : ""}: ${cells.length - 1} клеток, а в шапке ${dates.length} дат`);
    }
    return { name, codes: cells.slice(1) };
  });
  return { dates, people };
}

export async function mockPreviewRosterImport(csv: string): Promise<RosterImportPreview> {
  await delay(220);
  const { dates, people } = mockParseRoster(csv);
  const unknown = people.flatMap((person) =>
    person.codes.flatMap((code, index) =>
      code && code !== MOCK_PRESERVE_CODE && !MOCK_ROSTER_CODES.has(code)
        ? [{ name: person.name, date: dates[index] ?? dates[0]!, code }]
        : [],
    ),
  );
  if (unknown.length > 0) {
    const first = unknown[0]!;
    throw new Error(`Не понял коды в файле: ${first.name}, ${mockRuDate(first.date)} — «${first.code}».`);
  }
  const from = dates[0]!;
  const to = dates.at(-1)!;
  return {
    from,
    to,
    entryCount: people.reduce(
      (sum, p) => sum + p.codes.filter((c) => c && c !== "holiday" && c !== MOCK_PRESERVE_CODE).length,
      0,
    ),
    people: people.map((p) => ({
      csvName: p.name,
      suggestedEmployeeId: EMPLOYEES.find((e) => e.isActive && e.displayName === p.name)?.id ?? null,
    })),
    unknowns: [],
    unknownsMessage: null,
    preservedCount: people.reduce((sum, p) => sum + p.codes.filter((c) => c === MOCK_PRESERVE_CODE).length, 0),
    existingCount: ALL_ENTRIES.filter((s) => overlapsRange(s, from, to)).length,
  };
}

export async function mockApplyRosterImport(
  csv: string,
  resolutions: RosterPersonResolution[],
  overwrite = false,
): Promise<RosterImportSummary & { notified: { delivered: number; intended: number } }> {
  const preview = await mockPreviewRosterImport(csv);
  await delay(250);
  if (preview.existingCount > 0 && !overwrite) {
    throw new Error(
      `За ${preview.from}..${preview.to} в базе уже есть ${preview.existingCount} записей. ` +
        `Отметьте «перезаписать период», чтобы заменить их.`,
    );
  }

  let entriesDeleted = 0;
  if (overwrite) {
    for (let i = ALL_ENTRIES.length - 1; i >= 0; i--) {
      const shift = ALL_ENTRIES[i]!;
      if (overlapsRange(shift, preview.from, preview.to) && mockRosterCode(shift) !== MOCK_PRESERVE_CODE) {
        ALL_ENTRIES.splice(i, 1);
        entriesDeleted++;
      }
    }
  }

  for (const resolution of resolutions) {
    if (resolution.action === "rename") {
      const employee = EMPLOYEES.find((item) => item.id === resolution.employeeId);
      if (employee) {
        employee.displayName = resolution.csvName;
        // Same rule as `mockRenameEmployee`/`mockSetEmployeePreferredName`.
        employee.address = employee.preferredName ?? resolution.csvName;
      }
    } else {
      EMPLOYEES.push({
        id: Math.max(0, ...EMPLOYEES.map((e) => e.id)) + 1,
        displayName: resolution.csvName,
        isAdmin: false,
        isActive: true,
        telegramUserId: null,
        birthDate: null,
        preferredName: null,
        address: resolution.csvName,
        excludedFromAssignment: false,
        excludedFromSwaps: false,
        isObserver: false,
        selfScheduleEnabled: false, remindersEnabled: true,
      });
    }
  }
  return {
    employeesRenamed: resolutions.filter((r) => r.action === "rename").length,
    employeesCreated: resolutions.filter((r) => r.action === "create").length,
    entriesInserted: preview.entryCount,
    entriesDeleted,
    cellsPreserved: preview.preservedCount,
    swapsExpired: 0,
    unknowns: [],
    // Мок не пишет по-дневные записи из файла в ALL_ENTRIES, поэтому не знает,
    // кому реально досталось что-то новое — молчаливый {0,0} честнее выдумки.
    notified: { delivered: 0, intended: 0 },
  };
}

// --- Настройки: замок обменов ------------------------------------------------

/** Живёт между вызовами, чтобы DEV-тумблер вёл себя как настоящий: нажал —
 *  и следующий getSettings отдаёт новое состояние. */
let mockSwapsLocked = false;

export async function mockGetSettings(): Promise<AdminSettings> {
  await delay(150);
  return {
    swapsLocked: mockSwapsLocked,
    swapsLockUpdatedAt: mockSwapsLocked ? new Date().toISOString() : null,
    swapsLockUpdatedBy: mockSwapsLocked ? "Игорь Петров" : null,
    reminderHour: mockReminderHour,
    reminderHourUpdatedBy: mockReminderHour === REMINDER_HOUR_DEFAULT ? null : "Игорь Петров",
    holidaysAuto: mockHolidaysAuto,
    holidays: [{ year: 2026, refreshedAt: new Date().toISOString(), source: "xmlcalendar", days: mockCalendar.length }],
  };
}

/** DEV-час рассылки: тот же, что был захардкожен до настройки. */
let mockReminderHour = REMINDER_HOUR_DEFAULT;

export async function mockSetReminderHour(hour: string): Promise<void> {
  await delay(150);
  validateReminderHour(hour);
  mockReminderHour = hour;
}

export async function mockSetSwapsLock(locked: boolean): Promise<SwapLockResult> {
  await delay(250);
  mockSwapsLocked = locked;
  return { locked, cancelled: locked ? 2 : 0, delivered: 5, intended: 6 };
}

// --- Настройки: что писать админу --------------------------------------------

/** Живёт между вызовами по той же причине, что и `mockSwapsLocked` выше: нажал
 *  тумблер — и следующий getNoticePrefs должен помнить об этом, без перезагрузки. */
const mockMutedKinds = new Set<string>();

export async function mockGetNoticePrefs(): Promise<NoticePrefs> {
  await delay(150);
  return {
    kinds: ADMIN_NOTICE_KINDS.map((kind) => ({
      kind,
      title: ADMIN_NOTICE_LABELS[kind].title,
      hint: ADMIN_NOTICE_LABELS[kind].hint,
      enabled: !mockMutedKinds.has(kind),
    })),
  };
}

export async function mockSetNoticePref(kind: string, enabled: boolean): Promise<{ kind: string; enabled: boolean }> {
  await delay(200);
  if (enabled) mockMutedKinds.delete(kind);
  else mockMutedKinds.add(kind);
  return { kind, enabled };
}

/**
 * Кому уйдёт «всем» — глазами отправителя, с id, а не именами. Тот же пул,
 * что и ветка «всем» в `mockSendAnnouncement`, зеркалит серверный
 * `announcementRoster`: непривязанный к телеграму виден и назван, а не
 * пропадает из списка.
 */
export async function mockGetAnnouncementRecipients(): Promise<AnnouncementRecipient[]> {
  await delay(150);
  return EMPLOYEES.filter((e) => e.isActive && e.id !== MOCK_ME.id).map((e) => ({
    id: e.id,
    displayName: e.displayName,
    reachable: e.telegramUserId != null,
    role: announcementRole(e),
  }));
}

/**
 * Считает адресатов по тому же `EMPLOYEES`, которым отвечает `getAdminEmployees`
 * — иначе экран в dev показал бы одних людей, а мок отчитывался бы про других.
 * Правила ровно те, что у сервера (`announcementRecipients`): архивный, даже
 * выбранный явно, попадает в пул, но не в `unreachable` поимённо — только
 * числом в `archivedCount`. Без телеграма, но активный — поимённо, а не
 * пропадает молча. Отправитель исключается всегда.
 */
export async function mockSendAnnouncement(text: string, audience: AnnouncementAudience): Promise<AnnouncementResult> {
  await delay(300);
  if (!text.trim()) throw new Error("Текст объявления пустой");

  const pool =
    audience === "all"
      ? EMPLOYEES.filter((e) => e.isActive && e.id !== MOCK_ME.id)
      : [...new Set(audience)]
          .map((id) => EMPLOYEES.find((e) => e.id === id))
          .filter((e): e is Employee => e != null && e.id !== MOCK_ME.id);

  const reachable = pool.filter((e) => e.isActive && e.telegramUserId != null);
  const unreachable = pool.filter((e) => e.isActive && e.telegramUserId == null).map((e) => e.displayName);
  const archivedCount = pool.filter((e) => !e.isActive).length;

  return { delivered: reachable.length, intended: reachable.length, unreachable, archivedCount };
}

// --- Опросы, места и заказы еды ------------------------------------------
// Правила мока — в `@planer/client` (`createFoodMock`), общие с консолью; здесь
// только состояние: те же `EMPLOYEES` по ссылке (правка в «Работниках» сразу
// видна адресатам) и «кто я» — `MOCK_ME`. Задержка одна на все ручки: прежние
// 100–300 мс по ручкам ничего не проверяли, а честный спиннер виден и на 150.
export const foodMock = createFoodMock({
  delayMs: 150,
  state: {
    get employees() {
      return EMPLOYEES;
    },
    get me() {
      return { id: MOCK_ME.id, isAdmin: MOCK_ME.isAdmin };
    },
  },
});
export const {
  getTeamAudience: mockGetTeamAudience,
  getPolls: mockGetPolls,
  getPoll: mockGetPoll,
  createPoll: mockCreatePoll,
  votePoll: mockVotePoll,
  closePoll: mockClosePoll,
  cancelPoll: mockCancelPoll,
  remindPollSilent: mockRemindPollSilent,
  getFoodPlaces: mockGetFoodPlaces,
  saveFoodPlace: mockSaveFoodPlace,
  archiveFoodPlace: mockArchiveFoodPlace,
  getOrders: mockGetOrders,
  getOrder: mockGetOrder,
  createOrder: mockCreateOrder,
  addOrderItem: mockAddOrderItem,
  setOrderItemQty: mockSetOrderItemQty,
  removeOrderItem: mockRemoveOrderItem,
  declineOrder: mockDeclineOrder,
  closeOrder: mockCloseOrder,
  cancelOrder: mockCancelOrder,
  setOrderPaid: mockSetOrderPaid,
  setOrderPaymentFor: mockSetOrderPaymentFor,
  remindOrderUnpaid: mockRemindOrderUnpaid,
} = foodMock;


// --- Багрепорты ---------------------------------------------------------

/** Живёт между вызовами по той же причине, что `mockSwapsLocked` выше: отметил
 *  «Разобрал» — и следующий `getBugReports` должен помнить об этом. */
interface MockBugReport {
  id: number;
  authorId: number;
  text: string;
  createdAt: string;
  resolvedAt: string | null;
  resolvedById: number | null;
}

const MOCK_BUG_REPORTS: MockBugReport[] = [
  {
    id: 1,
    authorId: 3,
    text: "Кнопка «Обмен» не открывается на Андроиде — тап проваливается сквозь карточку",
    createdAt: new Date(Date.now() - 2 * 3600_000).toISOString(),
    resolvedAt: null,
    resolvedById: null,
  },
  {
    id: 2,
    authorId: 5,
    text: "В расписании на выходные не видно моей смены, хотя в боте пришло напоминание",
    createdAt: new Date(Date.now() - 26 * 3600_000).toISOString(),
    resolvedAt: new Date(Date.now() - 20 * 3600_000).toISOString(),
    resolvedById: 1,
  },
];

function bugReportView(report: MockBugReport): BugReportRow {
  return {
    id: report.id,
    authorName: personName(report.authorId),
    text: report.text,
    createdAt: report.createdAt,
    resolvedAt: report.resolvedAt,
    resolvedByName: report.resolvedById != null ? personName(report.resolvedById) : null,
  };
}

export async function mockGetBugReports(status: "open" | "all"): Promise<BugReportRow[]> {
  await delay(200);
  const rows = status === "open" ? MOCK_BUG_REPORTS.filter((r) => r.resolvedAt == null) : MOCK_BUG_REPORTS;
  // Свежие сверху — тем же порядком, что и `listBugReports` на сервере.
  return [...rows].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id).map(bugReportView);
}

const MOCK_REQUESTED_AT = new Date().toISOString();

export async function mockGetSickApprovals(): Promise<SickApprovalRow[]> {
  await delay(200);
  return ALL_ENTRIES.filter((e) => e.category === "sick_leave" && e.pending && e.employeeId != null).map((e) => ({
    id: e.id,
    employeeId: e.employeeId!,
    employeeName: personName(e.employeeId!),
    date: e.date,
    endDate: e.endDate,
    requestedAt: MOCK_REQUESTED_AT,
    shiftLines: ALL_ENTRIES.filter(
      (s) => s.employeeId === e.employeeId && s.id !== e.id && (s.category === "shift" || s.category === "duty") && s.date >= e.date && s.date <= (e.endDate ?? e.date),
    ).map((s) => `${s.date} · ${s.start ?? "весь день"}${s.end ? `–${s.end}` : ""} · ${s.title ?? "Смена"}`),
    handoverForced: false,
  }));
}

export async function mockApproveSickLeave(id: number): Promise<void> {
  await delay(200);
  const entry = ALL_ENTRIES.find((e) => e.id === id);
  if (!entry) throw new Error("Больничного уже нет");
  if (!entry.pending) throw new Error("Больничный уже подтверждён");
  delete entry.pending;
}

export async function mockRejectSickLeave(id: number): Promise<void> {
  await delay(200);
  const index = ALL_ENTRIES.findIndex((e) => e.id === id && e.pending);
  if (index === -1) throw new Error("Больничного уже нет");
  ALL_ENTRIES.splice(index, 1);
}

export async function mockResolveBugReport(id: number, resolved: boolean): Promise<{ id: number; resolvedAt: string | null }> {
  await delay(200);
  const report = MOCK_BUG_REPORTS.find((r) => r.id === id);
  if (!report) throw new Error("Багрепорт не найден");
  report.resolvedAt = resolved ? new Date().toISOString() : null;
  report.resolvedById = resolved ? MOCK_ME.id : null;
  return { id: report.id, resolvedAt: report.resolvedAt };
}

/**
 * Демо-чек-листы.
 *
 * Два — чтобы демо показывало ровно то, ради чего сущность заведена: у «с 07:00»
 * и «с 08:00» свои списки. Пункты вымышленные и живут только здесь: настоящую
 * процедуру пишет команда, и боевая база приезжает пустой именно затем.
 */
const CHECKLISTS: Checklist[] = [
  {
    id: 1,
    name: "Дежурство с 07:00",
    note: "Обход начинаем от лифтов, по часовой.",
    docUrl: null,
    docName: "Проверка 47.pdf",
    hasDoc: true,
    items: [
      { id: 1, title: "Открыть 47-й", note: "Ключ на посту" },
      { id: 2, title: "Обойти этаж", note: null },
    ],
    templateIds: [6],
  },
  {
    id: 2,
    name: "Утро с 08:00",
    note: null,
    docUrl: null,
    docName: null,
    hasDoc: false,
    items: [{ id: 3, title: "Проверить переговорные", note: null }],
    templateIds: [1],
  },
];
const CHECKLIST_MARKS = new Set<string>();
let nextChecklistId = 3;
let nextChecklistItemId = 4;

const findChecklist = (id: number): Checklist => {
  const found = CHECKLISTS.find((l) => l.id === id);
  if (!found) throw new Error(`Unknown checklist ${id}`);
  return found;
};
const findByItem = (itemId: number): Checklist => {
  const found = CHECKLISTS.find((l) => l.items.some((i) => i.id === itemId));
  if (!found) throw new Error(`Unknown checklist item ${itemId}`);
  return found;
};

export async function mockGetMyChecklists(date: string): Promise<MyChecklists> {
  await delay(120);
  // В демо человек «дежурит с 07:00»: показываем первый список — ровно так же,
  // как сервер показал бы его тому, у кого стоит такая смена.
  const list = CHECKLISTS[0];
  if (!list) return { date, checklists: [] };
  return {
    date,
    checklists: [{
      id: list.id,
      name: list.name,
      note: list.note,
      docUrl: list.docUrl,
      docName: list.docName,
      items: [...list.items],
      markedItemIds: list.items.filter((i) => CHECKLIST_MARKS.has(`${date}:${i.id}`)).map((i) => i.id),
    }],
  };
}

export async function mockMarkChecklistItem(
  date: string,
  itemId: number,
  done: boolean,
): Promise<{ checklistId: number; markedItemIds: number[] }> {
  await delay(120);
  const key = `${date}:${itemId}`;
  if (done) CHECKLIST_MARKS.add(key);
  else CHECKLIST_MARKS.delete(key);
  const list = findByItem(itemId);
  return {
    checklistId: list.id,
    markedItemIds: list.items.filter((i) => CHECKLIST_MARKS.has(`${date}:${i.id}`)).map((i) => i.id),
  };
}

/**
 * DEV-сводка дня: три исхода рядом — отправлено, ждёт своего часа и не уйдёт
 * вовсе. На демо-данных именно это и надо увидеть: сводка отвечает не только
 * «сколько отмечено».
 */
export async function mockGetChecklistDay(date?: string): Promise<ChecklistDay> {
  const day = date ?? new Date().toISOString().slice(0, 10);
  await delay(140);
  const list = CHECKLISTS[0];
  if (!list) return { date: day, people: [] };
  const row = (
    employeeId: number, displayName: string, start: string,
    delivery: ChecklistDay["people"][number]["delivery"], done: number, sentAt: string | null = null,
  ) => ({
    employeeId, displayName, checklistId: list.id, checklistName: list.name, done, total: list.items.length, start, delivery, sentAt,
  });
  return {
    date: day,
    people: [
      row(3, "Марк", "07:00", "sent", 1, "07:02"),
      row(4, "Аня", "08:00", "scheduled", 0),
      row(5, "Игорь", "07:00", "no-telegram", 0),
    ],
  };
}

export async function mockGetChecklists(): Promise<Checklist[]> {
  await delay(140);
  return CHECKLISTS.map((l) => ({ ...l, items: [...l.items], templateIds: [...l.templateIds] }));
}

export async function mockCreateChecklist(name: string): Promise<Checklist> {
  await delay(140);
  const created: Checklist = { id: nextChecklistId++, name, note: null, docUrl: null, docName: null, hasDoc: false, items: [], templateIds: [] };
  CHECKLISTS.push(created);
  return { ...created };
}

export async function mockPatchChecklist(
  id: number,
  patch: { name?: string; note?: string | null; docUrl?: string | null },
): Promise<Checklist> {
  await delay(140);
  const list = findChecklist(id);
  if (patch.name !== undefined) list.name = patch.name.trim();
  if (patch.note !== undefined) list.note = patch.note?.trim() || null;
  if (patch.docUrl !== undefined) list.docUrl = patch.docUrl?.trim() || null;
  return { ...list };
}

export async function mockDeleteChecklist(id: number): Promise<Checklist[]> {
  await delay(140);
  const index = CHECKLISTS.findIndex((l) => l.id === id);
  if (index !== -1) CHECKLISTS.splice(index, 1);
  return mockGetChecklists();
}

export async function mockRemoveChecklistDoc(id: number): Promise<Checklist> {
  await delay(140);
  const list = findChecklist(id);
  list.docName = null;
  list.hasDoc = false;
  return { ...list };
}

/** DEV: файл никуда не пишется, но имя и признак «приложен» ведут себя как на сервере. */
export async function mockUploadChecklistDoc(id: number, file: File): Promise<Checklist> {
  await delay(220);
  const list = findChecklist(id);
  list.docName = file.name;
  list.hasDoc = true;
  return { ...list };
}

export async function mockSetChecklistTemplates(id: number, templateIds: number[]): Promise<Checklist> {
  await delay(140);
  const list = findChecklist(id);
  // Как на сервере: вид смены уходит только у СВОЕГО чек-листа, чужие не трогаем.
  for (const other of CHECKLISTS) {
    if (other.id === id) continue;
    other.templateIds = other.templateIds.filter((t) => !templateIds.includes(t));
  }
  list.templateIds = [...new Set(templateIds)];
  return { ...list };
}

export async function mockAddChecklistItem(checklistId: number, title: string): Promise<Checklist> {
  await delay(140);
  const list = findChecklist(checklistId);
  list.items.push({ id: nextChecklistItemId++, title, note: null });
  return { ...list };
}

export async function mockUpdateChecklistItem(
  itemId: number,
  patch: { title?: string; note?: string | null },
): Promise<Checklist> {
  await delay(140);
  const list = findByItem(itemId);
  const item = list.items.find((i) => i.id === itemId)!;
  if (patch.title !== undefined) item.title = patch.title;
  if (patch.note !== undefined) item.note = patch.note?.trim() || null;
  return { ...list };
}

export async function mockRemoveChecklistItem(itemId: number): Promise<Checklist> {
  await delay(140);
  const list = findByItem(itemId);
  list.items = list.items.filter((i) => i.id !== itemId);
  return { ...list };
}

export async function mockReorderChecklistItem(itemId: number, to: number): Promise<Checklist> {
  await delay(140);
  const list = findByItem(itemId);
  const from = list.items.findIndex((i) => i.id === itemId);
  const [moved] = list.items.splice(from, 1);
  if (moved) list.items.splice(Math.max(0, Math.min(to, list.items.length)), 0, moved);
  return { ...list };
}

export async function mockSetTemplateChecklists(templateId: number, checklistIds: readonly number[]): Promise<void> {
  await delay(150);
  for (const list of CHECKLISTS) {
    const should = checklistIds.includes(list.id);
    const has = list.templateIds.includes(templateId);
    if (should && !has) list.templateIds.push(templateId);
    else if (!should && has) list.templateIds = list.templateIds.filter((t) => t !== templateId);
  }
}

// --- Группы адресатов ---------------------------------------------------------
// Правила и тексты — те же, что у `server/src/groups/group-service.ts`: в dev
// форма должна отказывать так же, как прод, иначе текст ошибки сверить негде.
// Строки состава хранятся вместе с уволенными (как таблица участников на
// сервере): читается только активная часть, а правка заменяет только её.
const RECIPIENT_GROUPS: { id: number; name: string; rowIds: number[] }[] = [];
let nextRecipientGroupId = 1;

// Удалённая группа на сервере — архив: сбор помнит её и называет по имени в
// блокере. Здесь имя переживает удаление в этом словаре.
const REMOVED_GROUP_NAMES = new Map<number, string>();

function groupById(id: number) {
  return RECIPIENT_GROUPS.find((g) => g.id === id) ?? null;
}

function groupNameById(id: number): string | null {
  return groupById(id)?.name ?? REMOVED_GROUP_NAMES.get(id) ?? null;
}

/** Как `unknownGroup` в `app.ts`: живая группа подходит всегда, а удалённая — только та, что уже стоит у сбора. */
function checkRecipientGroup(next: number | null, current: number | null): void {
  if (next == null || next === current) return;
  if (!groupById(next)) throw new Error("Такой группы нет.");
}

const INVALID_GROUP = "Проверь название (до 40 символов) и состав.";

function groupNameTaken(name: string, exceptId: number | null): boolean {
  const key = name.toLocaleLowerCase("ru");
  return RECIPIENT_GROUPS.some((g) => g.id !== exceptId && g.name.toLocaleLowerCase("ru") === key);
}

/** Как на сервере: неизвестного нет, а архивного добавить можно — вернётся, будет в группе. */
function groupUnknownMember(ids: number[]): boolean {
  return ids.some((id) => !EMPLOYEES.some((e) => e.id === id));
}

function groupView(g: { id: number; name: string; rowIds: number[] }): RecipientGroupView {
  const active = new Set(EMPLOYEES.filter((e) => e.isActive).map((e) => e.id));
  return { id: g.id, name: g.name, memberIds: g.rowIds.filter((id) => active.has(id)).sort((x, y) => x - y) };
}

function replaceGroupMembers(g: { rowIds: number[] }, ids: number[]): void {
  const active = new Set(EMPLOYEES.filter((e) => e.isActive).map((e) => e.id));
  const kept = g.rowIds.filter((id) => !active.has(id));
  g.rowIds = [...kept, ...ids.filter((id) => !kept.includes(id))];
}

export async function mockGetRecipientGroups(): Promise<RecipientGroupView[]> {
  await delay(150);
  return [...RECIPIENT_GROUPS].sort((x, y) => x.name.localeCompare(y.name, "ru")).map(groupView);
}

export async function mockCreateRecipientGroup(input: { name: string; memberIds: number[] }): Promise<RecipientGroupView> {
  await delay(150);
  const parsed = recipientGroupInputSchema.safeParse(input);
  if (!parsed.success) throw new Error(INVALID_GROUP);
  if (RECIPIENT_GROUPS.length >= RECIPIENT_GROUPS_MAX) throw new Error(`Групп уже ${RECIPIENT_GROUPS_MAX} — удали лишнюю.`);
  if (groupNameTaken(parsed.data.name, null)) throw new Error("Группа с таким названием уже есть.");
  if (groupUnknownMember(parsed.data.memberIds)) throw new Error("В составе есть человек, которого нет в команде.");
  const group = { id: nextRecipientGroupId++, name: parsed.data.name, rowIds: [...parsed.data.memberIds] };
  RECIPIENT_GROUPS.push(group);
  return groupView(group);
}

export async function mockSaveRecipientGroup(
  id: number,
  patch: { name?: string; memberIds?: number[] },
): Promise<RecipientGroupView> {
  await delay(150);
  const parsed = recipientGroupPatchSchema.safeParse(patch);
  if (!parsed.success) throw new Error(INVALID_GROUP);
  const group = RECIPIENT_GROUPS.find((g) => g.id === id);
  if (!group) throw new Error("Группы больше нет.");
  if (parsed.data.name !== undefined && groupNameTaken(parsed.data.name, id)) throw new Error("Группа с таким названием уже есть.");
  if (parsed.data.memberIds && groupUnknownMember(parsed.data.memberIds)) {
    throw new Error("В составе есть человек, которого нет в команде.");
  }
  if (parsed.data.name !== undefined) group.name = parsed.data.name;
  if (parsed.data.memberIds) replaceGroupMembers(group, parsed.data.memberIds);
  return groupView(group);
}

export async function mockDeleteRecipientGroup(id: number): Promise<void> {
  await delay(150);
  const at = RECIPIENT_GROUPS.findIndex((g) => g.id === id);
  if (at < 0) throw new Error("Группы больше нет.");
  REMOVED_GROUP_NAMES.set(id, RECIPIENT_GROUPS[at]!.name);
  RECIPIENT_GROUPS.splice(at, 1);
}
