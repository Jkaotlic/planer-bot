import { useEffect, useState } from "react";
import { useDialogA11y } from "../lib/use-dialog-a11y";
import { ENTRY_LOCATION_MAX, ENTRY_NOTE_MAX, ENTRY_TITLE_MAX } from "@planer/shared";
import { apiClient, type AdminSlotView, type PayrollRow, type SlotInterest } from "../api/client";
import { initialsOf, personPalette, pluralizeRu } from "../lib/people";
import { formatDayLabel, parseISODate } from "../lib/week";
import { useTeamToday } from "../lib/team-today";
import { CategoryChip } from "../categories";
import { ConfirmButton } from "../components/ConfirmButton";
import { routeAuthError, useAuthRequired } from "../auth-required";

/** First & last calendar day of the month containing `d`, as "YYYY-MM-DD". */
function monthRange(d: Date): { from: string; to: string } {
  const y = d.getFullYear();
  const m = d.getMonth();
  const iso = (day: Date) => `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
  return { from: iso(new Date(y, m, 1)), to: iso(new Date(y, m + 1, 0)) };
}

/** "Работа в выходные дни": open vacant slots with fairness-ranked volunteers to assign, and a payroll ledger with CSV export. */
/**
 * What to say after opening a weekend slot.
 *
 * The call for volunteers only reaches people who have linked Telegram, and a
 * bare «смена открыта» reads as «спросил команду» even when it asked a third of
 * it. Mirrored in the other console — see the twin of this file.
 */
/**
 * Что сказать после назначения на выходной. `null` — всё дошло или письма не
 * было (повторное назначение) — говорить не о чем.
 *
 * Запись в графике появляется сразу, и без этой строки админ считал человека
 * предупреждённым, хотя письмо не дошло (нет Telegram, бот заблокирован).
 */
export function assignNotice(notified: boolean | undefined): string | null {
  return notified === false ? "Назначено, но сообщение в Telegram не дошло — предупреди человека лично." : null;
}

export function reachNotice(delivered: number, intended: number): string {
  if (delivered >= intended) return `Смена открыта — спросили всю команду (${intended}).`;
  return `Смена открыта, но уведомление дошло до ${delivered} из ${intended}: остальные ещё не подключили телеграм.`;
}

/**
 * Что сказать после «Набрали, закрыть». Число — сколько желающих без назначения
 * получили «уже набрали»: без него админ не знал, ушёл ли кому-то отбой.
 * Зеркало мини-аппа — см. `miniapp/src/screens/admin/AdminWeekendScreen.tsx`.
 */
export function closeNotice(toldOff: number): string {
  return `Закрыто. Написали желающим: ${toldOff}`;
}

export function WeekendAdminScreen() {
  const onAuthRequired = useAuthRequired();
  const [slots, setSlots] = useState<AdminSlotView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busySlotIds, setBusySlotIds] = useState<ReadonlySet<number>>(() => new Set());
  const [showPost, setShowPost] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  /** «Не дошло» — красным, а не зелёной строкой успеха: зелёный читался как «всё хорошо». */
  const [warning, setWarning] = useState<string | null>(null);

  function setSlotBusy(slotId: number, active: boolean) {
    setBusySlotIds((prev) => {
      const next = new Set(prev);
      if (active) next.add(slotId);
      else next.delete(slotId);
      return next;
    });
  }

  async function reloadSlots() {
    setSlots(await apiClient.getWeekendSlots());
  }

  useEffect(() => {
    let cancelled = false;
    apiClient
      .getWeekendSlots()
      .then((s) => {
        if (!cancelled) setSlots(s);
      })
      .catch((err: unknown) => {
        if (routeAuthError(err, onAuthRequired)) return;
        if (!cancelled) setError(err instanceof Error ? err.message : "Не удалось загрузить биржу");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleAssign(slotId: number, employeeId: number) {
    setSlotBusy(slotId, true);
    setError(null);
    try {
      const { notified } = await apiClient.assignSlot(slotId, employeeId);
      setNotice(null);
      setWarning(assignNotice(notified));
      await reloadSlots();
    } catch (err) {
      if (routeAuthError(err, onAuthRequired)) return;
      setError(err instanceof Error ? err.message : "Не удалось назначить");
    } finally {
      setSlotBusy(slotId, false);
    }
  }

  async function handleUnassign(slotId: number, assignmentId: number) {
    setSlotBusy(slotId, true);
    setError(null);
    try {
      await apiClient.unassignSlot(assignmentId);
      await reloadSlots();
    } catch (err) {
      if (routeAuthError(err, onAuthRequired)) return;
      setError(err instanceof Error ? err.message : "Не удалось снять");
    } finally {
      setSlotBusy(slotId, false);
    }
  }

  async function handleClose(slotId: number) {
    setSlotBusy(slotId, true);
    setError(null);
    try {
      const { toldOff } = await apiClient.closeSlot(slotId);
      setWarning(null);
      setNotice(closeNotice(toldOff));
      await reloadSlots();
    } catch (err) {
      if (routeAuthError(err, onAuthRequired)) return;
      setError(err instanceof Error ? err.message : "Не удалось закрыть смену");
    } finally {
      setSlotBusy(slotId, false);
    }
  }

  // Закрытые («набрали») сервер отдаёт до их даты — кто выходит, — но
  // отдельным блоком: среди открытых они читались бы как ждущие желающих.
  const openSlots = slots?.filter((v) => v.slot.status !== "closed") ?? null;
  const closedSlots = slots?.filter((v) => v.slot.status === "closed") ?? [];

  return (
    <div className="employees-screen">
      <div className="employees-header">
        <h2 className="employees-title">Работа в выходные дни</h2>
        <button type="button" className="btn btn-primary" onClick={() => setShowPost(true)}>
          ＋ Открыть смену
        </button>
      </div>

      {error && <div className="error-text">{error}</div>}
      {notice && <div className="roster-notice roster-notice-success" role="status">{notice}</div>}
      {warning && <div className="roster-notice roster-notice-error" role="status">{warning}</div>}

      <section className="employees-section">
        <h3 className="employees-section-title">Открытые смены</h3>
        {error && !openSlots ? (
          <div className="employees-empty">Не удалось загрузить смены</div>
        ) : !openSlots ? (
          <div className="employees-empty">Загрузка…</div>
        ) : openSlots.length === 0 ? (
          <div className="empty-state">Нет открытых смен. Нажми «Открыть смену», чтобы позвать желающих.</div>
        ) : (
          <div className="weekend-slot-list">
            {openSlots.map((view) => (
              <SlotCard
                key={view.slot.id}
                view={view}
                busy={busySlotIds.has(view.slot.id)}
                onAssign={handleAssign}
                onUnassign={(assignmentId) => void handleUnassign(view.slot.id, assignmentId)}
                onClose={() => void handleClose(view.slot.id)}
              />
            ))}
          </div>
        )}
      </section>

      {closedSlots.length > 0 && (
        <section className="employees-section">
          <h3 className="employees-section-title">Закрытые</h3>
          <div className="weekend-slot-list">
            {closedSlots.map((view) => (
              <SlotCard
                key={view.slot.id}
                view={view}
                busy={busySlotIds.has(view.slot.id)}
                onAssign={handleAssign}
                onUnassign={(assignmentId) => void handleUnassign(view.slot.id, assignmentId)}
              />
            ))}
          </div>
        </section>
      )}

      <PayrollSection />

      {showPost && (
        <PostSlotDialog
          onCancel={() => setShowPost(false)}
          onCreated={async (reach) => {
            setShowPost(false);
            setWarning(null);
            setNotice(reachNotice(reach.delivered, reach.intended));
            await reloadSlots();
          }}
          onError={setError}
        />
      )}
    </div>
  );
}

function SlotCard({
  view,
  busy,
  onAssign,
  onUnassign,
  onClose,
}: {
  view: AdminSlotView;
  busy: boolean;
  onAssign: (slotId: number, employeeId: number) => void;
  onUnassign: (assignmentId: number) => void;
  /** Нет у закрытого слота — второй раз «набрали» сказать нечего. */
  onClose?: () => void;
}) {
  const { slot, interested, assignees } = view;
  // Already-assigned people can't be assigned again from the volunteer list.
  const assignedIds = new Set(assignees.map((a) => a.employeeId));
  const closed = slot.status === "closed";
  return (
    <div className="weekend-slot-card">
      <div className="weekend-slot-head">
        <div>
          <div className="weekend-slot-title">{slot.title ?? "Работа в выходной"}</div>
          <div className="weekend-slot-when">
            {formatDayLabel(slot.date)} · {slot.start}–{slot.end}
          </div>
          {slot.location && <div className="weekend-slot-meta">📍 {slot.location}</div>}
          {slot.note && <div className="weekend-slot-meta">💬 {slot.note}</div>}
        </div>
        <span className="weekend-slot-count">
          {closed
            ? "Закрыта — набрали"
            : `${interested.length} ${pluralizeRu(interested.length, "желающий", "желающих", "желающих")}`}
        </span>
      </div>

      {assignees.length > 0 && (
        <div className="weekend-assignee-list">
          <span className="weekend-assignee-title">Назначены · {assignees.length}</span>
          {assignees.map((a) => (
            <div key={a.assignmentId} className="weekend-assignee-row">
              <span className="weekend-interest-name">{a.name}</span>
              <span className="status-chip">{a.status === "confirmed" ? "подтвердил" : "ждём ответа"}</span>
              <span className="employee-row-spacer" />
              <ConfirmButton
                label="Снять"
                question={`Снять ${a.name} с этой смены? Запись удалится, работнику придёт уведомление.`}
                confirmLabel="Да, снять"
                className="btn btn-secondary"
                disabled={busy}
                onConfirm={() => onUnassign(a.assignmentId)}
              />
            </div>
          ))}
        </div>
      )}

      {closed ? (
        // Закрытая смена уже не набирает: «Назначить» обещал бы то, чего сервер
        // не сделает, — остаются только назначенные.
        assignees.length === 0 && <div className="weekend-slot-empty">Никого не назначили.</div>
      ) : interested.filter((p) => !assignedIds.has(p.employeeId)).length === 0 ? (
        <div className="weekend-slot-empty">
          {interested.length === 0 ? "Пока никто не откликнулся — уведомление ушло всем." : "Других желающих нет."}
        </div>
      ) : (
        <div className="weekend-interest-list">
          {interested
            .filter((p) => !assignedIds.has(p.employeeId))
            .map((person, i) => (
              <InterestRow
                key={person.employeeId}
                person={person}
                recommended={i === 0}
                busy={busy}
                onAssign={() => onAssign(slot.id, person.employeeId)}
              />
            ))}
        </div>
      )}

      {!closed && onClose && (
        <div className="weekend-slot-actions">
          <ConfirmButton
            label="Набрали, закрыть"
            question="Закрыть смену? Назначенные выходят, остальным желающим придёт «спасибо, уже набрали»."
            confirmLabel="Закрыть"
            disabled={busy}
            onConfirm={onClose}
          />
        </div>
      )}
    </div>
  );
}

function InterestRow({ person, recommended, busy, onAssign }: { person: SlotInterest; recommended: boolean; busy: boolean; onAssign: () => void }) {
  const palette = personPalette(person.employeeId);
  const n = person.confirmedThisMonth;
  return (
    <div className="weekend-interest-row">
      <span className="avatar" style={{ background: palette.bg, color: palette.fg }}>
        {initialsOf(person.name)}
      </span>
      <span className="weekend-interest-name">{person.name}</span>
      {recommended && <span className="weekend-fair-badge">★ реже всех работал</span>}
      {/* Away on the slot's day. A mark, not a block — the admin decides, but only
          if they can see it. Mirrored in miniapp AdminWeekendScreen's AbsenceBadge. */}
      {person.absence && <CategoryChip category={person.absence} className="weekend-fair-badge" />}
      <span className={`weekend-month-count${n === 0 ? " zero" : n >= 2 ? " high" : ""}`}>
        {n === 0 ? "ещё не работал в этом месяце" : `${n} ${pluralizeRu(n, "раз", "раза", "раз")} в этом месяце`}
        {person.passedOver > 0 &&
          ` · пропустили ${person.passedOver} ${pluralizeRu(person.passedOver, "раз", "раза", "раз")}`}
      </span>
      <span className="employee-row-spacer" />
      <button type="button" className="btn btn-primary" onClick={onAssign} disabled={busy}>
        Назначить
      </button>
    </div>
  );
}

/**
 * Учёт часов — самая нижняя секция экрана, и её отказы уходили в общий `error`
 * наверху. Зеркало мини-аппа, где это замерено: чтобы дотянуться до «Показать»,
 * экран надо прокрутить на 552px, и блок ошибки оказывается на y=−368. Ответ на
 * нажатие живёт здесь же — см. `miniapp/src/screens/admin/AdminWeekendScreen.tsx`.
 */
function PayrollSection() {
  const onAuthRequired = useAuthRequired();
  // Месяц команды, а не браузера: 1-го числа рядом с полуночью они расходятся.
  const initial = monthRange(parseISODate(useTeamToday()));
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [rows, setRows] = useState<PayrollRow[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      setRows(await apiClient.getPayroll(from, to));
    } catch (err) {
      if (routeAuthError(err, onAuthRequired)) return;
      setError(err instanceof Error ? err.message : "Не удалось загрузить учёт часов");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // Load once on mount with the default month; re-fetch is manual via the button.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function exportCsv() {
    setError(null);
    try {
      const csv = await apiClient.getPayrollCsv(from, to);
      // BOM so Excel reads UTF-8 (Cyrillic) correctly.
      const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `payroll-${from}_${to}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (err) {
      if (routeAuthError(err, onAuthRequired)) return;
      setError(err instanceof Error ? err.message : "Не удалось выгрузить CSV");
    }
  }

  const totalHours = rows?.reduce((sum, r) => sum + r.hours, 0) ?? 0;

  return (
    <section className="employees-section">
      <h3 className="employees-section-title">Учёт часов (для оплаты)</h3>
      <div className="weekend-payroll-controls">
        <label className="weekend-date-field">
          <span>С</span>
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label className="weekend-date-field">
          <span>По</span>
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
        <button type="button" className="btn btn-secondary" onClick={() => void load()} disabled={loading}>
          {loading ? "…" : "Показать"}
        </button>
        <span className="employee-row-spacer" />
        <button type="button" className="btn btn-primary" onClick={() => void exportCsv()} disabled={!rows || rows.length === 0}>
          ⬇ Экспорт CSV
        </button>
      </div>

      {error && <div className="employees-error">{error}</div>}

      {!rows ? (
        <div className="employees-empty">Загрузка…</div>
      ) : rows.length === 0 ? (
        <div className="employees-empty">За выбранный период нет подтверждённых смен.</div>
      ) : (
        <div className="journal-table-scroll" tabIndex={0} role="region" aria-label="Учёт часов за выходные">
          <table className="weekend-payroll-table">
            <thead>
              <tr>
                <th>Работник</th>
                <th>Дата</th>
                <th className="num">Часы</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={`${r.employeeId}-${r.date}-${i}`}>
                  <td>{r.employeeName}</td>
                  <td>{formatDayLabel(r.date)}</td>
                  <td className="num">{r.hours}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td colSpan={2}>Итого</td>
                <td className="num">{totalHours}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </section>
  );
}

function PostSlotDialog({ onCancel, onCreated, onError }: { onCancel: () => void; onCreated: (reach: { delivered: number; intended: number }) => Promise<void>; onError: (msg: string | null) => void }) {
  const onAuthRequired = useAuthRequired();
  const [date, setDate] = useState("");
  const [start, setStart] = useState("10:00");
  const [end, setEnd] = useState("18:00");
  const [title, setTitle] = useState("");
  const [location, setLocation] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useDialogA11y(onCancel, saving);
  async function submit() {
    if (!date) {
      setLocalError("Укажи дату");
      return;
    }
    if (!start || !end) {
      setLocalError("Укажи время начала и конца");
      return;
    }
    setSaving(true);
    setLocalError(null);
    onError(null);
    try {
      const created = await apiClient.postSlot({ date, start, end, title: title || undefined, location: location || undefined, note: note || undefined });
      await onCreated(created);
    } catch (err) {
      if (routeAuthError(err, onAuthRequired)) return;
      setLocalError(err instanceof Error ? err.message : "Не удалось открыть смену");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="panel-overlay" onClick={onCancel}>
      <div className="panel" role="dialog" aria-modal="true" aria-labelledby="post-slot-title" onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <span id="post-slot-title" className="panel-title">Открыть смену на выходной</span>
          <button type="button" className="panel-close" onClick={onCancel} aria-label="Закрыть">
            ×
          </button>
        </div>

        <div className="field-group">
          <label className="field-label" htmlFor="slot-date">Дата</label>
          <input id="slot-date" type="date" value={date} autoFocus onChange={(e) => setDate(e.target.value)} />
        </div>

        <div className="weekend-time-row">
          <div className="field-group">
            <label className="field-label" htmlFor="slot-start">Начало</label>
            <input id="slot-start" type="time" value={start} onChange={(e) => setStart(e.target.value)} />
          </div>
          <div className="field-group">
            <label className="field-label" htmlFor="slot-end">Конец</label>
            <input id="slot-end" type="time" value={end} onChange={(e) => setEnd(e.target.value)} />
          </div>
        </div>

        <div className="field-group">
          <label className="field-label" htmlFor="slot-title">Название (необязательно)</label>
          <input id="slot-title" type="text" maxLength={ENTRY_TITLE_MAX} value={title} placeholder="Например, Ярмарка выходного дня" onChange={(e) => setTitle(e.target.value)} />
        </div>

        <div className="field-group">
          <label className="field-label" htmlFor="slot-location">Место (необязательно)</label>
          <input id="slot-location" type="text" maxLength={ENTRY_LOCATION_MAX} value={location} placeholder="Например, ТЦ Авиапарк" onChange={(e) => setLocation(e.target.value)} />
        </div>

        <div className="field-group">
          <label className="field-label" htmlFor="slot-note">Заметка (необязательно)</label>
          <input id="slot-note" type="text" maxLength={ENTRY_NOTE_MAX} value={note} placeholder="Например, оплата в двойном размере" onChange={(e) => setNote(e.target.value)} />
        </div>

        {localError && <div className="error-text">{localError}</div>}

        <div className="panel-actions">
          <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={saving}>
            Отмена
          </button>
          <button type="button" className="btn btn-primary" onClick={() => void submit()} disabled={saving}>
            {saving ? "Публикация…" : "Позвать желающих"}
          </button>
        </div>
      </div>
    </div>
  );
}
