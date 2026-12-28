import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { loadConfig } from "./config";
import { openDb, runMigrations } from "./db/client";
import { createApp } from "./http/app";
import { assertBuilt, mountSpa } from "./http/spa";
import { createBot, publishBotCommands } from "./bot/bot";
import { shutdownSafely } from "./bot/lifecycle";
import { keepPolling } from "./bot/polling";
import { createTelegramLiveness } from "./bot/telegram-liveness";
import { runReminderTick } from "./reminders/reminder-service";
import { runMondayAckTick } from "./reminders/monday-ack-service";
import { runChecklistTick } from "./reminders/checklist-tick";
import { runCoverageAdviceTick } from "./reminders/coverage-advice";
import { runHolidayTick } from "./holidays/holiday-tick";
import { xmlcalendarFetcher } from "./holidays/xmlcalendar";
import { runBirthdayNoticeTick } from "./birthdays/birthday-notice";
import { runHandoverTick } from "./handover/handover-tick";
import { runSwapExpiryTick } from "./swap/swap-expiry-tick";
import { createHandoverMessenger } from "./handover/handover-messenger";
import { teamNow } from "./util/team-time";
import { installFatalHandlers } from "./util/fatal-log";
import { installLogTimestamps } from "./util/log-time";
import { createTickScheduler } from "./util/ticks";
import { runWeekendNudgeTick } from "./weekend/weekend-nudge";
import { runFoodTick } from "./food/food-tick";
import { retryTelegramPollInvites } from "./polls/poll-messenger";
import { runSickApprovalReminderTick } from "./sick-approval/sick-approval-service";

// Первым делом, до чтения конфига: сорваться можно уже на нём, а сорванный дамп
// печатает Node сам и несёт в логе токен бота открытым текстом.
installFatalHandlers();

const config = loadConfig(process.env);
// Сразу за конфигом: поясу команды взяться больше неоткуда.
installLogTimestamps(console, config.teamTz);
const { db, sqlite } = openDb(config.databaseUrl);
runMigrations(db, sqlite);

// Один трекер на бота и на HTTP: бот о нём отчитывается, `/api/health` его читает.
const liveness = createTelegramLiveness({ now: Date.now, log: (line) => console.error(line), teamTz: config.teamTz });
const bot = createBot({ db, config, liveness });
// Long-polling runs in the background; a bad/placeholder token must not crash the
// HTTP server, but a dead poll must not outlive the process either — see polling.ts.
void keepPolling({
  bot,
  onStart: (info) => {
    console.log(`bot @${info.username} started`);
    void publishBotCommands(bot, db);
  },
  onPollSuccess: () => liveness.recordPollSuccess(),
  log: (line) => console.error(line),
  sleep: (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms)),
  exit: (code) => process.exit(code),
});

// Soft evening-before reminders and the birthday nudges — polled every 5 minutes;
// a failed tick must not crash the server, and a slow tick must not overlap
// itself. The ticks run independently (see createTickScheduler) so a
// failure in one — e.g. the reminder tick throwing — cannot suppress the other;
// previously they were chained with `.then()`, which skipped the birthday tick
// entirely whenever the reminder tick rejected.
const REMINDER_TICK_MS = 5 * 60 * 1000;
// Один загрузчик на весь процесс: у него нет состояния, но и создавать его
// каждые пять минут незачем.
const fetchHolidays = xmlcalendarFetcher();
// У каждого тика свой флаг «идёт» (`createTickScheduler`): медленный пропускает
// свои круги сам, а не держит соседей.
const tickRound = createTickScheduler([
    { name: "reminder", run: () => runReminderTick(db, bot, () => teamNow(config.teamTz), config.publicUrl, config.shiftReminderWidgetEnabled) },
    // Подтверждение смен понедельника (Пт 18:00, Сб днём, Вс каждые 2 ч, Вс 20:00 админам).
    { name: "monday-ack", run: () => runMondayAckTick(db, bot, () => teamNow(config.teamTz), Date.now, config.publicUrl) },
    // В тот же массив: чек-лист уходит с началом смены дежурного, а не по
    // общему часу, поэтому ему нужен тот же пятиминутный тик.
    { name: "checklist", run: () => runChecklistTick(db, bot, config, teamNow(config.teamTz)) },
    { name: "birthday", run: () => runBirthdayNoticeTick(db, bot, teamNow(config.teamTz)) },
    // Календарь праздников — раз в сутки; свой дедуп по дню внутри тика.
    { name: "holidays", run: () => runHolidayTick(db, fetchHolidays, teamNow(config.teamTz)) },
    // Совет про пробелы графика — по тому же вечернему часу, что и напоминания.
    { name: "coverage", run: () => runCoverageAdviceTick(db, bot, teamNow(config.teamTz), config.publicUrl) },
    // В тот же массив, а не своим setInterval: `createTickScheduler`
    // и написан затем, чтобы падение одного тика не гасило соседей.
    {
      name: "handover",
      run: () => runHandoverTick({ db, config, messenger: createHandoverMessenger(bot, db) }, Date.now()),
    },
    // В тот же массив, а не своим setInterval, по той же причине, что и у
    // соседей: заявка, на которую никто не ответил, не должна ждать своего
    // отдельного таймера, чтобы погаснуть, когда её смена уже прошла.
    { name: "swaps", run: () => runSwapExpiryTick(db, bot, teamNow(config.teamTz)) },
    // Выходной без ответа за два дня до слота — админам одно письмо.
    { name: "weekend-nudge", run: () => runWeekendNudgeTick(db, bot, teamNow(config.teamTz), config.publicUrl, config.teamTz) },
    // Больничный без «ОК» дольше четырёх часов — админам одно напоминание.
    // Возраст запроса — момент UTC, поэтому без `teamNow`: время берёт сам тик.
    { name: "sick-approval-remind", run: () => runSickApprovalReminderTick(db, bot) },
    // Закрытие просроченных опросов (и, с Задачи 13, заказов) — тем же
    // пятиминутным тиком, что и остальные: своего таймера не заводит.
    { name: "food", run: () => runFoodTick(db, bot, teamNow(config.teamTz)) },
]);
const reminderTimer = setInterval(tickRound, REMINDER_TICK_MS);

// У короткого опроса к общему пятиминутному тику уже может истечь срок.
const pollInviteRound = createTickScheduler([
  { name: "telegram-poll-invites", run: () => retryTelegramPollInvites(bot, db, config.teamTz) },
]);
const pollInviteTimer = setInterval(pollInviteRound, 10_000);

let flushPending: (() => Promise<void>) | undefined;
const app = createApp({ db, config, bot, liveness, onFlushPending: (flush) => { flushPending = flush; } });

// Serve the built mini app (/app) and admin (/admin) SPAs from this same process.
// This file lives at <repoRoot>/server/src/index.ts, so the repo root is always two
// directories up from here — independent of cwd (npm workspace scripts run with cwd
// set to the workspace dir, e.g. <repoRoot>/server, not the repo root).
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** Путь к собранному фронту от корня репозитория — и проверка, что он собран. */
function distOf(distRelativeToRoot: string): string {
  return resolve(repoRoot, distRelativeToRoot);
}

for (const [mountName, relative] of [
  ["app", "miniapp/dist"],
  ["admin", "admin/dist"],
] as const) {
  const distDir = distOf(relative);
  assertBuilt(mountName, distDir);
  mountSpa(app, mountName, distDir);
}

app.get("/", (c) => c.redirect("/app/"));

const port = Number(process.env.PORT ?? 8080);
if (!Number.isInteger(port) || port <= 0) throw new Error(`Invalid PORT: ${JSON.stringify(process.env.PORT)}`);
// Caddy хранит простаивающее соединение с бэкендом до двух минут. Если Node
// закроет его раньше, запрос в момент закрытия может получить 502.
const server = serve({ fetch: app.fetch, port, serverOptions: { keepAliveTimeout: 125_000 } });
let shuttingDown = false;
const shutdown = () => {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(reminderTimer);
  clearInterval(pollInviteTimer);
  void shutdownSafely({
    bot,
    closeHttp: () =>
      new Promise<void>((resolveShutdown, rejectShutdown) => {
        server.close((error) => {
          if (error) rejectShutdown(error);
          else resolveShutdown();
        });
      }),
    flushPending: () => flushPending?.() ?? Promise.resolve(),
    closeDb: () => sqlite.close(),
    exit: (code) => process.exit(code),
  });
};
process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
console.log(`planer-bot server listening on :${port}`);
