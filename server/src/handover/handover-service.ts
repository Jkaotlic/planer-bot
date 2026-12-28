import { canSwap, eachDayIso, shiftStartMs } from "@planer/shared";
import { and, eq, isNull, or } from "drizzle-orm";
import type { Db } from "../db/client";
import { handovers, weekendAssignments, type Handover, type Shift } from "../db/schema";
import { transition } from "../repo/transition";
import { recordAudit } from "../repo/audit";
import { safeErrorMessage } from "../util/safe-error";
import { reachedNobody, scheduleLink, type AdminAction, type AdminReach } from "../bot/notify";
import { employeesByIds, getEmployeeById } from "../repo/employees";
import {
  addDecline,
  createHandover,
  getHandover,
  listDeclines,
  listHandoversForEntry,
  listLiveHandoversFrom,
  shiftIdsWithLiveHandover,
  updateHandover,
} from "../repo/handovers";
import { expirePendingSwapsForShift, getShift, listShiftsOverlapping, updateShift } from "../repo/shifts";
import { entryLineOf, nameOf, shiftLineOf } from "../util/message-lines";
import { busyWith } from "../schedule/busy";
import { handoverCandidates } from "./candidates";
import {
  handoverCancelledText,
  handoverClosedText,
  handoverWithdrawnByAdminText,
  handoverEscalationText,
  handoverFanText,
  handoverOfferText,
  handoverTakenTextForAdmins,
  handoverTakenTextForGiver,
  handoverTakenTextForTaker,
} from "./handover-notice";

/**
 * Where a handover's messages go.
 *
 * An interface rather than a `Bot`, for one reason: a test must be able to see
 * WHO was written to. A message reaching the wrong person is the worst defect
 * this feature can have, and «сколько сообщений ушло» cannot see it.
 */
export interface HandoverMessenger {
  /** A personal offer, with «Беру» / «Не могу» under it. */
  offer(employeeId: number, handoverId: number, text: string): Promise<void>;
  /** The fan-out: the same shift, one «Беру» button, everybody still free. */
  fan(employeeIds: readonly number[], handoverId: number, text: string): Promise<void>;
  /** A plain message with nothing to tap. */
  plain(employeeId: number, text: string): Promise<void>;
  admins(text: string): Promise<void>;
  /** Письмо, которое админ не может себе выключить: смена осталась без человека.
   *  `action` — кнопка «Открыть график» на дату этой смены (см. `notify.ts`). */
  adminsAlways(text: string, action?: AdminAction): Promise<AdminReach>;
}

export interface HandoverDeps {
  db: Db;
  config: { teamTz: string; publicUrl: string };
  messenger: HandoverMessenger;
  /** Часы — ради тестов: «смена уже началась» зависит от момента, а не от даты. */
  now?: () => number;
}

/**
 * Отдавать уже нечего: однодневная смена началась, у многодневной начался
 * последний день.
 */
function isPast(deps: HandoverDeps, shift: Shift): boolean {
  if (shift.start == null) return false;
  const lastDay = { ...shift, date: shift.endDate ?? shift.date };
  return shiftStartMs(lastDay, deps.config.teamTz) <= (deps.now ?? Date.now)();
}

/**
 * Однодневная смена уже началась — отдавать и брать её поздно.
 *
 * Только однодневная: у недельного дежурства «начало» — понедельник, и в среду
 * оно формально «идёт», но остаток недели ещё можно передать (это решает
 * проверка «уже прошла» по `endDate` в `takeHandover`).
 */
function hasStarted(deps: HandoverDeps, shift: Shift): boolean {
  if (shift.start == null || (shift.endDate != null && shift.endDate !== shift.date)) return false;
  return shiftStartMs(shift, deps.config.teamTz) <= (deps.now ?? Date.now)();
}

/** Кнопка «Открыть график» на дату этой смены — у обеих эскалаций ниже. */
function scheduleAction(publicUrl: string, shift: Shift): AdminAction {
  return { text: "📅 Открыть график", webApp: scheduleLink(publicUrl, shift.date) };
}

export type Outcome = { ok: true } | { ok: false; reason: string };

/** The line every message and every journal row uses for this shift. */
function lineOf(shift: Shift): string {
  return entryLineOf(shift);
}

function auditPayload(db: Db, handover: Handover, shift: Shift | undefined, toEmployeeId: number | null) {
  return {
    handoverId: handover.id,
    shiftId: handover.shiftId,
    shiftLine: shift ? lineOf(shift) : null,
    fromEmployeeId: handover.fromEmployeeId,
    fromName: nameOf(db, handover.fromEmployeeId),
    toEmployeeId,
    toName: toEmployeeId != null ? nameOf(db, toEmployeeId) : null,
  };
}

function shiftOf(db: Db, handover: Handover): Shift | undefined {
  return handover.shiftId == null ? undefined : getShift(db, handover.shiftId);
}

/**
 * Every day a sick leave covers, as ISO dates.
 *
 * Local rather than shared: `eachDayIso` in `@planer/shared` does the same, and
 * this file needs the sick leave's own span only.
 */
function daysOf(entry: Shift): string[] {
  const days: string[] = [];
  for (let day = entry.date; day <= (entry.endDate ?? entry.date); ) {
    days.push(day);
    const next = new Date(`${day}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    day = next.toISOString().slice(0, 10);
  }
  return days;
}

/**
 * A sick leave was recorded — open one handover per shift it takes away.
 *
 * One per shift, never one per sick leave: a colleague ready to cover Wednesday
 * must not be forced to take Thursday too, and refusing Thursday must not carry
 * Wednesday away with it.
 *
 * Handovers are born with no addressee: the person is about to choose one in the
 * form. `offeredAt` starts counting from now anyway, so somebody who closes the
 * form and forgets still gets a fan-out three hours later instead of a shift
 * quietly left on a sick person.
 *
 * `startsBefore` (epoch ms) limits the pass to shifts starting before that moment;
 * `onlyDates` to shifts on those days (an approved extension asks only about its new days).
 */
export async function startHandovers(
  deps: HandoverDeps,
  input: { sickEntry: Shift; employeeId: number; startsBefore?: number; onlyDates?: ReadonlySet<string> },
): Promise<Handover[]> {
  const { db } = deps;
  const days = daysOf(input.sickEntry);
  const mine = listShiftsOverlapping(db, days[0]!, days[days.length - 1]!).filter(
    (entry) =>
      entry.employeeId === input.employeeId &&
      entry.id !== input.sickEntry.id &&
      // Only real work is handed over. Another absence overlapping the sick leave
      // is not a shift anybody can take, and offering it would read as «возьми
      // мой отпуск».
      entry.category !== "sick_leave" &&
      entry.category !== "vacation" &&
      entry.category !== "business_trip" &&
      entry.category !== "offsite" &&
      // Нераспознанная клетка `?` без времени не передаётся и не должна
      // сниматься тиком в «Не назначено».
      entry.start != null &&
      entry.end != null &&
      // Больничный задним числом: прошедшую или уже идущую смену не отдать никому,
      // а тревога админу «смена без человека» про прошлую среду — шум.
      !isPast(deps, entry) &&
      // The urgent branch of the tick (sick leave still waiting for an «ОК») hands over
      // only what starts before its threshold; everything later waits for the admin.
      (input.startsBefore == null || shiftStartMs(entry, deps.config.teamTz) < input.startsBefore) &&
      (input.onlyDates == null || eachDayIso(entry.date, entry.endDate ?? entry.date).some((d) => input.onlyDates!.has(d))),
  );

  // Extending a sick leave runs this again over days that already have offers.
  // Without this, «поболею ещё день» would re-ask the whole team about Wednesday.
  const alreadyOffered = new Set(
    listHandoversForEntry(db, input.sickEntry.id)
      .filter((handover) => handover.status !== "cancelled")
      .map((handover) => handover.shiftId),
  );
  // A live hand-over opened by ANOTHER sick leave counts too: two overlapping sick
  // leaves of one person cover the same shift, and a second offer of it would send
  // the team «Возьмёшь смену?» twice — and the urgent tick reaches this without an admin.
  for (const shiftId of shiftIdsWithLiveHandover(db, mine.map((shift) => shift.id))) alreadyOffered.add(shiftId);

  // Pass 1 is synchronous: every draft row exists before the first Telegram await. A crash
  // during the escalation letters below must not leave an approved sick leave without the
  // drafts of its later shifts — nothing would ever create them again.
  const made: Handover[] = [];
  const uncovered: { index: number; shift: Shift }[] = [];
  for (const shift of mine) {
    if (alreadyOffered.has(shift.id)) continue;
    const handover = createHandover(db, {
      shiftId: shift.id,
      fromEmployeeId: input.employeeId,
      sickEntryId: input.sickEntry.id,
      status: "offered",
      offeredToEmployeeId: null,
    });
    // Nobody free at all: the ladder has no rungs left, so the admins are told at
    // once. Waiting three hours for an answer from nobody would be a lie told by
    // the interface.
    if (handoverCandidates(db, shift).length === 0) uncovered.push({ index: made.length, shift });
    made.push(handover);
  }

  // Pass 2: the escalations. Each one re-reads its row, because the worker may delete the sick
  // leave while an earlier letter is in flight — a cancelled draft is not escalated.
  for (const { index, shift } of uncovered) {
    const current = getHandover(db, made[index]!.id);
    if (!current || current.status !== "offered") continue;
    const escalated = updateHandover(db, current.id, { status: "fanned", escalatedAt: new Date() })!;
    made[index] = escalated;
    recordAudit(db, "handover_escalated", input.employeeId, auditPayload(db, escalated, shift, null));
    await deps.messenger.adminsAlways(
      handoverEscalationText(nameOf(db, input.employeeId) ?? "Работник", lineOf(shift), [], 0),
      scheduleAction(deps.config.publicUrl, shift),
    );
  }
  return made;
}

/** The person picked a colleague. */
export async function offerTo(deps: HandoverDeps, handoverId: number, toEmployeeId: number): Promise<Outcome> {
  const { db } = deps;
  const handover = getHandover(db, handoverId);
  if (!handover || handover.status !== "offered") {
    if (handover?.status === "fanned") return { ok: false, reason: "Уже спросили всех — выбери «Беру» из общего сообщения" };
    return { ok: false, reason: "Передача уже закрыта" };
  }
  const voided = settleHandoverVoidReason(db, handover);
  if (voided) return { ok: false, reason: VOID_REFUSAL[voided] };
  const shift = shiftOf(db, handover)!;
  if (hasStarted(deps, shift)) return { ok: false, reason: STARTED_REFUSAL };
  // The screen filters candidates already; checking again here is not
  // belt-and-braces but the actual guard — the screen is not a defence, it is a
  // convenience, and the request can arrive from anywhere.
  if (!handoverCandidates(db, shift, { excludeIds: listDeclines(db, handoverId) }).some((e) => e.id === toEmployeeId)) {
    return { ok: false, reason: "Этот коллега в это время занят" };
  }

  const updated = updateHandover(db, handoverId, {
    status: "offered",
    offeredToEmployeeId: toEmployeeId,
    offeredAt: new Date(),
  })!;
  recordAudit(db, "handover_offered", handover.fromEmployeeId, auditPayload(db, updated, shift, toEmployeeId));
  await deps.messenger.offer(
    toEmployeeId,
    handoverId,
    handoverOfferText(nameOf(db, handover.fromEmployeeId) ?? "Коллега", lineOf(shift)),
  );
  return { ok: true };
}

/** `sent` — ушло ли «Кто может выйти?» хоть кому-то: экран не должен говорить «спросили», когда не спросили. */
export type FanOutcome = { ok: true; sent: boolean } | { ok: false; reason: string };

/** Nobody in particular any more — everybody still free gets asked. */
export async function fanOut(deps: HandoverDeps, handoverId: number): Promise<FanOutcome> {
  const { db } = deps;
  const handover = getHandover(db, handoverId);
  if (!handover || (handover.status !== "offered" && handover.status !== "fanned")) {
    return { ok: false, reason: "Передача уже закрыта" };
  }
  const voided = settleHandoverVoidReason(db, handover);
  if (voided) return { ok: false, reason: VOID_REFUSAL[voided] };
  const shift = shiftOf(db, handover);
  if (!shift) return { ok: false, reason: "Смены больше нет" };
  if (hasStarted(deps, shift) || isPast(deps, shift)) return { ok: false, reason: STARTED_REFUSAL };

  // Веер — один раз на передачу. «Не могу» ждёт ответа Telegram на нажатие, тик —
  // рассылки соседней передачи, и оба приходят сюда по одной строке. Проверка статуса выше
  // и запись ниже раньше пропускали обоих, и команда получала «Кто может выйти?» дважды
  // (H8). Рассылает только тот, чей условный переход прошёл; второму — `sent: false`.
  //
  // «Уже разослано» — это `fannedAt`, а не статус: эскалация «свободных нет» ставит
  // `fanned`, никому не написав, и «Спросить всех» по ней обязан дойти до того, кто с тех
  // пор освободился. Поэтому переход принимает `offered` (в том числе новый круг после
  // личного предложения) и `fanned` без `fannedAt`. Круг считается до перехода — без
  // await между ними, — и пустой круг `fannedAt` не ставит: никого не спросили, дорога
  // следующему вееру открыта.
  const recipients = handoverCandidates(db, shift, { excludeIds: listDeclines(db, handoverId) }).map((e) => e.id);
  const sending = recipients.length > 0;
  const moved = transition<Handover>(
    db,
    handovers,
    handoverId,
    ["offered", "fanned"],
    { status: "fanned", offeredToEmployeeId: null, fannedAt: sending ? new Date() : null },
    or(eq(handovers.status, "offered"), isNull(handovers.fannedAt)),
  );
  if (!moved) {
    return getHandover(db, handoverId)?.status === "fanned" ? { ok: true, sent: false } : { ok: false, reason: "Передача уже закрыта" };
  }
  const updated = getHandover(db, handoverId)!;
  // Пустой круг по уже `fanned` ничего не меняет — строка в журнале была бы о несостоявшемся.
  if (sending || handover.status === "offered") {
    recordAudit(db, "handover_fanned", handover.fromEmployeeId, auditPayload(db, updated, shift, null));
  }
  if (sending) {
    await deps.messenger.fan(
      recipients,
      handoverId,
      handoverFanText(nameOf(db, handover.fromEmployeeId) ?? "Коллега", lineOf(shift)),
    );
  } else if (!handover.escalatedAt) {
    // Последний свободный отказался — сразу эскалируем админам, не дожидаясь окна 12 ч.
    await escalate(deps, handoverId);
  }
  return { ok: true, sent: sending };
}

/**
 * Сказать нажавшему «принято» — после решения, но до рассылки.
 *
 * Рассылка — это десятки сообщений по очереди, а Telegram не принимает ответ на
 * нажатие позже ~15 с. Пока бот отвечал в самом конце, у человека крутился
 * спиннер, а опоздавший ответ ронял обработчик раньше, чем тот снимал кнопки.
 * Решение к этому моменту уже в базе, так что сказать «принято» — правда.
 * Сбой ответа рассылку не отменяет: смена уже переехала.
 */
export type OnDecided = () => Promise<unknown>;

async function tellDecided(onDecided: OnDecided | undefined): Promise<void> {
  try {
    await onDecided?.();
  } catch (err) {
    console.error("handover: ответ на нажатие не ушёл:", safeErrorMessage(err));
  }
}

/** «Не могу». */
export async function declineHandover(
  deps: HandoverDeps, handoverId: number, employeeId: number, onDecided?: OnDecided,
): Promise<Outcome> {
  const { db } = deps;
  const handover = getHandover(db, handoverId);
  if (!handover || (handover.status !== "offered" && handover.status !== "fanned")) {
    return { ok: false, reason: "Эту смену уже закрыли" };
  }
  // «Не могу» есть только в личном предложении, а кнопка в чате живёт вечно.
  // Без этих двух проверок второй тап (или старое сообщение, нажатое после
  // веера) снова рассылал смену всей команде, а отказ по предложению, которое
  // админ уже переадресовал другому, отбирал смену и у нового адресата.
  if (handover.status === "fanned") return { ok: false, reason: "Уже спросили всех — спасибо" };
  if (handover.offeredToEmployeeId !== employeeId) return { ok: false, reason: "Это предложение уже ушло другому" };
  const voided = settleHandoverVoidReason(db, handover);
  if (voided) return { ok: false, reason: VOID_REFUSAL[voided] };
  const shift = shiftOf(db, handover);
  if (!shift) return { ok: false, reason: "Смены больше нет" };
  if (hasStarted(deps, shift) || isPast(deps, shift)) return { ok: false, reason: STARTED_REFUSAL };
  addDecline(db, handoverId, employeeId);
  recordAudit(db, "handover_declined", employeeId, auditPayload(db, handover, shift, employeeId));
  await tellDecided(onDecided);
  // Straight to the fan-out: a refusal is an answer, and waiting out the silence
  // window after it would burn three hours on a question already answered.
  await fanOut(deps, handoverId);
  return { ok: true };
}

/**
 * «Беру».
 *
 * The claim and the move are ONE synchronous transaction, and it completes
 * BEFORE a single message is sent. This repository has already paid twice for
 * the other order — the birthday broadcast and the vacant-slot double post both
 * spammed the whole team, and both had the same shape: a status guard written
 * AFTER an await. better-sqlite3 is synchronous and this is one process, so a
 * claim that finishes before the first await cannot be raced.
 *
 * The double-booking check lives inside that transaction too: hours passed since
 * the offer went out, and «свободен» stops being true without warning.
 */
export async function takeHandover(
  deps: HandoverDeps, handoverId: number, employeeId: number, today: string, onDecided?: OnDecided,
): Promise<Outcome> {
  const { db } = deps;
  const claimed = db.transaction(() => {
    const handover = getHandover(db, handoverId);
    if (!handover || (handover.status !== "offered" && handover.status !== "fanned")) {
      return { ok: false as const, reason: "Уже забрали или предложение отменили" };
    }
    // Смена могла уйти от дающего, пока сообщение висело в чате: админ поставил
    // её другому, обмен, укороченный больничный. Без этой проверки «Беру»
    // отбирало смену у нового хозяина молча — письма уходили дающему.
    const voided = settleHandoverVoidReason(db, handover);
    if (voided) return { ok: false as const, reason: VOID_REFUSAL[voided] };
    const shift = shiftOf(db, handover)!;

    // Брать может только тот, кого спрашивают сейчас. Кнопка под личным
    // предложением переживает переадресацию: без проверки прежний адресат
    // забирал смену, которую админ уже предложил другому, — а тот ждал её.
    // Черновик без адресата не трогаем: его кнопки ни у кого нет.
    // В веере отказавшийся не в круге (`fanOut` его исключает) — его старая
    // кнопка не должна возвращать его туда в обход.
    if (handover.status === "offered" && handover.offeredToEmployeeId != null && handover.offeredToEmployeeId !== employeeId) {
      return { ok: false as const, reason: "Это предложение уже ушло другому" };
    }
    if (handover.status === "fanned" && listDeclines(db, handoverId).includes(employeeId)) {
      return { ok: false as const, reason: "Ты уже ответил(а) «Не могу» на эту смену" };
    }

    // «Беру» живёт в чате вечно. Без этих двух проверок кнопка под старым
    // сообщением брала смену человеку, которого админ тем временем вывел из
    // обменов, или переносила во «взято» смену, которая уже прошла.
    const taker = getEmployeeById(db, employeeId);
    if (!taker || !canSwap(taker)) {
      return { ok: false as const, reason: "Ты сейчас не участвуешь в обменах — смену взять нельзя" };
    }
    // `endDate` — не `date`: диапазоном пишется только отпуск, больничный и
    // командировка (`entrySpanError`), и у такой записи `date` остаётся первым
    // днём всей полосы. Сравнение по одному `date` гасило бы передачу смены на
    // ещё идущий остаток полосы, как будто она уже прошла.
    if ((shift.endDate ?? shift.date) < today) {
      return { ok: false as const, reason: "Эта смена уже прошла" };
    }
    if (hasStarted(deps, shift)) return { ok: false as const, reason: STARTED_REFUSAL };

    // Та же `busyWith`, что и у списка кандидатов: «Беру» и «кому предложить»
    // не могут расходиться в том, кто занят. Она же видит ночь накануне (H7).
    // Отказ называет мешающую запись: мешать может и отпуск, и «своя смена»
    // про отпуск была бы неправдой — человек искал бы смену, которой нет.
    const clash = busyWith(db, employeeId, shift, { ignoreEntryId: shift.id });
    if (clash) return { ok: false as const, reason: clipForCallbackAnswer(`У тебя в это время уже стоит: ${shiftLineOf(db, clash.id)}`) };

    updateShift(db, shift.id, { employeeId });
    // Если передали выходную смену с биржи, переносим связку `weekend_assignments`
    // на фактически вышедшего человека (для `assignees` слота и честного payroll).
    // На слоте действует UNIQUE(slot_id, employee_id): если у забирающего уже есть
    // `declined`-строка, убираем её; если живая (например, слот на двоих) — просто
    // отвязываем `shiftId` у старой строки, чтобы не уронить передачу.
    if (shift.category === "weekend_work") {
      const linked = db.select().from(weekendAssignments).where(eq(weekendAssignments.shiftId, shift.id)).all();
      for (const row of linked) {
        if (row.employeeId === employeeId) continue;
        const existing = db
          .select()
          .from(weekendAssignments)
          .where(and(eq(weekendAssignments.slotId, row.slotId), eq(weekendAssignments.employeeId, employeeId)))
          .get();
        if (existing && existing.id !== row.id) {
          if (existing.status === "declined") {
            db.delete(weekendAssignments).where(eq(weekendAssignments.id, existing.id)).run();
            db.update(weekendAssignments).set({ employeeId }).where(eq(weekendAssignments.id, row.id)).run();
          } else {
            db.update(weekendAssignments).set({ shiftId: null }).where(eq(weekendAssignments.id, row.id)).run();
          }
        } else {
          db.update(weekendAssignments).set({ employeeId }).where(eq(weekendAssignments.id, row.id)).run();
        }
      }
    }
    // Висящие обмены на переданную смену больше недействительны.
    expirePendingSwapsForShift(db, shift.id);
    const updated = updateHandover(db, handoverId, {
      status: "taken",
      takenByEmployeeId: employeeId,
      resolvedAt: new Date(),
    })!;
    return { ok: true as const, handover: updated, shift };
  });

  if (!claimed.ok) return claimed;
  await tellDecided(onDecided);

  // Everything below is I/O and may fail. The shift has already moved — the part
  // that must not depend on Telegram being reachable.
  const line = lineOf(claimed.shift);
  const takerName = nameOf(db, employeeId) ?? "Коллега";
  const giverName = nameOf(db, claimed.handover.fromEmployeeId) ?? "Коллега";
  recordAudit(db, "handover_taken", employeeId, auditPayload(db, claimed.handover, claimed.shift, employeeId));
  await deps.messenger.plain(employeeId, handoverTakenTextForTaker(line));
  await deps.messenger.plain(claimed.handover.fromEmployeeId, handoverTakenTextForGiver(takerName, line));
  await deps.messenger.admins(handoverTakenTextForAdmins(takerName, giverName, line));
  return { ok: true };
}

/** The admins are told the shift is still uncovered. Once, not every five minutes. */
export async function escalate(deps: HandoverDeps, handoverId: number): Promise<Outcome> {
  const { db } = deps;
  const handover = getHandover(db, handoverId);
  if (!handover || (handover.status !== "offered" && handover.status !== "fanned")) {
    return { ok: false, reason: "Передача уже закрыта" };
  }
  const voided = settleHandoverVoidReason(db, handover);
  if (voided) return { ok: false, reason: VOID_REFUSAL[voided] };
  const shift = shiftOf(db, handover);
  if (!shift) return { ok: false, reason: "Смены больше нет" };
  if (hasStarted(deps, shift) || isPast(deps, shift)) return { ok: false, reason: STARTED_REFUSAL };

  const declinedIds = listDeclines(db, handoverId);
  // Имена — одним запросом, а не на каждого отказавшегося; порядок — порядок отказов.
  const declinedPeople = employeesByIds(db, declinedIds);
  const declinedNames = declinedIds.map((id) => declinedPeople.get(id)?.displayName ?? `работник #${id}`);
  const silent = handoverCandidates(db, shift, { excludeIds: declinedIds }).length;

  // Отметка до отправки — против второго письма, если тик пересечётся сам с
  // собой. Но письмо, не дошедшее ни до кого (обрыв сети), — не сказанное:
  // отметку снимаем, иначе следующий тик промолчит, а `expireHandover` потом
  // промолчит тоже, «потому что админы уже знают».
  const updated = updateHandover(db, handoverId, { escalatedAt: new Date() })!;
  const reach = await deps.messenger.adminsAlways(
    handoverEscalationText(
      nameOf(db, handover.fromEmployeeId) ?? "Работник",
      lineOf(shift),
      declinedNames,
      silent,
    ),
    scheduleAction(deps.config.publicUrl, shift),
  );
  if (reachedNobody(reach)) {
    updateHandover(db, handoverId, { escalatedAt: null });
    return { ok: false, reason: "Письмо админам не дошло" };
  }
  recordAudit(db, "handover_escalated", null, auditPayload(db, updated, shift, null));
  return { ok: true };
}

/**
 * The shift started and nobody took it. Silent by design — the admins already know.
 *
 * Однодневная смена, всё ещё стоящая на дающем, с него снимается — «Не
 * назначено» (решение владельца от 2026-09-28). Иначе больной числился
 * отработавшим в отчёте, а в сетке не было дыры, которую админ ищет глазами.
 * Многодневную не трогаем: снять неделю из-за одного дня больничного значило
 * бы оставить без человека и дни, которые он отработает.
 */
export function expireHandover(deps: HandoverDeps, handoverId: number): void {
  const { db } = deps;
  const unassigned = db.transaction(() => {
    const handover = getHandover(db, handoverId);
    if (!handover) return undefined;
    updateHandover(db, handoverId, { status: "expired", resolvedAt: new Date() });
    const shift = shiftOf(db, handover);
    if (!shift || shift.employeeId !== handover.fromEmployeeId) return undefined;
    if (shift.endDate != null && shift.endDate !== shift.date) return undefined;
    updateShift(db, shift.id, { employeeId: null });
    expirePendingSwapsForShift(db, shift.id);
    return { handover, shift };
  });
  if (unassigned) {
    recordAudit(db, "handover_unassigned", null, auditPayload(db, unassigned.handover, unassigned.shift, null));
  }
}

/**
 * Cut the handovers loose from a sick leave that is about to be deleted.
 *
 * `sickEntryId` is a foreign key, so the entry row cannot go while handovers
 * point at it — the delete fails with `invalid_reference`, which is how this was
 * found. Nulling the pointer rather than deleting the handovers is the same
 * choice already made for `shiftId`: the row must outlive what it pointed at,
 * because «Аня отдавала эту смену, и её никто не взял» stays true after the sick
 * leave is gone.
 *
 * Call AFTER cancelling, never instead of it: this only unlinks, it tells nobody.
 */
export function detachHandoversFromEntry(db: Db, sickEntryId: number): void {
  for (const handover of listHandoversForEntry(db, sickEntryId)) {
    updateHandover(db, handover.id, { sickEntryId: null });
  }
}

/**
 * «Выходить не нужно» — тому, кто ждал решения по этой передаче.
 *
 * Кто ждал: адресат личного предложения или, если уже спросили всех, каждый, кто
 * ещё мог её взять. Круг веера пересчитывается, а не хранится: кто с тех пор
 * стал занят, про предложение, которое уже не мог принять, не услышит.
 *
 * Нынешнему хозяину смены не пишем никогда: если админ поставил её тому самому
 * человеку, которому её предлагали, «выходить не нужно» было бы ровно обратным
 * правде. `text` — какой «отбой»: больной снял больничный или смену закрыл админ.
 */
async function tellCancelled(deps: HandoverDeps, handover: Handover, shift: Shift, text: string): Promise<void> {
  const { db } = deps;
  const waiting =
    handover.status === "offered" && handover.offeredToEmployeeId != null
      ? [handover.offeredToEmployeeId]
      : handover.status === "fanned"
        ? handoverCandidates(db, shift, { excludeIds: listDeclines(db, handover.id) }).map((e) => e.id)
        : [];
  for (const employeeId of waiting) {
    if (employeeId === shift.employeeId) continue;
    await deps.messenger.plain(employeeId, text);
  }
}

/** «Отбой» по отменённому больничному — от лица больного. */
function sickCancelledText(db: Db, handover: Handover, shift: Shift): string {
  return handoverCancelledText(nameOf(db, handover.fromEmployeeId) ?? "Коллега", lineOf(shift));
}

/** Почему передача больше не имеет смысла; `null` — жива. */
export type VoidReason = "gone" | "reassigned" | "uncovered";

/**
 * Передача жива, только пока её смена есть, смена всё ещё у дающего, а
 * больничный, ради которого её отдают, существует и покрывает её день.
 *
 * Правило у самой передачи, а не в путях, меняющих смену: таких путей восемь
 * (правка и удаление админом, диапазон, обмен в API и в боте, архивация,
 * выходные, импорт), часть из них синхронна и без бота. Пока «Беру» верило
 * передаче на слово, кнопка под старым сообщением отбирала смену у того, кому
 * админ её уже поставил. Девятый путь, добавленный позже, забыл бы про вызов —
 * а спросить у передачи не может забыть никто.
 *
 * Вернуть смену больной — значит вернуть передаче смысл: правило смотрит на то,
 * что есть сейчас, а не на историю правок.
 */
export function handoverVoidReason(db: Db, handover: Handover): VoidReason | null {
  const shift = shiftOf(db, handover);
  if (!shift) return "gone";
  if (shift.employeeId !== handover.fromEmployeeId) return "reassigned";
  const sick = handover.sickEntryId == null ? undefined : getShift(db, handover.sickEntryId);
  if (!sick) return "gone";
  // Админ мог перевести запись в отпуск или другой вид: строка жива, дни те же, а
  // больного уже нет. Без этой проверки «Беру» забирало смену у здорового.
  if (sick.category !== "sick_leave") return "uncovered";
  // Пересечение промежутков, а не «дата смены внутри больничного»: недельное
  // дежурство с понедельника при больничном со среды — та же передача, и
  // `shift.date` у него остаётся понедельником всю неделю.
  if ((shift.endDate ?? shift.date) < sick.date || shift.date > (sick.endDate ?? sick.date)) return "uncovered";
  return null;
}

/**
 * Жива ли передача — с попыткой переноса: мёртвое основание, но тот же день покрывает другой
 * одобренный больничный дающего → передача перевешивается на него (`adoptByOtherSickLeave`) и
 * жива. Пишет в базу, когда переносит.
 *
 * Одна функция для всех, кто спрашивает: тик, «Беру», «предложить», список черновиков. Пока тик
 * переносил, а остальные смотрели только `handoverVoidReason`, между правкой записи мимо
 * `cancelHandoversForEntryDb` и следующим тиком «Беру» отвечало «больничный сняли» про
 * человека, который по-прежнему болен, а черновик пропадал из формы.
 */
export function settleHandoverVoidReason(db: Db, handover: Handover): VoidReason | null {
  const reason = handoverVoidReason(db, handover);
  if (reason && adoptByOtherSickLeave(db, handover)) return null;
  return reason;
}

const STARTED_REFUSAL = "Эта смена уже началась";

/** Предел Telegram для ответа на нажатие кнопки. */
const CALLBACK_ANSWER_MAX = 200;

/**
 * Отказ «Беру» уходит ответом на нажатие, а длиннее 200 символов Telegram его не
 * примет — и человек не увидит ничего. Строка записи несёт подпись до 200
 * символов, поэтому режем с «…»: начало (день, часы) важнее хвоста подписи. По
 * символам, а не по UTF-16: эмодзи в подписи не должен разломиться пополам.
 */
function clipForCallbackAnswer(text: string): string {
  const chars = Array.from(text);
  return chars.length <= CALLBACK_ANSWER_MAX ? text : `${chars.slice(0, CALLBACK_ANSWER_MAX - 1).join("")}…`;
}

/** Что сказать нажавшему «Беру» или «предложить», когда передача мертва. */
export const VOID_REFUSAL: Record<VoidReason, string> = {
  gone: "Смены больше нет — её изменил админ",
  reassigned: "Смену уже переназначили",
  uncovered: "Больничный на этот день сняли — смена снова у коллеги",
};

/**
 * Погасить мёртвую передачу и сказать «отбой» тем, кто ждал.
 *
 * У `"gone"` писем нет: назвать удалённую смену нечем, а «Беру» под старым
 * сообщением само ответит, что смены больше нет.
 */
export async function voidHandover(deps: HandoverDeps, handoverId: number, reason: VoidReason): Promise<void> {
  const { db } = deps;
  const handover = getHandover(db, handoverId);
  if (!handover || (handover.status !== "offered" && handover.status !== "fanned")) return;
  const shift = shiftOf(db, handover);
  const updated = updateHandover(db, handoverId, { status: "cancelled", resolvedAt: new Date() })!;
  recordAudit(db, "handover_cancelled", handover.fromEmployeeId, { ...auditPayload(db, updated, shift, null), reason });
  if (!shift || reason === "gone") return;
  // «Больничный сняли» — правда только у `uncovered`; переназначение — дело админа.
  const text = reason === "uncovered" ? sickCancelledText(db, handover, shift) : handoverClosedText(lineOf(shift));
  await tellCancelled(deps, handover, shift, text);
}

/**
 * The sick leave went away, or shrank — kill the handovers it no longer justifies.
 *
 * `stillCoveredDates` is what the sick leave covers NOW: empty when it was
 * removed outright. A handover whose day is still covered stays alive, so
 * shortening a sick leave by one day does not cancel the other days' offers.
 *
 * Taken handovers are left alone on purpose. That shift already has an owner and
 * is in their schedule; «не выходи» after the fact would be a message about
 * something that is no longer true.
 */
export async function cancelHandoversForEntry(
  deps: HandoverDeps,
  sickEntryId: number,
  stillCoveredDates: readonly string[],
): Promise<number> {
  const cancelled = cancelHandoversForEntryDb(deps.db, sickEntryId, stillCoveredDates);
  await notifyCancelledHandovers(deps, cancelled);
  return cancelled.length;
}

/** A handover cancelled by `cancelHandoversForEntryDb`, with what the «отбой» letter needs. */
export interface CancelledHandover {
  /** As it was BEFORE the cancel: the letter goes to whoever was waiting under that status. */
  handover: Handover;
  shift: Shift | undefined;
}

/**
 * The synchronous half of `cancelHandoversForEntry`: statuses and audit only, no
 * Telegram. Split out so a caller that must finish its DB work before the first
 * await (rejecting a sick leave) can do so and send the letters afterwards.
 *
 * Архивация тоже зовёт её на каждый удаляемый больничный, и передача, перевешенная здесь
 * на идущий больничный, этим не выживает: следом тот же путь зовёт
 * `cancelLiveHandoversOfEmployeeDb`, и она гаснет там — одним админским «отбоем».
 */
export function cancelHandoversForEntryDb(
  db: Db,
  sickEntryId: number,
  stillCoveredDates: readonly string[],
): CancelledHandover[] {
  const covered = new Set(stillCoveredDates);
  const cancelled: CancelledHandover[] = [];
  for (const handover of listHandoversForEntry(db, sickEntryId)) {
    if (handover.status !== "offered" && handover.status !== "fanned") continue;
    const shift = shiftOf(db, handover);
    if (shift && eachDayIso(shift.date, shift.endDate ?? shift.date).some((d) => covered.has(d))) continue;
    if (adoptByOtherSickLeave(db, handover)) continue;

    const updated = updateHandover(db, handover.id, { status: "cancelled", resolvedAt: new Date() })!;
    recordAudit(db, "handover_cancelled", handover.fromEmployeeId, auditPayload(db, updated, shift, null));
    cancelled.push({ handover, shift });
  }
  return cancelled;
}

/**
 * Разрез больничного: живые передачи старой строки, чья смена лежит в днях отколотого куска,
 * переходят на этот кусок — до гашения по дням первого куска.
 *
 * Не через `adoptByOtherSickLeave`: тот берёт только одобренные дни, а кусок заявки, ждущей
 * «ОК», не одобрен — и передача гасла, коллегам уходил «отбой» про человека, который болен
 * по-прежнему (H9). Здесь основание не новое, а тот же больничный, разрезанный админом, так
 * что одобрение ни при чём. Статус и `fannedAt` не трогаем: это та же рассылка, а разосланная
 * заново она спросила бы коллег о той же смене второй раз.
 *
 * Не переносим смену, которую ещё покрывает `kept` — первый кусок, сохранивший id: передача на
 * нём жива и так, а перевешенная на отколотый погасла бы при его правке, хотя смена покрыта.
 * И не переносим смену, ушедшую другому, — то же условие, что у `adoptByOtherSickLeave`: такая
 * передача мертва и должна погаснуть, а не ожить на новом куске.
 */
export function moveHandoversToSplitPiecesDb(db: Db, sickEntryId: number, kept: Shift, pieces: readonly Shift[]): void {
  // Пересечение промежутков — то же правило, что у `handoverVoidReason`.
  const overlaps = (shift: Shift, span: Shift) => (shift.endDate ?? shift.date) >= span.date && shift.date <= (span.endDate ?? span.date);
  for (const handover of listHandoversForEntry(db, sickEntryId)) {
    if (handover.status !== "offered" && handover.status !== "fanned") continue;
    const shift = shiftOf(db, handover);
    if (!shift || shift.employeeId !== handover.fromEmployeeId || overlaps(shift, kept)) continue;
    const piece = pieces.find((p) => overlaps(shift, p));
    if (piece) updateHandover(db, handover.id, { sickEntryId: piece.id });
  }
}

/**
 * Все живые передачи человека гаснут — путь архивации. Удалённые больничные (с сегодня)
 * гасит `cancelHandoversForEntryDb`, но идущий больничный архивация не трогает, и его
 * передачи на будущие смены — вместе с перевешенными на него с удалённых — оставались бы
 * живыми над сменами, которые архивация тут же отдаёт в «Не назначено»: их погасил бы тик
 * со своим «смену закрыли» вместо админского «отбоя». Без переноса — переносить не на кого,
 * человек уходит из команды.
 */
export function cancelLiveHandoversOfEmployeeDb(db: Db, employeeId: number): CancelledHandover[] {
  const cancelled: CancelledHandover[] = [];
  for (const handover of listLiveHandoversFrom(db, employeeId)) {
    const shift = shiftOf(db, handover);
    const updated = updateHandover(db, handover.id, { status: "cancelled", resolvedAt: new Date() })!;
    recordAudit(db, "handover_cancelled", handover.fromEmployeeId, auditPayload(db, updated, shift, null));
    cancelled.push({ handover, shift });
  }
  return cancelled;
}

/**
 * Дни, на которые админ уже сказал «да»: весь больничный, если он ничего не ждёт; только
 * прежний одобренный промежуток, если ждёт продление; ничего, если ждёт он целиком.
 */
function approvedSpanOf(sick: Shift): { date: string; endDate: string } | null {
  if (sick.approvalRequestedAt == null) return { date: sick.date, endDate: sick.endDate ?? sick.date };
  if (sick.approvedDate == null) return null;
  return { date: sick.approvedDate, endDate: sick.approvedEndDate ?? sick.approvedDate };
}

/**
 * Больничный, ради которого отдавали смену, ушёл (удалён, укорочен, отклонён, стал отпуском),
 * а тот же день покрывает другой одобренный больничный того же человека — передача остаётся
 * живой и переходит к нему. `true` — перешла, гасить её не нужно.
 *
 * Перевесить, а не погасить и открыть заново: человек болен по-прежнему, и смена всё так же
 * ищет хозяина. Погашенная передача сказала бы ждавшим «больничный сняли — выходить не
 * нужно», а новая через три часа спросила бы их снова о той же смене; отказы («Не могу»)
 * и уже отправленная эскалация пропали бы вместе со старой строкой. Без этого смена
 * оставалась на больном вовсе без лестницы: тик открывает передачи только ждущим «ОК».
 *
 * Только одобренные дни: больничный, ждущий «ОК», смену не отдаёт — для него срочную
 * передачу откроет тик (`forceUrgentSickHandovers`) по своим правилам.
 */
export function adoptByOtherSickLeave(db: Db, handover: Handover): boolean {
  const shift = shiftOf(db, handover);
  if (!shift || shift.employeeId !== handover.fromEmployeeId) return false;
  const shiftEnd = shift.endDate ?? shift.date;
  const other = listShiftsOverlapping(db, shift.date, shiftEnd).find((sick) => {
    if (sick.category !== "sick_leave" || sick.employeeId !== handover.fromEmployeeId || sick.id === handover.sickEntryId) {
      return false;
    }
    const span = approvedSpanOf(sick);
    // Пересечение промежутков — то же правило, что у `handoverVoidReason`.
    return span != null && shiftEnd >= span.date && shift.date <= span.endDate;
  });
  if (!other) return false;
  updateHandover(db, handover.id, { sickEntryId: other.id });
  return true;
}

/** The asynchronous half: tell whoever was waiting that the offer is off. */
export async function notifyCancelledHandovers(
  deps: HandoverDeps,
  cancelled: readonly CancelledHandover[],
  opts: { byAdmin?: boolean } = {},
): Promise<void> {
  for (const { handover, shift } of cancelled) {
    if (!shift) continue;
    // «Снял(а) больничный» is true only on the worker's own path; on an admin path it would blame the worker.
    const text = opts.byAdmin ? handoverWithdrawnByAdminText(lineOf(shift)) : sickCancelledText(deps.db, handover, shift);
    await tellCancelled(deps, handover, shift, text);
  }
}
