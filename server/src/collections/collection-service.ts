import { eq, sql } from "drizzle-orm";
import {
  outgoingCollectionMessage,
  collectionStatus,
  collectionTitle,
  compareCollections,
  isCollectionActive,
  paymentProgress,
  type CollectionKind,
  type CollectionStatus,
} from "@planer/shared";
import type { Db } from "../db/client";
import { collectionRecipients, collections, recipientGroups, type Collection, type Employee } from "../db/schema";
import { getGroup } from "../groups/group-service";
import { getEmployeeById, listActive } from "../repo/employees";
import { isNoticeMuted } from "../repo/notice-prefs";
import { marksOfMany, removeMarksOf } from "./payment-repo";

/**
 * A collection of money — the birthday kind and the hand-made kind, on one code
 * path. What differs between them is data, not behaviour: a birthday round has
 * a person and a year, a custom one has a subject and an optional honouree.
 *
 * Правило, которое сформировало этот модуль: бот не пишет команде сам, пока
 * админ не нажмёт кнопку, увидев предпросмотр письма. Для кастомного сбора это
 * по-прежнему верно без исключений. Для дня рождения с 31.08.2026 правило
 * заменено предохранителем: рассылает и бот, но только вооружённый раунд, а
 * вооружает его не код — человек, вставивший ссылку и в этот момент видевший
 * и текст письма, и кнопку «🚫 Не рассылать сам».
 *
 * Автоотправка ходит теми же `previewCollection`, `collectionAudience`,
 * `claimCollectionSend` и `markCollectionSent`, что и кнопка админа, а не мимо
 * них: иначе у «разослано» стало бы два разных смысла в зависимости от того,
 * кто нажал.
 */

/** A collection with everything a screen needs spelled out. */
export interface CollectionView {
  collection: Collection;
  /** The honouree's name, or null for a general collection. */
  personName: string | null;
  title: string;
  status: CollectionStatus;
  active: boolean;
}

export interface CollectionPreview {
  id: number;
  kind: CollectionKind;
  title: string;
  personName: string | null;
  employeeId: number | null;
  collectUrl: string | null;
  /** Exactly the text that will be sent, defaults filled in. */
  message: string;
  recipients: { employeeId: number; displayName: string }[];
  /** Имя группы адресатов, в том числе удалённой, — или null, если шлём всей команде. */
  recipientGroupName: string | null;
  /** Why sending is blocked, or null when it isn't. */
  blocker: string | null;
  sendCount: number;
  lastSentAt: Date | null;
}

export interface NewCustomCollection {
  title: string;
  employeeId: number | null;
  eventDate: string | null;
  deadline: string | null;
  amountPerPerson: number | null;
  totalGoal: number | null;
  collectUrl: string | null;
  messageText: string | null;
  scheduledSendOn: string | null;
  recipientGroupId: number | null;
}

/** Every field an admin may edit. Absent key means «leave as is». */
export interface CollectionPatch {
  title?: string;
  employeeId?: number | null;
  eventDate?: string | null;
  deadline?: string | null;
  amountPerPerson?: number | null;
  totalGoal?: number | null;
  collectUrl?: string | null;
  messageText?: string | null;
  scheduledSendOn?: string | null;
  autoSendOn?: string | null;
  recipientGroupId?: number | null;
}

export type UpdateResult = { ok: true; collection: Collection } | { ok: false; error: string };

export function getCollection(db: Db, id: number): Collection | null {
  return db.select().from(collections).where(eq(collections.id, id)).get() ?? null;
}

/** The honouree's name, or null — for a general collection or a deleted person. */
function personNameOf(db: Db, collection: Collection): string | null {
  if (collection.employeeId == null) return null;
  return getEmployeeById(db, collection.employeeId)?.displayName ?? null;
}

/**
 * Every collection, in the order both consoles show them.
 *
 * `viewerEmployeeId` is not optional: a collection is a surprise, and the one
 * person who must never see it is its honouree — including when they are the
 * admin looking at the screen.
 */
export function listCollections(db: Db, today: string, viewerEmployeeId: number): CollectionView[] {
  return db
    .select()
    .from(collections)
    .all()
    .filter((collection) => collection.employeeId !== viewerEmployeeId)
    .map((collection) => {
      const personName = personNameOf(db, collection);
      return {
        collection,
        personName,
        title: collectionTitle(collection, personName),
        status: collectionStatus(collection),
        active: isCollectionActive(collection, today),
      };
    })
    .sort((a, b) =>
      compareCollections(
        { ...a.collection, createdAt: a.collection.createdAt.toISOString() },
        { ...b.collection, createdAt: b.collection.createdAt.toISOString() },
        today,
      ),
    );
}

export function createCustomCollection(db: Db, input: NewCustomCollection): Collection {
  return db.insert(collections).values({ kind: "custom", ...input }).returning().all()[0]!;
}

/**
 * Saves an edit.
 *
 * After the first send the subject is frozen: the team has already been told
 * what this collection is and who it is for, and changing that after the fact
 * is not an edit but a different message. Everything else stays editable —
 * links get regenerated and weddings get moved.
 */
export function updateCollection(db: Db, id: number, patch: CollectionPatch): UpdateResult {
  if (isCollectionSending(db, id)) {
    return { ok: false, error: "Сбор прямо сейчас рассылается — подожди." };
  }
  const current = getCollection(db, id);
  if (!current) return { ok: false, error: "not_found" };

  const subjectTouched =
    (patch.title !== undefined && patch.title !== current.title) ||
    (patch.employeeId !== undefined && patch.employeeId !== current.employeeId);
  if (current.sendCount > 0 && subjectTouched) {
    return { ok: false, error: "Сбор уже разослан — повод и виновника менять нельзя." };
  }
  // Адресаты после рассылки уже зафиксированы в `collection_recipients`; новая
  // группа ничего бы не поменяла, кроме того, что форма начала бы врать.
  const groupTouched = patch.recipientGroupId !== undefined && patch.recipientGroupId !== current.recipientGroupId;
  if (current.sendCount > 0 && groupTouched) {
    return { ok: false, error: "Сбор уже разослан — адресатов менять нельзя." };
  }

  // Moving the reminder day re-arms it: an admin who pushes it back means to be
  // told on the new day, not to be told nothing because the old one fired.
  const scheduleNotifiedAt =
    patch.scheduledSendOn !== undefined && patch.scheduledSendOn !== current.scheduledSendOn
      ? null
      : current.scheduleNotifiedAt;

  // Тот же довод, что у `scheduleNotifiedAt` строкой выше. Новая ссылка или
  // новый день — это новая попытка: сбор, не ушедший из-за отсутствия ссылки,
  // обязан уйти после её появления, а не остаться помеченным «уже пробовал».
  const autoSentAt =
    (patch.autoSendOn !== undefined && patch.autoSendOn !== current.autoSendOn) ||
    (patch.collectUrl !== undefined && patch.collectUrl !== current.collectUrl)
      ? null
      : current.autoSentAt;

  const collection = db
    .update(collections)
    .set({ ...patch, scheduleNotifiedAt, autoSentAt })
    .where(eq(collections.id, id))
    .returning()
    .all()[0]!;
  return { ok: true, collection };
}

/** «Собрали, закрыть» — and back, because an unrecoverable tap is worth nothing. */
export function setCollectionClosed(db: Db, id: number, closed: boolean, when: Date): Collection | null {
  if (!getCollection(db, id)) return null;
  return db
    .update(collections)
    .set({ closedAt: closed ? when : null })
    .where(eq(collections.id, id))
    .returning()
    .all()[0]!;
}

/**
 * Deletes a collection nobody has heard of yet.
 *
 * Once it has been sent there is nothing to delete: people already got the
 * message, and the journal row about it must keep making sense. A birthday
 * round is refused outright, sent or not — it is derived from the roster's
 * birth dates, not admin-authored, so deleting it would just have the next
 * pass recreate the same row.
 */
export function deleteCollection(db: Db, id: number): { ok: true } | { ok: false; error: string } {
  if (isCollectionSending(db, id)) {
    return { ok: false, error: "Сбор прямо сейчас рассылается — подожди." };
  }
  const current = getCollection(db, id);
  if (!current) return { ok: false, error: "not_found" };
  if (current.kind === "birthday") return { ok: false, error: "Сбор на день рождения не удаляется." };
  if (current.sendCount > 0) return { ok: false, error: "Сбор уже разослан — удалить нельзя." };
  // Осиротевшая отметка — это строка со ссылкой в пустоту, то есть сломанный
  // внешний ключ. Через `payment-repo`, а не через `payment-service`: сервис
  // импортирует отсюда `collectionAudience`, и обратный импорт замкнул бы круг.
  db.transaction(() => {
    removeMarksOf(db, id);
    db.delete(collections).where(eq(collections.id, id)).run();
  });
  return { ok: true };
}

/**
 * Who gets the message: everybody active the bot can actually reach, minus the
 * honouree. Excluding them is the point — a collection is a surprise.
 */
export function recipientsOf(db: Db, honoureeId: number | null): Employee[] {
  return listActive(db).filter(
    (employee) => employee.id !== honoureeId && employee.telegramUserId != null,
  );
}

/** Кому сбор ушёл при первой рассылке, или null — не рассылался либо разослан до групп. */
export function frozenAudienceIds(db: Db, collectionId: number): number[] | null {
  const rows = db
    .select({ id: collectionRecipients.employeeId })
    .from(collectionRecipients)
    .where(eq(collectionRecipients.collectionId, collectionId))
    .all();
  return rows.length > 0 ? rows.map((r) => r.id) : null;
}

/**
 * Кому этот сбор — одно правило на превью, рассылку, автоотправку, «сдали N из M»,
 * отметку, «Напомнить» и видимость. Раньше каждое место звало `recipientsOf` само,
 * и с появлением групп восемь копий правила разъехались бы за первую же неделю.
 *
 * Порядок пунктов — порядок жизни сбора: после рассылки правда — зафиксированный
 * список; сбор, разосланный до групп (2026-09-30), живёт по-старому; до рассылки
 * адресаты считаются заново из группы или всей команды.
 */
export function collectionAudience(
  db: Db,
  collection: Collection,
  // Вызывающий, что уже прочитал список, передаёт его — не читаем второй раз.
  frozen: number[] | null = frozenAudienceIds(db, collection.id),
): Employee[] {
  const reachable = (e: Employee) => e.id !== collection.employeeId && e.telegramUserId != null;
  if (frozen) {
    const ids = new Set(frozen);
    return listActive(db).filter((e) => ids.has(e.id) && reachable(e));
  }
  if (collection.sendCount > 0 || collection.recipientGroupId == null) {
    return recipientsOf(db, collection.employeeId);
  }
  const group = getGroup(db, collection.recipientGroupId);
  if (!group) return [];
  const ids = new Set(group.memberIds);
  return listActive(db).filter((e) => ids.has(e.id) && reachable(e));
}

/** Имя группы в обход архива: превью должно назвать удалённую группу, а не промолчать. */
function groupNameOf(db: Db, groupId: number | null): string | null {
  if (groupId == null) return null;
  return db.select({ name: recipientGroups.name }).from(recipientGroups).where(eq(recipientGroups.id, groupId)).get()?.name ?? null;
}

/** Кому уходит админский нудж: достижимые админы, минус виновник торжества,
 *  минус выключившие себе этот вид.
 *
 *  Проверка здесь, а не в циклах `birthday-notice`, потому что эта функция
 *  и есть «кому писать про сборы»: все её вызывающие — а с 31.08.2026 их три —
 *  про это. Сама рассылка сбора команде идёт через `collectionAudience` и никаких
 *  выключателей не знает — от объявления о сборе не отписываются.
 *
 *  Громкое «⚠️ сбор не ушёл» от автоотправки идёт мимо этого списка —
 *  через `adminRecipientsAlways` (решение владельца 2026-10-07): выключатель
 *  не должен прятать несостоявшийся подарок. */
export function adminRecipients(db: Db, honoureeId: number | null): Employee[] {
  return recipientsOf(db, honoureeId).filter(
    (employee) => employee.isAdmin && !isNoticeMuted(db, employee.id, "celebrations"),
  );
}

/**
 * Те же админы, но без учёта выключателя «Дни рождения и сборы» — для письма «⚠️ сбор не ушёл».
 *
 * Выключатель про поздравления и напоминания, а не про провал: админ, выключивший его, всё равно
 * должен узнать, что подарка не будет, — тишина читается как «всё под контролем». Отдельной
 * функцией, а не флагом, чтобы место вызова показывало, что письмо идёт сквозь настройки (как
 * `notifyAdminsAlways`). Остальные письма про сборы остаются на `adminRecipients`.
 */
export function adminRecipientsAlways(db: Db, honoureeId: number | null): Employee[] {
  return recipientsOf(db, honoureeId).filter((employee) => employee.isAdmin);
}

/**
 * What would be sent, to whom, right now. The admin sees this before anything
 * leaves — the whole point of the flow is that nothing surprises them.
 */
export function previewCollection(db: Db, collection: Collection, today: string): CollectionPreview {
  const personName = personNameOf(db, collection);
  const frozen = frozenAudienceIds(db, collection.id);
  const recipients = collectionAudience(db, collection, frozen);
  const recipientGroupName = groupNameOf(db, collection.recipientGroupId);
  // Группа решает только до первой рассылки; после неё правда — зафиксированный список.
  const groupDecides = collection.sendCount === 0 && collection.recipientGroupId != null;
  const honouree = collection.employeeId != null ? getEmployeeById(db, collection.employeeId) : null;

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
  // После праздника письмо «скидываемся на подарок» читается как ошибка, а не
  // как сбор. Сам раунд не закрывается: деньги доходят позже, и галочки должны
  // ставиться, пока админ не нажмёт «Собрали» (его решение от 2026-09-25).
  else if (collection.kind === "birthday" && collection.celebratedOn != null && collection.celebratedOn < today) {
    blocker = "День рождения уже прошёл — рассылать поздно.";
  } else if (collection.kind === "birthday" && collection.sendCount > 0) {
    blocker = "Уже разослано — повторная отправка отключена.";
  } else if (!collection.collectUrl) blocker = "Нет ссылки на сбор — вставь её, прежде чем рассылать.";
  else if (groupDecides && !getGroup(db, collection.recipientGroupId!)) {
    blocker = `Группа «${recipientGroupName ?? ""}» удалена — выбери другую.`;
  } else if (groupDecides && recipients.length === 0) blocker = "Некому отправлять: в группе никого с Telegram.";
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
    recipients: recipients.map((r) => ({ employeeId: r.id, displayName: r.displayName })),
    recipientGroupName,
    blocker,
    sendCount: collection.sendCount,
    lastSentAt: collection.sentAt,
  };
}

/**
 * Records that a round went out — called only after the messages were sent.
 *
 * Первая рассылка фиксирует адресатов: дальше «сдали N из M», «Напомнить» и
 * видимость отвечают про тех, кому писали, а не про нынешний состав группы.
 * Повторная рассылка список не трогает — она напоминание тем же людям. Проверка
 * счётчика и вставка — в одной транзакции со счётчиком, иначе две рассылки
 * подряд могли бы обе увидеть ноль.
 */
export function markCollectionSent(
  db: Db,
  id: number,
  delivered: number,
  when: Date,
  recipientIds: number[],
): void {
  db.transaction((tx) => {
    const current = tx.select({ sendCount: collections.sendCount }).from(collections).where(eq(collections.id, id)).get();
    if (current && current.sendCount === 0) {
      for (const employeeId of recipientIds) {
        tx.insert(collectionRecipients).values({ collectionId: id, employeeId }).onConflictDoNothing().run();
      }
    }
    tx.update(collections)
      .set({ sentAt: when, sentCount: delivered, sendCount: sql`${collections.sendCount} + 1` })
      .where(eq(collections.id, id))
      .run();
  });
}

/** A collection as a worker sees it: what it is for, how much, and the link. */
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
  /** Сколько человек уже отметилось и сколько всего просили — «7 из 12». */
  paidCount: number;
  recipientCount: number;
}

/**
 * What this person should see in the Mini App: a link to a collection that is
 * running right now, because a link posted once in a private chat sinks out of
 * view in a couple of days while the collection itself runs for a week.
 *
 * Three conditions, each of them load-bearing: it must have actually been sent
 * (before that it is the admin's draft, and showing it would leak the surprise
 * before anyone decided to reveal it), it must still be running (a finished
 * collection is history, not a call to chip in), and it must not be about them
 * (`listCollections` already enforces this — the one rule that governs the
 * whole feature: the honouree never sees their own collection).
 *
 * Четвёртое условие — с групп (2026-09-30): у сбора с зафиксированным списком
 * адресатов его видят только адресаты. Сбор этажа, которого не звали, — не
 * призыв скинуться, а утечка чужого сюрприза. Старые сборы без списка видны всем.
 */
export function collectionsForWorker(db: Db, today: string, employeeId: number): WorkerCollection[] {
  const frozenById = new Map<number, number[] | null>();
  const rows = listCollections(db, today, employeeId).filter((row) => {
    if (row.collection.sendCount === 0 || !row.active) return false;
    const frozen = frozenAudienceIds(db, row.collection.id);
    frozenById.set(row.collection.id, frozen);
    return frozen == null || frozen.includes(employeeId);
  });
  // Отметки всех показанных сборов — одним запросом, а не по запросу на карточку.
  const marks = marksOfMany(db, rows.map((row) => row.collection.id));

  return rows.map((row) => {
    const mine = marks.filter((mark) => mark.collectionId === row.collection.id);
    const progress = paymentProgress(
      collectionAudience(db, row.collection, frozenById.get(row.collection.id)).map((e) => ({
        employeeId: e.id,
        displayName: e.displayName,
      })),
      mine,
    );
    return {
      id: row.collection.id,
      title: row.title,
      personName: row.personName,
      collectUrl: row.collection.collectUrl,
      amountPerPerson: row.collection.amountPerPerson,
      totalGoal: row.collection.totalGoal,
      deadline: row.collection.deadline,
      eventDate: row.collection.eventDate,
      paid: mine.some((mark) => mark.employeeId === employeeId),
      paidCount: progress.paidCount,
      recipientCount: progress.total,
    };
  });
}

/**
 * Замок «этот сбор прямо сейчас рассылается».
 *
 * Живёт в сервисе, а не в `app.ts`, потому что рассылок теперь две: ручная из
 * ручки и автоматическая из тика. Оба живут в ОДНОМ процессе (бот и API — один
 * `node`), поэтому общий `Set` в модуле их и разводит. Захват синхронный:
 * между `has` и `add` ничего выполниться не может, и второй претендент всегда
 * видит сбор занятым.
 */
// По экземпляру базы, чтобы параллельные тесты не делили замок, с запасным
// множеством для старых вызовов без `db`.
const sendingGlobal = new Set<number>();
const sendingByDb = new WeakMap<Db, Set<number>>();

function sendingSet(db?: Db): Set<number> {
  if (!db) return sendingGlobal;
  let set = sendingByDb.get(db);
  if (!set) {
    set = new Set<number>();
    sendingByDb.set(db, set);
  }
  return set;
}

export function isCollectionSending(db: Db, id: number): boolean {
  return sendingByDb.get(db)?.has(id) === true || sendingGlobal.has(id);
}

export function claimCollectionSend(id: number, db?: Db): boolean {
  if (db && sendingGlobal.has(id)) return false;
  const set = sendingSet(db);
  if (set.has(id)) return false;
  set.add(id);
  return true;
}

export function releaseCollectionSend(id: number, db?: Db): void {
  sendingSet(db).delete(id);
}
