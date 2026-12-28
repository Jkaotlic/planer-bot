import { ConfirmButton } from "../components/ConfirmButton";
import { useEffect, useId, useState } from "react";
import { useDialogA11y } from "../lib/use-dialog-a11y";
import { useTeamTz } from "../lib/team-today";
import { EMPLOYEE_NAME_MAX, PREFERRED_NAME_MAX, cannotHearBot, employeeRefusalText, filterPeople, formatBlockedSince, MONTH_NAMES, parseBirthDate, restrictionsSummary, toBirthDate } from "@planer/shared";
import { apiClient, type CreateEmployeeResult, type Employee } from "../api/client";
import { useCategoryPalette } from "../categories";
import { CollapsibleArchive } from "../components/CollapsibleArchive";
import { PersonSearch } from "../components/PersonSearch";
import { initialsOf, personPalette } from "../lib/people";
import { routeAuthError, useAuthRequired } from "../auth-required";

export interface EmployeesScreenProps {
  employees: readonly Employee[];
  /** Re-fetches the employee list from the API after a mutation. */
  onChanged: () => Promise<void>;
  /** Patches a just-saved restriction flag into the parent's own state — see `setRestriction`. */
  onRestrictionsSaved: (id: number, patch: { excludedFromAssignment?: boolean; excludedFromSwaps?: boolean }) => void;
  /** Patches a just-saved role flag into the parent's own state — see `setObserver`. */
  onObserverSaved: (id: number, isObserver: boolean) => void;
}

/**
 * Причина отказа — человеческой фразой.
 *
 * Сервер отдаёт часть причин кодами (`last_admin`, `archived`, …), а клиент
 * кладёт их в `Error.message` как есть. Правило проекта давно записано в `App`:
 * код отказа — не то, что показывают человеку. Пока такой ответ рисовался за
 * верхним краем экрана, этого не было видно; теперь он в строке, и читать его
 * должен человек. Всё, что сервер уже написал по-русски (сторож тёзок, проверки
 * полей), проходит насквозь.
 *
 * MIRRORS `refusalText` в мини-аппе (AdminEmployeesScreen).
 */
export const refusalText = employeeRefusalText;

/**
 * "Работники" screen: active/archived worker lists with archive/restore
 * actions, plus a dialog to add a new worker and hand them an invite link.
 */
export function EmployeesScreen({ employees, onChanged, onRestrictionsSaved, onObserverSaved }: EmployeesScreenProps) {
  const onAuthRequired = useAuthRequired();
  const [busyId, setBusyId] = useState<number | null>(null);
  const [showAddDialog, setShowAddDialog] = useState(false);
  const [invite, setInvite] = useState<CreateEmployeeResult | null>(null);
  /**
   * A refusal earned by a row's own button, kept with that row — and the only
   * error state this screen has. A whole-screen error drawn under the title is
   * right for a failed load, but this screen never loads anything itself (the
   * list arrives as a prop), and for a row it is wrong outright: with 28 active
   * workers plus the archive the list is far taller than the window, so
   * «Архивировать» на нижней строке отвечало за пределами видимой области.
   * Same fix, and same reasoning, as the Mini App's `rowError` in
   * AdminEmployeesScreen.
   */
  const [rowError, setRowError] = useState<{ employeeId: number; message: string } | null>(null);
  const [query, setQuery] = useState("");
  const [onlyCannotHear, setOnlyCannotHear] = useState(false);

  const active = employees.filter((e) => e.isActive);
  const archived = employees.filter((e) => !e.isActive);
  // Счёт — по всей команде, а не по найденному поиском: число про то, сколько
  // работы у админа, и прыгать под набранными буквами ему незачем.
  const cannotHearCount = active.filter(cannotHearBot).length;
  // Последнего привязали — чип пропадает, и фильтр вместе с ним: иначе список
  // остался бы пустым без кнопки, которой его вернуть.
  const cannotHearOn = onlyCannotHear && cannotHearCount > 0;
  const searched = filterPeople(active, query);
  const visibleActive = cannotHearOn ? searched.filter(cannotHearBot) : searched;

  async function withBusy(id: number, action: () => Promise<void>) {
    setBusyId(id);
    setRowError(null);
    try {
      await action();
      await onChanged();
    } catch (err) {
      if (routeAuthError(err, onAuthRequired)) return;
      setRowError({ employeeId: id, message: err instanceof Error ? refusalText(err.message) : "Не удалось выполнить действие" });
    } finally {
      setBusyId(null);
    }
  }

  /**
   * Deliberately does NOT go through `onChanged()`: a full re-fetch after a
   * successful save is unnecessary work — the response already told us the
   * new value took — and re-running it only reopens a stale-render window
   * between the PATCH resolving and the GET's response landing, during which
   * the checkbox could flash back to the pre-save value. Patching the
   * confirmed value straight into the parent's state avoids that window
   * entirely. Mirrors the Mini App's `AdminEmployeesScreen.setRestriction`.
   */
  async function setRestriction(id: number, patch: { excludedFromAssignment?: boolean; excludedFromSwaps?: boolean }) {
    setBusyId(id);
    setRowError(null);
    try {
      await apiClient.setEmployeeRestrictions(id, patch);
      onRestrictionsSaved(id, patch);
    } catch (err) {
      if (routeAuthError(err, onAuthRequired)) return;
      setRowError({ employeeId: id, message: err instanceof Error ? refusalText(err.message) : "Не удалось сохранить ограничение" });
    } finally {
      setBusyId(null);
    }
  }

  // Та же логика, что у `setRestriction`, и по той же причине — патчит
  // подтверждённое значение в родительское состояние вместо перечитывания
  // экрана. Mirrors the Mini App's `AdminEmployeesScreen.setObserver`.
  async function setObserver(id: number, isObserver: boolean) {
    setBusyId(id);
    setRowError(null);
    try {
      await apiClient.setEmployeeObserver(id, isObserver);
      onObserverSaved(id, isObserver);
    } catch (err) {
      if (routeAuthError(err, onAuthRequired)) return;
      setRowError({ employeeId: id, message: err instanceof Error ? refusalText(err.message) : "Не удалось сохранить роль" });
    } finally {
      setBusyId(null);
    }
  }

  async function showInvite(employee: Employee, regenerate = false) {
    setRowError(null);
    try {
      const info = await apiClient.getEmployeeInvite(employee.id, regenerate);
      setInvite({ employee, inviteToken: info.inviteToken, inviteLink: info.inviteLink });
    } catch (err) {
      if (routeAuthError(err, onAuthRequired)) return;
      setRowError({ employeeId: employee.id, message: err instanceof Error ? refusalText(err.message) : "Не удалось получить ссылку" });
    }
  }

  async function unlinkEmployee(employee: Employee) {
    setBusyId(employee.id);
    setRowError(null);
    try {
      const result = await apiClient.unlinkEmployee(employee.id);
      setInvite({ employee: result.employee, inviteToken: result.inviteToken, inviteLink: result.inviteLink });
      await onChanged();
    } catch (err) {
      if (routeAuthError(err, onAuthRequired)) return;
      setRowError({ employeeId: employee.id, message: err instanceof Error ? refusalText(err.message) : "Не удалось отвязать Telegram" });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="employees-screen">
      <div className="employees-header">
        <h2 className="employees-title">Работники</h2>
        <button type="button" className="btn btn-primary" onClick={() => setShowAddDialog(true)}>
          ＋ Добавить работника
        </button>
      </div>

      <PersonSearch value={query} onChange={setQuery} count={employees.length} disabled={busyId !== null} />

      {/* Метки «не привязан» и «🚫 заблокировал» есть в карточках, но в ростере
          на тридцать строк их глазами не собрать — админ узнавал о человеке,
          когда тот уже не ответил на опрос. Архив сюда не входит (см.
          `cannotHearBot`), поэтому фильтр трогает только «Активных». */}
      {cannotHearCount > 0 && (
        <div className="employees-filters">
          <button
            type="button"
            className={`status-chip status-chip-alert cannot-hear-chip${cannotHearOn ? " is-on" : ""}`}
            aria-pressed={cannotHearOn}
            title={cannotHearOn ? "Показать всех" : "Показать только тех, кому бот не может написать: без Telegram или заблокировавших бота"}
            onClick={() => setOnlyCannotHear(!cannotHearOn)}
          >
            Не слышат бота: {cannotHearCount}
          </button>
        </div>
      )}

      <EmployeesSection
        title="Активные"
        employees={visibleActive}
        fullOrder={active}
        emptyLabel="Пока нет активных работников"
        // Под фильтром пустой результат не значит «такого имени нет»: человек
        // с этим именем может быть — он просто слышит бота и под фильтр не попал.
        noMatchLabel={cannotHearOn ? "Среди тех, кто не слышит бота, таких нет." : "Никого с таким именем нет."}
        actionLabel="Архивировать"
        confirmQuestionFor={(e) => `${e.displayName} — в архив? Будущие смены станут «Не назначено», отпуска впереди удалятся, обмены и выходные снимутся.`}
        busyId={busyId}
        rowError={rowError}
        onAction={(id) => withBusy(id, () => apiClient.archiveEmployee(id))}
        onToggleAdmin={(id, makeAdmin) => withBusy(id, () => apiClient.setEmployeeAdmin(id, makeAdmin))}
        onRename={(id, name) => withBusy(id, () => apiClient.renameEmployee(id, name))}
        onPreferredName={(id, preferredName) => withBusy(id, () => apiClient.setEmployeePreferredName(id, preferredName))}
        onReorder={(id, position) => withBusy(id, () => apiClient.reorderEmployee(id, position).then(() => {}))}
        onBirthDate={(id, birthDate) => withBusy(id, () => apiClient.setBirthDate(id, birthDate))}
        onShowInvite={(employee) => void showInvite(employee)}
        onUnlink={(employee) => void unlinkEmployee(employee)}
        onSetRestrictions={setRestriction}
        onSetObserver={(id, isObserver) => void setObserver(id, isObserver)}
      />

      {/* `items` — весь архив, не найденное: заголовок и сам факт наличия
          секции не должны мигать оттого, что поиск временно не нашёл
          архивного человека. Фильтр применяется только к строкам внутри. */}
      <CollapsibleArchive title="Архив" items={archived}>
        {(rows) => (
          <div className="employees-list">
            {filterPeople(rows, query).map((employee) => (
              <EmployeeRow
                key={employee.id}
                employee={employee}
                actionLabel="Восстановить"
                busy={busyId === employee.id}
                error={rowError?.employeeId === employee.id ? rowError.message : null}
                onAction={() => withBusy(employee.id, () => apiClient.restoreEmployee(employee.id))}
                onRename={(name) => withBusy(employee.id, () => apiClient.renameEmployee(employee.id, name))}
                onPreferredName={(preferredName) =>
                  withBusy(employee.id, () => apiClient.setEmployeePreferredName(employee.id, preferredName))
                }
                onSetRestrictions={(patch) => setRestriction(employee.id, patch)}
                onSetObserver={(isObserver) => void setObserver(employee.id, isObserver)}
              />
            ))}
          </div>
        )}
      </CollapsibleArchive>

      {showAddDialog && (
        <AddEmployeeDialog
          onCancel={() => setShowAddDialog(false)}
          onCreated={async (result) => {
            setShowAddDialog(false);
            await onChanged();
            setInvite(result);
          }}
        />
      )}

      {invite && (
        <InviteLinkDialog invite={invite} onRegenerate={() => void showInvite(invite.employee, true)} onClose={() => setInvite(null)} />
      )}
    </div>
  );
}

interface EmployeesSectionProps {
  title: string;
  employees: readonly Employee[];
  /**
   * Полный (не отфильтрованный поиском) порядок — источник позиции для
   * `PositionField`. Считать позицию по `employees` значило бы переставлять
   * человека не туда, стоило кому-то что-нибудь набрать в поиске: «второй из
   * трёх найденных» и «второй из всего ростера» — разные люди.
   */
  fullOrder: readonly Employee[];
  emptyLabel: string;
  /** Подпись, когда ростер не пуст, но поиск (и фильтр, если включён) никого не оставил. */
  noMatchLabel: string;
  actionLabel: string;
  /** Есть — действие спрашивает подтверждение (архивация необратима по сути). */
  confirmQuestionFor?: (employee: Employee) => string;
  busyId: number | null;
  /** Why the last action failed, and on whose row — see `rowError`. */
  rowError: { employeeId: number; message: string } | null;
  onAction: (id: number) => void;
  /** When provided (active section), each row gets a make-admin / remove-admin toggle. */
  onToggleAdmin?: (id: number, makeAdmin: boolean) => void;
  /** When provided, each row can rename the worker inline. */
  onRename?: (id: number, name: string) => void;
  /** When provided, each row can set how the bot addresses the worker. */
  onPreferredName?: (id: number, preferredName: string | null) => void;
  /** When provided, an unlinked worker's row can re-show its invite link. */
  onShowInvite?: (employee: Employee) => void;
  onUnlink?: (employee: Employee) => void;
  /** When provided (active section), each row can be moved to a position in the list. */
  onReorder?: (id: number, position: number) => void;
  /** When provided, each row can set or clear the worker's birthday. */
  onBirthDate?: (id: number, birthDate: string | null) => void;
  /** Every row gets the «Ограничения» checkboxes — active and archived alike. */
  onSetRestrictions: (id: number, patch: { excludedFromAssignment?: boolean; excludedFromSwaps?: boolean }) => void;
  /** Every row gets the «Наблюдатель» toggle — active and archived alike, same as
   *  the two checkboxes below it. */
  onSetObserver: (id: number, isObserver: boolean) => void;
}

function EmployeesSection({ title, employees, fullOrder, emptyLabel, noMatchLabel, actionLabel, confirmQuestionFor, busyId, rowError, onAction, onToggleAdmin, onRename, onPreferredName, onShowInvite, onUnlink, onReorder, onBirthDate, onSetRestrictions, onSetObserver }: EmployeesSectionProps) {
  return (
    <section className="employees-section">
      <h3 className="employees-section-title">{title}</h3>
      {employees.length === 0 ? (
        // `fullOrder` — ПОЛНЫЙ ростер секции, не найденный поиском: пустой
        // список бывает по двум разным причинам, и подпись обязана называть
        // ту, что случилась — иначе «Пока нет активных работников» соврёт
        // при полном ростере, если поиск просто ничего не нашёл.
        <div className="employees-empty">{fullOrder.length === 0 ? emptyLabel : noMatchLabel}</div>
      ) : (
        <div className="employees-list">
          {employees.map((employee) => (
            <EmployeeRow
              key={employee.id}
              employee={employee}
              // Позиция — место в РОСТЕРЕ, а не в том, что осталось после поиска.
              // Считать её по видимому индексу значило бы переставлять человека
              // не туда, стоило кому-то что-нибудь набрать в поиске.
              position={onReorder ? fullOrder.findIndex((e) => e.id === employee.id) + 1 : undefined}
              onReorder={onReorder ? (position) => onReorder(employee.id, position) : undefined}
              onBirthDate={onBirthDate ? (birthDate) => onBirthDate(employee.id, birthDate) : undefined}
              actionLabel={actionLabel}
              confirmQuestion={confirmQuestionFor?.(employee)}
              busy={busyId === employee.id}
              error={rowError?.employeeId === employee.id ? rowError.message : null}
              onAction={() => onAction(employee.id)}
              onToggleAdmin={onToggleAdmin ? () => onToggleAdmin(employee.id, !employee.isAdmin) : undefined}
              onRename={onRename ? (name) => onRename(employee.id, name) : undefined}
              onPreferredName={onPreferredName ? (preferredName) => onPreferredName(employee.id, preferredName) : undefined}
              onShowInvite={onShowInvite ? () => onShowInvite(employee) : undefined}
              onUnlink={onUnlink ? () => onUnlink(employee) : undefined}
              onSetRestrictions={(patch) => onSetRestrictions(employee.id, patch)}
              onSetObserver={(isObserver) => onSetObserver(employee.id, isObserver)}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function EmployeeRow({
  employee,
  actionLabel,
  confirmQuestion,
  busy,
  error,
  position,
  onAction,
  onToggleAdmin,
  onRename,
  onPreferredName,
  onShowInvite,
  onUnlink,
  onReorder,
  onBirthDate,
  onSetRestrictions,
  onSetObserver,
}: {
  employee: Employee;
  actionLabel: string;
  confirmQuestion?: string;
  busy: boolean;
  /** Why this row's last action was refused, shown right here — see `rowError`. */
  error?: string | null;
  /** 1-based place in the list, shown and editable. Absent for archived workers. */
  position?: number;
  onAction: () => void;
  onToggleAdmin?: () => void;
  onRename?: (name: string) => void;
  /** `null` — обращение стёрто, бот вернётся к имени по умолчанию. */
  onPreferredName?: (preferredName: string | null) => void;
  onShowInvite?: () => void;
  onUnlink?: () => void;
  onReorder?: (position: number) => void;
  onBirthDate?: (birthDate: string | null) => void;
  onSetRestrictions: (patch: { excludedFromAssignment?: boolean; excludedFromSwaps?: boolean }) => void;
  /** Every row gets the «Наблюдатель» toggle — active and archived alike, same as
   *  the two checkboxes below it. */
  onSetObserver: (isObserver: boolean) => void;
}) {
  const palette = personPalette(employee.id);
  // Пояс команды для даты метки «заблокировал бота» (см. `formatBlockedSince`).
  const teamTz = useTeamTz();
  const linked = employee.telegramUserId != null;
  // "Привязан" reuses the weekend_work category's green so linked-status reads
  // as a system color rather than a one-off, and stays legible in both themes.
  const linkedPalette = useCategoryPalette("weekend_work");
  const chipStyle = linked ? { background: linkedPalette.bg, color: linkedPalette.fg } : undefined;

  // Одно поле в строке на оба вида правки: имя и обращение — оба текст, и две
  // открытые правки разом раздвинули бы карточку ради ничего.
  const [editing, setEditing] = useState<"name" | "address" | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsId = useId();
  // Свёрнуто на каждом заходе и у каждой карточки: ограничения админ ставит
  // редко, а сводка в кнопке уже говорит, кто исключён.
  const [restrictionsOpen, setRestrictionsOpen] = useState(false);
  const [draft, setDraft] = useState(employee.displayName);

  function startEditing(what: "name" | "address") {
    setDraft(what === "name" ? employee.displayName : (employee.preferredName ?? ""));
    setEditing(what);
  }
  function save() {
    const trimmed = draft.trim();
    if (editing === "name" && trimmed && trimmed !== employee.displayName) onRename?.(trimmed);
    // Пустое обращение — не ошибка, а «как по умолчанию»: уходит null. То же
    // значение не шлётся вовсе — иначе журнал копил бы правки, которых не было.
    if (editing === "address" && trimmed !== (employee.preferredName ?? "")) onPreferredName?.(trimmed || null);
    setEditing(null);
  }
  function cancel() {
    setEditing(null);
  }

  return (
    <div className="employee-row-card" data-employee-id={employee.id}>
      <div className="employee-summary">
        <span className="avatar" style={{ background: palette.bg, color: palette.fg }} aria-hidden="true">
          {initialsOf(employee.displayName)}
        </span>
        <span className="employee-row-name" title={employee.displayName}>{employee.displayName}</span>
        <button
          type="button"
          className="employee-details-toggle"
          aria-label={`Настройки работника: ${employee.displayName}`}
          aria-expanded={detailsOpen}
          aria-controls={detailsId}
          onClick={() => setDetailsOpen(open => !open)}
        >
          <span aria-hidden="true">⌄</span>
        </button>
        <div className="employee-summary-status">
          <span className="status-chip" style={chipStyle}>
            {linked ? "привязан" : "не привязан"}
          </span>
          {/* Метка только у отписавшихся: она про исключение, а не про норму.
              Привязка тут обязательна — непривязанному не доходит вообще ничего,
              и об этом уже сказал чип слева.

              2026-08-28: трое отписались тапом по 🔕 под сообщением бота и
              месяцами не получали напоминаний, а в консоли выглядели обычными
              работниками. Понять это удалось только запросом к живой базе. */}
          {linked && !employee.remindersEnabled && (
            <span className="status-chip status-chip-alert" title="Человек отписался от вечерних напоминаний. Чек-лист дежурного ему приходит всё равно">
              напоминания выключены
            </span>
          )}
          {/* Заблокировал бота — не доходит ничего, хотя он «привязан». Дата —
              с какого дня: «не слышит с 12-го» объясняет, почему он не ответил. */}
          {linked && employee.botBlockedAt && (
            <span className="status-chip status-chip-alert" title="Telegram отвечает, что бот заблокирован. Снимется, когда человек снова напишет боту">
              🚫 заблокировал бота с {formatBlockedSince(employee.botBlockedAt, teamTz)}
            </span>
          )}
          {employee.isAdmin && <span className="admin-badge">админ</span>}
          {employee.isObserver && <span className="admin-badge">наблюдатель</span>}
        </div>
      </div>
      <div id={detailsId} className="employee-details" data-open={detailsOpen}>
        {position !== undefined && onReorder && (
          <PositionField position={position} busy={busy} onCommit={onReorder} />
        )}
        {/* Подпись только у обращения: пустое поле с подсказкой-именем внутри
            иначе не отличить от правки имени (замер 1024). */}
        {editing === "address" && <span className="employee-edit-label">Обращение</span>}
        {editing ? (
          <input
            className="employee-name-input"
            type="text"
            value={draft}
            maxLength={editing === "name" ? EMPLOYEE_NAME_MAX : PREFERRED_NAME_MAX}
            aria-label={editing === "name" ? "Имя" : "Обращение"}
            // Пустое поле обращения показывает, как бот зовёт сейчас.
            placeholder={editing === "address" ? employee.address : undefined}
            autoFocus
            disabled={busy}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") save();
              if (e.key === "Escape") cancel();
            }}
          />
        ) : null}
        {!editing && onBirthDate && (
          <span className="employee-birthday" title="День рождения">
            🎂
            <BirthDateField value={employee.birthDate} busy={busy} onChange={onBirthDate} />
          </span>
        )}
        <span className="employee-row-spacer" />
        {editing ? (
          <>
            <button type="button" className="btn btn-primary" onClick={save} disabled={busy}>
              {busy ? "…" : "Сохранить"}
            </button>
            <button type="button" className="btn btn-secondary" onClick={cancel} disabled={busy}>
              Отмена
            </button>
          </>
        ) : (
          <>
            {onRename && (
              <button type="button" className="btn btn-secondary" onClick={() => startEditing("name")} disabled={busy} title="Переименовать">
                ✎ Имя
              </button>
            )}

            {onShowInvite && !linked && (
              <button type="button" className="btn btn-secondary" onClick={onShowInvite} disabled={busy} title="Показать ссылку-приглашение">
                🔗 Ссылка
              </button>
            )}
            {onUnlink && linked && (
              <ConfirmButton
                label="Отвязать TG"
                question={`Отвязать Telegram у ${employee.displayName}? Старая привязка сбросится, появится новая ссылка-приглашение.`}
                confirmLabel="Да, отвязать"
                className="btn btn-secondary"
                disabled={busy}
                onConfirm={onUnlink}
              />
            )}
            {onToggleAdmin && employee.telegramUserId != null && (
              <button type="button" className="btn btn-secondary" onClick={onToggleAdmin} disabled={busy}>
                {employee.isAdmin ? "Убрать из админов" : "Сделать админом"}
              </button>
            )}
            {confirmQuestion ? (
              <ConfirmButton
                label={busy ? "…" : actionLabel}
                question={confirmQuestion}
                confirmLabel={`Да, ${actionLabel.toLowerCase()}`}
                disabled={busy}
                onConfirm={onAction}
              />
            ) : (
              <button type="button" className="btn btn-secondary" onClick={onAction} disabled={busy}>
                {busy ? "…" : actionLabel}
              </button>
            )}
          </>
        )}
        {/* Что бот скажет на самом деле. Всегда, а не «когда отличается от первого
            слова ФИО»: угадывать, какое слово — имя, эта функция и отказывается.
            Своей строкой под рядом, а не подписью под именем: запас ширины в ряду
            у карточки 50–70 px (замер 1280), и строка под именем расширяла блок
            имени так, что «Архивировать» уезжало на вторую строку у каждого. */}
        {!editing && (
          <div className="employee-address-line">
            <span className="employee-address-text">Бот зовёт: {employee.address}</span>
            {onPreferredName && (
              <button
                type="button"
                className="employee-address-edit"
                onClick={() => startEditing("address")}
                disabled={busy}
                title="Как бот обращается к человеку в сообщениях"
              >
                ✎ Обращение
              </button>
            )}
          </div>
        )}
        {!editing && (
          <div className="employee-restrictions">
            {/* Сводка читает значения ИЗ БАЗЫ (как и галки ниже), а не эффективные:
                свёрнутая и раскрытая карточки не должны противоречить друг другу. */}
            <button
              type="button"
              className={`btn btn-quiet btn-compact employee-restrictions-toggle${restrictionsSummary(employee) !== "нет" ? " employee-restrictions-toggle--set" : ""}`}
              aria-expanded={restrictionsOpen}
              onClick={() => setRestrictionsOpen((open) => !open)}
            >
              <span className="employee-restrictions-summary">Ограничения: {restrictionsSummary(employee)}</span>
              <span aria-hidden="true">{restrictionsOpen ? "▴" : "▾"}</span>
            </button>
            {restrictionsOpen && (
              <div className="employee-restrictions-body">
                <label className="employee-restriction-checkbox">
                  <input
                    type="checkbox"
                    checked={employee.isObserver}
                    disabled={busy}
                    onChange={() => onSetObserver(!employee.isObserver)}
                  />
                  Наблюдатель
                  <span className="employee-restriction-hint">
                    — смотрит график, ведёт свой, шлёт анонсы. Вне раздачи, обменов и передачи смен
                  </span>
                </label>
                <label
                  className="employee-restriction-checkbox"
                  style={employee.isObserver ? { cursor: "default" } : undefined}
                >
                  <input
                    type="checkbox"
                    // Значение из базы, а не эффективное («и так вне назначений из-за
                    // роли») — админ должен видеть, куда человек вернётся, когда роль
                    // снимут, а не то, что происходит с ним сейчас. Mirrors the Mini
                    // App's AdminEmployeesScreen.
                    checked={employee.excludedFromAssignment}
                    disabled={busy || employee.isObserver}
                    onChange={() => onSetRestrictions({ excludedFromAssignment: !employee.excludedFromAssignment })}
                  />
                  Не участвует в назначениях
                  <span className="employee-restriction-hint">
                    {employee.isObserver
                      ? "— управляется ролью «Наблюдатель»"
                      : "— бот не зовёт его на работу в выходные и не подсказывает его в очереди дежурств; вручную поставить можно"}
                  </span>
                </label>
                <label
                  className="employee-restriction-checkbox"
                  style={employee.isObserver ? { cursor: "default" } : undefined}
                >
                  <input
                    type="checkbox"
                    checked={employee.excludedFromSwaps}
                    disabled={busy || employee.isObserver}
                    onChange={() => onSetRestrictions({ excludedFromSwaps: !employee.excludedFromSwaps })}
                  />
                  Не участвует в обменах
                  <span className="employee-restriction-hint">
                    {employee.isObserver
                      ? "— управляется ролью «Наблюдатель»"
                      : "— ни предложить, ни принять обмен; открытые заявки будут отменены"}
                  </span>
                </label>
              </div>
            )}
          </div>
        )}
      </div>
      {/* The refusal belongs where the click was. `flex-basis: 100%` puts it on
          its own line inside the card — the card already wraps. */}
      {error && (
        <div className="error-text" role="alert" style={{ flexBasis: "100%", marginTop: 0 }}>
          {error}
        </div>
      )}
    </div>
  );
}

function AddEmployeeDialog({
  onCancel,
  onCreated,
}: {
  onCancel: () => void;
  onCreated: (result: CreateEmployeeResult) => Promise<void>;
}) {
  const onAuthRequired = useAuthRequired();
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit() {
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Введите имя работника");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const result = await apiClient.createEmployee(trimmed);
      await onCreated(result);
    } catch (err) {
      if (routeAuthError(err, onAuthRequired)) return;
      setError(err instanceof Error ? err.message : "Не удалось создать работника");
    } finally {
      setSaving(false);
    }
  }

  useDialogA11y(onCancel, saving);
  return (
    <div className="panel-overlay" onClick={onCancel}>
      <div className="panel" role="dialog" aria-modal="true" aria-labelledby="add-employee-title" onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <span id="add-employee-title" className="panel-title">Добавить работника</span>
          <button type="button" className="panel-close" onClick={onCancel} aria-label="Закрыть">
            ×
          </button>
        </div>

        <div className="field-group">
          <label className="field-label" htmlFor="new-employee-name">
            Имя
          </label>
          <input
            id="new-employee-name"
            type="text"
            maxLength={EMPLOYEE_NAME_MAX}
            value={name}
            placeholder="Например, Настя Волкова"
            autoFocus
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleSubmit();
            }}
          />
        </div>

        {error && <div className="error-text">{error}</div>}

        <div className="panel-actions">
          <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={saving}>
            Отмена
          </button>
          <button type="button" className="btn btn-primary" onClick={() => void handleSubmit()} disabled={saving}>
            {saving ? "Создание…" : "Создать"}
          </button>
        </div>
      </div>
    </div>
  );
}

function InviteLinkDialog({ invite, onRegenerate, onClose }: { invite: CreateEmployeeResult; onRegenerate?: () => void; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const { employee } = invite;
  // Use the server-built deep-link (it knows the real bot username); fall back
  // to the bare token only if the server has no bot username configured.
  const link = invite.inviteLink ?? invite.inviteToken;

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard API unavailable (e.g. insecure context) — the link is still
      // selectable/copyable by hand from the input below.
    }
  }

  useDialogA11y(onClose);
  return (
    <div className="panel-overlay" onClick={onClose}>
      <div className="panel" role="dialog" aria-modal="true" aria-labelledby="invite-link-title" onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <span id="invite-link-title" className="panel-title">Ссылка · {employee.displayName}</span>
          <button type="button" className="panel-close" onClick={onClose} aria-label="Закрыть">
            ×
          </button>
        </div>

        <div className="field-group">
          <span className="field-label">Ссылка-приглашение</span>
          <div className="invite-link-row">
            <input type="text" readOnly value={link} onFocus={(e) => e.currentTarget.select()} />
            <button type="button" className="btn btn-secondary" onClick={() => void copyLink()}>
              {copied ? "Скопировано" : "Копировать"}
            </button>
          </div>
          <p className="invite-hint">Отправь ссылку работнику — по ней он привяжет Telegram.</p>
        </div>

        <div className="panel-actions">
          {onRegenerate && (
            <button type="button" className="btn btn-secondary" onClick={onRegenerate} title="Старая ссылка перестанет работать">
              Создать новую
            </button>
          )}
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Готово
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * The worker's place in the list, as a number you type rather than arrows you
 * click: moving somebody from 26th to 1st is one keystroke instead of 25 taps,
 * and it reads the same on a phone as on a desktop.
 */
function PositionField({
  position,
  busy,
  onCommit,
}: {
  position: number;
  busy: boolean;
  onCommit: (position: number) => void;
}) {
  const [draft, setDraft] = useState(String(position));
  // The list re-sorts under us after every move, so the field follows the row.
  useEffect(() => setDraft(String(position)), [position]);

  function commit() {
    const next = Number(draft);
    if (!Number.isFinite(next) || Math.trunc(next) === position) {
      setDraft(String(position));
      return;
    }
    onCommit(Math.trunc(next));
  }

  return (
    <input
      className="employee-position"
      type="number"
      min={1}
      inputMode="numeric"
      value={draft}
      disabled={busy}
      aria-label="Номер в списке"
      title="Номер в списке — впиши другой, чтобы переставить"
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") setDraft(String(position));
      }}
    />
  );
}

/**
 * Day and month, as two selects rather than a date picker: a birthday has no
 * year that anyone needs here, and a native date field would force one to be
 * invented and then quietly thrown away.
 */
function BirthDateField({
  value,
  busy,
  onChange,
}: {
  value: string | null;
  busy: boolean;
  onChange: (value: string | null) => void;
}) {
  const parsed = value ? parseBirthDate(value) : null;
  const month = parsed?.month ?? 0;
  const day = parsed?.day ?? 0;

  function commit(nextMonth: number, nextDay: number) {
    if (nextMonth === 0 || nextDay === 0) {
      if (value !== null) onChange(null);
      return;
    }
    // Picking «31» and then «февраль» must not save an impossible date.
    const clamped = Math.min(nextDay, DAYS_IN_MONTH[nextMonth - 1]!);
    onChange(toBirthDate(nextMonth, clamped));
  }

  return (
    <span className="birthday-field">
      <select
        value={day || ""}
        disabled={busy}
        aria-label="День рождения — число"
        onChange={(e) => commit(month || 1, Number(e.target.value))}
      >
        <option value="">—</option>
        {Array.from({ length: month ? DAYS_IN_MONTH[month - 1]! : 31 }, (_, i) => i + 1).map((d) => (
          <option value={d} key={d}>{d}</option>
        ))}
      </select>
      <select
        value={month || ""}
        disabled={busy}
        aria-label="День рождения — месяц"
        onChange={(e) => commit(Number(e.target.value), day || 1)}
      >
        <option value="">не указан</option>
        {MONTH_NAMES.map((name, index) => (
          <option value={index + 1} key={name}>{name}</option>
        ))}
      </select>
    </span>
  );
}

/** February gets 29: a birthday on the 29th is real, whatever the year holds. */
const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

