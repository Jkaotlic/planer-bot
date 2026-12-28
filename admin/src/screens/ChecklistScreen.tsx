import { ConfirmButton } from "../components/ConfirmButton";
import { useEffect, useState } from "react";
import {
  CHECKLIST_DOC_URL_MAX,
  CHECKLIST_ITEM_TITLE_MAX,
  CHECKLIST_NAME_MAX,
  CHECKLIST_NOTE_MAX,
  CHECKLIST_RULE_TEXT,
  checklistDayTotals,
  checklistDeliveryLabel,
  checklistDispatchBadge,
  checklistDispatchReason,
  checklistDispatchState,
  checklistHasContent,
} from "@planer/shared";
import { apiClient, type Checklist, type ChecklistDay, type ChecklistItem, type Template } from "../api/client";
import { useTeamToday } from "../lib/team-today";
import { routeAuthError, useAuthRequired } from "../auth-required";

/**
 * «Чек-листы» — процедуры, которые проходят дежурные, и их сегодняшнее состояние.
 *
 * Списков несколько, а не один: у дежурного с семи и у дежурного с восьми
 * проверки разные, и «скоп смен» задаётся тем, какие виды смен на список
 * ссылаются. Привязка правится здесь же — вопрос «кто это проходит» задают
 * чек-листу, и обходить ради ответа девять карточек пресетов незачем.
 *
 * Списки приезжают пустыми в новой базе намеренно: содержимое проверки пишет
 * команда, а не этот репозиторий.
 */
export function ChecklistScreen({ templates }: { templates: readonly Template[] }) {
  const onAuthRequired = useAuthRequired();
  const [checklists, setChecklists] = useState<Checklist[] | null>(null);
  const [day, setDay] = useState<ChecklistDay | null>(null);
  const [draft, setDraft] = useState("");
  const [openId, setOpenId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Командная дата, а не часы браузера (см. `useTeamToday`).
  const today = useTeamToday();

  async function reload() {
    try {
      const [loaded, summary] = await Promise.all([apiClient.getChecklists(), apiClient.getChecklistDay(today)]);
      setChecklists(loaded);
      setDay(summary);
    } catch (err) {
      if (routeAuthError(err, onAuthRequired)) return;
      setError(err instanceof Error ? err.message : "Не удалось загрузить чек-листы");
    }
  }

  useEffect(() => {
    void reload();
    // Загружается один раз; каждая правка ниже перечитывает явно.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function run(action: () => Promise<unknown>): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      await action();
      await reload();
      return true;
    } catch (err) {
      if (!routeAuthError(err, onAuthRequired)) {
        setError(err instanceof Error ? err.message : "Не удалось сохранить");
      }
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (error && !checklists) return <div className="employees-error">{error}</div>;
  if (!checklists) return <div className="employees-empty">Загрузка…</div>;

  return (
    <div className="employees-screen">
      <div className="employees-header">
        <h2 className="employees-title">Чек-листы</h2>
      </div>

      <p className="birthday-intro">
        Проверки, которые дежурный проходит в свою смену. Списков может быть несколько — у выходящих
        в 07:00 и в 08:00 они разные. Кому какой положен, задаётся строкой «Кому положен» внутри
        списка. {CHECKLIST_RULE_TEXT}
      </p>

      {error && <div className="employees-error">{error}</div>}

      <DaySummary day={day} />

      {checklists.length === 0 ? (
        <div className="empty-state">
          Чек-листов пока нет — заведите первый, и он начнёт приходить дежурным тех видов смен, которые вы ему укажете.
        </div>
      ) : (
        <div className="employees-list">
          {checklists.map((list) => (
            <ChecklistCard
              key={list.id}
              list={list}
              templates={templates}
              open={openId === list.id}
              busy={busy}
              onToggle={() => setOpenId(openId === list.id ? null : list.id)}
              run={run}
            />
          ))}
        </div>
      )}

      <div className="field-row" style={{ marginTop: 12 }}>
        <input
          type="text"
          aria-label="Название чек-листа"
          placeholder="Например, дежурство с 07:00"
          maxLength={CHECKLIST_NAME_MAX}
          value={draft}
          disabled={busy}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || !draft.trim()) return;
            void run(() => apiClient.createChecklist(draft.trim())).then((ok) => {
              if (ok) setDraft("");
            });
          }}
        />
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || !draft.trim()}
          onClick={() =>
            void run(() => apiClient.createChecklist(draft.trim())).then((ok) => {
              if (ok) setDraft("");
            })
          }
        >
          Новый чек-лист
        </button>
      </div>

    </div>
  );
}

/**
 * Что случилось сегодня — первым блоком экрана.
 *
 * До 2026-08-28 эта сводка лежала ПОД карточками, и вопрос «уходило сегодня хоть
 * что-нибудь» требовал сначала пролистать настройки. Вопрос задают раньше, чем
 * правки, — значит и ответ стоит раньше.
 *
 * Никаких напоминаний отсюда не уходит: во сколько считать день провалившимся —
 * его решение, а не наше.
 */
function DaySummary({ day }: { day: ChecklistDay | null }) {
  const people = day?.people ?? [];
  const totals = checklistDayTotals(people);

  return (
    <section className="checklist-day">
      <div className="checklist-day-head">
        <h3 className="birthday-group" style={{ margin: 0 }}>Сегодня</h3>
        {people.length > 0 && (
          <div className="checklist-day-totals">
            <span className="status-chip status-chip-done">Ушло {totals.sent}</span>
            <span className="status-chip">Ждёт {totals.waiting}</span>
            {/* Застрявшие выделены отдельно: это единственная строка, по которой
                надо что-то делать руками. */}
            <span className={`status-chip${totals.blocked > 0 ? " status-chip-alert" : ""}`}>
              Не уйдёт {totals.blocked}
            </span>
          </div>
        )}
      </div>

      {people.length === 0 ? (
        <div className="employees-empty">Сегодня чек-лист никому не положен.</div>
      ) : (
        <div className="employees-list">
          {people.map((person) => (
            <div className="employee-row-card" key={`${person.employeeId}:${person.checklistId}`}>
              <span className="employee-row-name" title={person.displayName}>{person.displayName}</span>
              <span className="status-chip">{person.checklistName}</span>
              <span className="employee-row-spacer" />
              {/* Судьба сообщения рядом с прогрессом: «0 из 5» у того, кому
                  ничего не ушло, читается как лень человека, а не как выключенные
                  напоминания. */}
              <span className={`status-chip${person.delivery === "sent" ? " status-chip-done" : ""}${person.delivery === "no-telegram" || person.delivery === "nothing-to-send" ? " status-chip-alert" : ""}`}>
                {checklistDeliveryLabel(person.delivery, person.start, person.sentAt)}
              </span>
              <span className={`status-chip${person.total > 0 && person.done >= person.total ? " status-chip-done" : ""}`}>
                {person.done} из {person.total}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function ChecklistCard({
  list,
  templates,
  open,
  busy,
  onToggle,
  run,
}: {
  list: Checklist;
  templates: readonly Template[];
  open: boolean;
  busy: boolean;
  onToggle: () => void;
  run: (action: () => Promise<unknown>) => Promise<boolean>;
}) {
  const [nameDraft, setNameDraft] = useState(list.name);
  const [itemDraft, setItemDraft] = useState("");
  useEffect(() => {
    setNameDraft(list.name);
  }, [list.id, list.name]);
  const nameDirty = nameDraft.trim().length > 0 && nameDraft.trim() !== list.name;
  const linked = templates.filter((t) => list.templateIds.includes(t.id));
  // «Уходит или нет» — тем же правилом, которым живёт рассылка. Ссылка на
  // документ считается содержимым наравне с файлом: бот вешает её кнопкой.
  const dispatch = checklistDispatchState({
    hasContent: checklistHasContent({ items: list.items, note: list.note, hasDoc: list.hasDoc || Boolean(list.docUrl) }),
    linkedTemplateCount: linked.length,
  });

  return (
    <section className="kind-card">
      <button type="button" className="kind-card-head" onClick={onToggle} aria-expanded={open}>
        <span className="kind-name">{list.name}</span>
        <span className={`checklist-badge${dispatch === "sends" ? " checklist-badge-on" : " checklist-badge-off"}`}>
          {checklistDispatchBadge(dispatch)}
        </span>
        <span className="kind-meta">
          {list.items.length === 0 ? "пунктов нет" : `${list.items.length} п.`}
          {" · "}
          {checklistDispatchReason(dispatch, linked.map((t) => t.name))}
        </span>
        <span className="kind-chevron">{open ? "▴" : "▾"}</span>
      </button>

      {open && (
        <div className="kind-people">
          <div className="field-row" style={{ marginBottom: 8 }}>
            <input
              type="text"
              aria-label="Название чек-листа"
              maxLength={CHECKLIST_NAME_MAX}
              value={nameDraft}
              disabled={busy}
              onChange={(e) => setNameDraft(e.target.value)}
            />
            {nameDirty && (
              <button
                type="button"
                className="btn btn-secondary"
                disabled={busy}
                onClick={() => void run(() => apiClient.patchChecklist(list.id, { name: nameDraft.trim() }))}
              >
                Переименовать
              </button>
            )}
          </div>
          {/* «Кому положен» — первым: это и есть тот самый «скоп смен», ради
              которого списков стало несколько. */}
          <span className="field-label">Кому положен</span>
          <div className="category-select">
            {templates.map((template) => {
              const on = list.templateIds.includes(template.id);
              return (
                <button
                  key={template.id}
                  type="button"
                  aria-pressed={on}
                  className={`category-option${on ? " selected" : ""}`}
                  disabled={busy}
                  onClick={() =>
                    void run(() =>
                      apiClient.setChecklistTemplates(
                        list.id,
                        on ? list.templateIds.filter((id) => id !== template.id) : [...list.templateIds, template.id],
                      ),
                    )
                  }
                >
                  {template.name} · {template.start}
                </button>
              );
            })}
          </div>
          {/* Правило стоит там, где вопрос и возникает: выбрал вид смены — тут же
              читаешь, что из этого следует. Выбор сохраняется по клику, и это
              сказано прямо: рядом есть кнопка «Сохранить инструкцию», и разницу
              между ними приходилось угадывать. */}
          <p className="birthday-intro" style={{ marginTop: 4 }}>
            {CHECKLIST_RULE_TEXT} Виды смен и пункты сохраняются сразу.
          </p>

          <span className="field-label" style={{ marginTop: 12 }}>Пункты</span>
          {list.items.length === 0 ? (
            <div className="employees-empty">Пунктов пока нет — добавьте первый.</div>
          ) : (
            <div className="employees-list">
              {list.items.map((item, index) => (
                <ItemRow
                  key={item.id}
                  item={item}
                  index={index}
                  total={list.items.length}
                  busy={busy}
                  onRename={(title) => void run(() => apiClient.updateChecklistItem(item.id, { title }))}
                  onNote={(note) => void run(() => apiClient.updateChecklistItem(item.id, { note }))}
                  onRemove={() => void run(() => apiClient.removeChecklistItem(item.id))}
                  onMove={(to) => void run(() => apiClient.reorderChecklistItem(item.id, to))}
                />
              ))}
            </div>
          )}

          <div className="field-row" style={{ marginTop: 8 }}>
            <input
              type="text"
              aria-label={`Новый пункт в «${list.name}»`}
              placeholder="Например, обойти этаж"
              maxLength={CHECKLIST_ITEM_TITLE_MAX}
              value={itemDraft}
              disabled={busy}
              onChange={(e) => setItemDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Enter" || !itemDraft.trim()) return;
                void run(() => apiClient.addChecklistItem(list.id, itemDraft.trim())).then((ok) => {
                  if (ok) setItemDraft("");
                });
              }}
            />
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !itemDraft.trim()}
              onClick={() =>
                void run(() => apiClient.addChecklistItem(list.id, itemDraft.trim())).then((ok) => {
                  if (ok) setItemDraft("");
                })
              }
            >
              Добавить
            </button>
          </div>

          <InstructionEditor
            list={list}
            busy={busy}
            onSave={(patch) => run(() => apiClient.patchChecklist(list.id, patch))}
            onRemoveDoc={() => void run(() => apiClient.removeChecklistDoc(list.id))}
            onUploadDoc={(file) => void run(() => apiClient.uploadChecklistDoc(list.id, file))}
          />

          <div className="panel-actions" style={{ justifyContent: "flex-start", marginTop: 12 }}>
            <ConfirmButton
              label="Удалить чек-лист"
              question={`Удалить «${list.name}» со всеми пунктами? Дежурные перестанут его получать.`}
              confirmLabel="Да, удалить"
              className="btn btn-danger"
              disabled={busy}
              onConfirm={() => void run(() => apiClient.deleteChecklist(list.id))}
            />
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * Три способа дать дежурному подробности, потому что они закрывают разные
 * случаи: короткое пояснение читается прямо в чате, ссылка ведёт в живой
 * документ, который правят без нас, а файл доходит туда, где интернета может не
 * быть — он приходит в чат и остаётся в нём.
 */
function InstructionEditor({
  list,
  busy,
  onSave,
  onRemoveDoc,
  onUploadDoc,
}: {
  list: Checklist;
  busy: boolean;
  onSave: (patch: { note: string | null; docUrl: string | null }) => Promise<boolean>;
  onRemoveDoc: () => void;
  onUploadDoc: (file: File) => void;
}) {
  const [note, setNote] = useState(list.note ?? "");
  const [docUrl, setDocUrl] = useState(list.docUrl ?? "");
  useEffect(() => {
    setNote(list.note ?? "");
    setDocUrl(list.docUrl ?? "");
  }, [list.id, list.note, list.docUrl]);
  const dirty = note !== (list.note ?? "") || docUrl !== (list.docUrl ?? "");
  // Пояснение и ссылка — единственное здесь, что не сохраняется по клику, и уйти
  // с экрана, потеряв набранный текст, можно было молча.
  const [saved, setSaved] = useState(false);

  return (
    <div className="checklist-instruction">
      <label className="field-label" htmlFor={`checklist-note-${list.id}`}>
        Пояснение — уходит дежурному в чат вместе со списком
      </label>
      <textarea
        id={`checklist-note-${list.id}`}
        rows={4}
        maxLength={CHECKLIST_NOTE_MAX}
        value={note}
        disabled={busy}
        placeholder="Например: обход начинаем от лифтов, по часовой."
        onChange={(e) => setNote(e.target.value)}
      />

      <label className="field-label" htmlFor={`checklist-url-${list.id}`}>
        Ссылка на документ
      </label>
      <input
        id={`checklist-url-${list.id}`}
        type="url"
        maxLength={CHECKLIST_DOC_URL_MAX}
        value={docUrl}
        disabled={busy}
        placeholder="https://…"
        onChange={(e) => setDocUrl(e.target.value)}
      />

      <div className="panel-actions" style={{ justifyContent: "flex-start", alignItems: "center", gap: 8 }}>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || !dirty}
          onClick={() => {
            setSaved(false);
            void Promise.resolve(onSave({ note: note.trim() || null, docUrl: docUrl.trim() || null })).then((ok) => {
              if (ok) setSaved(true);
            });
          }}
        >
          Сохранить инструкцию
        </button>
        {dirty ? <span className="status-chip">Не сохранено</span> : saved && <span className="status-chip status-chip-done">Сохранено</span>}
      </div>

      {/* Файл ложится на диск сервера: браузер не умеет положить документ в
          Telegram так, чтобы бот потом мог его переслать, — пересылку берёт на
          себя бот при первой рассылке. Путь через `/instruction` остаётся
          вторым: он короче, когда файл уже в телефоне. */}
      <div className="checklist-doc">
        {list.hasDoc ? (
          <span>📄 Приложен файл: <b>{list.docName}</b> — уходит дежурному вместе с чек-листом.</span>
        ) : (
          <span>Файл не приложен.</span>
        )}
        <label className="btn btn-secondary">
          {list.hasDoc ? "📎 Заменить файл" : "📎 Приложить файл"}
          <input
            type="file"
            style={{ display: "none" }}
            disabled={busy}
            aria-label={`Приложить файл к «${list.name}»`}
            onChange={(e) => {
              const file = e.target.files?.[0];
              // Значение сбрасывается: иначе повторный выбор ТОГО ЖЕ файла
              // (после неудачи) не даёт события change вовсе.
              e.target.value = "";
              if (file) onUploadDoc(file);
            }}
          />
        </label>
        {list.hasDoc && (
          <button type="button" className="btn btn-danger" disabled={busy} onClick={onRemoveDoc}>
            Убрать файл
          </button>
        )}
        <span className="checklist-doc-note">
          До 5 МБ. Можно и прислать боту: <b>/instruction</b>, потом выбрать «{list.name}».
        </span>
      </div>
    </div>
  );
}

function ItemRow({
  item,
  index,
  total,
  busy,
  onRename,
  onNote,
  onRemove,
  onMove,
}: {
  item: ChecklistItem;
  index: number;
  total: number;
  busy: boolean;
  onRename: (title: string) => void;
  onNote: (note: string | null) => void;
  onRemove: () => void;
  onMove: (to: number) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState(item.note ?? "");
  const [draft, setDraft] = useState(item.title);

  function save() {
    const next = draft.trim();
    setEditing(false);
    if (next && next !== item.title) onRename(next);
    else setDraft(item.title);
  }

  return (
    <div className="employee-row-card">
      <span className="checklist-order">{index + 1}</span>
      {editing ? (
        <input
          className="employee-name-input"
          type="text"
          maxLength={CHECKLIST_ITEM_TITLE_MAX}
          value={draft}
          autoFocus
          disabled={busy}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") save();
            if (e.key === "Escape") {
              setDraft(item.title);
              setEditing(false);
            }
          }}
          onBlur={save}
        />
      ) : (
        <span className="employee-row-name" title={item.title}>{item.title}</span>
      )}
      <span className="employee-row-spacer" />
      <button type="button" className="btn btn-secondary" disabled={busy || index === 0} onClick={() => onMove(index - 1)} aria-label="Выше">
        ↑
      </button>
      <button type="button" className="btn btn-secondary" disabled={busy || index === total - 1} onClick={() => onMove(index + 1)} aria-label="Ниже">
        ↓
      </button>
      {!editing && (
        <>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setEditing(true)}>
            Переименовать
          </button>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setNoteOpen((open) => !open)}>
            {item.note ? "Пояснение ✓" : "Пояснение"}
          </button>
        </>
      )}
      {/* «Убрать», а не «Удалить»: пункт гаснет, вчерашние отметки по нему
          остаются, и слово должно обещать ровно это. */}
      <button type="button" className="btn btn-danger" disabled={busy} onClick={onRemove}>
        Убрать
      </button>

      {noteOpen && (
        <div className="checklist-item-note">
          <textarea
            rows={2}
            maxLength={CHECKLIST_NOTE_MAX}
            value={noteDraft}
            disabled={busy}
            aria-label={`Пояснение к пункту «${item.title}»`}
            placeholder="Как именно проверять"
            onChange={(e) => setNoteDraft(e.target.value)}
          />
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || noteDraft === (item.note ?? "")}
            onClick={() => {
              onNote(noteDraft.trim() || null);
              setNoteOpen(false);
            }}
          >
            Сохранить
          </button>
        </div>
      )}
    </div>
  );
}
