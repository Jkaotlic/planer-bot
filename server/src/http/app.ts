import { Hono } from "hono";
import { compress } from "hono/compress";
import { z } from "zod";
import type { Bot } from "grammy";
import { refreshAdminCommands } from "../bot/bot";
import type { TelegramLiveness } from "../bot/telegram-liveness";
import type { Db } from "../db/client";
import type { Config } from "../config";
import { validateInitData, type TelegramUser } from "../auth/telegram";
import { issueToken } from "../auth/jwt";
import { requireAuth, requireAdmin, requireAnnouncer, type Env } from "./middleware";
import { securityHeaders } from "./security-headers";
import { rateLimiter, teamRateLimiter } from "./rate-limit";
import { describeClientError, CLIENT_ERROR_BODY_MAX, type ClientErrorReport } from "./client-error";
import { apiBodyLimit, readTextCapped } from "./body-limits";
import { jsonBody, jsonObjectBody } from "./json-body";
import { redactSecrets } from "../util/safe-error";
import { listActiveTemplates, getTemplate, setCoverage, setReminder } from "../repo/templates";
import { checklistIdsByTemplate, getChecklist, setTemplatesChecklists } from "../repo/checklists";
import { getAllTemplateRoles, setTemplateRoles, rotationCandidatesFor, setRotationUnit, UnknownEmployeesError } from "../repo/template-roles";
import { createShift, updateShift, deleteShift, getShift, listShiftsOverlapping, expirePendingSwapsForShift } from "../repo/shifts";
import { listCalendarDays, loadCalendar, setManualDay } from "../repo/calendar-days";
import { refreshHolidays } from "../holidays/holiday-tick";
import { xmlcalendarFetcher, type FetchYear } from "../holidays/xmlcalendar";
import { acknowledgedCoverageDates, holidaysState, isHolidaysAuto, setHolidaysAuto } from "../repo/settings";
import { auditLog, type Shift, type SwapRequest } from "../db/schema";
import {
  getByTelegramId,
  getEmployeeById,
  employeesByIds,
  createAdminEmployee,
  listActive,
  restoreEmployee,
  setEmployeeAdmin,
  setRemindersEnabled,
  setStartTab,
  setPreferredName,
  rememberTelegramProfile,
  setSelfScheduleEnabled,
} from "../repo/employees";
import { swapsLockSetting, isSwapsLocked, reminderHour, reminderHourSetting, setReminderHour } from "../repo/settings";
import { listMutedKinds, setNoticeMuted } from "../repo/notice-prefs";
import { setSwapLock } from "../swap/swap-lock";
import { buildSwapLockNotices } from "../swap/swap-lock-notice";
import { createEntrySchema, updateEntrySchema, rangeEntrySchema, entryTimesError, entryDateError, entryRangeError, entryInvalidBody, changedTextTooLong, MAX_RANGE_DAYS, SAME_START_END_TEXT } from "./entry-schema";
import { createSwap, acceptSwap, declineSwap, cancelSwap } from "../swap/swap-service";
import { outsidePoolFact, outsidePoolFacts } from "../swap/duty-notice";
import { notifyScheduleChange, withScheduleDiff } from "../schedule/change-notice";
import { createNoticeBuffer } from "../schedule/notice-buffer";
import { listSwapsForEmployee, listPendingSwapsForShift } from "../repo/swaps";
import { listRecentAudit, recordAudit, queryAudit, lastDeliveredAnnouncementAt } from "../repo/audit";
import { listBugReports, resolveBugReport } from "../bugs/bug-service";
import {
  notifyUser,
  notifyAdmins,
  notifySwapProposal,
  swapProposalText,
  swapCancelledText,
  dutyNoticeForReceiver,
  dutyNoticeForAdmins,
  notifyVacantSlot,
  notifyWeekendOffer,
  swapAcceptedText,
  swapDeclinedText,
  swapAcceptedAdminText,
  swapAutoCancelledText,
  swapExpiredText,
  weekendConfirmedAdminText,
  weekendDeclinedAdminText,
  weekendUnassignedText,
  collectionPaidKeyboard,
} from "../bot/notify";
import {
  slotLineOf,
  shiftLineOf,
  nameOf as nameOfDb,
  swapAuditPayload as swapAuditPayloadDb,
  entryAuditPayload,
  type SwapAuditPayload,
} from "../util/message-lines";
import { teamNow } from "../util/team-time";
import { createEmployeesRoutes } from "./routes/employees";
import { createReadRoutes } from "./routes/read";
import { createMyEntryRoutes } from "./routes/my-entries";
import { createChecklistRoutes } from "./routes/checklist";
import { createMyHandoverRoutes } from "./routes/my-handovers";
import { createMyQrRoutes } from "./routes/my-qr";
import {
  approvalTextFor,
  approveSickLeave,
  editClosedRequest,
  finishApprovalMessages,
  listSickApprovals,
  announcePendingDateEdit,
  reconcilePendingDateEditDb,
  type PendingDateEdit,
  rejectSickLeave,
  sendApprovalRequest,
  sickApprovalDeps,
  takeRequestOutOfPending,
} from "../sick-approval/sick-approval-service";
import { cancelHandoversForEntryDb, detachHandoversFromEntry, moveHandoversToSplitPiecesDb, notifyCancelledHandovers, type CancelledHandover } from "../handover/handover-service";
import { createCalendarRoutes } from "./routes/calendar";
import { createPollRoutes } from "./routes/polls";
import { createFoodPlaceRoutes } from "./routes/food-places";
import { createRecipientGroupRoutes } from "./routes/recipient-groups";
import { getGroup } from "../groups/group-service";
import { createOrderRoutes } from "./routes/orders";
import { createTeamAudienceRoutes } from "./routes/team-audience";
import {
  isStartTab,
  parseSavedQrStyle,
  startTabVisible,
  type StartTab,
  parseCoverage,
  serializeCoverage,
  addDaysIso,
  weekShortfall,
  type AdminShortfall,
  type CoverageAcks,
  isDayOff,
  isAbsence,
  entriesClash,
  countsForBalance,
  categoryLabel,
  resolveShiftTimes,
  planEntryRange,
  entryRangeOccupancy,
  absenceDaysOf,
  replaceAbsenceTargetError,
  cutDaysFromSpan,
  sickSpanIntersection,
  eachDayIso,
  dateStr,
  timeStr,
  dayNumber,
  rotationQueue,
  describeTurn,
  addressOf,
  normalizePreferredName,
  PREFERRED_NAME_MAX,
  ADMIN_NOTICE_KINDS,
  ADMIN_NOTICE_LABELS,
  takesPartInAssignment,
  canSwap,
  canAnnounce,
  type EntryCategory,
  validateReminderHour,
  validateReminderTemplate,
  autoSendDateFor,
  isCollectionOverdue,
  SWAP_MESSAGE_MAX,
  ENTRY_TITLE_MAX,
  ENTRY_LOCATION_MAX,
  ENTRY_NOTE_MAX,
  EMPLOYEE_NAME_MAX,
  tooLongText,
  type SickApprovalRow,
  weekendBusyRefusal,
  ASSIGN_REFUSAL_TEXT,
} from "@planer/shared";
import {
  postSlot,
  expressInterest,
  interestedForSlot,
  withdrawInterest,
  closeSlot,
  assignSlot,
  unassign,
  assigneesForSlot,
  confirmOffer,
  declineOffer,
  payrollRows,
  payrollCsv,
  openSlotsForWorker,
  myOffers,
} from "../weekend/weekend-service";
import { countWeekendLeftovers, getVacantSlot, findOpenSlotLike, listAdminSlots } from "../repo/weekend";
import { applyRosterImport, buildRosterCsv, RosterImportConflictError, type PersonResolution } from "../roster/roster-service";
import { decodeRoster, parseRosterCsv, toRuDate } from "../roster/roster-codec";
import { buildShiftCountsReport, shiftCountsCsv } from "../reports/shift-counts";
import { upcomingBirthdays, ensureBirthdayRound, birthdayRoundDraft } from "../birthdays/birthday-service";
import {
  getCollection,
  listCollections,
  createCustomCollection,
  previewCollection,
  updateCollection,
  setCollectionClosed,
  deleteCollection,
  markCollectionSent,
  collectionAudience,
  collectionsForWorker,
  claimCollectionSend,
  releaseCollectionSend,
} from "../collections/collection-service";
import { notifyLinkReady } from "../collections/link-capture";
import { listPayments, setPaid, unpaidRecipients } from "../collections/payment-service";
import { parseCollectionBody, scheduledSendOnError } from "./collection-body";
import {
  ANNOUNCEMENT_TEXT_MAX,
  ANNOUNCEMENT_RECIPIENTS_MAX,
  sendAnnouncement,
  announcementRoster,
  type Audience,
} from "../announcements/announcement-service";

export interface AppDeps {
  db: Db;
  config: Config;
  bot?: Bot;
  /** Когда Telegram отвечал в последний раз — см. `telegram-liveness.ts`. */
  liveness?: TelegramLiveness;
  /**
   * Откуда брать производственный календарь по кнопке «Обновить сейчас».
   * Подменяется в тестах; в проде это тот же загрузчик, что у суточного тика.
   */
  fetchHolidays?: FetchYear;
  /**
   * Сюда `createApp` отдаёт «отправь всё, что ждёт» — для остановки процесса.
   * Колбэк, а не поле возвращаемого значения: `createApp` возвращает Hono, и
   * все вызывающие (десятки тестов) получают его как есть.
   */
  onFlushPending?: (flush: () => Promise<void>) => void;
}

function displayNameOf(u: TelegramUser): string {
  const name = [u.firstName, u.lastName].filter(Boolean).join(" ").trim();
  return name || u.username || "Без имени";
}

/**
 * «Утро 08:00–17:00» / «Отпуск» — чем расстановку назовут в журнале.
 *
 * Из тела запроса, а не из созданной записи: записей может не быть вовсе (все
 * дни пропущены), а строка журнала обязана сказать, что именно пытались
 * поставить, — иначе «Расставлено диапазоном · 0 поставлено» не отвечает ни на
 * один вопрос, который к ней возникает.
 */
function rangeLabel(input: { title?: string | null; category: EntryCategory; start?: string | null; end?: string | null }): string {
  const name = input.title?.trim() || categoryLabel(input.category);
  return input.start && input.end ? `${name} ${input.start}–${input.end}` : name;
}

/**
 * Меняться договаривались о конкретной смене: другой день, другие часы или
 * другой вид — уже другая смена, и согласие на старую за неё не считается.
 * Общая для одиночной `PATCH` и перезаписи диапазоном (`rewrite`) — раньше
 * диапазон эту проверку не делал вовсе, и обмен на переписанную смену
 * оставался висеть.
 */
type TradeFields = { date: string; endDate: string | null; start: string | null; end: string | null; templateId: number | null; category: EntryCategory; employeeId: number | null };
const TRADE_FIELDS = ["date", "endDate", "start", "end", "templateId", "category", "employeeId"] as const;
function tradeFieldsChanged(before: TradeFields, after: TradeFields): boolean {
  return TRADE_FIELDS.some((field) => after[field] !== before[field]);
}

/**
 * Идёт ли прямо сейчас загрузка календаря.
 *
 * Модульная, а не на экземпляр приложения, по той же причине, что и замок
 * рассылки сбора: бот и API — один процесс, и второй одновременной загрузки
 * не должно быть даже из другой вкладки.
 */
let holidaysRefreshing = false;

/**
 * Окно, в котором тот же текст от того же отправителя считается повтором, а не
 * новым объявлением. Десять минут перекрывают обрыв релея с запасом и не мешают
 * через полчаса честно напомнить то же самое.
 */
const ANNOUNCEMENT_REPEAT_WINDOW_MS = 10 * 60 * 1000;

export function createApp(deps: AppDeps): Hono<Env> {
  const { db, config, bot } = deps;
  const fetchHolidays = deps.fetchHolidays ?? xmlcalendarFetcher();
  const app = new Hono<Env>();

  // Registered first (= outermost) so it runs for every response this process
  // serves, including the static /app and /admin bundles mounted later in
  // index.ts — Hono composes "*" middleware around whatever else is
  // registered on the same app instance, regardless of registration order
  // relative to those routes.
  // One buffer per app instance, not per request: it is the thing holding the
  // timers. A hand edit waits in it for a few seconds so a series of edits
  // reaches the worker as one letter instead of one message per entry.
  const noticeBuffer = createNoticeBuffer({ db, bot });
  deps.onFlushPending?.(() => noticeBuffer.flushNow());
  /** Объявления, которые рассылаются прямо сейчас: «отправитель + текст». */
  const announcementsInFlight = new Set<string>();

  app.use("*", securityHeaders());

  /**
   * Сжатие всего, что сжимается — раньше не было вовсе.
   *
   * Мини-апп открывают с телефона через облачный релей KeenDNS, а сервер отдавал
   * бандл несжатым: на `Accept-Encoding: gzip` в ответе не было ни одного
   * `Content-Encoding`, `Content-Length` — 558 КБ на один файл. Тот же бандл в
   * gzip весит 157 КБ, то есть холодный вход стоил в 3.5 раза больше байт, чем
   * нужно. И холодным он становится после КАЖДОГО деплоя: хеш файла меняется, и
   * `immutable`-кэш телефона к новому имени не подходит.
   *
   * Стоит здесь, сразу за заголовками безопасности, чтобы накрыть и статику
   * `/app`, и `/admin` — их монтирует `index.ts` позже, но `"*"`-middleware
   * оборачивает всё, что зарегистрировано на этом же приложении.
   *
   * Список типов — умолчание hono: картинки и шрифты уже сжаты, их не трогаем.
   * Порог «меньше килобайта не сжимаем» hono проверяет по `Content-Length`, а
   * `c.json()` его не ставит, поэтому мелкие ответы тоже едут сжатыми — лишние
   * байты там единицы, и выравнивать это не стоит усложнения. `Vary:
   * Accept-Encoding` middleware ставит сам — без него релей мог бы отдать сжатое
   * тело клиенту, который сжатия не просил.
   */
  app.use("*", compress());

  // Flood protection for the whole app — see rate-limit.ts for how the key is
  // chosen and why it comes only from a verified token. Two kinds of bucket:
  //
  // Per person (`/api/*` with a verified token): 600/min. The heaviest honest
  // minute of one human is an admin clicking through console screens — each
  // fires a dozen-odd parallel GETs, so ten screens a minute is ~150 — or a
  // worker opening the mini app (bootstrap) and switching tabs a few times
  // (7 + 6 per switch, see miniapp/src/App.tsx), well under 100. 600 is ~4x the
  // console case and still 10 req/s for a full minute: only a looping client gets
  // there, and it now stops itself instead of 429-ing the whole team, which is
  // what the shared relay bucket used to do.
  //
  // Per address (everything else — SPA assets, /api/auth, /api/health, /cal,
  // tokenless and bad-token requests): 8,000/min, unchanged. Behind KeenDNS every
  // external client is one address, so this is still a team-wide ceiling. It was
  // sized against the whole team opening the app in the same minute after the
  // 20:00 shift reminder — 30 × (7 + 6) = 390 req/min today, 780 for a doubled
  // headcount — with >10x headroom; now that authenticated API traffic counts
  // against personal buckets, the headroom is only larger. A real flood runs
  // orders of magnitude higher, and this still caps it well short of anything
  // that could bother the same process's Telegram long-poll.
  app.use("*", teamRateLimiter({ windowMs: 60_000, ipMax: 8_000, employeeMax: 600, secret: config.jwtSecret }));

  // API responses are live data — never let a browser / Telegram webview serve
  // a cached copy, or an admin's edits won't show up until the app is reopened.
  app.use("/api/*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  });

  // Предел тела по прочитанным байтам — до проверки прав и до любой ручки:
  // отказать большому телу дешевле, чем сначала его дочитать. Какой путь сколько
  // может прислать — `body-limits.ts`.
  app.use("/api/*", apiBodyLimit());

  // Defence in depth: everything under /api/admin/* is admin-only by construction,
  // so a route that forgets its inline requireAdmin still can't leak. The per-route
  // guards below stay as belt-and-suspenders.
  app.use("/api/admin/*", requireAdmin(db, config.jwtSecret));
  // Same defence for /api/announcements/*: today only the two routes below live
  // there, and both keep requireAnnouncer inline — this guards the THIRD route
  // that will one day land under this prefix and forget its own gate.
  app.use("/api/announcements/*", requireAnnouncer(db, config.jwtSecret));

  app.onError((err, c) => {
    const msg = err instanceof Error ? err.message : String(err);
    if (/FOREIGN KEY/i.test(msg)) return c.json({ error: "invalid_reference" }, 400);
    // Через редактор, как весь остальной сервер: сюда попадает ЛЮБАЯ ошибка
    // роута, и если однажды кто-то дёрнет `bot.api.*` прямо из обработчика (а не
    // через `notify.ts`), в лог уедет полный URL запроса к Telegram вместе с
    // токеном. Стек печатается тоже редактированным — он и нужен, чтобы понять,
    // где упало.
    console.error("unhandled error:", redactSecrets(err instanceof Error ? (err.stack ?? msg) : msg));
    return c.json({ error: "internal" }, 500);
  });

  // Про бота тоже: 7 сентября процесс жил, HTTP отвечал, а опрос Telegram был
  // мёртв — кнопки не работали ни у кого, и health этого не видел. Без бота
  // (тесты HTTP-слоя) проверять нечего.
  // И опрос, который числится запущенным, ещё не связь: 07.10 бот 18 минут не
  // достучался до Telegram, а health оставался зелёным. Этот ответ читает
  // значок меню на маке — единственный канал, который не зависит от Telegram.
  app.get("/api/health", (c) => {
    if (bot && !bot.isRunning()) return c.json({ ok: false, bot: "down" }, 503);
    const link = deps.liveness?.status();
    if (link && !link.reachable) {
      return c.json({ ok: false, bot: "unreachable", since: link.since.toISOString() }, 503);
    }
    const polling = deps.liveness?.pollingStatus();
    if (polling && !polling.fresh) {
      return c.json({ ok: false, bot: "polling_stale", since: polling.since.toISOString() }, 503);
    }
    return c.json({ ok: true });
  });

  /**
   * Куда мини-апп жалуется, что не открылся. Без токена — по устройству и
   * причине, см. `client-error.ts`. Своё окно в лимитере, потому что ручка
   * публичная: 120 отчётов в минуту — это вся команда, дважды переоткрывшая
   * приложение, и на два порядка меньше общего потолка.
   */
  app.post("/api/client-error", rateLimiter({ windowMs: 60_000, max: 120 }), async (c) => {
    const raw = await readTextCapped(c.req.raw, CLIENT_ERROR_BODY_MAX).catch(() => "");
    let report: ClientErrorReport = {};
    try {
      report = JSON.parse(raw) as ClientErrorReport;
    } catch {
      // Мусор вместо JSON — всё равно сигнал: значит клиент сломан настолько,
      // что не собрал даже тело. Пишем, что есть.
      report = { reason: raw };
    }
    console.warn(redactSecrets(describeClientError(report)));
    return c.body(null, 204);
  });

  /**
   * Всё, что мини-апп читает при открытии, — одним запросом.
   *
   * Старт делал две волны: `/api/me`, а следом шесть запросов параллельно. Байты
   * тут не главное — главное соединения: мини-апп открывают с телефона через
   * облачный релей KeenDNS, а замер этого пути дал TLS-рукопожатие 1.5–6.8 с,
   * скорость 11–58 КБ/с и только HTTP/1.1, то есть без мультиплексирования. Под
   * каждый параллельный запрос браузер поднимает своё соединение и платит
   * рукопожатие заново.
   *
   * Форма ответа НЕ собирается заново: роут опрашивает те же самые роуты внутри
   * процесса, без сети. Поэтому «сборный» ответ не может разойтись с одиночными —
   * он буквально из них и состоит, и это проверено сверкой в тесте. Любой отказ
   * части (истёкший токен, кривой диапазон) уезжает наружу как есть: клиент
   * различает 401 и 400 ровно так же, как различал их до сборки.
   */
  app.get("/api/bootstrap", requireAuth(db, config.jwtSecret), async (c) => {
    const authorization = c.req.header("Authorization") ?? "";
    const range = `from=${encodeURIComponent(c.req.query("from") ?? "")}&to=${encodeURIComponent(c.req.query("to") ?? "")}`;
    const parts = {
      me: "/api/me",
      myShifts: "/api/my/shifts",
      teamSchedule: `/api/team/schedule?${range}`,
      templates: "/api/templates",
      swaps: "/api/swaps",
      weekendSlots: "/api/weekend/slots",
      weekendOffers: "/api/weekend/offers",
    };
    const answers = await Promise.all(
      Object.entries(parts).map(async ([key, path]) => {
        const res = await app.request(path, { headers: { Authorization: authorization } });
        return { key, status: res.status, body: (await res.json()) as unknown };
      }),
    );
    const failed = answers.find((answer) => answer.status !== 200);
    if (failed) return c.json(failed.body as Record<string, unknown>, failed.status as 400);
    return c.json(Object.fromEntries(answers.map((answer) => [answer.key, answer.body])));
  });

  // Tighter budget than the app-wide limiter above — this endpoint is
  // normally called once per session (the frontend caches the token it gets
  // back) — but "tight" still has to swallow the whole team logging in at
  // once, since that's exactly what happens right after an evening reminder.
  // Worst realistic minute: the grown ~60-person team (see above), each
  // allowed one retry for a flaky connection or an impatient re-tap — 60 × 2
  // = 120 req/min. The limit below is >10x that, and still a full order of
  // magnitude below the app-wide ceiling, so a login-flood specifically is
  // caught well before it could ever touch the general budget.
  app.post("/api/auth", rateLimiter({ windowMs: 60_000, max: 1_200 }), async (c) => {
    const body = (await c.req.json().catch(() => null)) as { initData?: unknown } | null;
    const initData = typeof body?.initData === "string" ? body.initData : (c.req.header("X-Init-Data") ?? "");
    /**
     * Отказ входа пишется в лог, удачный вход — нет.
     *
     * Полтора месяца мини-апп не открывался у части команды, и понять почему
     * было нечем: в `~/planer-bot.log` лежали только строки о старте процесса.
     * Здесь пишется ровно то, чем один человек отличается от другого, — его
     * telegram id, причина отказа и устройство. `initData` целиком НЕ пишется
     * никогда: в нём имя и фамилия человека, а лог читают через плечо.
     */
    function refuse(reason: "invalid_init_data" | "not_registered", telegramUserId?: number) {
      console.warn(
        `вход отклонён: ${reason} | tg id: ${telegramUserId ?? "—"} | устройство: ${(c.req.header("User-Agent") ?? "—").slice(0, 200)}`,
      );
      return c.json({ error: reason }, reason === "invalid_init_data" ? 401 : 403);
    }

    let user: TelegramUser;
    try {
      user = validateInitData(initData, config.botToken).user;
    } catch {
      return refuse("invalid_init_data");
    }

    const allowlisted = config.adminTelegramIds.includes(user.id);
    let employee = getByTelegramId(db, user.id);
    // Кем он был ДО этого входа — чтобы после всех веток ниже (восстановление,
    // создание, промоут активного) решить одним сравнением, стоит ли обновлять
    // его персональное меню команд. `false`, если строки не было вовсе: новый
    // аллоулистнутый создаётся админом ниже, и это тоже смена, которую нужно
    // отразить.
    const isAdminBefore = employee?.isAdmin ?? false;
    if (employee && !employee.isActive) {
      // An archived worker stays locked out — that's the point of archiving. But
      // ADMIN_TELEGRAM_IDS lives in server/.env, outside this database: an operator
      // who put a Telegram id there already trusts it more than anything the app's own
      // admin UI can grant. So being archived — even as the team's last admin, which
      // the guards below now prevent but a direct DB edit still could — must not be a
      // dead end for someone on that list the way it rightly is for everyone else.
      // Re-authenticating undoes the archive rather than re-issuing a token for a row
      // marked inactive.
      if (!allowlisted) return refuse("not_registered", user.id);
      employee = restoreEmployee(db, employee.id)!;
      if (!employee.isAdmin) employee = setEmployeeAdmin(db, employee.id, true) ?? employee;
      recordAudit(db, "employee_restored", employee.id, {
        employeeId: employee.id,
        displayName: employee.displayName,
        via: "allowlist_reauth",
      });
    }
    if (!employee) {
      if (!allowlisted) return refuse("not_registered", user.id);
      employee = createAdminEmployee(db, {
        telegramUserId: user.id,
        tgUsername: user.username,
        tgFirstName: user.firstName,
        displayName: displayNameOf(user),
      });
    }
    // People rename themselves in Telegram, and `tgFirstName` is what the bot
    // greets them with — refresh it here rather than freezing it at link time.
    rememberTelegramProfile(db, employee.id, { tgUsername: user.username, tgFirstName: user.firstName });
    // ADMIN_TELEGRAM_IDS means admin — that is its only meaning, and every other
    // branch here already acts on it: a new allowlisted person is created as an
    // admin, an archived one is restored and promoted. An *active* worker already
    // in the database was the one case left out: the response said `isAdmin: true`
    // while the row said otherwise, and `requireAdmin` reads the row — so the app
    // showed them the admin tabs and 403'd every request behind them.
    if (allowlisted && !employee.isAdmin) {
      employee = setEmployeeAdmin(db, employee.id, true) ?? employee;
      recordAudit(db, "employee_admin_changed", employee.id, {
        employeeId: employee.id,
        displayName: employee.displayName,
        isAdmin: true,
        via: "allowlist",
      });
    }
    // Меню команд обновляем сразу, а не ждём рестарта сервера — иначе новый
    // или только что повышенный админ увидел бы `/admin` в списке лишь после
    // следующего деплоя. Один `if` на все три ветки промоута выше (восстановил
    // и повысил, создал нового, повысил активного) — каждая уже отвечает за
    // свою причину, здесь важен только итог.
    // Не `await`: `refreshAdminCommands` сама глотает свою ошибку (см. её
    // тело) и ничего не возвращает вызывающему, кроме факта завершения —
    // ждать её здесь значило бы держать логин человека заложником скорости
    // ответа Telegram. Вход не должен тормозить из-за медленной смены меню.
    if (bot && employee.isAdmin !== isAdminBefore) {
      void refreshAdminCommands(bot, user.id, employee.isAdmin);
    }
    const token = await issueToken({ employeeId: employee.id, isAdmin: employee.isAdmin }, config.jwtSecret);
    return c.json({ token, employee: { id: employee.id, displayName: employee.displayName, isAdmin: employee.isAdmin } });
  });

  app.get("/api/me", requireAuth(db, config.jwtSecret), (c) => {
    const me = getEmployeeById(db, c.get("auth").employeeId);
    if (!me) return c.json({ error: "not_found" }, 404);
    return c.json({
      id: me.id,
      displayName: me.displayName,
      // What to say hello with. The roster's «Фамилия Имя» is for lists, not for
      // greetings — see `addressOf`.
      address: addressOf(me),
      /** What they typed into «Как ко мне обращаться», so the field can show it. */
      preferredName: me.preferredName,
      isAdmin: c.get("auth").isAdmin,
      remindersEnabled: me.remindersEnabled,
      /** The swap rule travels together with "who am I": the screen must grey
       *  out the «Обменять» button, not show it live and get refused on tap. */
      swapsLocked: isSwapsLocked(db),
      /** Эффективное, а не то, что лежит в строке: единственный потребитель —
       *  гейт кнопки «Обменять», и ему нужен ответ «можно ли», а не «какую
       *  галочку поставил админ». Роль наблюдателя перекрывает галочку. */
      excludedFromSwaps: !canSwap(me),
      isObserver: me.isObserver,
      selfScheduleEnabled: me.selfScheduleEnabled,
      /** С какой вкладки открывать приложение. `null` — «Смены», как было всегда. */
      startTab: me.startTab,
      /** Parsed, never null: the QR screen opens on it, and the default is a fact, not a gap. */
      qrStyle: parseSavedQrStyle(me.qrStyle),
      canAnnounce: canAnnounce(me),
      /** The team's calendar date and zone. Clients must not decide «today» from
       *  the device clock: near midnight the browser and the team disagree, and
       *  the web console (which has no bootstrap with `myShifts.today`) used to
       *  open on the wrong day. Additive: old bundles ignore the fields. */
      teamToday: teamNow(config.teamTz).date,
      teamTz: config.teamTz,
    });
  });

  /** Настройки привязаны к токену работника. Поля приходят по одному с разных
   *  экранов или вместе. В обоих случаях весь запрос проверяется до записи. */
  app.patch("/api/me/settings", requireAuth(db, config.jwtSecret), async (c) => {
    const body = await jsonBody(c);
    const hasReminders = body.remindersEnabled !== undefined;
    const hasPreferred = body.preferredName !== undefined;
    const hasSelfSchedule = body.selfScheduleEnabled !== undefined;
    const hasStartTab = body.startTab !== undefined;
    if (!hasReminders && !hasPreferred && !hasSelfSchedule && !hasStartTab) {
      return c.json({ error: "нечего сохранять" }, 400);
    }
    // `null` — законное значение: это «вернуть к «Сменам»», а не «не трогать».
    if (hasStartTab && body.startTab !== null && !isStartTab(body.startTab)) {
      return c.json({ error: "startTab — неизвестная вкладка" }, 400);
    }
    if (hasReminders && typeof body.remindersEnabled !== "boolean") {
      return c.json({ error: "remindersEnabled должен быть true или false" }, 400);
    }
    if (hasSelfSchedule && typeof body.selfScheduleEnabled !== "boolean") {
      return c.json({ error: "selfScheduleEnabled должен быть true или false" }, 400);
    }
    const preferred = hasPreferred ? normalizePreferredName(body.preferredName) : null;
    if (preferred && !preferred.ok) {
      return c.json({ error: `Обращение — не длиннее ${PREFERRED_NAME_MAX} символов` }, 400);
    }

    const id = c.get("auth").employeeId;
    return db.transaction((tx) => {
      const before = getEmployeeById(tx, id);
      if (!before) return c.json({ error: "not_found" }, 404);
      // Проверяем все права до первой записи: одна форма может прислать несколько полей.
      if (hasSelfSchedule && !before.isObserver) return c.json({ error: "forbidden" }, 403);
      if (hasStartTab && body.startTab !== null && !startTabVisible(body.startTab as StartTab, { ...before, canAnnounce: canAnnounce(before) })) {
        return c.json({ error: "forbidden" }, 403);
      }

      let employee = before;
      if (hasSelfSchedule) employee = setSelfScheduleEnabled(tx, id, body.selfScheduleEnabled as boolean) ?? employee;
      if (hasStartTab) employee = setStartTab(tx, id, body.startTab as string | null) ?? employee;
      if (hasReminders) employee = setRemindersEnabled(tx, id, body.remindersEnabled as boolean) ?? employee;
      if (preferred?.ok) employee = setPreferredName(tx, id, preferred.value) ?? employee;

      const changed = {
        ...(hasReminders && employee.remindersEnabled !== before.remindersEnabled ? { remindersEnabled: employee.remindersEnabled } : {}),
        ...(preferred?.ok && employee.preferredName !== before.preferredName ? { preferredName: employee.preferredName } : {}),
        ...(hasSelfSchedule && employee.selfScheduleEnabled !== before.selfScheduleEnabled ? { selfScheduleEnabled: employee.selfScheduleEnabled } : {}),
        ...(hasStartTab && employee.startTab !== before.startTab ? { startTab: employee.startTab } : {}),
      };
      if (Object.keys(changed).length > 0) {
        // Вся форма — одно событие. Если его не удалось записать, откатываем и настройки.
        tx.insert(auditLog).values({
          type: "settings_changed", actorEmployeeId: id, payload: { employeeId: id, displayName: employee.displayName, ...changed },
        }).run();
      }

      return c.json({
        remindersEnabled: employee.remindersEnabled,
        preferredName: employee.preferredName,
        // Returned so the greeting can update without a second round trip.
        address: addressOf(employee),
      });
    });
  });

  /**
   * Рассылка объявления команде.
   *
   * Свой маршрут, а не `/api/admin/announcements`: рассылать умеют и админы, и
   * наблюдатели (`canAnnounce`), а сплошной `requireAdmin` на `/api/admin/*` —
   * защита от роута, забывшего свой гейт, и её нельзя раздвигать под одно
   * исключение.
   *
   * Превью-эндпоинта нет намеренно: у сбора текст собирается сервером из
   * шаблона, и отправитель обязан увидеть результат; текст анонса — ровно то,
   * что он напечатал, и ходить за ним на сервер незачем. Кто достижим, решает и
   * докладывает этот маршрут, в одном месте.
   */
  app.post("/api/announcements", requireAnnouncer(db, config.jwtSecret), async (c) => {
    const body = await jsonBody(c);
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!text) return c.json({ error: "Текст объявления пустой" }, 400);
    if (text.length > ANNOUNCEMENT_TEXT_MAX) {
      return c.json({ error: `Слишком длинно — не больше ${ANNOUNCEMENT_TEXT_MAX} символов` }, 400);
    }

    let audience: Audience;
    if (body.audience === "all") {
      audience = { kind: "all" };
    } else {
      const ids = Array.isArray(body.audience) ? body.audience : null;
      if (!ids || ids.some((id) => typeof id !== "number")) {
        return c.json({ error: "audience — «all» или список id" }, 400);
      }
      if (ids.length === 0) return c.json({ error: "Некому отправлять — никто не выбран" }, 400);
      if (ids.length > ANNOUNCEMENT_RECIPIENTS_MAX) {
        return c.json({ error: `Слишком много адресатов — не больше ${ANNOUNCEMENT_RECIPIENTS_MAX}` }, 400);
      }
      audience = { kind: "picked", employeeIds: ids as number[] };
    }

    const senderId = c.get("auth").employeeId;
    const audienceKey = audience.kind === "all"
      ? "all"
      : [...new Set(audience.employeeIds)].sort((a, b) => a - b).join(",");
    // Рассылка идёт внутри запроса — до двадцати секунд на человека при плохой
    // сети. Релей обрывал долгий ответ, отправитель видел ошибку и жал ещё раз,
    // и команда получала объявление дважды. У сборов и вакантных выходных такой
    // замок заведён после тех же двойных рассылок.
    const key = `${senderId}\u0000${audienceKey}\u0000${text}`;
    if (announcementsInFlight.has(key)) {
      return c.json({ error: "Это объявление ещё рассылается — дождись, пока оно уйдёт" }, 409);
    }
    const recent = lastDeliveredAnnouncementAt(db, senderId, text, new Date(Date.now() - ANNOUNCEMENT_REPEAT_WINDOW_MS), audienceKey);
    if (recent) {
      return c.json({ error: "Такое объявление уже ушло — повтор разрешён через 10 минут" }, 409);
    }
    announcementsInFlight.add(key);
    let result: Awaited<ReturnType<typeof sendAnnouncement>>;
    try {
      result = await sendAnnouncement(bot, db, { senderId, text, audience });
    } finally {
      announcementsInFlight.delete(key);
    }
    recordAudit(db, "announcement_sent", senderId, {
      text,
      audience: audience.kind === "all" ? "all" : "picked",
      audienceKey,
      delivered: result.delivered,
      intended: result.intended,
      unreachable: result.unreachable,
      archivedCount: result.archivedCount,
    });
    return c.json(result);
  });

  /**
   * Кому уйдёт объявление — глазами того, кто его пишет.
   *
   * Узкий список вместо админского `GET /api/admin/employees`: наблюдателю
   * незачем видеть телефоны и инвайт-токены, а экрану нужны ровно имя и
   * «дойдёт ли». Заодно это снимает копию правила достижимости, которую
   * экран «Анонс» считал у себя: теперь и список, и отправка отвечают на
   * вопрос одним и тем же кодом — `announcementRoster` в `announcement-service.ts`.
   */
  app.get("/api/announcements/recipients", requireAnnouncer(db, config.jwtSecret), (c) => {
    const senderId = c.get("auth").employeeId;
    return c.json({ recipients: announcementRoster(db, senderId) });
  });

  /**
   * Что писать этому админу.
   *
   * `requireAdmin`, а не `requireAuth`: этих писем не получает никто, кроме
   * админов, и переключатель, который у работника ничего не меняет, — ложь в
   * интерфейсе, а не безобидная лишняя настройка.
   *
   * Адресат берётся из токена, id в пути нет — чужие уведомления выключить нечем,
   * тем же правилом, что и в `/api/me/settings`.
   */
  app.get("/api/me/notifications", requireAdmin(db, config.jwtSecret), (c) => {
    const muted = new Set(listMutedKinds(db, c.get("auth").employeeId));
    return c.json({
      kinds: ADMIN_NOTICE_KINDS.map((kind) => ({
        kind,
        title: ADMIN_NOTICE_LABELS[kind].title,
        hint: ADMIN_NOTICE_LABELS[kind].hint,
        enabled: !muted.has(kind),
      })),
    });
  });

  app.patch("/api/me/notifications", requireAdmin(db, config.jwtSecret), async (c) => {
    const body = await jsonBody(c);
    if (typeof body.enabled !== "boolean") return c.json({ error: "enabled должен быть true или false" }, 400);
    // Проверяем по списку, а не по типу: тело приходит из сети, и `as AdminNoticeKind`
    // завёл бы строку с любым мусором в `kind`.
    const kind = ADMIN_NOTICE_KINDS.find((k) => k === body.kind);
    if (!kind) return c.json({ error: "неизвестный вид уведомления" }, 400);

    const id = c.get("auth").employeeId;
    setNoticeMuted(db, id, kind, !body.enabled);
    recordAudit(db, "notice_prefs_changed", id, {
      employeeId: id,
      kind,
      title: ADMIN_NOTICE_LABELS[kind].title,
      enabled: body.enabled,
    });
    return c.json({ kind, enabled: body.enabled });
  });

  app.route("/", createReadRoutes({ db, config }));

  app.route("/", createMyEntryRoutes({ db, config, bot }));
  app.route("/", createMyHandoverRoutes({ db, config, bot }));
  app.route("/", createMyQrRoutes({ db, config, bot }));
  app.route("/", createChecklistRoutes(db, config));
  // `/cal/*` — вне `/api`, поэтому его не касаются `no-store` и `requireAdmin`/
  // `requireAnnouncer` мидлвары выше: календарь телефона это самостоятельный
  // GET по токену, а не запрос из мини-аппа.
  app.route("/", createCalendarRoutes({ db, config }));

  app.route("/", createEmployeesRoutes({ db, config, bot }));

  app.route("/", createTeamAudienceRoutes(db, config));
  app.route("/", createPollRoutes({ db, config, bot }));
  app.route("/", createFoodPlaceRoutes(db, config));
  app.route("/", createRecipientGroupRoutes(db, config));
  app.route("/", createOrderRoutes({ db, config, bot }));

  app.get("/api/admin/events", requireAdmin(db, config.jwtSecret), (c) => {
    const rows = listRecentAudit(db, 30, c.get("auth").employeeId);
    // Имена авторов — одним запросом на страницу, а не по строке.
    const actors = employeesByIds(db, rows.flatMap((row) => (row.actorEmployeeId != null ? [row.actorEmployeeId] : [])));
    const events = rows.map((row) => ({
      id: row.id,
      type: row.type,
      createdAt: row.createdAt,
      actorName: row.actorEmployeeId != null ? (actors.get(row.actorEmployeeId)?.displayName ?? null) : null,
      payload: row.payload,
    }));
    return c.json({ events });
  });

  app.get("/api/admin/settings", requireAdmin(db, config.jwtSecret), (c) => {
    const setting = swapsLockSetting(db);
    const actor = setting?.updatedByEmployeeId == null ? undefined : getEmployeeById(db, setting.updatedByEmployeeId);
    const hourSetting = reminderHourSetting(db);
    const hourActor = hourSetting?.updatedByEmployeeId == null ? undefined : getEmployeeById(db, hourSetting.updatedByEmployeeId);
    return c.json({
      swapsLocked: isSwapsLocked(db),
      swapsLockUpdatedAt: setting?.updatedAt?.toISOString() ?? null,
      swapsLockUpdatedBy: actor?.displayName ?? null,
      reminderHour: reminderHour(db),
      reminderHourUpdatedBy: hourActor?.displayName ?? null,
      holidaysAuto: isHolidaysAuto(db),
      // По годам и по порядку: экран печатает их строками, и «2027 выше 2026»
      // читалось бы как ошибка загрузки.
      holidays: Object.entries(holidaysState(db))
        .map(([year, state]) => ({ year: Number(year), ...state }))
        .sort((a, b) => a.year - b.year),
    });
  });

  /**
   * Во сколько накануне уходят напоминания о завтрашней смене.
   *
   * Проверка живёт в `validateReminderHour`, а не здесь: тот же час показывают и
   * подсказывают оба фронта, и правило «позже 23:30 нельзя» должно быть одним на
   * всех, иначе консоль разрешит то, что сервер отвергнет.
   */
  app.put("/api/admin/settings/reminder-hour", requireAdmin(db, config.jwtSecret), async (c) => {
    const body = await jsonBody(c);
    if (typeof body.hour !== "string") return c.json({ error: "Час нужен строкой вида ЧЧ:ММ" }, 400);
    try {
      validateReminderHour(body.hour);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Неверный час" }, 400);
    }
    const actorId = c.get("auth").employeeId;
    setReminderHour(db, body.hour, actorId);
    recordAudit(db, "reminder_hour_changed", actorId, { hour: body.hour });
    return c.json({ hour: body.hour });
  });

  /**
   * The team-wide swap switch.
   *
   * Order matters and is not stylistic: the database write and the cancellation
   * happen first, synchronously, in one transaction; only then does the awaited
   * broadcast run. The `races` lens already caught a double broadcast in this
   * codebase that came from writing a status guard *after* a loop of awaits.
   */
  app.put("/api/admin/settings/swaps-lock", requireAdmin(db, config.jwtSecret), async (c) => {
    const body = await jsonBody(c);
    if (typeof body.locked !== "boolean") return c.json({ error: "locked должен быть true или false" }, 400);

    // То же значение — ничего не произошло: без этой проверки двойной тап или
    // повтор после таймаута релея рассылал всей команде второе «закрыты».
    if (body.locked === isSwapsLocked(db)) {
      return c.json({ locked: body.locked, cancelled: 0, delivered: 0, intended: 0 });
    }
    const actorId = c.get("auth").employeeId;
    const cancelled = setSwapLock(db, body.locked, actorId);

    const team = listActive(db);
    const notices = buildSwapLockNotices({ locked: body.locked, team, cancelled });
    let delivered = 0;
    if (bot) {
      for (const notice of notices) {
        if (await notifyUser(bot, notice.telegramUserId, notice.text)) delivered += 1;
      }
    }
    const reach = { delivered, intended: notices.length };

    recordAudit(db, "swaps_lock_changed", actorId, { locked: body.locked, cancelled: cancelled.length, ...reach });
    return c.json({ locked: body.locked, cancelled: cancelled.length, ...reach });
  });

  /**
   * Рычаг «брать праздники из производственного календаря».
   *
   * Выключенный означает «бот таблицу не трогает»: ручные отметки админа при
   * этом работают, и уже загруженные дни остаются — выключатель про будущее,
   * а не про уборку.
   */
  app.put("/api/admin/settings/holidays-auto", requireAdmin(db, config.jwtSecret), async (c) => {
    const body = await jsonBody(c);
    if (typeof body.enabled !== "boolean") return c.json({ error: "enabled должен быть true или false" }, 400);
    const actorId = c.get("auth").employeeId;
    setHolidaysAuto(db, body.enabled, actorId);
    recordAudit(db, "holidays_auto_changed", actorId, { enabled: body.enabled });
    return c.json({ enabled: body.enabled });
  });

  /**
   * «Обновить сейчас»: тот же код, что у суточного тика, но по нажатию.
   *
   * Замок, как у рассылки сбора: два нажатия подряд — это два похода в сеть за
   * одним и тем же, а второй ещё и переписывал бы год под первым.
   */
  app.post("/api/admin/holidays/refresh", requireAdmin(db, config.jwtSecret), async (c) => {
    if (holidaysRefreshing) return c.json({ error: "Обновление уже идёт." }, 409);
    holidaysRefreshing = true;
    try {
      const today = birthdayAsOf(c);
      if (!dateStr.safeParse(today).success) return c.json({ error: "asOf must be a valid YYYY-MM-DD date" }, 400);
      const year = Number(today.slice(0, 4));
      const years = await refreshHolidays(db, fetchHolidays, [year, year + 1], c.get("auth").employeeId, new Date());
      return c.json({ years: years.map(({ year: y, status, added, removed }) => ({ year: y, status, added, removed })) });
    } finally {
      holidaysRefreshing = false;
    }
  });

  /**
   * Ручная отметка дня: «работаем» в праздник, «отдыхаем» в обычный день.
   *
   * `kind: null` снимает ручную строку, и день сразу возвращается к тому, что
   * говорит календарь (`setManualDay`); ответ — про день после снятия, поэтому
   * снятая отметка с праздника отвечает праздником. Ручное решение всегда
   * сильнее автоматического — см. `replaceAutoYear`.
   */
  app.put("/api/admin/calendar/:date", requireAdmin(db, config.jwtSecret), async (c) => {
    const date = c.req.param("date");
    if (!dateStr.safeParse(date).success) return c.json({ error: "Дата должна быть в виде ГГГГ-ММ-ДД" }, 400);
    const body = await jsonBody(c);
    if (body.kind !== null && body.kind !== "holiday" && body.kind !== "workday") {
      return c.json({ error: "kind должен быть holiday, workday или null" }, 400);
    }
    if (body.note !== undefined && body.note !== null && typeof body.note !== "string") {
      return c.json({ error: "note должен быть строкой" }, 400);
    }
    const note = typeof body.note === "string" && body.note.trim() ? body.note.trim() : null;
    if (note && note.length > 200) {
      return c.json({ error: "Заметка — не длиннее 200 знаков" }, 400);
    }
    setManualDay(db, date, body.kind, note, new Date());
    recordAudit(db, "calendar_day_set", c.get("auth").employeeId, { date, kind: body.kind, note });
    // День стал рабочим, а выходные смены на нём остались: отметку не запрещаем
    // (админ мог как раз собираться их разобрать), но число отдаём, чтобы обе
    // морды предупредили. Рабочим день может сделать и снятие отметки «выходной»
    // с будня, поэтому смотрим на итог, а не на присланный `kind`.
    const weekendLeftovers = isDayOff(date, loadCalendar(db, date, date)) ? 0 : countWeekendLeftovers(db, date);
    if (body.kind !== null) return c.json({ date, kind: body.kind, note, source: "manual", weekendLeftovers });
    const day = listCalendarDays(db, date, date)[0];
    return c.json(
      day
        ? { date, kind: day.kind, note: day.note, source: day.source, weekendLeftovers }
        : { date, kind: null, note: null, source: null, weekendLeftovers },
    );
  });

  // --- Дни рождения ---------------------------------------------------------
  // До 31.08.2026 бот не писал команде сам: нудж админам за неделю, а дальше
  // каждое письмо — нажатая кнопка. С этой даты исключение одно, и ручка
  // сохранения ниже его как раз и вооружает: пришедшая ссылка ставит раунду
  // `autoSendOn`, и сбор на день рождения уходит команде сам за три дня.
  // Предохранителем стала не кнопка, а видимость: тот, кто сохранил ссылку,
  // тут же видит день на карточке и снимает его тумблером. Кастомный сбор
  // по-прежнему рассылает человек.
  // Раунд заводится первым СОХРАНЕНИЕМ — просмотр карточки не пишет ничего.

  /**
   * Группа, которую нельзя поставить сбору: нет такой или уже в архиве. `null` —
   * не группа, а «вся команда», и проверять тут нечего. Проверка в ручке, а не в
   * `updateCollection`: сервис знает правило заморозки, а живость группы — вопрос
   * входа, который задаёт человек, выбирающий её в форме. Группу, что у сбора уже
   * стоит, не проверяем: консоли шлют все поля целиком, и после архива группы
   * иначе нельзя было бы поправить даже ссылку.
   */
  const unknownGroup = (id: number | null | undefined, currentId: number | null = null) =>
    id != null && id !== currentId && getGroup(db, id) == null;

  const birthdayAsOf = (c: { req: { query(name: string): string | undefined } }) =>
    c.req.query("asOf") ?? teamNow(config.teamTz).date;

  app.get("/api/admin/birthdays", requireAdmin(db, config.jwtSecret), (c) => {
    const asOf = birthdayAsOf(c);
    if (!dateStr.safeParse(asOf).success) return c.json({ error: "asOf must be a valid YYYY-MM-DD date" }, 400);
    return c.json({ asOf, birthdays: upcomingBirthdays(db, asOf, undefined, c.get("auth").employeeId) });
  });

  app.get("/api/admin/birthdays/:id/preview", requireAdmin(db, config.jwtSecret), (c) => {
    const asOf = birthdayAsOf(c);
    if (!dateStr.safeParse(asOf).success) return c.json({ error: "asOf must be a valid YYYY-MM-DD date" }, 400);
    const employeeId = Number(c.req.param("id"));
    // The surprise rule: not «forbidden», but «there is nothing here for you».
    if (employeeId === c.get("auth").employeeId) return c.json({ error: "not_found" }, 404);
    const draft = birthdayRoundDraft(db, employeeId, asOf);
    if (!draft) return c.json({ error: "not_found" }, 404);
    return c.json(previewCollection(db, draft, asOf));
  });

  app.put("/api/admin/birthdays/:id", requireAdmin(db, config.jwtSecret), async (c) => {
    const asOf = birthdayAsOf(c);
    if (!dateStr.safeParse(asOf).success) return c.json({ error: "asOf must be a valid YYYY-MM-DD date" }, 400);
    const employeeId = Number(c.req.param("id"));
    if (employeeId === c.get("auth").employeeId) return c.json({ error: "not_found" }, 404);

    const body = await jsonObjectBody(c);
    if (!body) return c.json({ error: "Тело запроса должно быть объектом JSON" }, 400);
    // Тумблер «включить автоотправку обратно» шлёт этот флаг, а не готовую
    // дату: раньше дату вычислял браузер (`autoSendDateFor(celebratedOn,
    // today)` с клиентскими часами), и админ в другом часовом поясе ставил
    // автоотправку по чужому «сегодня». Дату теперь всегда считает сервер —
    // тем же `asOf`, что и вся эта ручка (командная дата, а не браузерная).
    const armAutoSend = body.armAutoSend === true;

    const parsed = parseCollectionBody(body, { requireTitle: false });
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    // A birthday round has no subject to edit — it is named after the person.
    if (parsed.value.title !== undefined || parsed.value.employeeId !== undefined) {
      return c.json({ error: "У сбора на день рождения повод и виновник заданы датой рождения." }, 400);
    }

    const round = ensureBirthdayRound(db, employeeId, asOf);
    if (!round) return c.json({ error: "not_found" }, 404);
    if (unknownGroup(parsed.value.recipientGroupId, round.recipientGroupId)) return c.json({ error: "Такой группы нет." }, 409);
    const scheduleError = scheduledSendOnError(parsed.value.scheduledSendOn, round, asOf);
    if (scheduleError) return c.json({ error: scheduleError }, 400);

    // Ссылку ставят впервые или меняют — вооружаем автоотправку, если админ не
    // задал день сам в этом же запросе (тумблер на карточке шлёт `autoSendOn`
    // явно, и перебивать его вычисленным значением нельзя).
    //
    // Оповещение и вооружение разведены: у разосланного раунда ссылку менять
    // можно и нужно (мини-приложение показывает именно её), а вооружать нечем —
    // повторной рассылки дня рождения не бывает, и тик пропустит его по
    // `sendCount > 0`. Письмо про такую правку уходит с другим текстом.
    //
    // Закрытый и прошедший сбор не вооружаем по той же причине, что и в
    // `link-capture.ts`: `roundsToAutoSend` отбирает через `isCollectionActive`,
    // и поставленный день обещал бы рассылку, которой не будет никогда. Ручка
    // по `closedAt` и по дате не фильтрует, а список отдаёт такие сборы наравне
    // с активными — то есть карточка закрытого сбора открывается и правится.
    const linkChanged =
      parsed.value.collectUrl !== undefined &&
      parsed.value.collectUrl !== null &&
      parsed.value.collectUrl !== round.collectUrl;
    const arming = (linkChanged || armAutoSend) && round.sendCount === 0 && round.closedAt == null && !isCollectionOverdue(round, asOf);
    const patch =
      arming && parsed.value.autoSendOn === undefined && round.celebratedOn
        ? { ...parsed.value, autoSendOn: autoSendDateFor(round.celebratedOn, asOf) }
        : parsed.value;

    const result = updateCollection(db, round.id, patch);
    if (!result.ok) return c.json({ error: result.error }, 409);
    recordAudit(db, "birthday_campaign_updated", c.get("auth").employeeId, {
      employeeId,
      displayName: getEmployeeById(db, employeeId)?.displayName ?? null,
      ...(parsed.value.collectUrl !== undefined ? { collectUrl: parsed.value.collectUrl } : {}),
      ...(parsed.value.messageText !== undefined ? { messageText: parsed.value.messageText ? "изменён" : null } : {}),
      ...(parsed.value.scheduledSendOn !== undefined ? { scheduledSendOn: parsed.value.scheduledSendOn } : {}),
      ...(parsed.value.recipientGroupId !== undefined ? { recipientGroupId: parsed.value.recipientGroupId } : {}),
    });
    // Остальные админы узнают о ссылке одинаково, откуда бы её ни вставили.
    if (linkChanged && bot) {
      await notifyLinkReady(db, bot, result.collection, c.get("auth").employeeId, asOf);
    }
    return c.json({ collection: result.collection });
  });

  // --- Сборы ----------------------------------------------------------------
  // One set of routes for both kinds: a birthday round and a hand-made
  // collection differ in data, not in how they are previewed, sent or closed.
  // `:id` here is the COLLECTION's id — unlike the birthday routes above, where
  // it is the employee's.

  /** Reads a collection the viewer is allowed to see, or explains why not. */
  const readableCollection = (db: Db, id: number, viewerId: number) => {
    const collection = getCollection(db, id);
    // The surprise rule: «not found», not «forbidden». A 403 would confirm the
    // collection exists, which is the one bit we are hiding.
    if (!collection || collection.employeeId === viewerId) return null;
    return collection;
  };

  app.get("/api/admin/collections", requireAdmin(db, config.jwtSecret), (c) => {
    const asOf = birthdayAsOf(c);
    if (!dateStr.safeParse(asOf).success) return c.json({ error: "asOf must be a valid YYYY-MM-DD date" }, 400);
    return c.json({ asOf, collections: listCollections(db, asOf, c.get("auth").employeeId) });
  });

  app.post("/api/admin/collections", requireAdmin(db, config.jwtSecret), async (c) => {
    const parsed = parseCollectionBody(await c.req.json().catch(() => ({})), { requireTitle: true });
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    if (parsed.value.employeeId != null) {
      if (parsed.value.employeeId === c.get("auth").employeeId) {
        return c.json({ error: "Нельзя завести сбор на самого себя — по правилу сюрприза ты его не увидишь." }, 400);
      }
      const honouree = getEmployeeById(db, parsed.value.employeeId);
      if (!honouree) return c.json({ error: "Такого работника нет" }, 400);
      if (!honouree.isActive) return c.json({ error: "Работник в архиве" }, 400);
    }
    if (unknownGroup(parsed.value.recipientGroupId)) return c.json({ error: "Такой группы нет." }, 409);

    const collection = createCustomCollection(db, {
      title: parsed.value.title!,
      employeeId: parsed.value.employeeId ?? null,
      eventDate: parsed.value.eventDate ?? null,
      deadline: parsed.value.deadline ?? null,
      amountPerPerson: parsed.value.amountPerPerson ?? null,
      totalGoal: parsed.value.totalGoal ?? null,
      collectUrl: parsed.value.collectUrl ?? null,
      messageText: parsed.value.messageText ?? null,
      scheduledSendOn: parsed.value.scheduledSendOn ?? null,
      recipientGroupId: parsed.value.recipientGroupId ?? null,
    });
    recordAudit(db, "collection_created", c.get("auth").employeeId, {
      collectionId: collection.id,
      employeeId: collection.employeeId,
      title: collection.title,
      ...(collection.recipientGroupId != null ? { recipientGroupId: collection.recipientGroupId } : {}),
      personName: collection.employeeId != null ? (getEmployeeById(db, collection.employeeId)?.displayName ?? null) : null,
    });
    return c.json({ collection });
  });

  app.get("/api/admin/collections/:id/preview", requireAdmin(db, config.jwtSecret), (c) => {
    const collection = readableCollection(db, Number(c.req.param("id")), c.get("auth").employeeId);
    if (!collection) return c.json({ error: "not_found" }, 404);
    return c.json(previewCollection(db, collection, teamNow(config.teamTz).date));
  });

  app.put("/api/admin/collections/:id", requireAdmin(db, config.jwtSecret), async (c) => {
    const asOf = birthdayAsOf(c);
    if (!dateStr.safeParse(asOf).success) return c.json({ error: "asOf must be a valid YYYY-MM-DD date" }, 400);
    const collection = readableCollection(db, Number(c.req.param("id")), c.get("auth").employeeId);
    if (!collection) return c.json({ error: "not_found" }, 404);

    const parsed = parseCollectionBody(await c.req.json().catch(() => ({})), { requireTitle: false });
    if (!parsed.ok) return c.json({ error: parsed.error }, 400);
    if (Object.keys(parsed.value).length === 0) return c.json({ error: "нечего сохранять" }, 400);
    if (parsed.value.employeeId != null) {
      if (parsed.value.employeeId === c.get("auth").employeeId) {
        return c.json({ error: "Нельзя завести сбор на самого себя — по правилу сюрприза ты его не увидишь." }, 400);
      }
      const honouree = getEmployeeById(db, parsed.value.employeeId);
      if (!honouree) return c.json({ error: "Такого работника нет" }, 400);
      if (!honouree.isActive) return c.json({ error: "Работник в архиве" }, 400);
    }
    const scheduleError = scheduledSendOnError(parsed.value.scheduledSendOn, collection, asOf);
    if (scheduleError) return c.json({ error: scheduleError }, 400);
    if (unknownGroup(parsed.value.recipientGroupId, collection.recipientGroupId)) return c.json({ error: "Такой группы нет." }, 409);

    // Тот же довод, что у ручки дней рождения выше: правило «есть ссылка → бот
    // разошлёт за три дня» одно на все входы. Только для дня рождения: у
    // кастомного сбора нет даты, от которой считать «за три дня», он сам не
    // уйдёт, и письмо «делать ничего не надо» про него было бы неправдой.
    const linkChanged =
      collection.kind === "birthday" &&
      parsed.value.collectUrl !== undefined &&
      parsed.value.collectUrl !== null &&
      parsed.value.collectUrl !== collection.collectUrl;
    const arming = linkChanged && collection.sendCount === 0 && collection.closedAt == null && !isCollectionOverdue(collection, asOf);
    const patch =
      arming && parsed.value.autoSendOn === undefined && collection.celebratedOn
        ? { ...parsed.value, autoSendOn: autoSendDateFor(collection.celebratedOn, asOf) }
        : parsed.value;

    const result = updateCollection(db, collection.id, patch);
    if (!result.ok) return c.json({ error: result.error }, 409);
    recordAudit(db, "collection_updated", c.get("auth").employeeId, {
      collectionId: collection.id,
      employeeId: result.collection.employeeId,
      title: result.collection.title,
      ...(parsed.value.collectUrl !== undefined ? { collectUrl: parsed.value.collectUrl } : {}),
      ...(parsed.value.deadline !== undefined ? { deadline: parsed.value.deadline } : {}),
      ...(parsed.value.scheduledSendOn !== undefined ? { scheduledSendOn: parsed.value.scheduledSendOn } : {}),
      ...(parsed.value.messageText !== undefined ? { messageText: parsed.value.messageText ? "изменён" : null } : {}),
      ...(parsed.value.recipientGroupId !== undefined ? { recipientGroupId: parsed.value.recipientGroupId } : {}),
      ...(patch.autoSendOn !== undefined && patch.autoSendOn !== collection.autoSendOn
        ? { autoSendOn: patch.autoSendOn, autoSendOnBefore: collection.autoSendOn }
        : {}),
    });
    if (linkChanged && bot) {
      await notifyLinkReady(db, bot, result.collection, c.get("auth").employeeId, asOf);
    }
    return c.json({ collection: result.collection });
  });

  app.post("/api/admin/collections/:id/send", requireAdmin(db, config.jwtSecret), async (c) => {
    const body = await jsonBody(c);
    if (body.confirm !== true) return c.json({ error: "нужно подтверждение: confirm: true" }, 400);
    const collection = readableCollection(db, Number(c.req.param("id")), c.get("auth").employeeId);
    if (!collection) return c.json({ error: "not_found" }, 404);

    const preview = previewCollection(db, collection, teamNow(config.teamTz).date);
    if (preview.blocker) return c.json({ error: preview.blocker }, 409);
    if (!bot) return c.json({ error: "Бот не запущен — рассылка недоступна" }, 503);

    if (!claimCollectionSend(collection.id, db)) return c.json({ error: "Рассылка уже идёт." }, 409);
    try {
      let delivered = 0;
      // «Я перевёл» под письмом: отметиться там же, где прочитал (см. `collectionPaidKeyboard`).
      for (const recipient of collectionAudience(db, collection)) {
        if (await notifyUser(bot, recipient.telegramUserId!, preview.message, collectionPaidKeyboard(collection.id))) delivered += 1;
      }
      // Only count a round that reached somebody: zero delivered is not a round,
      // it is Telegram having refused the lot. Counting it would tell the admin
      // «рассылалось 2 раза» about one real message.
      if (delivered > 0) {
        markCollectionSent(db, collection.id, delivered, new Date(), preview.recipients.map((r) => r.employeeId));
      }
      recordAudit(db, "collection_sent", c.get("auth").employeeId, {
        collectionId: collection.id,
        employeeId: collection.employeeId,
        title: preview.title,
        round: collection.sendCount + (delivered > 0 ? 1 : 0),
        delivered,
        intended: preview.recipients.length,
      });
      return c.json({ delivered, intended: preview.recipients.length, round: collection.sendCount + (delivered > 0 ? 1 : 0) });
    } finally {
      releaseCollectionSend(collection.id, db);
    }
  });

  /**
   * Дожим по неотметившимся.
   *
   * Отдельная ручка, а не флаг у `/send`: обычная рассылка уходит всем, и у неё
   * есть свой случай — поменялась ссылка, и знать об этом должны все, включая
   * сдавших. Здесь получателей ровно столько, сколько человек ещё не нажали
   * «я перевёл».
   *
   * Блокер «уже разослано» с рассылки сюда НЕ переносится, включая сбор на день
   * рождения: тот блокер защищает команду от второго одинакового письма всем, а
   * это письмо уходит забывшим, и виновник в получатели не входит никогда.
   */
  app.post("/api/admin/collections/:id/remind-unpaid", requireAdmin(db, config.jwtSecret), async (c) => {
    const body = await jsonBody(c);
    if (body.confirm !== true) return c.json({ error: "нужно подтверждение: confirm: true" }, 400);
    const collection = readableCollection(db, Number(c.req.param("id")), c.get("auth").employeeId);
    if (!collection) return c.json({ error: "not_found" }, 404);

    if (collection.sendCount === 0) return c.json({ error: "Сбор ещё не рассылали — дожимать нечего." }, 409);
    if (collection.closedAt != null) return c.json({ error: "Сбор закрыт — рассылать нечего." }, 409);
    if (!collection.collectUrl) return c.json({ error: "Нет ссылки на сбор — вставь её, прежде чем напоминать." }, 400);
    const waiting = unpaidRecipients(db, collection);
    if (waiting.length === 0) return c.json({ error: "Все уже отметились." }, 409);
    if (!bot) return c.json({ error: "Бот не запущен — рассылка недоступна" }, 503);

    // Тот же замок, что у обычной рассылки: два нажатия подряд не должны
    // отправить людям два письма.
    if (!claimCollectionSend(collection.id, db)) return c.json({ error: "Рассылка уже идёт." }, 409);
    try {
      // Текст берём из превью: `collectionMessage` на втором раунде уже звучит
      // как «⏰ Напоминаю про сбор», и второй текст был бы вторым источником
      // одной формулировки.
      const preview = previewCollection(db, collection, teamNow(config.teamTz).date);
      let delivered = 0;
      for (const recipient of waiting) {
        if (await notifyUser(bot, recipient.telegramUserId!, preview.message, collectionPaidKeyboard(collection.id))) delivered += 1;
      }
      // `sentAt` и `sendCount` не трогаем: они отвечают на вопрос «когда и
      // сколько раз письмо ушло команде», а это письмо ушло не команде.
      recordAudit(db, "collection_reminded", c.get("auth").employeeId, {
        collectionId: collection.id,
        employeeId: collection.employeeId,
        title: preview.title,
        delivered,
        intended: waiting.length,
      });
      return c.json({ delivered, intended: waiting.length });
    } finally {
      releaseCollectionSend(collection.id, db);
    }
  });

  app.post("/api/admin/collections/:id/close", requireAdmin(db, config.jwtSecret), async (c) => {
    const collection = readableCollection(db, Number(c.req.param("id")), c.get("auth").employeeId);
    if (!collection) return c.json({ error: "not_found" }, 404);
    const body = await jsonBody(c);
    if (typeof body.closed !== "boolean") return c.json({ error: "closed должен быть true или false" }, 400);

    const updated = setCollectionClosed(db, collection.id, body.closed, new Date());
    if (!updated) return c.json({ error: "not_found" }, 404);
    recordAudit(db, "collection_closed", c.get("auth").employeeId, {
      collectionId: collection.id,
      employeeId: collection.employeeId,
      title: previewCollection(db, updated, teamNow(config.teamTz).date).title,
      closed: body.closed,
    });
    return c.json({ collection: updated });
  });

  app.get("/api/admin/collections/:id/payments", requireAdmin(db, config.jwtSecret), (c) => {
    const collection = readableCollection(db, Number(c.req.param("id")), c.get("auth").employeeId);
    if (!collection) return c.json({ error: "not_found" }, 404);
    const progress = listPayments(db, collection);
    return c.json({ rows: progress.rows, paidCount: progress.paidCount, total: progress.total });
  });

  /** Галочка за другого: наличкой в руки сдают регулярно. */
  app.post("/api/admin/collections/:id/payments/:employeeId", requireAdmin(db, config.jwtSecret), async (c) => {
    const collection = readableCollection(db, Number(c.req.param("id")), c.get("auth").employeeId);
    if (!collection) return c.json({ error: "not_found" }, 404);
    const body = await jsonBody(c);
    if (typeof body.paid !== "boolean") return c.json({ error: "paid должен быть true или false" }, 400);

    const payerId = Number(c.req.param("employeeId"));
    const me = c.get("auth").employeeId;
    const result = setPaid(db, collection, payerId, me, body.paid);
    if (!result.ok) return c.json({ error: result.error }, 409);

    // В журнал идёт только чужая галочка: «я отметился» — шум, «за меня
    // отметили» — событие, у которого должен быть след.
    if (payerId !== me) {
      recordAudit(db, "collection_payment_marked", me, {
        collectionId: collection.id,
        employeeId: collection.employeeId,
        title: previewCollection(db, collection, teamNow(config.teamTz).date).title,
        payerId,
        payerName: getEmployeeById(db, payerId)?.displayName ?? null,
        paid: body.paid,
      });
    }

    const progress = listPayments(db, collection);
    return c.json({ rows: progress.rows, paidCount: progress.paidCount, total: progress.total });
  });

  app.delete("/api/admin/collections/:id", requireAdmin(db, config.jwtSecret), (c) => {
    const collection = readableCollection(db, Number(c.req.param("id")), c.get("auth").employeeId);
    if (!collection) return c.json({ error: "not_found" }, 404);
    const title = previewCollection(db, collection, teamNow(config.teamTz).date).title;
    const result = deleteCollection(db, collection.id);
    if (!result.ok) return c.json({ error: result.error }, 409);
    recordAudit(db, "collection_deleted", c.get("auth").employeeId, {
      collectionId: collection.id,
      employeeId: collection.employeeId,
      title,
    });
    return c.json({ ok: true });
  });

  /** The full «кто когда что менял» history: filtered by type and date, paged. */
  app.get("/api/admin/journal", requireAdmin(db, config.jwtSecret), (c) => {
    const from = c.req.query("from");
    const to = c.req.query("to");
    for (const [label, value] of [["from", from], ["to", to]] as const) {
      if (value && !dateStr.safeParse(value).success) {
        return c.json({ error: `${label} must be a valid YYYY-MM-DD date` }, 400);
      }
    }
    if (from && to && from > to) return c.json({ error: "from must not be after to" }, 400);

    const rawLimit = Number(c.req.query("limit") ?? 50);
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit) || 50, 1), 200) : 50;
    const rawOffset = Number(c.req.query("offset") ?? 0);
    const offset = Number.isFinite(rawOffset) ? Math.max(Math.trunc(rawOffset), 0) : 0;
    const types = (c.req.query("types") ?? "").split(",").map((t) => t.trim()).filter(Boolean).slice(0, 100);

    const actorParam = c.req.query("actor");
    let actorEmployeeId: number | undefined;
    if (actorParam !== undefined) {
      if (actorParam.trim() === "" || !Number.isFinite(Number(actorParam))) {
        return c.json({ error: "actor must be a number" }, 400);
      }
      actorEmployeeId = Number(actorParam);
    }

    const page = queryAudit(db, { types, from, to, limit, offset, actorEmployeeId, viewerEmployeeId: c.get("auth").employeeId, teamTz: config.teamTz });
    // Страница — до 200 строк: имена авторов одним запросом, а не по строке.
    const actors = employeesByIds(db, page.rows.flatMap((row) => (row.actorEmployeeId != null ? [row.actorEmployeeId] : [])));
    return c.json({
      total: page.total,
      limit,
      offset,
      availableTypes: page.availableTypes,
      availableActors: page.availableActors,
      events: page.rows.map((row) => ({
        id: row.id,
        type: row.type,
        createdAt: row.createdAt,
        actorName: row.actorEmployeeId != null ? (actors.get(row.actorEmployeeId)?.displayName ?? null) : null,
        payload: row.payload,
      })),
    });
  });

  /**
   * Багрепорты списком — ради этого и заводилась таблица: в чате сообщение
   * тонет за сутки, здесь оно остаётся, пока кто-то не отметит «Разобрал».
   *
   * `requireAdmin`, а не `requireAuth`: это свободный текст живого человека,
   * и видеть чужие жалобы работнику незачем.
   */
  app.get("/api/admin/bug-reports", requireAdmin(db, config.jwtSecret), (c) => {
    const status = c.req.query("status") ?? "open";
    if (status !== "open" && status !== "all") {
      return c.json({ error: "status должен быть open или all" }, 400);
    }
    const reports = listBugReports(db, status);
    return c.json({
      reports: reports.map(({ report, authorName, resolvedByName }) => ({
        id: report.id,
        authorName,
        text: report.text,
        createdAt: report.createdAt,
        resolvedAt: report.resolvedAt,
        resolvedByName,
      })),
    });
  });

  /**
   * «Разобрал» / «вернуть в работу» — переключатель, тем же узором, что
   * «Собрали, закрыть» у сборов: неотменяемое нажатие не стоит ничего, а
   * промах отправляет баг обратно в список, а не теряет его.
   *
   * `resolveBugReport` сам пишет строку в журнал — второй `recordAudit` здесь
   * задвоил бы событие.
   */
  app.post("/api/admin/bug-reports/:id/resolve", requireAdmin(db, config.jwtSecret), async (c) => {
    const body = await jsonBody(c);
    if (typeof body.resolved !== "boolean") {
      return c.json({ error: "resolved должен быть true или false" }, 400);
    }
    const updated = resolveBugReport(db, Number(c.req.param("id")), c.get("auth").employeeId, body.resolved, new Date());
    if (!updated) return c.json({ error: "not_found" }, 404);
    return c.json({ id: updated.id, resolvedAt: updated.resolvedAt });
  });

  /**
   * «На подтверждение»: worker sick leaves waiting for any one admin's «ОК». The same
   * service the bot buttons call, so a decision from the console and one from the chat
   * cannot disagree — and two of them in the same second resolve to one (409 for the other).
   */
  app.get("/api/admin/sick-approvals", requireAdmin(db, config.jwtSecret), (c) =>
    c.json({ approvals: listSickApprovals(db) satisfies SickApprovalRow[] }),
  );

  for (const action of ["approve", "reject"] as const) {
    app.post(`/api/admin/sick-approvals/:id/${action}`, requireAdmin(db, config.jwtSecret), async (c) => {
      const deps = sickApprovalDeps(bot ?? null, db, config);
      const id = Number(c.req.param("id"));
      const adminId = c.get("auth").employeeId;
      const res = action === "approve" ? await approveSickLeave(deps, id, adminId) : await rejectSickLeave(deps, id, adminId);
      return res.ok ? c.json({ ok: true }) : c.json({ error: res.text }, res.status);
    });
  }

  /** «Кто сколько отдежурил» — people × kinds over a period. */
  app.get("/api/admin/reports/shift-counts", requireAdmin(db, config.jwtSecret), (c) => {
    const from = c.req.query("from");
    const to = c.req.query("to");
    const err = rangeError(from, to, 366);
    if (err) return c.json({ error: err }, 400);
    return c.json(buildShiftCountsReport(db, from!, to!));
  });

  app.get("/api/admin/reports/shift-counts.csv", requireAdmin(db, config.jwtSecret), (c) => {
    const from = c.req.query("from");
    const to = c.req.query("to");
    const err = rangeError(from, to, 366);
    if (err) return c.json({ error: err }, 400);
    const csv = shiftCountsCsv(buildShiftCountsReport(db, from!, to!));
    c.header("Content-Type", "text/csv; charset=utf-8");
    c.header("Content-Disposition", `attachment; filename="shift-counts-${from}_${to}.csv"`);
    return c.body("﻿" + csv);
  });

  /**
   * The target of a schedule edit, when there is one, has to still be on staff.
   *
   * The middleware guards the ACTOR — an active admin — and nothing looked at whom
   * they were writing about. An entry on an archived person is invisible the moment
   * it exists: `/api/team/schedule` filters those rows out and both grids draw their
   * people from that same response, so the admin got a cheerful 201 for a write that
   * shows up nowhere. Same rule the weekend market already carries, same place: at
   * the decision, not only at the door. `null` is fine — a vacant entry belongs to
   * nobody by design.
   */
  const archivedTargetError = (employeeId: number | null | undefined): string | null => {
    if (employeeId == null) return null;
    const target = getEmployeeById(db, employeeId);
    if (!target) return null; // the foreign key answers this one, as `invalid_reference`
    return target.isActive ? null : `«${target.displayName}» в архиве — восстановите его, прежде чем ставить записи`;
  };

  /**
   * «Место» — отдельное поле пресета, а не часть его имени.
   *
   * Импорт ростера пишет оба (`roster-codec`: `title: preset.name,
   * location: preset.location`), а обе админки — только заголовок: поле формы
   * называется «Место / примечание» и уезжает в `title`. Читатель у `location`
   * есть — карточка команды рисует строку «Место: …», — поэтому одно и то же
   * дежурство на одном и том же месте показывало его, если пришло из CSV, и
   * молчало, если его завёл админ (на живых данных 83 против 74 у тех же
   * пресетов). Правило стоит у решения, а не у двери: через него идут создание,
   * правка и «Заполнить неделю».
   *
   * Присланное явно место сильнее: пресет описывает запись по умолчанию, а не
   * вопреки тому, что о ней сказали.
   */
  const withPresetLocation = <T extends { templateId?: number | null; location?: string | null }>(input: T): T => {
    if (input.location != null || input.templateId == null) return input;
    const preset = getTemplate(db, input.templateId);
    return preset?.location ? { ...input, location: preset.location } : input;
  };

  app.post("/api/admin/entries", requireAdmin(db, config.jwtSecret), async (c) => {
    const parsed = createEntrySchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json(entryInvalidBody(parsed.error.issues), 400);
    const archived = archivedTargetError(parsed.data.employeeId);
    if (archived) return c.json({ error: archived }, 400);
    // Праздники живут в базе, поэтому «в какой день годится категория» спрашивается
    // здесь, а не в схеме разбора: она синхронна и базы не видит.
    const dateErr = entryDateError(parsed.data, loadCalendar(db, parsed.data.date, parsed.data.endDate ?? parsed.data.date));
    if (dateErr) return c.json(entryInvalidBody([{ path: ["date"], message: dateErr }]), 400);
    const entry = createShift(db, withPresetLocation(parsed.data));
    recordAudit(db, "entry_created", c.get("auth").employeeId, entryAuditPayload(db, entry));
    const notified = noticeBuffer.register({
      actorEmployeeId: c.get("auth").employeeId, before: null, after: entry, now: teamNow(config.teamTz),
    });
    return c.json({ entry, notified }, 201);
  });

  /**
   * «Расставить с какого по какое» — его пункт 6 от 2026-08-21.
   *
   * Работа записывается ПО ЗАПИСИ НА ДЕНЬ, а не одной строкой с `endDate`, и это
   * не выбор реализации: `entryDateError` запрещает второе намеренно — смена с
   * полосой рисуется в каждый её день, а баланс и отчёт считают её один раз, то
   * есть одна смена показана пятью. Отсутствие, наоборот, живёт полосой, и
   * дробить его по дням значило бы тридцать строк вместо одной. Что из двух —
   * решает категория, а не вызывающий: обе формы шлют сюда одно и то же тело.
   *
   * Занятый день пропускается, а не получает вторую смену поверх первой:
   * «поверх» нельзя прочитать иначе как ошибку, а пропуск виден в ответе.
   *
   * Одна строка аудита и одно письмо работнику на всю расстановку: тридцать
   * `entry_created` подряд сделали бы журнал нечитаемым, а тридцать писем —
   * ровно тот инцидент, из которого вырос `noticeBuffer`.
   */
  app.post("/api/admin/entries/range", requireAdmin(db, config.jwtSecret), async (c) => {
    const parsed = rangeEntrySchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json(entryInvalidBody(parsed.error.issues), 400);
    const input = parsed.data;
    const archived = archivedTargetError(input.employeeId);
    if (archived) return c.json({ error: archived }, 400);

    // Занят — значит в этот день у человека уже что-то стоит, любой категории:
    // вторую смену поверх первой ставить нельзя, а поверх отпуска — тем более.
    // `listShiftsOverlapping`, а не `listShiftsInRange`: отпуск, начавшийся до
    // `from`, второй не видит вовсе, и смена встала бы посреди него.
    //
    // Занятость хранится с ВИДОМ, а не флагом: перезаписи мало знать «занят» —
    // рабочую запись она заменит, отпуск оставит (или вырежет, если просили), а
    // день, где записей две, пропустит, потому что какую из них переписывать,
    // знать неоткуда. Правило одно на сервер и оба мока — `entryRangeOccupancy`.
    // Ночной хвост с предыдущего дня (`from - 1`): в `fill` не ставим утреннюю
    // смену поверх хвоста вчерашней ночной.
    const fromPrev = addDaysIso(input.from, -1);
    const allInWindow = listShiftsOverlapping(db, isAbsence(input.category) ? input.from : fromPrev, input.to)
      .filter((row) => row.employeeId === input.employeeId);
    const occupancy = entryRangeOccupancy(
      allInWindow.filter((row) => (row.endDate ?? row.date) >= input.from && row.date <= input.to),
    );
    const { occupied, work: holder, absence: absenceOn } = occupancy;
    if (!isAbsence(input.category) && input.mode !== "rewrite" && !occupied[input.from] && input.start && input.end) {
      const candidate = { id: -1, date: input.from, start: input.start, end: input.end, endDate: null, category: input.category };
      const clashesYesterday = allInWindow.some((row) => row.date === fromPrev && row.start != null && row.end != null && row.end <= row.start && entriesClash(row, candidate));
      if (clashesYesterday) occupied[input.from] = "work";
    }

    // Замена одного отсутствия проверяется ДО плана: id пришёл из формы, и
    // запись могли удалить, или форма спутала человека — молча расставить без
    // замены значило бы снова «сохранил, а ничего не поменялось».
    let replaceAbsenceDays: Set<string> | undefined;
    if (input.replaceAbsenceEntryId != null) {
      const target = getShift(db, input.replaceAbsenceEntryId);
      const refused = replaceAbsenceTargetError(target, input.employeeId);
      if (refused || !target) return c.json({ error: refused }, 400);
      replaceAbsenceDays = absenceDaysOf(occupancy, target.id);
    }

    const plan = planEntryRange({
      from: input.from,
      to: input.to,
      category: input.category,
      includeWeekends: input.includeWeekends,
      mode: input.mode,
      replaceAbsences: input.replaceAbsences,
      replaceAbsenceDays,
      occupied,
      calendar: loadCalendar(db, input.from, input.to),
    });

    const { from, to, includeWeekends, mode, replaceAbsences, replaceAbsenceEntryId, ...entryFields } = input;
    const actorId = c.get("auth").employeeId;
    const now = teamNow(config.teamTz);
    // Часы считаются НА КАЖДЫЙ ДЕНЬ, а не берутся из тела один раз: у пресета
    // своя пятница, и смена, растянутая на неделю одними часами, ставит в
    // пятницу 18:00 вместо 16:45 — ровно то сокращение, ради которого
    // пятничные часы в пресете и заведены. Тело всё равно их несёт: форма
    // показывает часы выбранного пресета, и без них не прошла бы валидация
    // «рабочей записи нужно время».
    const preset = input.templateId != null ? getTemplate(db, input.templateId) : undefined;
    const fieldsFor = (date: string) => {
      const times = preset ? resolveShiftTimes(preset, date) : null;
      return withPresetLocation({
        ...entryFields,
        date,
        ...(times ?? {}),
        // Отсутствие — одна запись на всю полосу; у работы полосы не бывает.
        endDate: isAbsence(input.category) && to !== from ? to : null,
      });
    };

    const rewrites = new Set(plan.rewritten);
    const created: Shift[] = [];
    const updated: { before: Shift; after: Shift }[] = [];
    // Обмен, висящий на переписываемой смене, гасится тем же правилом, что и
    // одиночная `PATCH` — раньше диапазон эту дыру не закрывал вовсе, и админ
    // мог переписать неделю в другой пресет, оставив команду с обменом на
    // смену, которой больше нет. Снято ДО `updateShift`, в цикле транзакции —
    // так же, как у одиночной правки, письмо должно назвать смену, о которой
    // Смена, задевшая условия обмена, гасит pending-обмены ВНУТРИ той же
    // транзакции, до любых `await` Telegram (иначе коллега успевает нажать
    // «Принять» на уже переписанной смене).
    const expiredSwapsByShift = new Map<number, { request: SwapRequest; payload: SwapAuditPayload }[]>();
    // Дни, из которых вырезается отсутствие, — по самому отсутствию: отпуск
    // 12–17 с заменённой пятницей режется один раз, а не по разу на день.
    const replacedByAbsence = new Map<number, { row: Shift; days: string[] }>();
    for (const date of plan.replacedAbsence) {
      const row = absenceOn.get(date)!;
      const slot = replacedByAbsence.get(row.id);
      if (slot) slot.days.push(date);
      else replacedByAbsence.set(row.id, { row, days: [date] });
    }
    const cuts: AbsenceCut[] = [];
    db.transaction(() => {
      // Сначала отсутствие, потом смены: всё в одной транзакции, и смена не
      // может встать, если отпуск из её дня не ушёл, — иначе в дне оказались бы
      // обе записи, ровно «две записи на день», которую перезапись потом не тронет.
      for (const { row, days } of replacedByAbsence.values()) cuts.push(cutAbsenceDb(row, days, actorId));
      for (const date of plan.days) {
        const before = rewrites.has(date) ? holder.get(date) : undefined;
        if (!before) {
          created.push(createShift(db, fieldsFor(date)));
          continue;
        }
        const fields = fieldsFor(date);
        // Перезапись НАЗЫВАЕТ запись целиком, поэтому всё, чего тело не несёт,
        // явно гасится, а не остаётся от прежней. Пресет и подпись — это цвет
        // клетки и код в выгрузке: смена «Утро», переписанная в дежурство,
        // осталась бы цвета «Утро» и вернулась бы сменой через круг в Excel.
        // Тот же дефект уже чинили в правке одной записи строкой ниже.
        const finalFields = {
          ...fields,
          templateId: fields.templateId ?? null,
          title: fields.title ?? null,
          location: fields.location ?? null,
          note: fields.note ?? null,
          // `unrecognisedCode` — «импорт не прочитал эту клетку», и он сильнее
          // всего остального: выгрузка пишет обратно исходный текст, а сетки
          // рисуют «?». Перезапись назвала запись целиком, значит клетку
          // прочитал человек, и метке больше нечего означать.
          unrecognisedCode: null,
        };
        const changesTrade = tradeFieldsChanged(before, {
          date: finalFields.date,
          endDate: finalFields.endDate,
          start: finalFields.start !== undefined ? finalFields.start : before.start,
          end: finalFields.end !== undefined ? finalFields.end : before.end,
          templateId: finalFields.templateId,
          category: finalFields.category,
          employeeId: finalFields.employeeId !== undefined ? finalFields.employeeId : before.employeeId,
        });
        const swapsBefore = changesTrade
          ? listPendingSwapsForShift(db, before.id).map((request) => ({ request, payload: swapAuditPayload(request) }))
          : [];
        const after = updateShift(db, before.id, finalFields);
        if (after) {
          updated.push({ before, after });
          if (swapsBefore.length > 0) {
            const expired = new Set(expirePendingSwapsForShift(db, after.id).map((r) => r.id));
            const kept = swapsBefore.filter((item) => expired.has(item.request.id));
            for (const { payload } of kept) recordAudit(db, "swap_expired", actorId, payload);
            if (kept.length > 0) expiredSwapsByShift.set(after.id, kept);
          }
        }
      }
    });

    let notified = { delivered: 0, intended: 0 };
    const addNotified = (reach: { delivered: number; intended: number } | null | undefined) => {
      if (!reach) return;
      // Буфер склеивает все правки диапазона одному человеку в одно письмо —
      // берём максимум, а не сумму, чтобы не потерять `{1,1}` и не удвоить одного адресата.
      notified = {
        delivered: Math.max(notified.delivered, reach.delivered),
        intended: Math.max(notified.intended, reach.intended),
      };
    };
    for (const cut of cuts) addNotified(await announceAbsenceCut(cut, actorId, now));
    for (const entry of created) {
      addNotified(noticeBuffer.register({ actorEmployeeId: c.get("auth").employeeId, before: null, after: entry, now }));
    }
    for (const { before, after } of updated) {
      addNotified(noticeBuffer.register({ actorEmployeeId: c.get("auth").employeeId, before, after, now }));
      const expiredSwaps = expiredSwapsByShift.get(after.id);
      if (expiredSwaps) await notifyExpiredSwaps(expiredSwaps);
    }

    // Перезапись и расстановка — разные события: «Расставлено диапазоном» про
    // неделю, где четыре смены заменены, соврало бы ленте, которую команда
    // читает как историю своего графика.
    recordAudit(db, mode === "rewrite" ? "entries_range_rewritten" : "entries_range_created", c.get("auth").employeeId, {
      employeeId: input.employeeId,
      employeeName: nameOfDb(db, input.employeeId),
      from,
      to,
      label: rangeLabel(input),
      created: created.length,
      ...(mode === "rewrite" ? { updated: updated.length } : {}),
      skipped: plan.skipped.length,
      // Дни, а не записи: отпуск 12–17 с заменённой неделей — одна строка, но
      // админ спросит «сколько дней отпуска ушло», и ответ — пять.
      ...(replaceAbsences || replaceAbsenceEntryId != null ? { absenceDaysReplaced: plan.replacedAbsence.length } : {}),
    });

    return c.json(
      { created, updated: updated.map((u) => u.after), skipped: plan.skipped, replacedAbsence: plan.replacedAbsence, notified },
      201,
    );
  });

  app.patch("/api/admin/entries/:id", requireAdmin(db, config.jwtSecret), async (c) => {
    const id = Number(c.req.param("id"));
    const parsed = updateEntrySchema.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json(entryInvalidBody(parsed.error.issues), 400);
    const existing = getShift(db, id);
    if (!existing) return c.json({ error: "not_found" }, 404);
    const archived = archivedTargetError(parsed.data.employeeId);
    if (archived) return c.json({ error: archived }, 400);
    const tooLong = changedTextTooLong(parsed.data, existing);
    if (tooLong) return c.json(entryInvalidBody([{ message: tooLong }]), 400);
    const patch = parsed.data;
    const category = patch.category ?? existing.category;

    // Switching an entry's category has to drop the fields the new category can't
    // carry, or the edit gets rejected against the row's leftovers: turning a shift
    // into «Командировка» kept its 09:00–18:00 and tripped "absences must not have
    // times". The caller only sends what changed, so normalise here.
    if (isAbsence(category)) {
      patch.start = null;
      patch.end = null;
      // Тот же довод — про то, чем запись НАЗЫВАЕТСЯ. Подпись и пресет описывают
      // прежнюю категорию, и оба читателя ставят их выше самой категории: клетка
      // подписана `title ?? categoryLabel(category)` и покрашена по пресету, а
      // `encodeEntryCode` пишет в CSV код пресета раньше кода отсутствия. Поэтому
      // «Утро» → «Отпуск» доезжало до базы и не меняло на экране ничего: та же
      // подпись, тот же цвет, — а выгрузка потом писала туда смену, и круг через
      // Excel стирал отпуск обратно в смену.
      // Безусловно, а не «если категория поменялась»: иначе уже испорченную
      // запись нельзя вылечить, пересохранив её отпуском. Отнимать тут нечего —
      // подпись отсутствию не ставит никто: ни форма записи в обеих мордах, ни
      // импорт ростера (там у отсутствий `title: null, templateId: null`).
      patch.templateId = null;
      patch.title = null;
    } else if (countsForBalance(category)) {
      patch.endDate = null;
    }

    // Работа сменилась на другую работу: пресет и подпись прежней уходят, если
    // правка не назвала запись сама («стало дежурством на Вавилова» — называет).
    if (patch.category !== undefined && patch.category !== existing.category) {
      if (patch.templateId === undefined) patch.templateId = null;
      if (patch.title === undefined) patch.title = null;
    }

    // Та же семья, ветка «Своё время»: обе формы шлют часы и `title: null`, но
    // пресет снять забывают, а он — цвет клетки и код в выгрузке. Смена, которой
    // руками поставили 10:00–19:00, оставалась цвета «Утро» и выгружалась кодом
    // «Утро», то есть круг через Excel возвращал ей 08:00–17:00. Правка, которая
    // называет часы и не называет пресет, пресетом больше не описывается: режим
    // пресета в обеих формах всегда шлёт `templateId` вместе с часами.
    if (patch.start !== undefined && patch.templateId === undefined) patch.templateId = null;

    // Место идёт за пресетом — тем, с которым запись останется. Пресет сменился —
    // приезжает место нового; пресет сняли (отсутствие, своё время) — уезжает и
    // место, иначе «Место: Поклонка» осталось бы на отпуске, и это увидела бы вся
    // команда. Правка, назвавшая место сама, остаётся сильнее.
    if (patch.location === undefined && patch.templateId !== undefined) {
      patch.location = patch.templateId == null ? null : (getTemplate(db, patch.templateId)?.location ?? null);
    }

    const merged = {
      category,
      date: patch.date ?? existing.date,
      endDate: patch.endDate !== undefined ? patch.endDate : existing.endDate,
      start: patch.start !== undefined ? patch.start : existing.start,
      end: patch.end !== undefined ? patch.end : existing.end,
    };
    // Диапазон сверяется, только когда даты записи и правда сдвигаются. Не «если
    // в теле есть даты»: обе формы шлют `date`/`endDate` всегда, и запись, ставшая
    // длинной до появления предела (декрет одной строкой), иначе не дала бы
    // поправить даже заметку.
    const datesMoved =
      merged.date !== existing.date || (merged.endDate ?? merged.date) !== (existing.endDate ?? existing.date);
    const err =
      entryTimesError(merged) ??
      entryDateError(merged, loadCalendar(db, merged.date, merged.endDate ?? merged.date)) ??
      (datesMoved ? entryRangeError(merged) : null);
    if (err) return c.json(entryInvalidBody([{ message: err }]), 400);

    // `unrecognisedCode` means «импорт не смог прочитать эту клетку», and every
    // reader puts it above everything else: `encodeEntryCode` writes the raw text
    // back out first, the report files the entry under «не распознано», and both
    // grids draw it that way. The column is not in `updateEntrySchema`, so nothing
    // could ever take it off — an admin turning such a cell into a normal shift got
    // a 200, the row got its preset and its hours, and the cell went on saying «Ко»
    // for good. An edit that says what the entry IS has read it, so the mark goes.
    // Moving the cell to another day has not read it, so that one keeps it.
    // Cleared alongside the patch rather than through the schema on purpose: the
    // column stays un-settable from outside, which is what keeps the import the only
    // thing that can mark a cell unread (pinned by its own API test).
    const namesTheEntry = ["templateId", "title", "start", "end", "category"] as const;
    const clearsUnread = existing.unrecognisedCode != null && namesTheEntry.some((field) => patch[field] !== undefined);

    // Меняться договаривались о конкретной смене: другой день, другие часы или
    // другой вид — это уже другая смена, и согласие на старую за неё не считается.
    // Место и заметка смену не меняют. Payload собирается ДО правки: письмо
    // говорит «Было: … ↔ …», то есть называет те смены, о которых договаривались,
    // а не ту, что получилась.
    const changesTheTrade = tradeFieldsChanged(existing, {
      ...merged,
      templateId: patch.templateId !== undefined ? patch.templateId : existing.templateId,
      employeeId: patch.employeeId !== undefined ? patch.employeeId : existing.employeeId,
    });
    const leavesSickLeave = existing.category === "sick_leave" && category !== "sick_leave";
    const reassignedSickLeave = existing.category === "sick_leave"
      && patch.employeeId !== undefined
      && patch.employeeId !== existing.employeeId;
    const clearsSickApproval = leavesSickLeave || reassignedSickLeave;
    const wasPending = existing.category === "sick_leave" && existing.approvalRequestedAt != null;
    const actorEmployeeId = c.get("auth").employeeId;
    const approvalDeps = sickApprovalDeps(bot ?? null, db, config);

    // Вся работа с БД (обновление записи, гашение передач, сверка заявки на ОК
    // и истечение обменов) — в одной синхронной транзакции до первого await.
    const txResult = db.transaction(() => {
      const swapsBefore = changesTheTrade
        ? listPendingSwapsForShift(db, id).map((request) => ({ request, payload: swapAuditPayload(request) }))
        : [];
      const entry = updateShift(db, id, {
        ...(clearsUnread ? { ...patch, unrecognisedCode: null } : patch),
        ...(clearsSickApproval ? { approvalRequestedAt: null, approvedByEmployeeId: null, approvedDate: null, approvedEndDate: null } : {}),
      });
      if (!entry) return null;
      const sickSpanChanged = existing.category === "sick_leave" && entry.category === "sick_leave"
        && (entry.date !== existing.date || entry.endDate !== existing.endDate);
      const cancelledNow = clearsSickApproval
        ? cancelHandoversForEntryDb(db, id, [])
        : sickSpanChanged
          ? cancelHandoversForEntryDb(db, id, eachDayIso(entry.date, entry.endDate ?? entry.date))
          : [];
      const pendingDateEdit = wasPending && !clearsSickApproval && sickSpanChanged
        ? reconcilePendingDateEditDb(db, existing, entry)
        : null;
      let expiredSwaps: { request: SwapRequest; payload: SwapAuditPayload }[] = [];
      if (swapsBefore.length > 0) {
        const expired = new Set(expirePendingSwapsForShift(db, id).map((r) => r.id));
        expiredSwaps = swapsBefore.filter((item) => expired.has(item.request.id));
        for (const { payload } of expiredSwaps) recordAudit(db, "swap_expired", actorEmployeeId, payload);
      }
      recordAudit(db, "entry_updated", actorEmployeeId, { before: entryAuditPayload(db, existing), after: entryAuditPayload(db, entry) });
      return { entry, cancelledNow, pendingDateEdit, expiredSwaps };
    });
    if (!txResult) return c.json({ error: "not_found" }, 404);
    const { entry, cancelledNow, pendingDateEdit, expiredSwaps } = txResult;

    if (wasPending) {
      if (clearsSickApproval) {
        await finishApprovalMessages(
          approvalDeps,
          id,
          `${approvalTextFor(db, existing)}\n\n🗑 Больничного уже нет — запись изменил(а) ${nameOfDb(db, actorEmployeeId) ?? "админ"}`,
        );
      } else if (pendingDateEdit) {
        await announcePendingDateEdit(approvalDeps, pendingDateEdit);
      }
    }
    await notifyCancelledHandovers(approvalDeps, cancelledNow, { byAdmin: true });
    if (expiredSwaps.length > 0) await notifyExpiredSwaps(expiredSwaps);
    const notified = noticeBuffer.register({
      actorEmployeeId, before: existing, after: entry, now: teamNow(config.teamTz),
    });
    return c.json({ entry, notified });
  });

  /**
   * Много записей одним запросом — иначе «Заполнить неделю» это семь
   * `POST /api/admin/entries` подряд, семь строк в журнале и семь отдельных писем
   * человеку за одно нажатие. Атомарно: ссылка на архивного отклоняет ВСЮ пачку
   * ДО записи, а сама запись идёт одной транзакцией — либо все семь, либо ни одной.
   */
  app.post("/api/admin/entries/bulk", requireAdmin(db, config.jwtSecret), async (c) => {
    const parsed = z.object({ entries: z.array(createEntrySchema).min(1).max(200) })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json(entryInvalidBody(parsed.error.issues), 400);
    for (const input of parsed.data.entries) {
      const archived = archivedTargetError(input.employeeId);
      if (archived) return c.json({ error: archived }, 400);
    }
    const dates = parsed.data.entries.map((e) => e.date).sort();
    // Один календарь на всю пачку: она пишется одной транзакцией, и день,
    // который сервер отвергнет, должен остановить её до записи, а не после.
    const bulkCalendar = loadCalendar(db, dates[0]!, dates.at(-1)!);
    for (const input of parsed.data.entries) {
      const dateErr = entryDateError(input, bulkCalendar);
      if (dateErr) return c.json(entryInvalidBody([{ path: ["date"], message: dateErr }]), 400);
    }
    const { result: entries, diffs } = withScheduleDiff(db, { from: dates[0]!, to: dates.at(-1)! }, () =>
      db.transaction(() => {
        // Схлопываем подряд идущие однодневные отсутствия одного вида у одного
        // человека в одну полосу `endDate`, и не дублируем записи поверх занятых дней.
        const existingRows = listShiftsOverlapping(db, dates[0]!, dates.at(-1)!);
        const busyKey = (empId: number | null | undefined, d: string) => `${empId ?? "none"}:${d}`;
        const busy = new Set<string>();
        for (const r of existingRows) {
          for (const d of eachDayIso(r.date, r.endDate ?? r.date)) busy.add(busyKey(r.employeeId, d));
        }
        const sorted = [...parsed.data.entries].sort(
          (a, b) => (a.employeeId ?? -1) - (b.employeeId ?? -1) || a.category.localeCompare(b.category) || a.date.localeCompare(b.date),
        );
        const collapsed: typeof sorted = [];
        for (const item of sorted) {
          if (item.employeeId != null && eachDayIso(item.date, item.endDate ?? item.date).some((d) => busy.has(busyKey(item.employeeId, d)))) {
            continue;
          }
          const prev = collapsed.at(-1);
          if (
            prev &&
            isAbsence(item.category) &&
            prev.category === item.category &&
            prev.employeeId === item.employeeId &&
            (prev.title ?? null) === (item.title ?? null) &&
            (prev.location ?? null) === (item.location ?? null) &&
            (prev.note ?? null) === (item.note ?? null) &&
            addDaysIso(prev.endDate ?? prev.date, 1) === item.date
          ) {
            prev.endDate = item.endDate ?? item.date;
            continue;
          }
          collapsed.push({ ...item });
        }
        return collapsed.map((input) => createShift(db, withPresetLocation(input)));
      }),
    );
    for (const entry of entries) recordAudit(db, "entry_created", c.get("auth").employeeId, entryAuditPayload(db, entry));
    const notified = await notifyScheduleChange(db, bot, {
      actorEmployeeId: c.get("auth").employeeId, diffs, cause: "fill_week", now: teamNow(config.teamTz),
    });
    return c.json({ created: entries.length, entries, notified }, 201);
  });

  app.delete("/api/admin/entries/:id", requireAdmin(db, config.jwtSecret), async (c) => {
    const id = Number(c.req.param("id"));
    // Read it before it's gone — the feed has to be able to say what was deleted.
    const existing = getShift(db, id);
    if (!existing) return c.json({ error: "not_found" }, 404);
    const removal = db.transaction(() => deleteEntryDb(existing, "🗑 Больничного уже нет — запись удалил админ"));
    if (!removal.deleted) return c.json({ error: "not_found" }, 404);
    await announceEntryDeleted(existing, removal, c.get("auth").employeeId);
    const notified = noticeBuffer.register({
      actorEmployeeId: c.get("auth").employeeId, before: existing, after: null, now: teamNow(config.teamTz),
    });
    return c.json({ ok: true, notified });
  });

  /** What the database half of an admin delete leaves for the letters half. */
  type EntryRemoval = {
    deleted: boolean;
    closing: ReturnType<typeof takeRequestOutOfPending>;
    cancelledNow: CancelledHandover[];
    expiredSwaps: SwapRequest[];
    linesBefore: Map<number, SwapAuditPayload>;
  };

  /**
   * The database half of an admin removing an entry. Shared by `DELETE` and by the
   * range replacing an absence whole, so both leave the same trail; it runs with no
   * await inside, so a caller can put it in its own transaction.
   *
   * A pending sick leave has a request out to every admin. The CASCADE would drop the
   * message ids with the row and leave live buttons behind, so they are replaced first.
   * The database part (leave «pending», cancel and detach hand-overs the urgent branch may have
   * started, and the delete below) runs before the first await; the letters are edited from the
   * snapshot afterwards, so a restart cannot strand a half-deleted row.
   */
  const deleteEntryDb = (existing: Shift, closingLine: string): EntryRemoval => {
    const id = existing.id;
    const closing = existing.category === "sick_leave" ? takeRequestOutOfPending(db, existing, closingLine) : null;
    // Any sick leave, approved or not: an approved one can carry a fan-out too, and leaving it for
    // the tick makes «Беру» answer «Смены больше нет» with no «отбой» to the colleagues.
    let cancelledNow: CancelledHandover[] = [];
    if (existing.category === "sick_leave") {
      cancelledNow = cancelHandoversForEntryDb(db, id, []);
      detachHandoversFromEntry(db, id);
    }
    // Same reason, for the swaps hanging on it: `deleteShift` expires them and nulls
    // their pointer at this entry, so a line naming the shift can only be built now.
    const linesBefore = new Map(listPendingSwapsForShift(db, id).map((r) => [r.id, swapAuditPayload(r)]));
    const { deleted, expiredSwaps } = deleteShift(db, id);
    return { deleted, closing, cancelledNow, expiredSwaps, linesBefore };
  };

  /** The letters half of `deleteEntryDb`: journal, closed approval letters, «отбой», swaps. */
  const announceEntryDeleted = async (existing: Shift, removal: EntryRemoval, actorEmployeeId: number): Promise<void> => {
    recordAudit(db, "entry_deleted", actorEmployeeId, entryAuditPayload(db, existing));
    const approvalDeps = sickApprovalDeps(bot ?? null, db, config);
    if (removal.closing) await editClosedRequest(approvalDeps, removal.closing);
    await notifyCancelledHandovers(approvalDeps, removal.cancelledNow, { byAdmin: true });
    for (const request of removal.expiredSwaps) {
      const payload = removal.linesBefore.get(request.id) ?? swapAuditPayload(request);
      // The admin who deleted the entry is the actor — nobody involved in the swap
      // did anything, which is exactly why they both have to be told.
      recordAudit(db, "swap_expired", actorEmployeeId, payload);
      if (!bot) continue;
      for (const employeeId of [request.fromEmployeeId, request.toEmployeeId]) {
        const tg = tgOf(employeeId);
        if (tg != null) await notifyUser(bot, tg, swapExpiredText(payload, "entry_deleted"));
      }
    }
  };

  /** What cutting days out of one absence did — for the letters half. */
  type AbsenceCut = {
    before: Shift;
    /** Первый уцелевший кусок — та же строка. `null` — отсутствие ушло целиком. */
    after: Shift | null;
    /** Куски после разреза, новые строки. */
    split: Shift[];
    removal: EntryRemoval | null;
    cancelledNow: CancelledHandover[];
    pendingEdit: PendingDateEdit | null;
  };

  /**
   * Вырезать дни из отсутствия — база, без единого await, внутри транзакции
   * диапазона. Целиком вырезанное удаляется тем же путём, что `DELETE`;
   * укороченное правится тем же правилом, что `PATCH` сдвигает срок больничного:
   * передачи выпавших дней гаснут сразу и с админским текстом, а не тиком,
   * который сказал бы коллегам «снял(а) больничный» про то, чего человек не делал.
   *
   * Кусок после разреза — новая строка с теми же полями. Передачи его дней
   * переходят на неё явно (`moveHandoversToSplitPiecesDb`), а не переносом внутри
   * гашения: тот берёт только одобренные дни, и кусок заявки, ждущей «ОК», терял
   * бы передачу (H9). Человек болен по-прежнему, и смена всё так же ищет хозяина.
   * Поэтому кусок создаётся ДО гашения — иначе перевешивать было бы не на что.
   */
  const cutAbsenceDb = (row: Shift, days: readonly string[], actorEmployeeId: number): AbsenceCut => {
    const pieces = cutDaysFromSpan(row, days);
    const [first, ...rest] = pieces;
    if (!first) {
      const by = nameOfDb(db, actorEmployeeId) ?? "админ";
      return {
        before: row, after: null, split: [], cancelledNow: [], pendingEdit: null,
        removal: deleteEntryDb(row, `🗑 Больничного уже нет — ${by} поставил(а) на эти дни работу`),
      };
    }
    const pending = row.category === "sick_leave" && row.approvalRequestedAt != null;
    const { id: _id, createdAt: _created, updatedAt: _updated, ...fields } = row;
    const split = rest.map((piece) => {
      if (!pending) return createShift(db, { ...fields, ...piece });
      // Заявка, ждущая «ОК», режется по тем же правилам, что продление: уже
      // одобренные дни куска остаются одобренными, и если кусок весь из них —
      // спрашивать про него нечего. Иначе у куска своя заявка и свои кнопки:
      // решение по первому куску не должно решать и его.
      const approved = row.approvedDate == null
        ? null
        : sickSpanIntersection({ date: row.approvedDate, endDate: row.approvedEndDate }, piece);
      const wholly = approved != null && approved.date === piece.date && (approved.endDate ?? approved.date) === (piece.endDate ?? piece.date);
      return createShift(db, {
        ...fields,
        ...piece,
        ...(wholly
          ? { approvalRequestedAt: null, approvedDate: null, approvedEndDate: null }
          : {
              approvalRequestedAt: new Date(),
              approvedByEmployeeId: approved ? fields.approvedByEmployeeId : null,
              approvedDate: approved?.date ?? null,
              approvedEndDate: approved?.endDate ?? null,
              handoverForcedAt: null,
            }),
      });
    });
    const after = updateShift(db, row.id, { date: first.date, endDate: first.endDate })!;
    if (row.category === "sick_leave") moveHandoversToSplitPiecesDb(db, row.id, after, split);
    const cancelledNow = row.category === "sick_leave"
      ? cancelHandoversForEntryDb(db, row.id, eachDayIso(after.date, after.endDate ?? after.date))
      : [];
    const pendingEdit = pending ? reconcilePendingDateEditDb(db, row, after) : null;
    return { before: row, after, split, removal: null, cancelledNow, pendingEdit };
  };

  /**
   * Письма и журнал после `cutAbsenceDb` — те же, что у `PATCH`/`DELETE` записи:
   * строка в журнале на каждую тронутую запись, письмо работнику через общий
   * буфер (одно на всю расстановку), «отбой» коллегам, правка писем админам.
   */
  const announceAbsenceCut = async (
    cut: AbsenceCut,
    actorEmployeeId: number,
    now: { date: string; time: string },
  ): Promise<{ delivered: number; intended: number } | null> => {
    if (cut.removal) {
      await announceEntryDeleted(cut.before, cut.removal, actorEmployeeId);
      return noticeBuffer.register({ actorEmployeeId, before: cut.before, after: null, now });
    }
    const approvalDeps = sickApprovalDeps(bot ?? null, db, config);
    if (cut.pendingEdit) await announcePendingDateEdit(approvalDeps, cut.pendingEdit);
    await notifyCancelledHandovers(approvalDeps, cut.cancelledNow, { byAdmin: true });
    recordAudit(db, "entry_updated", actorEmployeeId, {
      before: entryAuditPayload(db, cut.before), after: entryAuditPayload(db, cut.after!),
    });
    let reach = noticeBuffer.register({ actorEmployeeId, before: cut.before, after: cut.after, now });
    for (const entry of cut.split) {
      recordAudit(db, "entry_created", actorEmployeeId, entryAuditPayload(db, entry));
      // У куска уже есть заявка. Пока шли письма по первому куску, её могли
      // рассмотреть или изменить. Отправка перечитывает состояние из базы.
      if (entry.approvalRequestedAt != null) await sendApprovalRequest(approvalDeps, entry);
      reach = noticeBuffer.register({ actorEmployeeId, before: null, after: entry, now });
    }
    return reach;
  };

  const tgOf = (employeeId: number): number | null => getEmployeeById(db, employeeId)?.telegramUserId ?? null;

  // `category` — не украшение: с 2026-08-10 в обмене бывает дежурство, а карточка
  // «Обменов» иначе отличала бы его от смены по часам, то есть никак. `title` у
  // части записей пуст, и тогда назвать вид записи можно только по категории.
  type ShiftSummary = { date: string; start: string | null; end: string | null; title: string | null; category: EntryCategory };
  const shiftSummaryOf = (shiftId: number | null): ShiftSummary | null => {
    const shift: Shift | undefined = shiftId == null ? undefined : getShift(db, shiftId);
    if (!shift) return null;
    return { date: shift.date, start: shift.start, end: shift.end, title: shift.title, category: shift.category };
  };
  // Formatting + payload helpers below are thin `db`-bound wrappers around
  // ../util/message-lines — shared verbatim with the bot's own callback
  // handlers (bot.ts) so a swap or weekend action resolved on either surface
  // produces byte-identical journal rows and chat text. Keep the short local
  // names so the many call sites below don't change.
  const nameOf = (employeeId: number): string | null => nameOfDb(db, employeeId);
  const swapAuditPayload = (request: { id: number; fromEmployeeId: number; toEmployeeId: number; fromShiftId: number | null; toShiftId: number | null }) =>
    swapAuditPayloadDb(db, request);

  /** Рассылка уведомлений об обменах, уже погашенных внутри транзакции записи. */
  const notifyExpiredSwaps = async (expiredSwaps: { request: SwapRequest; payload: SwapAuditPayload }[]): Promise<void> => {
    if (!bot || expiredSwaps.length === 0) return;
    for (const { request, payload } of expiredSwaps) {
      for (const employeeId of [request.fromEmployeeId, request.toEmployeeId]) {
        const tg = tgOf(employeeId);
        if (tg != null) await notifyUser(bot, tg, swapExpiredText(payload, "shift_changed"));
      }
    }
  };

  /** Journals a swap that expired on its own and tells the side that wasn't
   *  looking — the initiator, who proposed it and did nothing since. */
  const announceExpiredSwap = async (request: SwapRequest, actorEmployeeId: number, reason?: string): Promise<void> => {
    const payload = swapAuditPayload(request);
    const cause = reason === "from-shift-in-past" || reason === "to-shift-in-past" ? "date_passed" : "shift_changed";
    recordAudit(db, "swap_expired", actorEmployeeId, { ...payload, cause });
    if (!bot) return;
    const tg = tgOf(request.fromEmployeeId);
    if (tg != null) await notifyUser(bot, tg, swapExpiredText(payload, cause));
  };

  app.post("/api/swaps", requireAuth(db, config.jwtSecret), async (c) => {
    const body = await jsonBody(c);
    if (typeof body.fromShiftId !== "number" || typeof body.toShiftId !== "number") return c.json({ error: "fromShiftId and toShiftId required" }, 400);
    if (body.message !== undefined && (typeof body.message !== "string" || body.message.length > SWAP_MESSAGE_MAX)) return c.json({ error: "invalid_message" }, 400);
    const res = createSwap(
      db,
      { fromEmployeeId: c.get("auth").employeeId, fromShiftId: body.fromShiftId, toShiftId: body.toShiftId, message: body.message },
      teamNow(config.teamTz),
    );
    if (!res.ok) return c.json({ error: res.reason }, 400);
    // The initiator proposed it — record before notifying, since the notification is
    // best-effort and shouldn't gate the journal entry either way.
    recordAudit(db, "swap_proposed", c.get("auth").employeeId, swapAuditPayload(res.request));
    // Дошло ли до второй стороны — экран говорит инициатору «скажи лично», если нет.
    let notified = false;
    if (bot) {
      const tg = tgOf(res.counterpartyId);
      if (tg != null) {
        // Вторая сторона получает `fromShift`. Если это дежурство, а её нет в его
        // пуле — она должна прочитать об этом ДО нажатия «Принять», а не потом.
        const fact = outsidePoolFact(db, { shiftId: res.request.fromShiftId, receiverId: res.counterpartyId });
        const notices = fact ? [dutyNoticeForReceiver(fact)] : [];
        notified = await notifySwapProposal(bot, tg, res.request.id, swapProposalText(swapAuditPayload(res.request), notices, res.request.message));
      }
    }
    return c.json({ request: res.request, notified }, 201);
  });

  app.post("/api/swaps/:id/accept", requireAuth(db, config.jwtSecret), async (c) => {
    const res = acceptSwap(db, Number(c.req.param("id")), c.get("auth").employeeId, teamNow(config.teamTz));
    if (!res.ok) {
      // A failure that also retired the request for good: the tapper reads why in
      // this response, the initiator hears nothing unless we say so here.
      if (res.expired) await announceExpiredSwap(res.expired, c.get("auth").employeeId, res.reason);
      return c.json({ error: res.reason }, 400);
    }
    if (res.cancelledHandovers && res.cancelledHandovers.length > 0) {
      await notifyCancelledHandovers(sickApprovalDeps(bot ?? null, db, config), res.cancelledHandovers, { byAdmin: true });
    }
    // The caller is the counterparty — acceptSwap only succeeds when req.toEmployeeId
    // === the acting employee — so they are the actor of "accepted", not the initiator.
    recordAudit(db, "swap_accepted", c.get("auth").employeeId, swapAuditPayload(res.request));
    // Its own event, not `swap_cancelled`: nobody withdrew these, an accept knocked
    // them out. Filed under the accepter, who caused it. Journalled whether or not
    // there is a bot to notify anyone with.
    const siblingPayloads = new Map((res.cancelledSiblings ?? []).map((s) => [s.id, swapAuditPayload(s)]));
    for (const [, payload] of siblingPayloads) {
      recordAudit(db, "swap_auto_cancelled", c.get("auth").employeeId, payload);
    }
    if (bot) {
      const tg = tgOf(res.counterpartyId); if (tg != null) await notifyUser(bot, tg, swapAcceptedText(swapAuditPayload(res.request)));
      await notifyAdmins(
        bot,
        db,
        "swaps",
        swapAcceptedAdminText(
          swapAuditPayload(res.request),
          outsidePoolFacts(db, res.request).map(dutyNoticeForAdmins),
        ),
      );
      // Accepting can silently auto-cancel other pending swaps that touched the
      // same shift(s). Both of their sides are told: the counterparty otherwise
      // only learns by tapping a now-stale button and getting a bare "not_pending",
      // and the initiator — who has been waiting and did nothing — otherwise sees
      // «Отменено» indistinguishable from having withdrawn it themselves.
      for (const sibling of res.cancelledSiblings ?? []) {
        const text = swapAutoCancelledText(siblingPayloads.get(sibling.id)!);
        for (const employeeId of [sibling.fromEmployeeId, sibling.toEmployeeId]) {
          const siblingTg = tgOf(employeeId);
          if (siblingTg != null) await notifyUser(bot, siblingTg, text);
        }
      }
    }
    return c.json({ ok: true });
  });

  app.post("/api/swaps/:id/decline", requireAuth(db, config.jwtSecret), async (c) => {
    const res = declineSwap(db, Number(c.req.param("id")), c.get("auth").employeeId);
    if (!res.ok) return c.json({ error: res.reason }, 400);
    recordAudit(db, "swap_declined", c.get("auth").employeeId, swapAuditPayload(res.request));
    if (bot) { const tg = tgOf(res.counterpartyId); if (tg != null) await notifyUser(bot, tg, swapDeclinedText(swapAuditPayload(res.request))); }
    return c.json({ ok: true });
  });

  app.post("/api/swaps/:id/cancel", requireAuth(db, config.jwtSecret), async (c) => {
    const res = cancelSwap(db, Number(c.req.param("id")), c.get("auth").employeeId);
    if (!res.ok) return c.json({ error: res.reason }, 400);
    recordAudit(db, "swap_cancelled", c.get("auth").employeeId, swapAuditPayload(res.request));
    if (bot) { const tg = tgOf(res.counterpartyId); if (tg != null) await notifyUser(bot, tg, swapCancelledText(swapAuditPayload(res.request))); }
    return c.json({ ok: true });
  });

  /** Shared guard for the ranged admin reports: a real calendar range, in order, and
   *  bounded. Unbounded spans scan the whole table inside the same process that
   *  long-polls the bot, so a typo could stall every worker's chat. */
  const rangeError = (from: unknown, to: unknown, maxSpanDays: number): string | null => {
    if (typeof from !== "string" || typeof to !== "string" || !from || !to) return "from and to are required";
    if (!dateStr.safeParse(from).success || !dateStr.safeParse(to).success) {
      return "from and to must be valid YYYY-MM-DD dates";
    }
    if (from > to) return "from must not be after to";
    if (dayNumber(to) - dayNumber(from) > maxSpanDays) {
      return `the range must span at most ${maxSpanDays + 1} days`;
    }
    return null;
  };

  // Who may take each kind of shift, and who asked for it. One object per preset;
  // an empty pool is an unconfigured preset and means everyone.
  app.get("/api/admin/templates/roles", requireAdmin(db, config.jwtSecret), (c) => {
    const roles = getAllTemplateRoles(db);
    const activeIds = new Set(listActive(db).map((e) => e.id));
    const byTemplate = checklistIdsByTemplate(db);
    return c.json({
      templates: listActiveTemplates(db).map((template) => {
        // Архивных не отдаём в UI: иначе любое переключение галочки активного
        // сотрудника возвращает id архивного и падает 400. В БД строки остаются,
        // чтобы восстановление сотрудника вернуло его пул.
        const raw = roles.get(template.id);
        const pool = raw ? raw.pool.filter((id) => activeIds.has(id)) : [];
        const preference: Record<number, number> = {};
        if (raw) {
          for (const [id, weight] of Object.entries(raw.preference)) {
            if (activeIds.has(Number(id))) preference[Number(id)] = weight;
          }
        }
        return {
          templateId: template.id,
          name: template.name,
          category: template.category,
          accent: template.accent,
          checklistIds: byTemplate.get(template.id) ?? [],
          sendReminder: template.sendReminder,
          reminderText: template.reminderText,
          // Числами, а не строкой: по норме считают нехватку дня оба фронта, и
          // разбор строки на каждом экране был бы третьей копией правила.
          coverage: parseCoverage(template.coverage),
          // Сводка недели называет виды без нормы, и вид «все оставшиеся» в неё
          // попадать не должен: числа у него нет по смыслу, а не по недосмотру.
          fillMode: template.fillMode,
          pool,
          preference,
        };
      }),
    });
  });

  /**
   * Shortfall for the badge on «Админ» / «Расписание»: seven days from the
   * team's today. Past days are left out on purpose — nobody can staff
   * yesterday, and a badge that never clears teaches people to ignore it.
   *
   * The range is fixed, not a query parameter: this process also runs the
   * bot's long polling, and a badge has no business asking for a year.
   */
  app.get("/api/admin/shortfall", requireAdmin(db, config.jwtSecret), (c) => {
    const from = teamNow(config.teamTz).date;
    const to = addDaysIso(from, 6);
    const templates = listActiveTemplates(db).map((template) => ({
      templateId: template.id,
      name: template.name,
      coverage: parseCoverage(template.coverage),
      category: template.category,
      fillMode: template.fillMode,
    }));
    // `listShiftsOverlapping`, not `listShiftsInRange`: a week-long duty that
    // began before the window still covers its days inside it.
    // Read live on every call: an admin pressing «Знаю про дату» shows up at the next badge refresh.
    const days = eachDayIso(from, to);
    const activeIds = new Set(listActive(db).map((e) => e.id));
    const visibleShifts = listShiftsOverlapping(db, from, to).filter((s) => s.employeeId == null || activeIds.has(s.employeeId));
    const week = weekShortfall(visibleShifts, templates, days, loadCalendar(db, from, to), acknowledgedCoverageDates(db, days));
    const body: AdminShortfall = { total: week.total, firstDate: week.days[0]?.date ?? null };
    return c.json(body);
  });

  /**
   * Dates with «Знаю про дату» inside a range, so the schedule screens can treat them as closed
   * the way the badge does. A separate small route rather than a field on a response old cached
   * bundles parse: they simply never call it. Capped at 31 days — same reason as the badge's fixed
   * range, this process also runs the bot's long polling.
   */
  app.get("/api/admin/coverage-acks", requireAdmin(db, config.jwtSecret), (c) => {
    const from = c.req.query("from") ?? "";
    const to = c.req.query("to") ?? "";
    if (!dateStr.safeParse(from).success || !dateStr.safeParse(to).success || to < from) {
      return c.json({ error: "from и to должны быть датами ГГГГ-ММ-ДД, to не раньше from" }, 400);
    }
    // Compared as strings BEFORE expanding: `eachDayIso` over a ten-thousand-year range is the request this cap exists to refuse.
    if (to > addDaysIso(from, 30)) return c.json({ error: "Диапазон не длиннее 31 дня" }, 400);
    const days = eachDayIso(from, to);
    const acked = acknowledgedCoverageDates(db, days);
    const body: CoverageAcks = { dates: days.filter((d) => acked.has(d)) };
    return c.json(body);
  });

  // Whose turn it is for a kind of shift. The bot only suggests — it never assigns
  // a duty itself, so this is a read-only hint the admin acts on or ignores.
  app.get("/api/admin/templates/:id/queue", requireAdmin(db, config.jwtSecret), (c) => {
    const templateId = Number(c.req.param("id"));
    const template = listActiveTemplates(db).find((item) => item.id === templateId);
    if (!template) return c.json({ error: "not_found" }, 404);

    const asOf = c.req.query("asOf") ?? teamNow(config.teamTz).date;
    if (!dateStr.safeParse(asOf).success) return c.json({ error: "asOf must be a valid YYYY-MM-DD date" }, 400);

    const queue = rotationQueue(rotationCandidatesFor(db, templateId, asOf), asOf);
    return c.json({
      templateId,
      rotationUnit: template.rotationUnit,
      asOf,
      queue: queue.map((turn) => ({ ...turn, label: describeTurn(turn, template.rotationUnit) })),
    });
  });

  /**
   * Какие чек-листы проходит дежурный этого вида смены. Пустой список — никаких.
   *
   * Своей ручкой, а не полем в `roles`: там лежит «кто допущен и кто просил» —
   * про людей, а это про саму смену. Одно тело на два разных решения означало
   * бы, что правка допуска молча трогает чек-лист.
   *
   * Списков несколько: у дежурного бывает и общая инструкция этажа, и отдельная
   * задача на ту же смену. Пока поле было одиночным, назначение второго списка
   * молча снимало первый (2026-09-01).
   */
  app.put("/api/admin/templates/:id/checklist", requireAdmin(db, config.jwtSecret), async (c) => {
    const templateId = Number(c.req.param("id"));
    if (!listActiveTemplates(db).some((item) => item.id === templateId)) return c.json({ error: "not_found" }, 404);
    const parsed = z.object({ checklistIds: z.array(z.number().int()) }).safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: "invalid", issues: parsed.error.issues }, 400);
    const wanted = [...new Set(parsed.data.checklistIds)];
    // Несуществующий список — отказ, а не тихий пропуск: экран показал бы
    // «назначено», а бот не слал бы ничего и никогда.
    const names = wanted.map((id) => getChecklist(db, id)?.name);
    if (names.some((name) => name === undefined)) return c.json({ error: "unknown_checklist" }, 400);

    setTemplatesChecklists(db, templateId, wanted);
    recordAudit(db, "template_checklist_changed", c.get("auth").employeeId, {
      templateId,
      templateName: getTemplate(db, templateId)?.name ?? null,
      // Именами, а не числами: журнал читает человек, и «3» ему ничего не говорит.
      checklistName: names.length > 0 ? names.join(", ") : null,
    });
    return c.json({ templateId, checklistIds: wanted });
  });

  /**
   * Норма дня: сколько людей нужно на этом виде смены в каждый день недели.
   *
   * Первый писатель этой колонки. Значение гоняется через `serializeCoverage` ДО
   * записи — колонка обычный TEXT, и плохая строка доехала бы до строки, а
   * прочитать её потом было бы некому.
   */
  app.put("/api/admin/templates/:id/coverage", requireAdmin(db, config.jwtSecret), async (c) => {
    const templateId = Number(c.req.param("id"));
    if (!listActiveTemplates(db).some((item) => item.id === templateId)) return c.json({ error: "not_found" }, 404);
    const body = await jsonBody(c);
    if (!Array.isArray(body.coverage)) return c.json({ error: "coverage должен быть массивом из 7 чисел (Пн..Вс)" }, 400);
    let coverage: string;
    try {
      coverage = serializeCoverage(body.coverage as number[]);
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : "Неверная норма" }, 400);
    }
    setCoverage(db, templateId, coverage);
    recordAudit(db, "template_coverage_changed", c.get("auth").employeeId, {
      templateId, templateName: getTemplate(db, templateId)?.name ?? null, coverage,
    });
    return c.json({ templateId, coverage: parseCoverage(coverage) });
  });

  /**
   * Напоминание накануне: слать ли про этот вид смены и каким текстом.
   *
   * До этого маршрута колонка `send_reminder` лежала без писателя, а кому
   * напоминать, решала эвристика по часам смены — «Вечер» выключить было нельзя,
   * дежурство с девяти включить тоже.
   */
  app.put("/api/admin/templates/:id/reminder", requireAdmin(db, config.jwtSecret), async (c) => {
    const templateId = Number(c.req.param("id"));
    if (!listActiveTemplates(db).some((item) => item.id === templateId)) return c.json({ error: "not_found" }, 404);
    const parsed = z
      .object({ sendReminder: z.boolean(), reminderText: z.string().nullable() })
      .safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return c.json({ error: "invalid", issues: parsed.error.issues }, 400);
    // Пустое поле — это «вернуть стандартный текст», а не текст из пробелов.
    const reminderText = parsed.data.reminderText?.trim() ? parsed.data.reminderText.trim() : null;
    if (reminderText) {
      try {
        validateReminderTemplate(reminderText);
      } catch (err) {
        return c.json({ error: err instanceof Error ? err.message : "Неверный текст напоминания" }, 400);
      }
    }
    setReminder(db, templateId, { sendReminder: parsed.data.sendReminder, reminderText });
    recordAudit(db, "template_reminder_changed", c.get("auth").employeeId, {
      templateId,
      templateName: getTemplate(db, templateId)?.name ?? null,
      sendReminder: parsed.data.sendReminder,
      hasText: reminderText !== null,
    });
    return c.json({ templateId, sendReminder: parsed.data.sendReminder, reminderText });
  });

  app.put("/api/admin/templates/:id/rotation", requireAdmin(db, config.jwtSecret), async (c) => {
    const templateId = Number(c.req.param("id"));
    if (!listActiveTemplates(db).some((item) => item.id === templateId)) return c.json({ error: "not_found" }, 404);
    const body = await jsonBody(c);
    if (body.rotationUnit !== "day" && body.rotationUnit !== "week") {
      return c.json({ error: "rotationUnit must be «day» or «week»" }, 400);
    }
    setRotationUnit(db, templateId, body.rotationUnit);
    recordAudit(db, "template_rotation_changed", c.get("auth").employeeId, {
      templateId, templateName: getTemplate(db, templateId)?.name ?? null, rotationUnit: body.rotationUnit,
    });
    return c.json({ templateId, rotationUnit: body.rotationUnit });
  });

  app.put("/api/admin/templates/:id/roles", requireAdmin(db, config.jwtSecret), async (c) => {
    const templateId = Number(c.req.param("id"));
    if (!listActiveTemplates(db).some((template) => template.id === templateId)) {
      return c.json({ error: "not_found" }, 404);
    }
    const body = await jsonBody(c);
    if (!Array.isArray(body.pool) || body.pool.some((id) => !Number.isInteger(id))) {
      return c.json({ error: "pool must be an array of employee ids" }, 400);
    }
    const preference: Record<number, number> = {};
    if (body.preference !== undefined) {
      if (typeof body.preference !== "object" || body.preference === null || Array.isArray(body.preference)) {
        return c.json({ error: "preference must be an object of employeeId -> weight" }, 400);
      }
      for (const [key, weight] of Object.entries(body.preference)) {
        const employeeId = Number(key);
        if (!Number.isInteger(employeeId) || typeof weight !== "number" || !Number.isFinite(weight)) {
          return c.json({ error: "preference must be an object of employeeId -> weight" }, 400);
        }
        preference[employeeId] = Math.trunc(weight);
      }
    }

    try {
      const saved = setTemplateRoles(db, templateId, { pool: body.pool as number[], preference });
      recordAudit(db, "template_roles_changed", c.get("auth").employeeId, {
        templateId,
        templateName: getTemplate(db, templateId)?.name ?? null,
        poolSize: saved.pool.length,
        preferred: Object.keys(saved.preference).length,
      });
      return c.json({ templateId, ...saved });
    } catch (err) {
      if (err instanceof UnknownEmployeesError) return c.json({ error: err.message }, 400);
      throw err;
    }
  });

  app.get("/api/swaps", requireAuth(db, config.jwtSecret), (c) => {
    const me = c.get("auth").employeeId;
    const swaps = listSwapsForEmployee(db, me).map((row) => {
      const outgoing = row.fromEmployeeId === me;
      const counterpartyId = outgoing ? row.toEmployeeId : row.fromEmployeeId;
      const yourShiftId = outgoing ? row.fromShiftId : row.toShiftId;
      const theirShiftId = outgoing ? row.toShiftId : row.fromShiftId;
      return {
        id: row.id,
        status: row.status,
        message: row.message,
        createdAt: row.createdAt,
        direction: outgoing ? "outgoing" : "incoming",
        counterpartyName: nameOf(counterpartyId),
        yourShift: shiftSummaryOf(yourShiftId),
        theirShift: shiftSummaryOf(theirShiftId),
      };
    });
    return c.json({ swaps });
  });

  // --- Weekend-work marketplace ---------------------------------------------

  // Worker: browse open vacant slots (with "am I interested?" flag)
  app.get("/api/weekend/slots", requireAuth(db, config.jwtSecret), (c) => {
    const from = c.req.query("from") ?? teamNow(config.teamTz).date;
    // Тот же довод, что у `/api/my/shifts`: строковое сравнение с мусором молча
    // отдало бы пустой список вместо отказа.
    if (!dateStr.safeParse(from).success) return c.json({ error: "Дата «from» должна быть в виде ГГГГ-ММ-ДД" }, 400);
    return c.json({ slots: openSlotsForWorker(db, c.get("auth").employeeId, from) });
  });

  // Worker: express interest in a slot (idempotent)
  app.post("/api/weekend/slots/:id/interest", requireAuth(db, config.jwtSecret), (c) => {
    const slotId = Number(c.req.param("id"));
    const res = expressInterest(db, slotId, c.get("auth").employeeId, teamNow(config.teamTz));
    if (!res.ok) return c.json({ error: res.reason }, 400);
    const slot = getVacantSlot(db, slotId);
    recordAudit(db, "weekend_interest", c.get("auth").employeeId, {
      slotId,
      slot: slot ? slotLineOf(slot) : null,
      employeeId: c.get("auth").employeeId,
      employeeName: nameOf(c.get("auth").employeeId) ?? null,
    });
    return c.json({ ok: true }, 201);
  });

  // Worker: «Передумал» — снять свой «Хочу», пока не назначили.
  app.delete("/api/weekend/slots/:id/interest", requireAuth(db, config.jwtSecret), (c) => {
    const slotId = Number(c.req.param("id"));
    const res = withdrawInterest(db, slotId, c.get("auth").employeeId, teamNow(config.teamTz));
    if (!res.ok) return c.json({ error: res.reason }, 400);
    if (!res.removed) return c.json({ ok: true });
    const slot = getVacantSlot(db, slotId);
    recordAudit(db, "weekend_interest_withdrawn", c.get("auth").employeeId, {
      slotId,
      slot: slot ? slotLineOf(slot) : null,
      employeeId: c.get("auth").employeeId,
      employeeName: nameOf(c.get("auth").employeeId) ?? null,
    });
    return c.json({ ok: true });
  });

  // Worker: my offered/confirmed weekend assignments
  app.get("/api/weekend/offers", requireAuth(db, config.jwtSecret), (c) =>
    c.json({ offers: myOffers(db, c.get("auth").employeeId, teamNow(config.teamTz).date) }),
  );

  // Worker: confirm an offer -> creates a weekend_work shift
  app.post("/api/weekend/offers/:id/confirm", requireAuth(db, config.jwtSecret), async (c) => {
    const res = confirmOffer(db, Number(c.req.param("id")), c.get("auth").employeeId, teamNow(config.teamTz));
    if (!res.ok) return c.json({ error: res.reason }, 400);
    const slot = getVacantSlot(db, res.slotId);
    const name = nameOf(c.get("auth").employeeId) ?? "Работник";
    recordAudit(db, "weekend_offer_confirmed", c.get("auth").employeeId, {
      slotId: res.slotId, slot: slot ? slotLineOf(slot) : null,
      employeeId: c.get("auth").employeeId, employeeName: name,
    });
    if (bot) {
      await notifyAdmins(bot, db, "weekend", weekendConfirmedAdminText(name, slot ? slotLineOf(slot) : "выходную смену"));
    }
    return c.json({ ok: true });
  });

  // Worker: decline an offer -> slot reopens
  app.post("/api/weekend/offers/:id/decline", requireAuth(db, config.jwtSecret), async (c) => {
    const res = declineOffer(db, Number(c.req.param("id")), c.get("auth").employeeId, teamNow(config.teamTz));
    if (!res.ok) return c.json({ error: res.reason }, 400);
    const slot = getVacantSlot(db, res.slotId);
    const name = nameOf(c.get("auth").employeeId) ?? "Работник";
    recordAudit(db, "weekend_offer_declined", c.get("auth").employeeId, {
      slotId: res.slotId, slot: slot ? slotLineOf(slot) : null,
      employeeId: c.get("auth").employeeId, employeeName: name,
    });
    if (bot) {
      await notifyAdmins(bot, db, "weekend", weekendDeclinedAdminText(name, slot ? slotLineOf(slot) : "выходную смену"));
    }
    return c.json({ ok: true });
  });

  /** Running collections this person has already been told about. Not their own. */
  app.get("/api/collections", requireAuth(db, config.jwtSecret), (c) => {
    const asOf = birthdayAsOf(c);
    if (!dateStr.safeParse(asOf).success) return c.json({ error: "asOf must be a valid YYYY-MM-DD date" }, 400);
    return c.json({ collections: collectionsForWorker(db, asOf, c.get("auth").employeeId) });
  });

  /**
   * «Я перевёл» — своя галочка и ничья больше.
   *
   * Отметиться можно только по тому сбору, который человек и так видит: свой
   * (где он виновник) он не видит нигде, и отметка в нём выдала бы сюрприз.
   */
  app.post("/api/collections/:id/paid", requireAuth(db, config.jwtSecret), async (c) => {
    const body = await jsonBody(c);
    if (typeof body.paid !== "boolean") return c.json({ error: "paid должен быть true или false" }, 400);

    const me = c.get("auth").employeeId;
    const asOf = birthdayAsOf(c);
    if (!dateStr.safeParse(asOf).success) return c.json({ error: "asOf must be a valid YYYY-MM-DD date" }, 400);

    const id = Number(c.req.param("id"));
    const visible = collectionsForWorker(db, asOf, me).some((row) => row.id === id);
    if (!visible) return c.json({ error: "not_found" }, 404);

    const collection = getCollection(db, id);
    if (!collection) return c.json({ error: "not_found" }, 404);

    const result = setPaid(db, collection, me, me, body.paid);
    if (!result.ok) return c.json({ error: result.error }, 409);

    const progress = listPayments(db, collection);
    return c.json({ paid: body.paid, paidCount: progress.paidCount, recipientCount: progress.total });
  });

  // Admin: post a new vacant slot
  app.post("/api/admin/weekend/slots", requireAdmin(db, config.jwtSecret), async (c) => {
    const body = await jsonBody(c);
    if (typeof body.date !== "string" || typeof body.start !== "string" || typeof body.end !== "string") {
      return c.json({ error: "date, start and end are required" }, 400);
    }
    // The slot's own times are copied verbatim into a `weekend_work` entry when
    // somebody is assigned — the one write into `shifts` that never passes through
    // `createEntrySchema`. «Строка» was the whole guard, so «абв» went into the
    // database, went out to the whole team as «нужен человек на выходной», and
    // surfaced two steps later as a bare 500 on «Назначить»: `hours` is derived from
    // these times, and NaN violates NOT NULL. Same schemas the entry API uses.
    if (!dateStr.safeParse(body.date).success) {
      return c.json({ error: "Дата должна быть в виде ГГГГ-ММ-ДД" }, 400);
    }
    for (const [label, value] of [["Начало", body.start], ["Конец", body.end]] as const) {
      if (!timeStr.safeParse(value).success) {
        return c.json({ error: `${label} смены должно быть временем в виде ЧЧ:ММ` }, 400);
      }
    }
    // Assigning a slot writes a weekend_work entry, so a weekday slot could never
    // produce a coherent one — reject it here rather than at assign time.
    if (!isDayOff(body.date, loadCalendar(db, body.date, body.date))) {
      return c.json({ error: "Вакантный день — суббота, воскресенье или праздник" }, 400);
    }
    // A slot in the past can't be volunteered for or handed to anybody (see
    // `slotUnusableReason`), so posting one only broadcasts a question nobody can
    // answer. A mistyped year is the way this happens.
    if (body.date < teamNow(config.teamTz).date) {
      return c.json({ error: "Эта дата уже прошла — вакантную смену можно открыть только на будущее" }, 400);
    }
    if (body.start === body.end) return c.json({ error: SAME_START_END_TEXT }, 400);
    // Название и место уходят всей команде в «Нужен человек на выходной» и в
    // письма по отклику, а при назначении переписываются в запись графика —
    // поэтому потолки те же, что у записи (`text-limits.ts`).
    for (const [label, value, max] of [
      ["Название", body.title, ENTRY_TITLE_MAX],
      ["Место", body.location, ENTRY_LOCATION_MAX],
      ["Заметка", body.note, ENTRY_NOTE_MAX],
    ] as const) {
      if (typeof value === "string" && value.length > max) return c.json({ error: tooLongText(label, max) }, 400);
    }
    const title = typeof body.title === "string" ? body.title : null;
    const location = typeof body.location === "string" ? body.location : null;

    // Двойной тап по «Опубликовать» шлёт этот POST дважды с одинаковым телом — без
    // этой проверки вторая копия ушла бы всей команде вторым «Нужен человек на
    // выходной» про ту же самую смену. Точное совпадение: другое время или другое
    // место — это законно новая смена, а не повтор клика.
    const duplicate = findOpenSlotLike(db, { date: body.date, start: body.start, end: body.end, title, location });
    if (duplicate) {
      return c.json({ slot: duplicate, delivered: 0, intended: 0 }, 200);
    }

    const slot = postSlot(db, {
      date: body.date,
      start: body.start,
      end: body.end,
      title,
      location,
      note: typeof body.note === "string" ? body.note : null,
    });
    // How many of the team the call for volunteers actually reached — a slot posted
    // to a team where most people never opened the bot is a question asked of
    // nobody, and the admin has no other way to find that out.
    const reach = bot
      ? await notifyVacantSlot(bot, db, slot.id, `Нужен человек на выходной:\n${slotLineOf(slot)}\n\nНажми «Хочу», если готов выйти.`)
      // No bot to actually send through, but the count must still agree with what
      // notifyVacantSlot would have reported — same exclusion filter, or an admin
      // running without a bot configured sees a different, dishonest number.
      : { delivered: 0, intended: listActive(db).filter((employee) => takesPartInAssignment(employee)).length };
    recordAudit(db, "weekend_slot_created", c.get("auth").employeeId, {
      slotId: slot.id,
      slot: slotLineOf(slot),
      ...reach,
    });
    return c.json({ slot, ...reach }, 201);
  });

  // Admin: open slots with their ranked interested list (fairness hint: confirmedThisMonth asc)
  app.get("/api/admin/weekend/slots", requireAdmin(db, config.jwtSecret), (c) => {
    const from = c.req.query("from") ?? teamNow(config.teamTz).date;
    if (!dateStr.safeParse(from).success) {
      return c.json({ error: "Дата «from» должна быть в виде ГГГГ-ММ-ДД" }, 400);
    }
    // Открытые и закрытые («набрали»): закрытый админ видит до его даты — кто
    // выходит, — но без «Назначить».
    const slots = listAdminSlots(db, from).map((slot) => ({
      slot,
      interested: interestedForSlot(db, slot.id),
      assignees: assigneesForSlot(db, slot.id),
    }));
    return c.json({ slots });
  });

  // Admin: «Набрали, закрыть» — слот больше не принимает «Хочу»; назначенные
  // выходят, желающим без назначения — «отбой».
  app.post("/api/admin/weekend/slots/:id/close", requireAdmin(db, config.jwtSecret), async (c) => {
    const slotId = Number(c.req.param("id"));
    const res = closeSlot(db, slotId);
    if (!res.ok) return c.json({ error: res.reason }, 400);
    if (!res.changed) return c.json({ ok: true, toldOff: 0 });
    const slot = getVacantSlot(db, slotId);
    const line = slot ? slotLineOf(slot) : "выходную смену";
    recordAudit(db, "weekend_slot_closed", c.get("auth").employeeId, { slotId, slot: slot ? line : null, toldOff: res.toldOff.length });
    if (bot) {
      for (const employeeId of res.toldOff) {
        const tg = tgOf(employeeId);
        if (tg != null) await notifyUser(bot, tg, `Смену уже набрали — ${line}. Спасибо, что откликнулся(ась)! 🙌`);
      }
    }
    return c.json({ ok: true, toldOff: res.toldOff.length });
  });

  // Admin: assign a slot to an interested worker -> creates an offered assignment
  app.post("/api/admin/weekend/slots/:id/assign", requireAdmin(db, config.jwtSecret), async (c) => {
    const body = await jsonBody(c);
    if (typeof body.employeeId !== "number") return c.json({ error: "employeeId is required" }, 400);
    const res = assignSlot(db, Number(c.req.param("id")), body.employeeId, teamNow(config.teamTz).date);
    if (!res.ok) {
      // Обе консоли показывают `error` как есть, поэтому каждый код — фраза
      // (`ASSIGN_REFUSAL_TEXT`, полная по типу: новый код без фразы не соберётся).
      // «busy» называет мешающую запись: голое «занят» отправило бы админа искать
      // причину по всему графику.
      const error =
        res.reason === "busy"
          ? weekendBusyRefusal(nameOf(body.employeeId) ?? "Работник", shiftLineOf(db, res.clash.id))
          : ASSIGN_REFUSAL_TEXT[res.reason];
      return c.json({ error }, 400);
    }
    const slot = getVacantSlot(db, res.assignment.slotId);
    recordAudit(db, "weekend_assigned", c.get("auth").employeeId, {
      slotId: res.assignment.slotId,
      employeeId: body.employeeId,
      employeeName: nameOf(body.employeeId) ?? "Неизвестно",
      slot: slot ? slotLineOf(slot) : null,
    });
    // A repeat assign of someone already on the slot is a no-op (see assignSlot) —
    // nothing changed, so nudging them again would just be a duplicate ping for the
    // same offer they've already seen.
    // `notified` есть, только когда письмо и правда уходило: повторное
    // назначение ничего не шлёт, и «не дошло» про него было бы неправдой.
    let notified: boolean | undefined;
    if (res.changed) {
      notified = false;
      const tg = tgOf(body.employeeId);
      if (bot && tg != null && slot) {
        notified = await notifyWeekendOffer(bot, tg, res.assignment.id, `Тебе предложили работу в выходной:\n${slotLineOf(slot)}\n\nПодтвердишь?`);
      }
    }
    return c.json({ assignment: res.assignment, notified }, 201);
  });

  // Admin: take someone off a slot (also removes their schedule entry).
  app.post("/api/admin/weekend/assignments/:id/unassign", requireAdmin(db, config.jwtSecret), async (c) => {
    const res = unassign(db, Number(c.req.param("id")));
    if (!res.ok) return c.json({ error: res.reason }, 400);
    const removedSlot = getVacantSlot(db, res.slotId);
    recordAudit(db, "weekend_unassigned", c.get("auth").employeeId, {
      slotId: res.slotId,
      slot: removedSlot ? slotLineOf(removedSlot) : null,
      employeeId: res.employeeId,
      employeeName: nameOf(res.employeeId) ?? null,
    });
    // The reverse direction (worker declines) already notifies the admin —
    // close the loop here so the worker doesn't just find their shift gone.
    if (bot) {
      const tg = tgOf(res.employeeId);
      if (tg != null) {
        await notifyUser(bot, tg, weekendUnassignedText(removedSlot ? slotLineOf(removedSlot) : "выходную смену"));
      }
    }
    return c.json({ ok: true });
  });

  // Admin: payroll rows for confirmed weekend work in a date range
  app.get("/api/admin/weekend/payroll", requireAdmin(db, config.jwtSecret), (c) => {
    const from = c.req.query("from");
    const to = c.req.query("to");
    const err = rangeError(from, to, 366);
    if (err) return c.json({ error: err }, 400);
    return c.json({ rows: payrollRows(db, from!, to!) });
  });

  // Admin: same payroll as a downloadable CSV (BOM-prefixed for Excel/Cyrillic)
  app.get("/api/admin/weekend/payroll.csv", requireAdmin(db, config.jwtSecret), (c) => {
    const from = c.req.query("from");
    const to = c.req.query("to");
    const err = rangeError(from, to, 366);
    if (err) return c.json({ error: err }, 400);
    const csv = payrollCsv(payrollRows(db, from!, to!));
    c.header("Content-Type", "text/csv; charset=utf-8");
    c.header("Content-Disposition", `attachment; filename="weekend-payroll-${from}_${to}.csv"`);
    return c.body("﻿" + csv);
  });

  // Admin: the whole roster as the same дд.мм.гггг × ФИО matrix the import reads.
  app.get("/api/admin/roster.csv", requireAdmin(db, config.jwtSecret), (c) => {
    const from = c.req.query("from");
    const to = c.req.query("to");
    if (!from || !to) return c.json({ error: "from and to are required" }, 400);
    if (!dateStr.safeParse(from).success || !dateStr.safeParse(to).success) {
      return c.json({ error: "from and to must be valid YYYY-MM-DD dates" }, 400);
    }
    if (from > to) return c.json({ error: "from must not be after to" }, 400);
    if (dayNumber(to) - dayNumber(from) > 366) {
      return c.json({ error: "the range must span at most 366 days" }, 400);
    }
    const csv = buildRosterCsv(db, from, to);
    c.header("Content-Type", "text/csv; charset=utf-8");
    c.header("Content-Disposition", `attachment; filename="roster-${from}_${to}.csv"`);
    return c.body("﻿" + csv);
  });

  // Тело целиком ограничено раньше — `ROSTER_UPLOAD_MAX` в `body-limits.ts`, по
  // прочитанным байтам. Здесь — предел самого CSV внутри JSON.
  const MAX_CSV_BYTES = 1_000_000;

  /** «Игорь Петров, 01.08.2026 — «wat»» — an unread cell as the admin sees it in Excel.
   *  A warning, not an error: the import goes through and marks those cells «?». */
  const describeUnknowns = (unknowns: { name: string; date: string; code: string }[]): string => {
    const shown = unknowns.slice(0, 5).map((u) => {
      const [y, m, d] = u.date.split("-");
      return `${u.name}, ${d}.${m}.${y} — «${u.code}»`;
    });
    const rest = unknowns.length - shown.length;
    const plural = unknowns.length === 1 ? "клетку" : "клеток";
    return `Не понял ${unknowns.length} ${plural}: ${shown.join("; ")}${rest > 0 ? ` и ещё ${rest}` : ""}. ` +
      `Загружу их со знаком «?» — поправьте в файле и загрузите снова, когда будет удобно.`;
  };

  const decodeUploadedRoster = (csv: unknown) => {
    if (typeof csv !== "string" || csv.trim().length === 0) {
      return { ok: false as const, status: 400 as const, body: { error: "csv is required" } };
    }
    if (new TextEncoder().encode(csv).byteLength > MAX_CSV_BYTES) {
      return { ok: false as const, status: 413 as const, body: { error: "Файл больше 1 МБ — загрузите месяц отдельно" } };
    }
    try {
      const parsed = parseRosterCsv(csv);
      if (parsed.dates.length === 0) throw new Error("в шапке CSV нет дат");
      if (parsed.people.length === 0) throw new Error("в CSV нет сотрудников");
      if (parsed.people.some((person) => !person.name)) throw new Error("в CSV есть строка без ФИО");
      const seenNames = new Set<string>();
      for (const person of parsed.people) {
        if (seenNames.has(person.name)) throw new Error(`в CSV повторяется ФИО «${person.name}»`);
        seenNames.add(person.name);
      }
      // Ручки сотрудников и записей держат эти потолки сами, а импорт пишет мимо них.
      // Здесь, а не в `applyRosterImport`: предпросмотр и применение разбирают файл
      // одной функцией, и строку называет уже предпросмотр — до «Применить», где
      // отказ пришёл бы общим 409 после того, как админ всё сверил.
      // Номер строки — как в таблице: шапка первая.
      for (const [index, person] of parsed.people.entries()) {
        if (person.name.length > EMPLOYEE_NAME_MAX) throw new Error(`строка ${index + 2}: ФИО длиннее ${EMPLOYEE_NAME_MAX} знаков`);
      }
      const decoded = decodeRoster(parsed, listActiveTemplates(db));
      for (const person of decoded.perPerson) {
        const long = person.entries.find((e) => e.endDate != null && entryRangeError(e) != null);
        if (long) {
          const row = parsed.people.findIndex((p) => p.name === person.name) + 2;
          throw new Error(
            `строка ${row} («${person.name}»): запись с ${toRuDate(long.date)} длиннее ${MAX_RANGE_DAYS} дней — загрузите период короче`,
          );
        }
      }
      // После проверки отдельных длинных отпусков (она называет конкретную строку),
      // чтобы не дать одному человеку загрузить 40 000 обычных дневных смен.
      const firstDate = parsed.dates[0]!;
      const lastDate = parsed.dates.at(-1)!;
      const spanDays = Math.floor((Date.parse(`${lastDate}T00:00:00Z`) - Date.parse(`${firstDate}T00:00:00Z`)) / 86_400_000) + 1;
      if (spanDays > MAX_RANGE_DAYS) {
        throw new Error(`период CSV длиннее ${MAX_RANGE_DAYS} дней — загрузите период короче`);
      }
      return { ok: true as const, parsed, decoded };
    } catch (err) {
      return {
        ok: false as const,
        status: 400 as const,
        body: { error: err instanceof Error ? err.message : "не удалось разобрать CSV" },
      };
    }
  };

  // Admin: parse and validate an uploaded roster without mutating the database.
  app.post("/api/admin/roster/import/preview", requireAdmin(db, config.jwtSecret), async (c) => {
    const body = await jsonBody(c);
    const result = decodeUploadedRoster(body.csv);
    if (!result.ok) return c.json(result.body, result.status);
    const from = result.parsed.dates[0]!;
    const to = result.parsed.dates.at(-1)!;
    const activeByName = new Map(listActive(db).map((employee) => [employee.displayName.trim(), employee.id] as const));
    return c.json({
      from,
      to,
      entryCount: result.decoded.perPerson.reduce((sum, person) => sum + person.entries.length, 0),
      people: result.decoded.perPerson.map((person) => ({
        csvName: person.name,
        suggestedEmployeeId: activeByName.get(person.name.trim()) ?? null,
      })),
      // Cells we could not read. No longer fatal: they are listed here so the screen
      // can say exactly where they are, and they import as «?».
      unknowns: result.decoded.unknowns,
      unknownsMessage: result.decoded.unknowns.length > 0 ? describeUnknowns(result.decoded.unknowns) : null,
      // Cells exported as '?' — real entries the CSV can't express, which the import
      // will step around rather than recreate.
      preservedCount: result.decoded.preserved.length,
      // What the period already holds. Non-zero means applying needs `overwrite`.
      existingCount: listShiftsOverlapping(db, from, to).length,
    });
  });

  // Admin: decode the same file again and apply the explicitly confirmed person map in one transaction.
  app.post("/api/admin/roster/import/apply", requireAdmin(db, config.jwtSecret), async (c) => {
    const body = await jsonBody(c);
    const result = decodeUploadedRoster(body.csv);
    if (!result.ok) return c.json(result.body, result.status);
    if (!Array.isArray(body.resolutions)) return c.json({ error: "resolutions are required" }, 400);
    if (body.overwrite !== undefined && typeof body.overwrite !== "boolean") {
      return c.json({ error: "overwrite must be a boolean" }, 400);
    }

    const resolutions: PersonResolution[] = [];
    for (const item of body.resolutions) {
      if (typeof item !== "object" || item === null) return c.json({ error: "invalid resolution" }, 400);
      const value = item as Record<string, unknown>;
      if (typeof value.csvName !== "string" || !value.csvName.trim()) {
        return c.json({ error: "invalid csvName in resolution" }, 400);
      }
      if (value.action === "create") {
        resolutions.push({ csvName: value.csvName, action: "create" });
      } else if (value.action === "rename" && Number.isInteger(value.employeeId) && Number(value.employeeId) > 0) {
        resolutions.push({ csvName: value.csvName, action: "rename", employeeId: Number(value.employeeId) });
      } else {
        return c.json({ error: `invalid resolution for ${value.csvName}` }, 400);
      }
    }

    try {
      // The file's own header dates, not the decoded entries' extent: a month that is
      // entirely 'holiday' decodes to nothing yet still means "this month is empty".
      const span = { from: result.parsed.dates[0]!, to: result.parsed.dates.at(-1)! };
      // `expiredSwaps` is the caller's to act on, not the browser's to read — the
      // count it needs is already in the summary.
      const { result: importResult, diffs } = withScheduleDiff(db, span, () =>
        applyRosterImport(db, result.decoded, resolutions, c.get("auth").employeeId, {
          overwrite: body.overwrite === true,
          span,
        }),
      );
      const { expiredSwaps, cancelledHandovers, closedApprovals, ...summary } = importResult;
      if (bot) {
        const actorName = nameOfDb(db, c.get("auth").employeeId) ?? "админ";
        for (const approval of closedApprovals) {
          const text = `${approvalTextFor(db, approval.shift)}\n\n🗑 Запись перезаписал импорт ростера (${actorName})`;
          for (const msg of approval.messages) {
            await bot.api.editMessageText(msg.chatId, msg.messageId, text).catch(() => {});
          }
        }
      }
      if (cancelledHandovers.length > 0) {
        const approvalDeps = sickApprovalDeps(bot ?? null, db, config);
        await notifyCancelledHandovers(approvalDeps, cancelledHandovers, { byAdmin: true });
      }
      for (const payload of expiredSwaps) {
        recordAudit(db, "swap_expired", c.get("auth").employeeId, payload);
        if (!bot) continue;
        for (const employeeId of [payload.fromEmployeeId, payload.toEmployeeId]) {
          const tg = tgOf(employeeId);
          if (tg != null) await notifyUser(bot, tg, swapExpiredText(payload, "roster_reimported"));
        }
      }
      const notified = await notifyScheduleChange(db, bot, {
        actorEmployeeId: c.get("auth").employeeId, diffs, cause: "file", now: teamNow(config.teamTz),
      });
      return c.json({
        summary,
        // Repeated on the way out, because the admin may never have looked at the
        // preview — the file can be applied straight from a saved resolution set.
        unknownsMessage: summary.unknowns.length > 0 ? describeUnknowns(summary.unknowns) : null,
        notified,
      }, 201);
    } catch (err) {
      if (err instanceof RosterImportConflictError) {
        return c.json(
          {
            error: `За ${err.from}..${err.to} в базе уже есть ${err.existingCount} записей. ` +
              `Отметьте «перезаписать период», чтобы заменить их.`,
            existingCount: err.existingCount,
            from: err.from,
            to: err.to,
          },
          409,
        );
      }
      return c.json({ error: err instanceof Error ? err.message : "не удалось импортировать CSV" }, 409);
    }
  });

  return app;
}
