import { describe, it, expect } from "vitest";
import {
  autoSendDateFor,
  autoSendLabel,
  collectionMessage,
  outgoingCollectionMessage,
  collectionStatus,
  collectionTitle,
  compareCollections,
  formatDayMonth,
  formatMoney,
  isCollectionActive,
  isCollectionOverdue,
  recipientsPhrase,
  type CollectionShape,
  type CollectionSortable,
} from "./collection";

/** Общий сбор без единой даты — от него отталкиваются все случаи ниже. */
function shape(patch: Partial<CollectionShape> = {}): CollectionShape {
  return {
    kind: "custom",
    employeeId: null,
    celebratedOn: null,
    title: "Кофемашина",
    eventDate: null,
    deadline: null,
    amountPerPerson: null,
    totalGoal: null,
    collectUrl: null,
    closedAt: null,
    sendCount: 0,
    ...patch,
  };
}

describe("collectionStatus", () => {
  it("без ссылки — pending", () => {
    expect(collectionStatus({ collectUrl: null, sendCount: 0 })).toBe("pending");
  });

  it("со ссылкой, но не разослан — ready", () => {
    expect(collectionStatus({ collectUrl: "https://x", sendCount: 0 })).toBe("ready");
  });

  it("разослан хотя бы раз — sent, и это важнее ссылки", () => {
    expect(collectionStatus({ collectUrl: "https://x", sendCount: 1 })).toBe("sent");
    // Ссылку могли убрать после рассылки — «разослано» от этого не отменяется.
    expect(collectionStatus({ collectUrl: null, sendCount: 2 })).toBe("sent");
  });
});

describe("isCollectionActive", () => {
  it("закрытый руками неактивен, даже если все даты в будущем", () => {
    const closed = shape({ closedAt: "2026-08-09T10:00:00Z", deadline: "2026-12-31" });
    expect(isCollectionActive(closed, "2026-08-10")).toBe(false);
    // Тот же сбор без closedAt активен — иначе тест прошёл бы при любой реализации.
    expect(isCollectionActive({ ...closed, closedAt: null }, "2026-08-10")).toBe(true);
  });

  it("дедлайн главнее даты события — просроченный остаётся активным до закрытия", () => {
    const c = shape({ deadline: "2026-08-09", eventDate: "2026-12-31" });
    expect(isCollectionActive(c, "2026-08-10")).toBe(true);
    expect(isCollectionActive({ ...c, deadline: "2026-08-10" }, "2026-08-10")).toBe(true);
  });

  it("без дедлайна сбор без closedAt остаётся активным и после даты события", () => {
    const c = shape({ eventDate: "2026-08-10" });
    expect(isCollectionActive(c, "2026-08-10")).toBe(true);
    expect(isCollectionActive(c, "2026-08-11")).toBe(true);
  });

  it("у дня рождения сбор жив до явного закрытия", () => {
    const c = shape({ kind: "birthday", employeeId: 7, title: null, celebratedOn: "2026-08-10" });
    expect(isCollectionActive(c, "2026-08-10")).toBe(true);
    expect(isCollectionActive(c, "2026-08-11")).toBe(true);
  });

  it("сбор без единой даты висит, пока его не закроют", () => {
    expect(isCollectionActive(shape(), "2099-01-01")).toBe(true);
  });

  it("isCollectionOverdue определяет просрочку только для открытого сбора", () => {
    expect(isCollectionOverdue(shape({ deadline: "2026-08-09", eventDate: "2026-12-31" }), "2026-08-10")).toBe(true);
    expect(isCollectionOverdue(shape({ deadline: "2026-08-10" }), "2026-08-10")).toBe(false);
    expect(isCollectionOverdue(shape({ deadline: "2026-08-09", closedAt: new Date("2026-08-10") }), "2026-08-10")).toBe(false);
    expect(isCollectionOverdue(shape({ kind: "birthday", employeeId: 7, title: null, celebratedOn: "2026-08-09" }), "2026-08-10")).toBe(true);
  });
});

describe("formatMoney", () => {
  // Разделитель разрядов записан escape-последовательностью намеренно: литеральный
  // U+00A0 в исходнике неотличим от обычного пробела глазами, и ровно так он сюда
  // однажды и попал — тест и реализация были неправы одинаково и потому зелены.
  it("разделяет разряды неразрывным пробелом", () => {
    expect(formatMoney(25000)).toBe("25 000 ₽");
    expect(formatMoney(1000)).toBe("1 000 ₽");
    expect(formatMoney(500)).toBe("500 ₽");
    expect(formatMoney(1234567)).toBe("1 234 567 ₽");
  });

  it("не показывает копеек", () => {
    expect(formatMoney(999.6)).toBe("1 000 ₽");
  });

  it("не пропускает обычный пробел вместо неразрывного", () => {
    // Прямая проверка того самого дефекта: строка не должна содержать 0x20 вовсе.
    expect(formatMoney(25000)).not.toContain(" ");
    expect(formatMoney(25000).codePointAt(2)).toBe(0x00a0);
  });
});

describe("formatDayMonth", () => {
  it("«22 августа» — родительный падеж, без года", () => {
    expect(formatDayMonth("2026-08-22")).toBe("22 августа");
    expect(formatDayMonth("2026-01-01")).toBe("1 января");
  });

  it("непонятную строку отдаёт как есть — врать не о чем", () => {
    expect(formatDayMonth("не дата")).toBe("не дата");
    expect(formatDayMonth("2026-13-01")).toBe("2026-13-01");
  });

  it("несуществующий день месяца — не дата", () => {
    expect(formatDayMonth("2026-02-30")).toBe("2026-02-30");
    expect(formatDayMonth("2026-04-31")).toBe("2026-04-31");
    // А настоящие даты тех же месяцев по-прежнему читаются — иначе тест прошёл бы
    // и на функции, которая отвергает вообще всё.
    expect(formatDayMonth("2026-02-28")).toBe("28 февраля");
    expect(formatDayMonth("2026-04-30")).toBe("30 апреля");
  });
});

describe("collectionTitle", () => {
  it("у кастомного сбора — его повод", () => {
    expect(collectionTitle({ kind: "custom", title: "Кофемашина" }, null)).toBe("Кофемашина");
    expect(collectionTitle({ kind: "custom", title: "Свадьба" }, "Пётр Иванов")).toBe("Свадьба");
  });

  it("у дня рождения — имя в именительном через тире", () => {
    expect(collectionTitle({ kind: "birthday", title: null }, "Пётр Иванов")).toBe("День рождения — Пётр Иванов");
  });

  it("у дня рождения без имени не падает", () => {
    expect(collectionTitle({ kind: "birthday", title: null }, null)).toBe("День рождения");
  });
});

describe("collectionMessage", () => {
  const wedding = {
    kind: "custom" as const,
    title: "Свадьба",
    personName: "Пётр Иванов",
    birthDateLabel: null,
    eventDate: "2026-08-22",
    deadline: "2026-08-15",
    amountPerPerson: 1000,
    totalGoal: 25000,
    collectUrl: "https://example.test/c/1",
  };

  it("собирает первое сообщение из заполненных полей", () => {
    expect(collectionMessage(wedding, "first")).toBe(
      [
        "🎁 Свадьба — Пётр Иванов, 22 августа",
        "",
        "Скидываемся по 1 000 ₽, нужно 25 000 ₽",
        "Скиньтесь до 15 августа.",
        "",
        "Сбор: https://example.test/c/1",
        "",
        "Ссылка всегда есть в мини-приложении, раздел «Сборы».",
      ].join("\n"),
    );
  });

  it("общий сбор без виновника — другой значок и без имени", () => {
    const text = collectionMessage(
      { ...wedding, title: "Кофемашина в офис", personName: null, eventDate: null, deadline: null, totalGoal: null },
      "first",
    );
    expect(text.split("\n")[0]).toBe("💰 Кофемашина в офис");
    expect(text).toContain("Скидываемся по 1 000 ₽");
    expect(text).not.toContain("нужно");
    expect(text).not.toContain("Скиньтесь до");
    // Форма письма закрепляется целиком: `toContain` не видит ни лишней пустой
    // строки, ни пропавшей, а именно на этом спека разошлась с кодом.
    expect(text).toBe(
      [
        "💰 Кофемашина в офис",
        "",
        "Скидываемся по 1 000 ₽",
        "",
        "Сбор: https://example.test/c/1",
        "",
        "Ссылка всегда есть в мини-приложении, раздел «Сборы».",
      ].join("\n"),
    );
  });

  it("дожим отличается только первой строкой", () => {
    const first = collectionMessage(wedding, "first").split("\n");
    const again = collectionMessage(wedding, "reminder").split("\n");
    expect(again[0]).toBe("⏰ Напоминаю про сбор: Свадьба — Пётр Иванов, 22 августа");
    expect(again.slice(1)).toEqual(first.slice(1));
  });

  it("одна только цель пишется с большой буквы", () => {
    const text = collectionMessage({ ...wedding, amountPerPerson: null }, "first");
    expect(text).toContain("Нужно 25 000 ₽");
    expect(text).not.toContain("Скидываемся");
  });

  it("пустой сбор — одна строка заголовка и ничего лишнего", () => {
    const text = collectionMessage(
      { kind: "custom", title: "Просто сбор", personName: null, birthDateLabel: null, eventDate: null, deadline: null, amountPerPerson: null, totalGoal: null, collectUrl: null },
      "first",
    );
    expect(text).toBe("💰 Просто сбор");
  });

  it("день рождения сохраняет текст, который он уже утвердил, слово в слово", () => {
    const text = collectionMessage(
      {
        kind: "birthday", title: null, personName: "Пётр Иванов", birthDateLabel: "08-05",
        eventDate: "2026-08-05", deadline: null, amountPerPerson: null, totalGoal: null,
        collectUrl: "https://example.test/c/1",
      },
      "first",
    );
    expect(text).toBe("🎂 Пётр Иванов празднует день рождения 5 августа.\n\nСбор на подарок: https://example.test/c/1");
  });

  it("день рождения без ссылки — одна строка, и суммы в него не лезут", () => {
    const text = collectionMessage(
      {
        kind: "birthday", title: null, personName: "Пётр Иванов", birthDateLabel: "08-05",
        eventDate: null, deadline: "2026-08-04", amountPerPerson: 1000, totalGoal: null, collectUrl: null,
      },
      "first",
    );
    expect(text).toBe("🎂 Пётр Иванов празднует день рождения 5 августа.");
  });

  it("день рождения без даты в карточке — без двойного пробела и пробела перед точкой", () => {
    // Тип допускает null, и конструктор может собрать такой вход и с живыми
    // данными — например, пока карточка работника ещё не заполнена целиком.
    const text = collectionMessage(
      {
        kind: "birthday", title: null, personName: "Пётр Иванов", birthDateLabel: null,
        eventDate: null, deadline: null, amountPerPerson: null, totalGoal: null, collectUrl: null,
      },
      "first",
    );
    expect(text).toBe("🎂 Пётр Иванов празднует день рождения.");
  });
});

describe("recipientsPhrase", () => {
  it("склоняет «коллеге/коллегам», включая 11 и 21", () => {
    expect(recipientsPhrase(0)).toBe("0 коллегам");
    expect(recipientsPhrase(1)).toBe("1 коллеге");
    expect(recipientsPhrase(2)).toBe("2 коллегам");
    expect(recipientsPhrase(11)).toBe("11 коллегам");
    expect(recipientsPhrase(21)).toBe("21 коллеге");
    expect(recipientsPhrase(111)).toBe("111 коллегам");
  });
});

describe("compareCollections", () => {
  const today = "2026-08-10";
  const base = {
    kind: "custom" as const, employeeId: null, celebratedOn: null, eventDate: null,
    amountPerPerson: null, totalGoal: null, collectUrl: null, closedAt: null, sendCount: 0,
  };
  const row = (title: string, patch: Record<string, unknown>) =>
    ({ ...base, title, deadline: null, createdAt: "2026-08-01T00:00:00Z", ...patch }) as CollectionSortable;

  it("активные впереди закрытых, даже если закрытый ближе по дате", () => {
    const closed = row("Закрытый", { deadline: "2026-08-11", closedAt: "2026-08-09T00:00:00Z" });
    const open = row("Открытый", { deadline: "2026-12-31" });
    expect([closed, open].sort((a, b) => compareCollections(a, b, today)).map((c) => c.title))
      .toEqual(["Открытый", "Закрытый"]);
  });

  it("внутри активных — по ближайшей дате, бездатные в конце", () => {
    const far = row("Далёкий", { deadline: "2026-12-01" });
    const near = row("Близкий", { deadline: "2026-08-12" });
    const noDate = row("Бездатный", {});
    expect([noDate, far, near].sort((a, b) => compareCollections(a, b, today)).map((c) => c.title))
      .toEqual(["Близкий", "Далёкий", "Бездатный"]);
  });

  it("внутри закрытых — новые сверху, по времени создания", () => {
    // `closedAt` и `createdAt` намеренно разведены: сортировка идёт по времени
    // СОЗДАНИЯ, и фикстура, где оба поля меняются вместе, этого не доказывает.
    const older = row("Старый", { closedAt: "2026-08-09T00:00:00Z", createdAt: "2026-01-01T00:00:00Z" });
    const newer = row("Новый", { closedAt: "2026-01-02T00:00:00Z", createdAt: "2026-08-01T00:00:00Z" });
    expect([older, newer].sort((a, b) => compareCollections(a, b, today)).map((c) => c.title))
      .toEqual(["Новый", "Старый"]);
  });
});

describe("outgoingCollectionMessage — что реально уйдёт команде", () => {
  /** Вход сборщика письма: кастомный сбор со ссылкой и суммой. */
  const input = {
    kind: "custom" as const,
    title: "Кофемашина",
    personName: null,
    birthDateLabel: null,
    eventDate: null,
    deadline: null,
    amountPerPerson: 500,
    totalGoal: null,
    collectUrl: "https://bank.example/sl/abc",
  };

  it("без своего текста отдаёт собранное письмо — со ссылкой, как и раньше", () => {
    expect(outgoingCollectionMessage(input, "first", null)).toBe(collectionMessage(input, "first"));
  });

  it("пробельный свой текст не считается своим текстом", () => {
    expect(outgoingCollectionMessage(input, "first", "   \n  ")).toBe(collectionMessage(input, "first"));
  });

  /**
   * Живой случай 12 августа 2026: сбор ушёл 27 людям без ссылки. Поле ссылки было
   * заполнено, блокер поэтому молчал, а свой текст заменял письмо целиком — вместе
   * со строкой «Сбор: …», которую собирает `collectionMessage`.
   */
  it("свой текст без ссылки получает её отдельной строкой", () => {
    const out = outgoingCollectionMessage(input, "first", "Скидываемся Ирине на лечение, кто сколько может");
    expect(out).toBe("Скидываемся Ирине на лечение, кто сколько может\n\nСбор: https://bank.example/sl/abc");
  });

  it("свой текст со ссылкой внутри не получает второй копии", () => {
    const custom = "Скидываемся: https://bank.example/sl/abc — спасибо!";
    expect(outgoingCollectionMessage(input, "first", custom)).toBe(custom);
  });

  it("дожим своим текстом тоже несёт ссылку", () => {
    const out = outgoingCollectionMessage(input, "reminder", "Напоминаю про сбор");
    expect(out).toContain("https://bank.example/sl/abc");
  });

  it("без ссылки в карточке свой текст уходит как есть", () => {
    const out = outgoingCollectionMessage({ ...input, collectUrl: null }, "first", "Скидываемся налом у Ани");
    expect(out).toBe("Скидываемся налом у Ани");
  });
});

describe("autoSendDateFor", () => {
  it("считает день за три дня до праздника", () => {
    expect(autoSendDateFor("2026-09-07", "2026-09-01")).toBe("2026-09-04");
  });

  it("не уезжает в прошлое: ссылку принесли накануне — рассылаем сегодня", () => {
    expect(autoSendDateFor("2026-09-07", "2026-09-06")).toBe("2026-09-06");
  });

  it("переходит через границу месяца", () => {
    expect(autoSendDateFor("2026-03-01", "2026-02-20")).toBe("2026-02-26");
  });

  it("принимает своё опережение — кнопка «в день ДР» в боте", () => {
    expect(autoSendDateFor("2026-09-07", "2026-09-01", 0)).toBe("2026-09-07");
  });

  it("на непонятной дате отдаёт сегодня, а не NaN в базу", () => {
    expect(autoSendDateFor("не дата", "2026-09-01")).toBe("2026-09-01");
  });

  it("на календарно-неверной дате отдаёт сегодня, а не молча перенесённый день", () => {
    // `Date.parse` не отвергает «30 февраля» — он переносит его на 2 марта, и
    // без собственной проверки функция посчитала бы опережение от даты,
    // которой не существует: «сегодня» в этих датах нарочно выбрано РАНЬШЕ
    // перенесённого дня, иначе `max(lead, today)` подменил бы собой проверку
    // и тест остался бы зелёным даже без неё. Тот же вход, что уже отсечён в
    // `formatDayMonth`.
    expect(autoSendDateFor("2026-02-30", "2026-02-20")).toBe("2026-02-20");
    expect(autoSendDateFor("2026-04-31", "2026-04-20")).toBe("2026-04-20");
  });
});

describe("autoSendLabel", () => {
  it("молчит, когда автоотправка выключена", () => {
    expect(autoSendLabel(null, "2026-09-01", { autoSentAt: null, sendCount: 0 })).toBeNull();
  });

  it("называет день", () => {
    expect(autoSendLabel("2026-09-04", "2026-09-01", { autoSentAt: null, sendCount: 0 })).toBe("Бот разошлёт команде 4 сентября");
  });

  it("говорит «сегодня», когда день уже настал или прошёл", () => {
    expect(autoSendLabel("2026-09-04", "2026-09-04", { autoSentAt: null, sendCount: 0 })).toBe("Бот разошлёт команде сегодня");
    expect(autoSendLabel("2026-09-03", "2026-09-04", { autoSentAt: null, sendCount: 0 })).toBe("Бот разошлёт команде сегодня");
  });

  it("после неудачной попытки не обещает рассылку: попытка была, никто не получил", () => {
    // `autoSentAt` ставится и при провале — без `sendCount` карточка врала «сегодня» всем трём дням.
    const failed = { autoSentAt: "2026-09-04T09:00:00Z", sendCount: 0 };
    expect(autoSendLabel("2026-09-04", "2026-09-04", failed)).toBe("Бот пробовал и не смог — разошли сам");
  });

  it("после удачной рассылки возвращается к обычной подписи — карточку при этом экран не рисует", () => {
    expect(autoSendLabel("2026-09-04", "2026-09-04", { autoSentAt: "2026-09-04T09:00:00Z", sendCount: 12 })).toBe(
      "Бот разошлёт команде сегодня",
    );
  });

  it("без попытки подпись прежняя", () => {
    expect(autoSendLabel("2026-09-04", "2026-09-04", { autoSentAt: null, sendCount: 0 })).toBe("Бот разошлёт команде сегодня");
  });
});
