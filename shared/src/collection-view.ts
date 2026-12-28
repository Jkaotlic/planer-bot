import { describeDaysUntil } from "./birthday";
import {
  collectionStatus,
  formatDayMonth,
  formatMoney,
  isCollectionActive,
  isCollectionOverdue,
  recipientsPhrase,
  type CollectionShape,
  type CollectionStatus,
} from "./collection";

export type CollectionStatusTone = "pending" | "ready" | "sent";

/** Чип статуса сбора — общий для обеих консолей. */
export function collectionStatusBadge(
  row: {
    collection: Pick<CollectionShape, "closedAt" | "deadline" | "eventDate" | "celebratedOn" | "kind" | "sendCount" | "collectUrl"> & { sentCount?: number };
    status: CollectionStatus;
    active: boolean;
  },
  today?: string,
): { label: string; tone: CollectionStatusTone } {
  if (!row.active) return { label: "Закрыт", tone: "pending" };
  if (today && isCollectionOverdue(row.collection, today)) {
    const sent = row.collection.sentCount ?? 0;
    return {
      label: row.status === "sent" ? `Срок прошёл · разослано ${sent}` : "Срок прошёл",
      tone: "pending",
    };
  }
  if (row.status === "sent") return { label: `Разослано · ${row.collection.sentCount ?? 0}`, tone: "sent" };
  if (row.status === "ready") return { label: "Готово к отправке", tone: "ready" };
  return { label: "Нет ссылки на сбор", tone: "pending" };
}

/** Тот же чип для раунда дня рождения из списка ближайших. */
export function birthdayRoundStatusBadge(
  campaign: (CollectionShape & { sentCount: number }) | null,
  today: string,
): { label: string; tone: CollectionStatusTone } {
  if (!campaign) return { label: "Нет ссылки на сбор", tone: "pending" };
  return collectionStatusBadge(
    {
      collection: campaign,
      status: collectionStatus(campaign),
      active: isCollectionActive(campaign, today),
    },
    today,
  );
}

/** "5 августа · через 4 дня" */
export function birthdayWhenLabel(birthday: { birthDateLabel: string; daysUntil: number }): string {
  return `${birthday.birthDateLabel} · ${describeDaysUntil(birthday.daysUntil)}`;
}

/** "1 коллега" / "3 коллеги" / "5 коллег" — именительный падеж. */
export function recipientsSubject(count: number): string {
  const mod100 = count % 100;
  const mod10 = count % 10;
  if (mod100 >= 11 && mod100 <= 14) return `${count} коллег`;
  if (mod10 === 1) return `${count} коллега`;
  if (mod10 >= 2 && mod10 <= 4) return `${count} коллеги`;
  return `${count} коллег`;
}

/** «по 1 000 ₽ · нужно 25 000 ₽» — только то, что заполнено. */
export function collectionMoneyLine(c: { amountPerPerson: number | null; totalGoal: number | null }): string | null {
  const parts: string[] = [];
  if (c.amountPerPerson != null) parts.push(`по ${formatMoney(c.amountPerPerson)}`);
  if (c.totalGoal != null) parts.push(`нужно ${formatMoney(c.totalGoal)}`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/** Повод из одних пробелов поводом не считается. */
export function canCreateCollection(title: string): boolean {
  return title.trim().length > 0;
}

/**
 * Повод и виновник — одной фразой через тире, без двойного имени для ДР.
 * `collectionTitle` для `kind: "birthday"` уже возвращает «День рождения — Пётр Иванов»,
 * и прежний `cardSubject` дописывал «— Пётр Иванов» второй раз.
 */
export function collectionCardSubject(row: { title: string; personName: string | null }): string {
  if (!row.personName) return row.title;
  const suffix = ` — ${row.personName}`;
  if (row.title.endsWith(suffix)) return row.title;
  return `${row.title}${suffix}`;
}

/** Подпись кнопки отправки/напоминания. */
export function collectionSendButtonLabel(preview: { sendCount: number; recipients: readonly unknown[]; lastSentAt: string | null }): string {
  if (preview.sendCount === 0) return `Разослать ${recipientsPhrase(preview.recipients.length)}`;
  const when = preview.lastSentAt ? ` · рассылалось ${formatDayMonth(preview.lastSentAt.slice(0, 10))}` : "";
  return `Напомнить ещё раз${when}`;
}

/** Крайняя дата сбора для карточки: дедлайн главнее события. */
export function collectionEdgeLine(c: Pick<CollectionShape, "deadline" | "eventDate" | "celebratedOn">): string | null {
  if (c.deadline) return `до ${formatDayMonth(c.deadline)}`;
  if (c.eventDate) return formatDayMonth(c.eventDate);
  if (c.celebratedOn) return formatDayMonth(c.celebratedOn);
  return null;
}

/** Пустое поле — это «не задано», а не ноль. */
export function parseMoneyInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? Math.round(parsed) : null;
}
