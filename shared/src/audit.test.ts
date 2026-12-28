import { describe, expect, it } from "vitest";
import { AUDIT_TYPES, HONOUREE_AUDIT_TYPES, auditMonthRange, auditTypeFilterLabel, describeAuditEvent, formatAuditMoment } from "./audit";

describe("describeAuditEvent — записи", () => {
  it("рассказывает, кому и на какой день поставили смену", () => {
    const view = describeAuditEvent({
      type: "entry_created",
      payload: {
        entryId: 979, employeeId: 24, employeeName: "Марк Волков", date: "2026-08-12",
        endDate: null, category: "shift", title: "День", start: "09:00", end: "18:00",
      },
    });
    expect(view.title).toBe("Добавлена смена");
    expect(view.lines).toEqual(["Марк Волков · ср 12 августа", "День 09:00–18:00"]);
  });

  it("называет отпуск отпуском и показывает его размах", () => {
    const view = describeAuditEvent({
      type: "entry_created",
      payload: {
        entryId: 980, employeeId: 24, employeeName: "Марк Волков", date: "2026-08-12",
        endDate: "2026-08-20", category: "vacation", title: null, start: null, end: null,
      },
    });
    expect(view.title).toBe("Добавлен отпуск");
    expect(view.lines).toEqual(["Марк Волков · ср 12 августа — чт 20 августа", "Весь день"]);
  });

  it("согласует род с категорией, а не с последней буквой", () => {
    const base = {
      entryId: 981, employeeId: 24, employeeName: "Марк Волков", date: "2026-08-12",
      endDate: null, title: null, start: null, end: null,
    };
    const titleFor = (category: string) =>
      describeAuditEvent({ type: "entry_created", payload: { ...base, category } }).title;
    expect(titleFor("shift")).toBe("Добавлена смена");
    expect(titleFor("vacation")).toBe("Добавлен отпуск");
    expect(titleFor("duty")).toBe("Добавлено дежурство");
    expect(titleFor("weekend_work")).toBe("Добавлена работа в выходной");
    expect(titleFor("offsite")).toBe("Добавлено мероприятие");
  });

  it("на правке показывает только то, что действительно изменилось", () => {
    const before = {
      entryId: 979, employeeId: 24, employeeName: "Марк Волков", date: "2026-08-12",
      endDate: null, category: "shift", title: null, start: null, end: null,
    };
    const view = describeAuditEvent({
      type: "entry_updated",
      payload: { before, after: { ...before, title: "День", start: "09:00", end: "18:00" } },
    });
    expect(view.title).toBe("Изменена смена");
    expect(view.lines).toEqual([
      "Марк Волков · ср 12 августа",
      "было: Весь день",
      "стало: День 09:00–18:00",
    ]);
  });

  it("на смене работника называет обоих", () => {
    const before = {
      entryId: 979, employeeId: 24, employeeName: "Марк Волков", date: "2026-08-12",
      endDate: null, category: "shift", title: "День", start: "09:00", end: "18:00",
    };
    const view = describeAuditEvent({
      type: "entry_updated",
      payload: { before, after: { ...before, employeeId: 25, employeeName: "Олег Соколов" } },
    });
    expect(view.lines).toContain("работник: Марк Волков → Олег Соколов");
  });

  it("удаление показывает, что именно исчезло", () => {
    const view = describeAuditEvent({
      type: "entry_deleted",
      payload: {
        entryId: 979, employeeId: 24, employeeName: "Марк Волков", date: "2026-08-12",
        endDate: null, category: "shift", title: "День", start: "09:00", end: "18:00",
      },
    });
    expect(view.title).toBe("Удалена смена");
    expect(view.lines).toEqual(["Марк Волков · ср 12 августа", "День 09:00–18:00"]);
  });
});

describe("describeAuditEvent — обмены", () => {
  const swap = {
    requestId: 12,
    fromEmployeeId: 2, fromName: "Аня Смирнова", fromShift: "пн 10 авг · Утро 09:00–18:00",
    toEmployeeId: 3, toName: "Марк Волков", toShift: "ср 12 авг · День 09:00–18:00",
  };

  it("показывает обе стороны обмена", () => {
    const view = describeAuditEvent({ type: "swap_accepted", payload: swap });
    expect(view.title).toBe("Обмен состоялся");
    expect(view.lines).toEqual([
      "Аня Смирнова отдаёт: пн 10 авг · Утро 09:00–18:00",
      "Марк Волков отдаёт: ср 12 авг · День 09:00–18:00",
    ]);
  });

  it("у каждого исхода обмена своя формулировка", () => {
    const titles = (["swap_proposed", "swap_declined", "swap_cancelled", "swap_expired", "swap_auto_cancelled"] as const)
      .map((type) => describeAuditEvent({ type, payload: swap }).title);
    expect(new Set(titles).size).toBe(5);
  });
});

describe("describeAuditEvent — остальные события", () => {
  const cases: { type: string; payload: unknown; title: string; contains: string }[] = [
    {
      type: "distribution_applied",
      payload: { from: "2026-08-03", to: "2026-08-09", count: 37 },
      title: "Смены распределены честно",
      contains: "37",
    },
    {
      type: "roster_import",
      payload: { employeesRenamed: 5, employeesCreated: 21, entriesInserted: 482, unknowns: 1 },
      title: "Загружен график из CSV",
      contains: "482",
    },
    {
      type: "employee_created",
      payload: { employeeId: 9, displayName: "Света Орлова" },
      title: "Добавлен работник",
      contains: "Света Орлова",
    },
    {
      type: "employee_updated",
      payload: {
        employeeId: 9,
        before: { displayName: "Света Орлов", birthDate: null },
        after: { displayName: "Света Орлова", birthDate: "05-08" },
      },
      title: "Изменены данные работника",
      contains: "Света Орлов → Света Орлова",
    },
    {
      type: "employee_reordered",
      payload: { employeeId: 9, displayName: "Света Орлова", from: 3, to: 1 },
      title: "Изменён порядок людей",
      contains: "3 → 1",
    },
    {
      type: "employee_archived",
      payload: { employeeId: 9, displayName: "Света Орлова" },
      title: "Работник архивирован",
      contains: "Света Орлова",
    },
    {
      type: "employee_restored",
      payload: { employeeId: 9, displayName: "Света Орлова" },
      title: "Работник восстановлен",
      contains: "Света Орлова",
    },
    {
      type: "employee_admin_changed",
      payload: { employeeId: 9, displayName: "Света Орлова", isAdmin: true },
      title: "Изменены права админа",
      contains: "теперь админ",
    },
    {
      type: "employee_invite_issued",
      payload: { employeeId: 9, displayName: "Света Орлова", regenerated: true },
      title: "Перевыпущена ссылка-приглашение",
      contains: "Света Орлова",
    },
    {
      type: "settings_changed",
      payload: { employeeId: 9, displayName: "Света Орлова", remindersEnabled: false },
      title: "Работник изменил настройки",
      contains: "напоминания выключены",
    },
    {
      type: "settings_changed",
      payload: { employeeId: 9, displayName: "Света Орлова", startTab: "team" },
      title: "Работник изменил настройки",
      contains: "открывать с вкладки",
    },
    {
      type: "settings_changed",
      payload: { employeeId: 9, displayName: "Света Орлова", selfScheduleEnabled: true },
      title: "Работник изменил настройки",
      contains: "ведёт график сам",
    },
    {
      type: "template_roles_changed",
      payload: { templateId: 3, templateName: "Ночь", poolSize: 7, preferred: 2 },
      title: "Изменено «кто что может»",
      contains: "Ночь",
    },
    {
      type: "template_rotation_changed",
      payload: { templateId: 3, templateName: "Ночь", rotationUnit: "week" },
      title: "Изменена очередь",
      contains: "Ночь",
    },
    {
      type: "weekend_slot_created",
      payload: { slotId: 4, slot: "сб 8 авг · 10:00–19:00", delivered: 12, intended: 14 },
      title: "Открыта смена на выходной",
      contains: "12 из 14",
    },
    {
      type: "weekend_assigned",
      payload: { slotId: 4, slot: "сб 8 авг · 10:00–19:00", employeeId: 3, employeeName: "Марк Волков" },
      title: "Выходная смена назначена",
      contains: "Марк Волков",
    },
    {
      type: "weekend_unassigned",
      payload: { slotId: 4, slot: "сб 8 авг · 10:00–19:00", employeeId: 3, employeeName: "Марк Волков" },
      title: "Назначение на выходной снято",
      contains: "Марк Волков",
    },
    {
      type: "weekend_interest",
      payload: { slotId: 4, slot: "сб 8 авг · 10:00–19:00", employeeId: 3, employeeName: "Марк Волков" },
      title: "Отклик на выходную смену",
      contains: "Марк Волков",
    },
    {
      type: "weekend_offer_confirmed",
      payload: { slotId: 4, slot: "сб 8 авг · 10:00–19:00", employeeId: 3, employeeName: "Марк Волков" },
      title: "Выходная смена подтверждена",
      contains: "Марк Волков",
    },
    {
      type: "weekend_offer_declined",
      payload: { slotId: 4, slot: "сб 8 авг · 10:00–19:00", employeeId: 3, employeeName: "Марк Волков" },
      title: "От выходной смены отказались",
      contains: "Марк Волков",
    },
    {
      type: "birthday_sent",
      payload: { employeeId: 2, displayName: "Игорь Петров", delivered: 4, intended: 5 },
      title: "Разослан сбор на день рождения",
      contains: "4 из 5",
    },
    {
      type: "birthday_admin_notice",
      payload: { employeeId: 2, displayName: "Игорь Петров", daysUntil: 7, delivered: 2 },
      title: "Напоминание админам о дне рождения",
      contains: "Игорь Петров",
    },
    {
      type: "birthday_schedule_notice",
      payload: { employeeId: 2, displayName: "Игорь Петров", scheduledSendOn: "2026-08-04", delivered: 2 },
      title: "Напоминание админам о сборе",
      contains: "Игорь Петров",
    },
    {
      type: "birthday_campaign_updated",
      payload: { employeeId: 2, displayName: "Игорь Петров", scheduledSendOn: "2026-08-04" },
      title: "Изменён сбор на день рождения",
      contains: "Игорь Петров",
    },
    {
      type: "reminder_undeliverable",
      payload: { employeeId: 3, displayName: "Марк Волков", shiftId: 88, errorCode: 403 },
      title: "Напоминание не дошло — бот заблокирован",
      contains: "Марк Волков",
    },
    {
      type: "reminders_dispatched",
      payload: { forDate: "2026-08-07", sent: 12, considered: 13 },
      title: "Разосланы напоминания на завтра",
      contains: "12",
    },
  ];

  it.each(cases)("$type говорит «$title»", ({ type, payload, title, contains }) => {
    const view = describeAuditEvent({ type, payload });
    expect(view.title).toBe(title);
    expect(view.lines.join(" · ")).toContain(contains);
    expect(view.lines.join(" ")).not.toContain("undefined");
  });

  it("у события есть иконка, а не только заголовок и строки", () => {
    const view = describeAuditEvent({
      type: "distribution_applied",
      payload: { from: "2026-08-03", to: "2026-08-09", count: 37 },
    });
    expect(view.icon).toBe("⚖");
  });

  it("переводит rotationUnit на русский, а не показывает английский enum как есть", () => {
    const rotationLineFor = (rotationUnit: string) =>
      describeAuditEvent({
        type: "template_rotation_changed",
        payload: { templateId: 3, templateName: "Ночь", rotationUnit },
      }).lines.join(" · ");
    expect(rotationLineFor("week")).toContain("шаг: по неделям");
    expect(rotationLineFor("day")).toContain("шаг: по дням");
  });

  it("описывает закрытие и открытие обменов", () => {
    const closed = describeAuditEvent({
      type: "swaps_lock_changed",
      payload: { locked: true, cancelled: 3, delivered: 24, intended: 26 },
    });
    expect(closed.title).toBe("Обмены смен закрыты");
    expect(closed.lines).toContain("отменено заявок: 3");
    expect(closed.lines).toContain("дошло до 24 из 26");

    const opened = describeAuditEvent({ type: "swaps_lock_changed", payload: { locked: false, cancelled: 0, delivered: 26, intended: 26 } });
    expect(opened.title).toBe("Обмены смен открыты");
    // Открытие ничего не гасит — строки про заявки быть не должно.
    expect(opened.lines.some((line) => line.startsWith("отменено"))).toBe(false);
  });
});

describe("describeAuditEvent — ограничения работника", () => {
  it("описывает изменение ограничений работника", () => {
    const view = describeAuditEvent({
      type: "employee_restrictions_changed",
      payload: {
        employeeId: 4, displayName: "Аня Смирнова",
        before: { excludedFromAssignment: false, excludedFromSwaps: false },
        after: { excludedFromAssignment: true, excludedFromSwaps: false },
      },
    });
    expect(view.title).toBe("Изменены ограничения работника");
    expect(view.lines).toContain("Аня Смирнова");
    expect(view.lines).toContain("назначения: участвует → не участвует");
    // Обмены не менялись — строки про них быть не должно.
    expect(view.lines.some((line) => line.startsWith("обмены"))).toBe(false);
  });
});

describe("события сборов", () => {
  it("«создан сбор» называет повод, а не идентификатор", () => {
    const view = describeAuditEvent({
      type: "collection_created",
      payload: { collectionId: 4, title: "Кофемашина", personName: null },
    });
    expect(view.title).toBe("Заведён сбор");
    expect(view.lines[0]).toBe("Кофемашина");
  });

  it("«разослан сбор» отличает первую рассылку от напоминания", () => {
    const first = describeAuditEvent({
      type: "collection_sent",
      payload: { title: "Кофемашина", round: 1, delivered: 12, intended: 14 },
    });
    expect(first.title).toBe("Разослан сбор");
    expect(first.lines).toContain("доставлено 12 из 14");

    const again = describeAuditEvent({
      type: "collection_sent",
      payload: { title: "Кофемашина", round: 3, delivered: 9, intended: 14 },
    });
    expect(again.title).toBe("Напоминание о сборе");
    expect(again.lines).toContain("рассылка №3");
  });

  // Баг из ledger: `delivered === 0` рисовался как «Разослан сбор — доставлено
  // 0 из 2» — провал выглядел успехом в ленте. Ни один сотрудник не должен
  // спутать это с реальной рассылкой.
  it("провал рассылки (0 доставлено) не выглядит успехом", () => {
    const view = describeAuditEvent({
      type: "collection_sent",
      payload: { title: "Кофемашина", round: 1, delivered: 0, intended: 2 },
    });
    expect(view.title).toBe("Сбор не разослан");
    expect(view.lines).toContain("не дошло ни до кого (0 из 2)");
  });

  // Край 0 из 0: адресатов не было вовсе — это не то же самое, что «были,
  // но не дошло». «0 из 0» не отвечает на вопрос, который у строки возникает
  // первым: «а кому вообще пытались отправить».
  it("некому было отправлять (0 из 0) — своя строка, не «0 из 0»", () => {
    const view = describeAuditEvent({
      type: "collection_sent",
      payload: { title: "Кофемашина", round: 1, delivered: 0, intended: 0 },
    });
    expect(view.title).toBe("Сбор не разослан");
    expect(view.lines).toContain("некому было отправлять");
    expect(view.lines.some((l) => l.includes("0 из 0"))).toBe(false);
  });

  // `round` берётся как есть: подмена отсутствующего/нулевого раунда на 1
  // раньше маскировала бы, что раунда в payload не было вовсе — а сама
  // строка «рассылка №…» просто не должна рисоваться без раунда.
  // Тест на «round 0/отсутствует» не пишется здесь намеренно: строка
  // «рассылка №…» и заголовок гейтятся условием `round > 1` в обеих ветках, и
  // ни `round: 0`, ни отсутствующий `round` никогда не проходили это условие —
  // ни со старым `num(p.round) ?? 1`, ни без него (`num(0) ?? 1` тоже даёт 0,
  // не 1: `??` не трогает 0). Разница видна только для `round: undefined`,
  // и она не наблюдаема через `title`/`lines` — оба пути ведут к «Разослан
  // сбор» без строки о раунде. Уборка `?? 1` здесь — рефакторинг вида
  // «`round` живёт как есть, без скрытой подмены», а не поведенческий фикс:
  // поведенческая часть 5b — это `delivered === 0`, и она проверена выше.

  it("«закрыт» и «открыт заново» — разные заголовки", () => {
    expect(describeAuditEvent({ type: "collection_closed", payload: { title: "Кофемашина", closed: true } }).title)
      .toBe("Сбор закрыт");
    expect(describeAuditEvent({ type: "collection_closed", payload: { title: "Кофемашина", closed: false } }).title)
      .toBe("Сбор открыт заново");
  });

  it("вставленная ссылка: сама ссылка и день, когда бот разошлёт", () => {
    const view = describeAuditEvent({
      type: "collection_link_set",
      payload: { collectUrl: "https://example.com/sbor", autoSendOn: "2026-09-04" },
    });
    expect(view.title).toBe("Ссылка на сбор вставлена");
    expect(view.lines).toContain("https://example.com/sbor");
    expect(view.lines.some((line) => line.includes("бот разошлёт") && line.includes("4 сентября"))).toBe(true);

    // Выключенная автоотправка — не «нет данных», а другое состояние, и лента
    // обязана называть его словами, а не молчать про строку.
    const off = describeAuditEvent({
      type: "collection_link_set",
      payload: { collectUrl: "https://example.com/sbor", autoSendOn: null },
    });
    expect(off.lines).toContain("автоотправка выключена");
  });

  it("список типов виновника не пуст и состоит из существующих типов", () => {
    expect(HONOUREE_AUDIT_TYPES.length).toBeGreaterThan(0);
    for (const type of HONOUREE_AUDIT_TYPES) expect(AUDIT_TYPES).toContain(type);
  });
});

describe("describeAuditEvent — полнота таблицы", () => {
  // Настоящая проверка полноты: не сравнение двух списков, набранных руками
  // в этом файле, а прогон через саму `describeAuditEvent`. Тип без описателя
  // проваливается в запасной вариант, где `title === type` — сырой строкой
  // типа события. Ни у одного настоящего описателя заголовок не совпадает
  // со своим типом (все заголовки — русские фразы, все типы — snake_case),
  // так что это надёжный сигнал «описателя нет».
  it.each(AUDIT_TYPES)("%s описан, а не проваливается в запасной вариант", (type) => {
    expect(describeAuditEvent({ type, payload: {} }).title).not.toBe(type);
  });
});

describe("describeAuditEvent — незнакомое и битое", () => {
  it("не прячет событие, которого не знает", () => {
    const view = describeAuditEvent({ type: "something_added_later", payload: { a: 1 } });
    expect(view.title).toBe("something_added_later");
    expect(view.lines.join("")).toContain("\"a\": 1");
  });

  it("переживает payload не той формы, без undefined в тексте", () => {
    const view = describeAuditEvent({ type: "entry_created", payload: null });
    expect(view.lines.join(" ")).not.toContain("undefined");
  });

  it("незнакомый тип без payload всё равно отдаёт строки, а не JS-значение undefined", () => {
    const view = describeAuditEvent({ type: "something_added_later", payload: undefined });
    expect(view.lines).toHaveLength(1);
    expect(typeof view.lines[0]).toBe("string");
    expect(view.lines[0]).toBe("null");
  });

  it("на старой записи без имени называет работника номером", () => {
    const view = describeAuditEvent({
      type: "entry_created",
      payload: { entryId: 1, employeeId: 24, date: "2026-08-12", endDate: null, category: "shift", title: "День", start: "09:00", end: "18:00" },
    });
    expect(view.lines[0]).toBe("работник #24 · ср 12 августа");
  });

  it("на старой записи employee_updated без before/after просто называет человека", () => {
    // Живые строки в базе до бэкфилла: плоский payload без before/after —
    // ни одна из трёх диффовых строк не соберётся, и describer падает на personLabel.
    const view = describeAuditEvent({
      type: "employee_updated",
      payload: { employeeId: 9, displayName: "Света Орлова", birthDate: "05-08" },
    });
    expect(view.title).toBe("Изменены данные работника");
    expect(view.lines).toEqual(["Света Орлова"]);
  });
});

describe("formatAuditMoment", () => {
  it("ставит дату вперёд времени — журнал читают по «когда»", () => {
    expect(formatAuditMoment("2026-08-05T14:32:00.000Z")).toMatch(/5 августа/);
  });

  it("возвращает вход как есть, если это не дата", () => {
    expect(formatAuditMoment("не дата")).toBe("не дата");
  });

  it("учитывает переданный часовой пояс команды", () => {
    // 23:30 UTC 5 августа — это уже 02:30 6 августа по Москве.
    expect(formatAuditMoment("2026-08-05T23:30:00.000Z", "Europe/Moscow")).toMatch(/6 августа/);
  });

  it("auditTypeFilterLabel отдаёт нейтральные подписи для переключаемых событий", () => {
    expect(auditTypeFilterLabel("employee_unlinked")).toBe("Отвязка Telegram");
    expect(auditTypeFilterLabel("swaps_lock_changed")).toBe("Блокировка обменов");
    expect(auditTypeFilterLabel("entry_created")).toBe(describeAuditEvent({ type: "entry_created", payload: {} }).title);
  });
});

describe("auditMonthRange", () => {
  it("для даты в середине месяца отдаёт его первый и последний день", () => {
    expect(auditMonthRange("2026-08-15")).toEqual({ from: "2026-08-01", to: "2026-08-31" });
  });

  it("не обрезает 31-дневный месяц", () => {
    expect(auditMonthRange("2026-01-01")).toEqual({ from: "2026-01-01", to: "2026-01-31" });
  });

  it("не обрезает 30-дневный месяц", () => {
    expect(auditMonthRange("2026-04-30")).toEqual({ from: "2026-04-01", to: "2026-04-30" });
  });

  it("февраль невисокосного года — 28 дней", () => {
    expect(auditMonthRange("2026-02-10")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
  });
});

describe("самозапись работника в журнале", () => {
  const payload = {
    entryId: 7,
    employeeId: 3,
    employeeName: "Аня",
    date: "2026-08-12",
    endDate: "2026-08-14",
    category: "sick_leave",
    title: null,
    start: null,
    end: null,
  };

  it("читается как отдельное событие, а не как админская правка", () => {
    const self = describeAuditEvent({ type: "self_entry_created", payload });
    const byAdmin = describeAuditEvent({ type: "entry_created", payload });
    expect(self.title).not.toBe(byAdmin.title);
    expect(self.title.toLowerCase()).toContain("сам");
  });

  it("называет человека и срок", () => {
    const view = describeAuditEvent({ type: "self_entry_created", payload });
    expect(view.lines.join(" ")).toContain("Аня");
    expect(view.lines.join(" ")).toContain("12 авг");
  });

  it("правка показывает, что стало", () => {
    const view = describeAuditEvent({
      type: "self_entry_updated",
      payload: { before: payload, after: { ...payload, endDate: "2026-08-16" } },
    });
    expect(view.lines.join(" ")).toContain("16 авг");
  });

  it("снятие описано, а не падает в сырой JSON", () => {
    const view = describeAuditEvent({ type: "self_entry_deleted", payload });
    expect(view.title).not.toBe("self_entry_deleted");
    expect(view.lines.join(" ")).toContain("Аня");
  });
});

describe("передача смены в журнале", () => {
  const payload = {
    handoverId: 3,
    shiftId: 7,
    shiftLine: "Ср 12 авг · 09:00–18:00 · День",
    fromEmployeeId: 1,
    fromName: "Аня",
    toEmployeeId: 2,
    toName: "Игорь",
  };

  it("называет обе стороны и смену", () => {
    const view = describeAuditEvent({ type: "handover_offered", payload });
    expect(view.lines.join(" ")).toContain("Аня");
    expect(view.lines.join(" ")).toContain("Игорь");
    expect(view.lines.join(" ")).toContain("09:00–18:00");
  });

  it("веер адресата не называет — его нет", () => {
    const view = describeAuditEvent({ type: "handover_fanned", payload: { ...payload, toEmployeeId: null, toName: null } });
    expect(view.lines.join(" ")).toContain("Аня");
    expect(view.lines.join(" ")).not.toContain("Игорь");
  });

  it("взятие и эскалация читаются по-разному", () => {
    expect(describeAuditEvent({ type: "handover_taken", payload }).title).not.toBe(
      describeAuditEvent({ type: "handover_escalated", payload }).title,
    );
  });

  it("все шесть типов описаны, а не падают на неизвестном", () => {
    const types = [
      "handover_offered",
      "handover_declined",
      "handover_fanned",
      "handover_taken",
      "handover_escalated",
      "handover_cancelled",
    ] as const;
    for (const type of types) {
      expect(describeAuditEvent({ type, payload }).lines.length, type).toBeGreaterThan(0);
    }
  });
});

describe("describeAuditEvent — расстановка диапазоном", () => {
  // Одна строка вместо тридцати `entry_created`: тридцать подряд сделали бы
  // журнал и ленту событий нечитаемыми на день вперёд.
  it("называет, кому, с какого по какое и сколько поставлено", () => {
    const view = describeAuditEvent({
      type: "entries_range_created",
      payload: {
        employeeId: 3, employeeName: "Марк", from: "2026-09-01", to: "2026-09-07",
        label: "Утро 08:00–17:00", created: 5, skipped: 2,
      },
    });
    expect(view.title).toBe("Расставлено диапазоном");
    expect(view.lines[0]).toContain("Марк");
    expect(view.lines.join(" ")).toContain("1 сентября");
    expect(view.lines.join(" ")).toContain("7 сентября");
    expect(view.lines.join(" ")).toContain("Утро 08:00–17:00");
    expect(view.lines.join(" ")).toContain("5");
  });

  it("молчит про пропущенные, когда их нет", () => {
    const view = describeAuditEvent({
      type: "entries_range_created",
      payload: { employeeName: "Аня", from: "2026-09-01", to: "2026-09-02", label: "День", created: 2, skipped: 0 },
    });
    expect(view.lines.join(" ")).not.toContain("пропущено");
  });
  // Замена отсутствия — та часть, ради которой журнал откроют: «куда делся отпуск».
  it("называет, сколько дней отсутствия заменено", () => {
    const view = describeAuditEvent({
      type: "entries_range_rewritten",
      payload: { employeeName: "Аня", from: "2026-10-16", to: "2026-10-16", label: "День", created: 1, updated: 0, skipped: 0, absenceDaysReplaced: 1 },
    });
    expect(view.lines[1]).toBe("День · 1 поставлено · отсутствие заменено: 1 дн.");
  });

  it("без замены про отсутствие молчит", () => {
    const view = describeAuditEvent({
      type: "entries_range_rewritten",
      payload: { employeeName: "Аня", from: "2026-10-16", to: "2026-10-16", label: "День", created: 1, skipped: 0, absenceDaysReplaced: 0 },
    });
    expect(view.lines.join(" ")).not.toContain("отсутств");
  });
});

describe("отметки о сдаче в журнале", () => {
  it("отметку за другого журнал читает по-русски", () => {
    const view = describeAuditEvent({
      type: "collection_payment_marked",
      payload: { title: "Кофемашина", payerName: "Игорь", paid: true },
    });
    expect(view.title).toBe("Отметка о сдаче");
    expect(view.lines).toContain("Игорь — сдал");
  });

  it("снятую отметку журнал отличает от поставленной", () => {
    const view = describeAuditEvent({
      type: "collection_payment_marked",
      payload: { title: "Кофемашина", payerName: "Игорь", paid: false },
    });
    expect(view.lines).toContain("Игорь — отметка снята");
  });
});

describe("describeAuditEvent — подтверждение больничного", () => {
  const payload = { entryId: 7, employeeId: 3, employeeName: "Аня", date: "2026-10-06", endDate: "2026-10-08", category: "sick_leave", title: null, start: null, end: null };
  it("подтверждение и отказ читаются по-разному и называют человека", () => {
    const approved = describeAuditEvent({ type: "sick_leave_approved", payload });
    const rejected = describeAuditEvent({ type: "sick_leave_rejected", payload });
    expect(approved.title).toBe("Больничный подтверждён");
    expect(rejected.title).toBe("Больничный отклонён");
    expect(approved.lines.join(" ")).toContain("Аня");
  });
});
