import { describe, it, expect } from "vitest";
import { Bot } from "grammy";
import { createBot, FALLBACK_TEXT } from "./bot";
import { recordApi, stubBotInfo, type SentMessage } from "./testbot";
import { makeTestDb } from "../db/testdb";
import { listRecentAudit } from "../repo/audit";
import { createEmployee, linkTelegramAccount, setBirthDate, setEmployeeAdmin } from "../repo/employees";
import { ensureBirthdayRound, upcomingBirthdays } from "../birthdays/birthday-service";
import { getCollection, updateCollection } from "../collections/collection-service";
import { linkPendingFor } from "../repo/link-pending";
import { runBirthdayNoticeTick } from "../birthdays/birthday-notice";
import { listBugReports, openBugPrompt } from "../bugs/bug-service";
import { testConfig } from "../test-config";
import { teamNow } from "../util/team-time";
import type { Db } from "../db/client";

/**
 * Ссылка на сбор, присланная боту в личку.
 *
 * Даты считаются от настоящего «сегодня»: бот берёт его из `teamNow`, и
 * зашитая в тест дата сделала бы тест сезонным.
 */
const config = testConfig();
const TODAY = teamNow(config.teamTz).date;

/** `YYYY-MM-DD` через `days` дней от `iso`. Своя арифметика, не из `shared`:
 *  тест, считающий ожидаемое той же функцией, что и код, пройдёт на любой. */
function plusDays(iso: string, days: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * «MM-DD» дня рождения через `days` дней.
 *
 * 29 февраля не обходится, и это осознанно: сдвиг здесь как раз и ломал бы
 * тест. Дата берётся арифметикой от «сегодня», поэтому «02-29» получается
 * только в високосном году — а в нём `daysUntilBirthday("02-29", …)` честно
 * отдаёт те же `days`, и ожидание в тесте сходится. Сдвинув её на «03-01», мы
 * получили бы день рождения через `days + 1`, и 22 февраля 2028 года тест
 * покраснел бы на верной реализации.
 */
function birthDateIn(days: number): string {
  return plusDays(TODAY, days).slice(5);
}

/** `tg` — он же invite-токен: 333 намеренно НЕ в `ADMIN_TELEGRAM_IDS` (там 111). */
function person(db: Db, name: string, tg: number, birthDate: string | null, isAdmin = false): number {
  const employee = createEmployee(db, { displayName: name, inviteToken: `inv-${tg}` });
  linkTelegramAccount(db, `inv-${tg}`, tg);
  if (birthDate) setBirthDate(db, employee.id, birthDate);
  if (isAdmin) setEmployeeAdmin(db, employee.id, true);
  return employee.id;
}

function stage() {
  const db: Db = makeTestDb();
  const bot = stubBotInfo(createBot({ db, config }), { id: 1, first_name: "P", username: "p_bot" });
  return { db, bot, api: recordApi(bot) };
}

function buttonsOf(message: SentMessage): string[] {
  return (message.reply_markup?.inline_keyboard ?? []).flat().map((b) => b.text);
}

let updateId = 1;

/** Обычное текстовое сообщение боту в личку. `replyTo` — свайп-реплай на
 *  конкретное сообщение бота: так Telegram помечает ответ на вопрос про баг. */
async function say(bot: Bot, from: number, text: string, replyTo?: number) {
  await bot.handleUpdate({
    update_id: updateId++,
    message: {
      message_id: updateId,
      date: Math.floor(Date.now() / 1000),
      chat: { id: from, type: "private" },
      from: { id: from, is_bot: false, first_name: "T" },
      text,
      ...(replyTo === undefined ? {} : { reply_to_message: { message_id: replyTo } }),
    },
  } as never);
}

/** Нажатие inline-кнопки. */
async function tap(bot: Bot, from: number, data: string) {
  await bot.handleUpdate({
    update_id: updateId++,
    callback_query: {
      id: String(updateId),
      from: { id: from, is_bot: false, first_name: "T" },
      chat_instance: "1",
      data,
      message: {
        message_id: updateId,
        date: Math.floor(Date.now() / 1000),
        chat: { id: from, type: "private" },
        from: { id: 1, is_bot: true, first_name: "P" },
        text: "…",
      },
    },
  } as never);
}

describe("ссылка на сбор, присланная боту в личку", () => {
  it("тап под вопросом, пролежавшим до после праздника, не заводит сбор следующего года", async () => {
    const { db, bot, api } = stage();
    const mark = person(db, "Марк", 1, birthDateIn(7));
    person(db, "Игорь", 222, null, true);
    ensureBirthdayRound(db, mark, TODAY);

    await say(bot, 222, "https://example.com/sbor");
    const question = api.sent.filter((m) => m.chat_id === 222).at(-1)!;
    const markData = (question.reply_markup?.inline_keyboard ?? []).flat()
      .map((b) => (b as { callback_data?: string }).callback_data)
      .find((d) => d?.startsWith(`collection:link:${mark}`))!;
    // Праздник прошёл, пока вопрос висел: у Марка больше нет ждущего сбора.
    setBirthDate(db, mark, birthDateIn(-3));

    await tap(bot, 222, markData);

    expect(api.answers.at(-1)).toBe("Этот сбор уже не ждёт ссылку — пришли её ещё раз");
  });

  it("тап под старым вопросом не привязывает ссылку, присланную позже", async () => {
    // Одна отложенная ссылка на админа, а кнопка несла только id именинника:
    // прислал A, потом B — тап «Марк» под вопросом про A молча привязывал B.
    const { db, bot, api } = stage();
    const mark = person(db, "Марк", 1, birthDateIn(7));
    person(db, "Игорь", 222, null, true);
    const round = ensureBirthdayRound(db, mark, TODAY)!;

    await say(bot, 222, "https://example.com/first");
    const firstQuestion = api.sent.filter((m) => m.chat_id === 222).at(-1)!;
    const firstMarkData = (firstQuestion.reply_markup?.inline_keyboard ?? []).flat()
      .map((b) => (b as { callback_data?: string }).callback_data)
      .find((d) => d?.startsWith(`collection:link:${mark}`))!;
    await say(bot, 222, "https://example.com/second");

    await tap(bot, 222, firstMarkData);

    expect(getCollection(db, round.id)!.collectUrl).toBeNull();
    expect(api.answers.at(-1)).toBe("Эту ссылку ты уже заменил — выбери под последним вопросом");
  });

  /**
   * С 2026-09-04 бот спрашивает и при единственном ждущем сборе: та же ссылка
   * может быть просьбой про QR-код, и молчаливая привязка подменила бы сбор.
   * Тап — часть сценария, а не обход теста.
   */
  it("привязывается к единственному ждущему дню рождения после тапа и подтверждается текстом письма", async () => {
    const { db, bot, api } = stage();
    const mark = person(db, "Марк", 1, birthDateIn(7));
    person(db, "Игорь", 222, null, true);
    // Автоотправку гасим заранее: раунд заводится уже вооружённым, и без этого
    // «пришла ссылка — вооружилось» было бы зелено и на реализации, которая
    // ничего не вооружает. Тот же приём, что в `link-capture.test.ts`.
    const round = ensureBirthdayRound(db, mark, TODAY)!;
    updateCollection(db, round.id, { autoSendOn: null });

    await say(bot, 222, "https://example.com/sbor");
    expect(buttonsOf(api.sent.find((m) => m.chat_id === 222)!)).toEqual(["Марк", "Просто QR-код"]);
    await tap(bot, 222, `collection:link:${mark}`);

    const birthday = upcomingBirthdays(db, TODAY).find((b) => b.displayName === "Марк")!;
    expect(birthday.campaign?.collectUrl).toBe("https://example.com/sbor");
    // Семь минус три: день считается от праздника, а не «через столько-то от сегодня».
    expect(birthday.campaign?.autoSendOn).toBe(plusDays(TODAY, 4));

    // Последнее, а не первое сообщение: первым был вопрос «К какому сбору?».
    const reply = api.sent.filter((m) => m.chat_id === 222).at(-1)!;
    expect(reply.text).toContain("Марк");
    expect(reply.text).toContain("Сбор на подарок");
    expect(buttonsOf(reply)).toContain("🚫 Не рассылать сам");
  });

  it("не-админу сбор не предлагает: ни вопроса, ни привязки", async () => {
    const { db, bot, api } = stage();
    person(db, "Марк", 1, birthDateIn(7));
    person(db, "Аня", 333, null);

    await say(bot, 333, "https://example.com/sbor");

    expect(api.sent).toHaveLength(0);
    expect(upcomingBirthdays(db, TODAY).every((b) => b.campaign === null)).toBe(true);
  });

  it("не спрашивает про сбор, когда ждущих нет", async () => {
    const { db, bot, api } = stage();
    person(db, "Игорь", 222, null, true);

    await say(bot, 222, "https://example.com/sbor");

    expect(api.sent).toHaveLength(0);
  });

  it("на текст без ссылки отвечает подсказкой, а не привязкой к сбору", async () => {
    // Раньше бот на такой текст молчал вовсе; теперь отвечает FALLBACK_TEXT
    // (см. text-fallback.test.ts) — здесь важно, что это не задевает логику
    // ссылок на сбор.
    const { db, bot, api } = stage();
    person(db, "Марк", 1, birthDateIn(7));
    person(db, "Игорь", 222, null, true);

    await say(bot, 222, "сделал сбор, скину позже");

    expect(api.sent).toHaveLength(1);
    expect(api.sent[0]!.text).toBe(FALLBACK_TEXT);
  });

  it("не даёт имениннику привязать ссылку к сбору на самого себя", async () => {
    const { db, bot, api } = stage();
    person(db, "Марк", 222, birthDateIn(7), true);

    await say(bot, 222, "https://example.com/sbor");

    expect(api.sent).toHaveLength(0);
    expect(upcomingBirthdays(db, TODAY).every((b) => b.campaign === null)).toBe(true);
  });

  it("говорит остальным админам, что ссылка появилась, и молчит имениннику", async () => {
    const { db, bot, api } = stage();
    const mark = person(db, "Марк", 1, birthDateIn(7));
    person(db, "Игорь", 222, null, true);
    person(db, "Аня", 444, null, true);

    await say(bot, 222, "https://example.com/sbor");
    await tap(bot, 222, `collection:link:${mark}`);

    const toAnya = api.sent.find((m) => m.chat_id === 444)!;
    expect(toAnya.text).toContain("Игорь");
    expect(toAnya.text).toContain("делать ничего не надо");
    expect(api.sent.filter((m) => m.chat_id === 1)).toHaveLength(0);
  });

  it("спрашивает, к какому сбору, когда ждущих несколько, и привязывает после тапа", async () => {
    const { db, bot, api } = stage();
    const mark = person(db, "Марк", 1, birthDateIn(7));
    person(db, "Аня", 444, birthDateIn(10));
    const igor = person(db, "Игорь", 222, null, true);

    await say(bot, 222, "https://example.com/sbor");

    const ask = api.sent.find((m) => m.chat_id === 222)!;
    expect(ask.text).toContain("К какому сбору эта ссылка?");
    expect(buttonsOf(ask)).toEqual(["Марк", "Аня", "Просто QR-код"]);
    // Ссылка ждёт ответа, а не лежит в `callback_data`: в 64 байта она не влезает.
    expect(linkPendingFor(db, igor)).toBe("https://example.com/sbor");
    // Просмотр кандидатов не пишет: раунда нет, пока привязки не было.
    expect(upcomingBirthdays(db, TODAY).every((b) => b.campaign === null)).toBe(true);

    await tap(bot, 222, `collection:link:${mark}`);

    const birthday = upcomingBirthdays(db, TODAY).find((b) => b.displayName === "Марк")!;
    expect(birthday.campaign?.collectUrl).toBe("https://example.com/sbor");
  });

  it("не подменяет молча готовую ссылку — спрашивает, помечает это заменой и подменяет после тапа", async () => {
    const { db, bot, api } = stage();
    const mark = person(db, "Марк", 1, birthDateIn(7));
    person(db, "Игорь", 222, null, true);
    const round = ensureBirthdayRound(db, mark, TODAY)!;
    updateCollection(db, round.id, { collectUrl: "https://example.com/staraya" });

    await say(bot, 222, "https://example.com/novaya");

    const ask = api.sent.find((m) => m.chat_id === 222)!;
    expect(buttonsOf(ask)).toEqual(["Марк · заменить ссылку", "Просто QR-код"]);
    const birthday = upcomingBirthdays(db, TODAY).find((b) => b.displayName === "Марк")!;
    expect(birthday.campaign?.collectUrl).toBe("https://example.com/staraya");

    await tap(bot, 222, `collection:link:${mark}`);

    expect(getCollection(db, round.id)?.collectUrl).toBe("https://example.com/novaya");
  });
});

describe("несколько кандидатов — кнопка снаружи окна ожидания", () => {
  it("окна ожидания нет — бот честно просит прислать ссылку заново", async () => {
    const { db, bot, api } = stage();
    const mark = person(db, "Марк", 1, birthDateIn(7));
    person(db, "Игорь", 222, null, true);

    await tap(bot, 222, `collection:link:${mark}`);

    expect(api.sent.at(-1)!.text).toContain("Пришли ссылку ещё раз");
  });

  it("не даёт работнику выбрать сбор чужой кнопкой", async () => {
    const { db, bot, api } = stage();
    const mark = person(db, "Марк", 1, birthDateIn(7));
    person(db, "Аня", 333, null);

    await tap(bot, 333, `collection:link:${mark}`);

    expect(api.answers.join(" ")).toContain("админ");
    expect(getCollection(db, 1)).toBeNull();
  });
});

describe("жалоба на бота, внутри которой есть ссылка", () => {
  /**
   * Регресс из ревью. Ссылка на сломанный экран — самое обычное содержимое
   * жалобы, и до правки она уезжала в чужой сбор: ветка про сбор стояла выше
   * багрепорта и забирала сообщение себе вместе с `return`. Жалоба исчезала
   * без следа, а команде через три дня уходило письмо со ссылкой на мини-апп.
   *
   * Окно открывается напрямую, а не кнопкой «🐞 Баг»: `recordApi` отдаёт на
   * `sendMessage` пустой результат, и `startBugReport` не получил бы
   * `message_id` для `promptMessageId` (в базе он `NOT NULL`).
   */
  it("остаётся жалобой: у автора открыт вопрос про баг", async () => {
    const { db, bot, api } = stage();
    person(db, "Марк", 1, birthDateIn(7));
    const igor = person(db, "Игорь", 222, null, true);
    openBugPrompt(db, igor, 42, new Date());

    await say(bot, 222, "не открывается https://example.com/app/?screen=sick");

    expect(listBugReports(db, "all").map((r) => r.report.text))
      .toEqual(["не открывается https://example.com/app/?screen=sick"]);
    expect(upcomingBirthdays(db, TODAY).every((b) => b.campaign === null)).toBe(true);
    expect(api.sent.some((m) => String(m.text).includes("Принял ссылку"))).toBe(false);
  });

  it("реплай на вопрос про баг сильнее возраста окна", async () => {
    const { db, bot } = stage();
    person(db, "Марк", 1, birthDateIn(7));
    const igor = person(db, "Игорь", 222, null, true);
    openBugPrompt(db, igor, 42, new Date(Date.now() - 16 * 60_000));

    await say(bot, 222, "сломалось https://example.com/app/", 42);

    expect(listBugReports(db, "all")).toHaveLength(1);
    expect(upcomingBirthdays(db, TODAY).every((b) => b.campaign === null)).toBe(true);
  });

  it("протухшее окно ссылку не съедает — привязка работает как обычно", async () => {
    // Обратная сторона правки: «есть окно — молчим» заперло бы ссылку навсегда
    // у каждого, кто когда-то нажал «🐞 Баг» и не дописал.
    const { db, bot } = stage();
    const mark = person(db, "Марк", 1, birthDateIn(7));
    const igor = person(db, "Игорь", 222, null, true);
    openBugPrompt(db, igor, 42, new Date(Date.now() - 16 * 60_000));

    await say(bot, 222, "https://example.com/sbor");
    await tap(bot, 222, `collection:link:${mark}`);

    const birthday = upcomingBirthdays(db, TODAY).find((b) => b.displayName === "Марк")!;
    expect(birthday.campaign?.collectUrl).toBe("https://example.com/sbor");
    expect(listBugReports(db, "all")).toHaveLength(0);
  });
});

describe("кнопки под подтверждением", () => {
  /** Привязать ссылку и вернуть готовый раунд — общее начало трёх тестов. */
  async function withLink(db: Db, bot: Bot) {
    const mark = person(db, "Марк", 1, birthDateIn(7));
    person(db, "Игорь", 222, null, true);
    await say(bot, 222, "https://example.com/sbor");
    await tap(bot, 222, `collection:link:${mark}`);
    return upcomingBirthdays(db, TODAY).find((b) => b.displayName === "Марк")!.campaign!;
  }

  it("«не рассылать сам» гасит автоотправку, но ссылку и сбор оставляет", async () => {
    const { db, bot, api } = stage();
    const round = await withLink(db, bot);

    await tap(bot, 222, `collection:autooff:${round.id}`);

    const after = getCollection(db, round.id)!;
    expect(after.autoSendOn).toBeNull();
    expect(after.collectUrl).toBe("https://example.com/sbor");
    expect(api.sent.at(-1)!.text).toContain("Не разошлю сам");
  });

  // Автоотправка — письмо всей команде в назначенный день. Её выключение или
  // перенос из бота не оставлял следа: ни строки в журнале, ни слова другим
  // админам, которые могли рассчитывать на рассылку.
  it("выключение из бота — строка журнала и одна строка другим админам, нажавшему — нет", async () => {
    const { db, bot, api } = stage();
    const round = await withLink(db, bot);
    person(db, "Аня", 444, null, true);
    const before = api.sent.length;

    await tap(bot, 222, `collection:autooff:${round.id}`);

    const row = listRecentAudit(db, 20).find((r) => r.type === "collection_updated");
    expect(row).toBeDefined();
    expect((row!.payload as { autoSendOn?: unknown }).autoSendOn).toBeNull();
    const after = api.sent.slice(before);
    expect(after.some((m) => m.chat_id === 444 && m.text.includes("Автоотправка"))).toBe(true);
    expect(after.filter((m) => m.chat_id === 222 && m.text.includes("Автоотправка"))).toHaveLength(0);
  });

  // Кнопка под подтверждением живёт в чате вечно: второй тап или тап после
  // рассылки слал админам ложное «Автоотправка выключена» и писал журнал о
  // перемене, которой не было.
  it("два тапа «не рассылать» подряд — одно письмо админам и одна строка журнала", async () => {
    const { db, bot, api } = stage();
    const round = await withLink(db, bot);
    person(db, "Аня", 444, null, true);
    const before = api.sent.length;

    await tap(bot, 222, `collection:autooff:${round.id}`);
    await tap(bot, 222, `collection:autooff:${round.id}`);

    const rows = listRecentAudit(db, 50).filter((r) => r.type === "collection_updated");
    expect(rows).toHaveLength(1);
    const toAnya = api.sent.slice(before).filter((m) => m.chat_id === 444 && m.text.includes("Автоотправка"));
    expect(toAnya).toHaveLength(1);
    expect(api.answers.at(-1)).toBe("Автоотправка уже выключена.");
  });

  it("«не рассылать» под разосланным сбором — тот же ответ, что у «другого дня», без журнала и писем", async () => {
    const { db, bot, api } = stage();
    const round = await withLink(db, bot);
    person(db, "Аня", 444, null, true);
    // День автоотправки оставлен: проверка разосланности не должна держаться
    // на пустом поле.
    db.run(`update collections set send_count = 1 where id = ${round.id}` as never);
    const before = api.sent.length;

    await tap(bot, 222, `collection:autooff:${round.id}`);

    expect(api.answers.at(-1)).toBe("Сбор уже разослан — второй раз бот не шлёт");
    expect(listRecentAudit(db, 50).filter((r) => r.type === "collection_updated")).toHaveLength(0);
    expect(api.sent.slice(before).filter((m) => m.chat_id === 444)).toHaveLength(0);
  });

  it("«не рассылать» под закрытым сбором — тот же ответ, что у «другого дня», без журнала и писем", async () => {
    const { db, bot, api } = stage();
    const round = await withLink(db, bot);
    person(db, "Аня", 444, null, true);
    db.run(`update collections set closed_at = 1 where id = ${round.id}` as never);
    const before = api.sent.length;

    await tap(bot, 222, `collection:autooff:${round.id}`);

    expect(api.answers.at(-1)).toBe("Сбор закрыт или праздник прошёл");
    expect(listRecentAudit(db, 50).filter((r) => r.type === "collection_updated")).toHaveLength(0);
    expect(api.sent.slice(before).filter((m) => m.chat_id === 444)).toHaveLength(0);
  });

  it("перенос из бота — тоже в журнал", async () => {
    const { db, bot } = stage();
    const round = await withLink(db, bot);

    await tap(bot, 222, `collection:autoday:${round.id}:1`);

    const row = listRecentAudit(db, 20).find((r) => r.type === "collection_updated");
    expect((row?.payload as { autoSendOn?: unknown } | undefined)?.autoSendOn).toBeTypeOf("string");
  });

  it("«другой день» показывает варианты", async () => {
    const { db, bot, api } = stage();
    const round = await withLink(db, bot);

    await tap(bot, 222, `collection:autoday:${round.id}`);

    expect(buttonsOf(api.sent.at(-1)!)).toEqual(
      expect.arrayContaining(["за 5 дней", "за 3 дня", "за 1 день", "в день ДР"]),
    );
  });

  it("выбранное опережение переставляет день", async () => {
    const { db, bot } = stage();
    const round = await withLink(db, bot);

    await tap(bot, 222, `collection:autoday:${round.id}:5`);

    // ДР через 7 дней, опережение 5 → через два дня от сегодня.
    expect(getCollection(db, round.id)!.autoSendOn).toBe(plusDays(TODAY, 2));
  });

  it("разосланному сбору новый день не ставит и не обещает рассылку, которой не будет", async () => {
    // Тик пропускает разосланный раунд (`sendCount > 0`), а бот отвечал
    // «Бот разошлёт команде …» — обещание, которое не исполнится никогда.
    const { db, bot, api } = stage();
    const round = await withLink(db, bot);
    db.run(`update collections set send_count = 1, auto_send_on = null where id = ${round.id}` as never);

    await tap(bot, 222, `collection:autoday:${round.id}:5`);

    expect(getCollection(db, round.id)!.autoSendOn).toBeNull();
    expect(api.answers.at(-1)).toBe("Сбор уже разослан — второй раз бот не шлёт");
  });

  it("закрытому сбору новый день не ставит", async () => {
    const { db, bot, api } = stage();
    const round = await withLink(db, bot);
    db.run(`update collections set closed_at = 1, auto_send_on = null where id = ${round.id}` as never);

    await tap(bot, 222, `collection:autoday:${round.id}:5`);

    expect(getCollection(db, round.id)!.autoSendOn).toBeNull();
    expect(api.answers.at(-1)).toBe("Сбор закрыт или праздник прошёл");
  });

  it("«в день ДР» ставит сам праздник", async () => {
    const { db, bot } = stage();
    const round = await withLink(db, bot);

    await tap(bot, 222, `collection:autoday:${round.id}:0`);

    expect(getCollection(db, round.id)!.autoSendOn).toBe(plusDays(TODAY, 7));
  });

  it("не даёт работнику выключить чужую автоотправку", async () => {
    const { db, bot, api } = stage();
    const round = await withLink(db, bot);
    person(db, "Аня", 333, null);

    await tap(bot, 333, `collection:autooff:${round.id}`);

    expect(getCollection(db, round.id)!.autoSendOn).not.toBeNull();
    expect(api.answers.join(" ")).toContain("админ");
  });

  /**
   * У «другого дня» защита та же, что у «не рассылать сам», и цена ошибки та
   * же: кнопка живёт в чате вечно, а день автоотправки — это день, когда бот
   * напишет всей команде. Проверяются обе половины: и вопрос «за сколько
   * дней», и выбранный ответ, — у них разные обработчики.
   */
  it("не даёт работнику открыть выбор дня автоотправки", async () => {
    const { db, bot, api } = stage();
    const round = await withLink(db, bot);
    person(db, "Аня", 333, null);

    await tap(bot, 333, `collection:autoday:${round.id}`);

    expect(api.sent.some((m) => m.text.includes("За сколько дней"))).toBe(false);
    expect(api.answers.join(" ")).toContain("админ");
  });

  it("не даёт работнику переставить день автоотправки", async () => {
    const { db, bot, api } = stage();
    const round = await withLink(db, bot);
    person(db, "Аня", 333, null);
    const before = getCollection(db, round.id)!.autoSendOn;

    await tap(bot, 333, `collection:autoday:${round.id}:0`);

    expect(getCollection(db, round.id)!.autoSendOn).toBe(before);
    expect(api.answers.join(" ")).toContain("админ");
  });

  /**
   * Сквозной тест поверх брифа: «выключил, значит бот молчит» — единственный
   * инвариант, ради которого правило «бот не пишет команде сам» вообще можно
   * отменять. Проверка `autoSendOn === null` доказывает поле в базе, а не
   * поведение — здесь доказывается письмами, которых не было.
   *
   * Аня — рядовой работник, а не админ: ей адресована сама автоотправка
   * (`recipientsOf` минус именинник), и админский нудж про день рождения её
   * не заденет, поэтому любое письмо, дошедшее ей после тика, однозначно
   * говорит об одном — автоотправка всё-таки сработала.
   */
  it("«не рассылать сам» доказан тиком: в день автоотправки команде ничего не уходит", async () => {
    const { db, bot, api } = stage();
    const round = await withLink(db, bot);
    person(db, "Аня", 555, null);

    await tap(bot, 222, `collection:autooff:${round.id}`);

    // ДР через 7 дней, автоотправка по умолчанию — за три дня до него.
    await runBirthdayNoticeTick(db, bot, { date: plusDays(TODAY, 4), time: "10:00" });

    expect(api.sent.some((m) => m.chat_id === 555)).toBe(false);
  });

  it("смена и выключение автоотправки молчат админу-имениннику, но пишут третьему админу", async () => {
    const { db, bot, api } = stage();
    const mark = person(db, "Марк", 1, birthDateIn(7), true);
    person(db, "Игорь", 222, null, true);
    person(db, "Аня", 444, null, true);
    await say(bot, 222, "https://example.com/sbor");
    await tap(bot, 222, `collection:link:${mark}`);
    const round = upcomingBirthdays(db, TODAY).find((b) => b.displayName === "Марк")!.campaign!;
    const before = api.sent.length;

    await tap(bot, 222, `collection:autoday:${round.id}:1`);
    await tap(bot, 222, `collection:autooff:${round.id}`);

    const after = api.sent.slice(before);
    expect(after.filter((m) => m.chat_id === 1)).toHaveLength(0);
    expect(after.filter((m) => m.chat_id === 444 && m.text.includes("Автоотправка"))).toHaveLength(2);
  });

  it("админу-имениннику нельзя выключить или перенести сбор на самого себя", async () => {
    const { db, bot, api } = stage();
    const mark = person(db, "Марк", 1, birthDateIn(7), true);
    person(db, "Игорь", 222, null, true);
    await say(bot, 222, "https://example.com/sbor");
    await tap(bot, 222, `collection:link:${mark}`);
    const round = upcomingBirthdays(db, TODAY).find((b) => b.displayName === "Марк")!.campaign!;
    const beforeDay = getCollection(db, round.id)!.autoSendOn;

    await tap(bot, 1, `collection:autoday:${round.id}:1`);
    expect(getCollection(db, round.id)!.autoSendOn).toBe(beforeDay);
    expect(api.answers.at(-1)).toBe("Сбор не найден");

    await tap(bot, 1, `collection:autooff:${round.id}`);
    expect(getCollection(db, round.id)!.autoSendOn).toBe(beforeDay);
    expect(api.answers.at(-1)).toBe("Сбор не найден");
  });
});
