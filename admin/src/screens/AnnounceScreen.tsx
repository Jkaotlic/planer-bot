import { useEffect, useState } from "react";
import { announcementUnreachableLine, filterPeople, presetRecipientIds, type AnnouncementPreset } from "@planer/shared";
import {
  ANNOUNCEMENT_TEXT_MAX,
  apiClient,
  type AnnouncementRecipient,
  type AnnouncementResult,
  type RecipientGroupView,
} from "../api/client";
import { PersonSearch } from "../components/PersonSearch";
import { Segmented } from "../components/Segmented";
import { recipientsPhrase } from "./CollectionsScreen";
import { routeAuthError, useAuthRequired } from "../auth-required";

const AUDIENCES = [
  { key: "all", label: "Всем" },
  { key: "admins", label: "Админам" },
  { key: "workers", label: "Работникам" },
  { key: "picked", label: "Выбрать" },
] as const;

/**
 * «Анонсы»: вольный текст всей команде или выбранным людям — из десктопной консоли.
 *
 * Поведение перенесено целиком из мини-апповского `AdminAnnounce`, вёрстка —
 * консольная (тот же слой карточек/классов, что у «Сборов» и «Настроек»), а не
 * компонент из `@telegram-apps/telegram-ui`, которым живёт мини-апп.
 *
 * Занудство не срезано — и вот почему: анонс единственная рассылка в системе,
 * которая проходит сквозь ВСЕ личные настройки тишины (см.
 * `announcement-service.ts`), отписаться нельзя, а отправленное в Telegram
 * сообщение не отзывается. Поэтому кнопка отправки взводится первым кликом и
 * шлёт вторым, а до того экран показывает точный поимённый список тех, кому
 * уйдёт — мышью промахнуться проще, чем пальцем, но опечатка стоит той же цены.
 *
 * Кто достижим и кому вообще можно писать (не себе, не архивным) считает
 * сервер (`GET /api/announcements/recipients`) — копию этого правила экран не
 * держит, ровно как её уже убрали из мини-аппа: сервер уже ответил на вопрос,
 * держать его здесь второй копией значило бы дать ей разъехаться.
 */
export function AnnounceScreen() {
  const onAuthRequired = useAuthRequired();
  const [recipients, setRecipients] = useState<AnnouncementRecipient[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [audienceMode, setAudienceMode] = useState<"all" | "picked">("all");
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<number>>(new Set());
  /** Какая кнопка-подборка горит. Сбрасывается ручной галочкой: список уже не «все админы». */
  const [preset, setPreset] = useState<AnnouncementPreset | null>(null);
  const [groups, setGroups] = useState<RecipientGroupView[]>([]);
  const [groupId, setGroupId] = useState<number | null>(null);
  // Выбрана группа — ни один из четырёх вариантов не горит: группа живёт в своей строке ниже.
  const audienceKey: (typeof AUDIENCES)[number]["key"] | null =
    audienceMode === "all" ? "all"
    : preset !== null ? preset
    : groupId === null ? "picked"
    : null;
  const [query, setQuery] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<AnnouncementResult | null>(null);

  // Группы — удобство: сбой загрузки (в том числе AuthRequired, его обработает
  // основной запрос ниже) не должен ронять экран анонса.
  useEffect(() => {
    let cancelled = false;
    apiClient.getRecipientGroups()
      .then((list) => { if (!cancelled) setGroups(list); })
      .catch((err: unknown) => { routeAuthError(err, onAuthRequired); /* нет ряда групп — и всё */ });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const list = await apiClient.getAnnouncementRecipients();
        if (!cancelled) setRecipients(list);
      } catch (err) {
        if (cancelled) return;
        if (routeAuthError(err, onAuthRequired)) return;
        setLoadError(err instanceof Error ? err.message : "Не удалось загрузить получателей");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (loadError) return <div className="employees-error">{loadError}</div>;
  if (!recipients) return <div className="employees-empty">Загрузка…</div>;

  // Сервер уже исключил самого отправителя и архивных — здесь только выбор.
  // Фильтруется ТОЛЬКО отрисовка. `selectedIds` живёт своей жизнью, а «Уйдёт»
  // ниже считается из полного списка: анонс не отзывается и идёт сквозь все
  // настройки тишины, и поиск, роняющий выбор скрытых, однажды отправит
  // сообщение не тем.
  const picked = audienceMode === "all" ? recipients : recipients.filter((e) => selectedIds.has(e.id));
  // Список рисуется из отфильтрованного — но только рисуется, см. комментарий выше.
  const filteredRecipients = filterPeople(recipients, query);
  // Выбранный явно, но без телеграма, в отчёт попадёт — но не в это число:
  // сервер его тоже не отправит. Показываем заранее, а не только в отчёте
  // после отправки, чтобы «кому уйдёт» не расходилось с тем, что реально дойдёт.
  const reachable = picked.filter((e) => e.reachable);
  const overLimit = text.length > ANNOUNCEMENT_TEXT_MAX;
  const canSend = text.trim().length > 0 && !overLimit && reachable.length > 0;

  function toggle(id: number) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    setPreset(null);
    setGroupId(null);
    setConfirming(false);
  }

  /** Подборка — это обычный выбор галочками, только отмеченный за отправителя:
   *  он видит, кому уйдёт, и может поправить. */
  function pickPreset(next: AnnouncementPreset) {
    setAudienceMode("picked");
    setSelectedIds(new Set(presetRecipientIds(recipients ?? [], next)));
    setPreset(next);
    setGroupId(null);
    setConfirming(false);
  }

  /** Группа — тоже обычный выбор галочками; чужие id (не из этого списка) отбрасываем. */
  function pickGroup(g: RecipientGroupView) {
    const known = new Set((recipients ?? []).map((e) => e.id));
    setAudienceMode("picked");
    setSelectedIds(new Set(g.memberIds.filter((id) => known.has(id))));
    setPreset(null);
    setGroupId(g.id);
    setConfirming(false);
  }

  async function handleSend() {
    setSending(true);
    setError(null);
    try {
      const audience = audienceMode === "all" ? "all" : [...selectedIds];
      const result = await apiClient.sendAnnouncement(text.trim(), audience);
      setReport(result);
      setConfirming(false);
      setText("");
      setSelectedIds(new Set());
      setPreset(null);
      setGroupId(null);
    } catch (err) {
      if (routeAuthError(err, onAuthRequired)) return;
      setError(err instanceof Error ? err.message : "Не удалось отправить");
      setConfirming(false);
    } finally {
      setSending(false);
    }
  }

  const unreachableLine = report ? announcementUnreachableLine(report.unreachable, report.archivedCount) : null;

  return (
    <div className="employees-screen employees-screen-form">
      <div className="employees-header">
        <h2 className="employees-title">Анонсы</h2>
      </div>

      <p className="settings-intro">
        Уходит в обход всех личных настроек уведомлений — отписаться от анонсов нельзя. Отправленное
        сообщение не отзывается, поэтому перед отправкой экран показывает точный список получателей.
      </p>

      <label className="birthday-label">
        Текст
        <textarea
          rows={5}
          aria-label="Текст анонса"
          placeholder="Что сказать команде"
          value={text}
          disabled={sending}
          onChange={(e) => {
            setText(e.target.value);
            setConfirming(false);
          }}
        />
      </label>
      <div className={`announce-counter${overLimit ? " over" : ""}`}>
        {text.length} / {ANNOUNCEMENT_TEXT_MAX}
      </div>

      <div className="segmented-row">
        <Segmented
          aria-label="Кому отправить"
          options={AUDIENCES}
          value={audienceKey}
          disabled={sending}
          reselect
          onChange={(key) => {
            if (key === "admins" || key === "workers") {
              pickPreset(key);
              return;
            }
            setAudienceMode(key === "all" ? "all" : "picked");
            setPreset(null);
            setGroupId(null);
            setConfirming(false);
          }}
        />
      </div>

      {groups.length > 0 && (
        <div className="announce-audience" data-testid="group-row" style={{ flexWrap: "wrap" }}>
          {groups.map((g) => (
            <button
              key={g.id}
              type="button"
              aria-pressed={audienceMode === "picked" && groupId === g.id}
              className={`btn announce-group-chip btn-secondary${audienceMode === "picked" && groupId === g.id ? " is-selected" : ""}`}
              disabled={sending}
              onClick={() => pickGroup(g)}
            >
              {g.name}
            </button>
          ))}
        </div>
      )}

      {audienceMode === "picked" && (
        <div className="announce-picker">
          <PersonSearch value={query} onChange={setQuery} count={recipients.length} disabled={sending} />
          {recipients.length === 0 ? (
            <div className="employees-empty">Выбирать некого.</div>
          ) : filteredRecipients.length === 0 ? (
            <div className="employees-empty">Никого с таким именем нет.</div>
          ) : (
            filteredRecipients.map((e) => (
              <label key={e.id} className="announce-picker-row">
                <input type="checkbox" checked={selectedIds.has(e.id)} disabled={sending} onChange={() => toggle(e.id)} />
                <span>{e.displayName}</span>
                {!e.reachable && <span className="announce-unreachable">— не привязан</span>}
              </label>
            ))
          )}
        </div>
      )}

      <div className="birthday-preview-title">Уйдёт {reachable.length === 0 ? "некому" : `${reachable.length}:`}</div>
      {reachable.length > 0 && (
        <div className="birthday-recipients">
          {reachable.map((e) => (
            <span className="birthday-recipient" key={e.id}>
              {e.displayName}
            </span>
          ))}
        </div>
      )}

      {error && <div className="employees-error">{error}</div>}

      {confirming ? (
        <div className="birthday-confirm">
          <span>
            Отправить {recipientsPhrase(reachable.length)}? Отменить будет нельзя — сообщение уйдёт сразу.
          </span>
          <button type="button" className="btn btn-primary" disabled={sending} onClick={() => void handleSend()}>
            {sending ? "Отправляю…" : "Да, отправить"}
          </button>
          <button type="button" className="btn btn-secondary" disabled={sending} onClick={() => setConfirming(false)}>
            Отмена
          </button>
        </div>
      ) : (
        <div className="journal-controls">
          <button type="button" className="btn btn-primary" disabled={!canSend} onClick={() => setConfirming(true)}>
            Отправить
          </button>
        </div>
      )}

      {report && (
        <div className="birthday-sent-note">
          Дошло {report.delivered} из {report.intended}.
          {unreachableLine && <div>{unreachableLine}</div>}
        </div>
      )}
    </div>
  );
}
