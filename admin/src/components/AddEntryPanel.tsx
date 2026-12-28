import { ConfirmButton } from "./ConfirmButton";
import { useState } from "react";
import { useDialogA11y } from "../lib/use-dialog-a11y";
import {
  ABSENCE_CATEGORIES,
  CUSTOM_TIME_CATEGORIES,
  describeEntryRangePlan,
  absenceReplaceHint,
  rewritesOutsideAbsence,
  eachDayIso,
  entryRangeHint,
  isAbsence,
  planEntryRange,
  resolveShiftTimes,
  workPresets,
  ENTRY_TITLE_MAX,
} from "@planer/shared";
import type { DayCalendar, DayOccupancy, EntryCategory, EntryRangeMode } from "@planer/shared";
import type { Employee, NewEntryInput, NewEntryRangeInput, Shift, Template } from "../api/client";
import { categoryLabel } from "../categories";
import { PersonPicker } from "./PersonPicker";
import { weekdayIndex } from "../lib/week";
import { routeAuthError, useAuthRequired } from "../auth-required";

export interface AddEntryPanelProps {
  employees: readonly Employee[];
  templates: readonly Template[];
  initialEmployeeId: number;
  initialDate: string;
  /** When set, the panel edits this entry in place instead of creating a new one. */
  existing?: Shift | null;
  onCancel: () => void;
  onSave: (input: NewEntryInput) => Promise<void>;
  /**
   * Создание на несколько дней. Отдельно от `onSave`, потому что это другая
   * ручка сервера с другим ответом (что поставилось и что пропущено). Без него
   * панель просто не предлагает диапазон — так её можно рендерить в тестах,
   * которым он не нужен.
   */
  onSaveRange?: (input: NewEntryRangeInput) => Promise<void>;
  /** Only offered while editing. */
  onDelete?: () => Promise<void>;
  /** Только у больничного, ждущего ОК: то же действие, что «✅ ОК» под письмом в боте. */
  onApprove?: () => Promise<void>;
  /** Парная к `onApprove`: запись удаляется, работнику уходит письмо. */
  onReject?: () => Promise<void>;
  /** Срочная передача смены уже запущена без ОК — админ решает, зная это. */
  handoverForced?: boolean;
  /**
   * Праздники и рабочие субботы показанной недели. Обязательный, а не «по
   * умолчанию пусто»: предпросмотр, молча забывший праздники, обещал бы дни,
   * которые сервер не поставит.
   */
  calendar: DayCalendar;
}

const FRIDAY_INDEX = 4;

/**
 * Что именно человек выбрал в списке «Что ставим».
 *
 * Шага «Категория» в панели больше нет: у пресета категория своя, и спрашивать
 * её отдельно значило требовать сказать «Дежурство», чтобы увидеть дежурство.
 * Категорию приходится называть ровно в двух случаях — своё время (взять её
 * неоткуда) и отсутствие (пресетов у него не бывает).
 */
type Choice =
  | { kind: "preset"; templateId: number }
  | { kind: "custom"; category: EntryCategory }
  | { kind: "absence"; category: EntryCategory };

/** Каким выбором открыть панель: по правящейся записи или по умолчанию. */
function initialChoice(existing: Shift | null | undefined, presets: readonly Template[]): Choice {
  if (existing) {
    if (existing.templateId != null && presets.some((t) => t.id === existing.templateId)) {
      return { kind: "preset", templateId: existing.templateId };
    }
    if (isAbsence(existing.category)) return { kind: "absence", category: existing.category };
    return { kind: "custom", category: existing.category };
  }
  const first = presets[0];
  return first ? { kind: "preset", templateId: first.id } : { kind: "custom", category: "shift" };
}

/** Modal for creating schedule entries — or, when `existing` is passed, editing one in place. */
export function AddEntryPanel({
  employees,
  templates,
  initialEmployeeId,
  initialDate,
  existing,
  onCancel,
  onSave,
  onSaveRange,
  onDelete,
  onApprove,
  onReject,
  handoverForced,
  calendar,
}: AddEntryPanelProps) {
  const onAuthRequired = useAuthRequired();
  // Смены и дежурства одним списком, в порядке `sortOrder` — правило живёт в
  // `@planer/shared`, чтобы мини-апп показывал ровно тот же список.
  const presets = workPresets(templates);

  // 0 — «не назначен» (так кодирует и `PersonPicker`). Правка ничьей записи
  // открывается с 0, а не с `initialEmployeeId`: тот при правке равен первому
  // работнику списка, и запись без человека молча «получила» бы его при сохранении.
  const [employeeId, setEmployeeId] = useState(existing ? (existing.employeeId ?? 0) : initialEmployeeId);
  const [from, setFrom] = useState(existing?.date ?? initialDate);
  const [to, setTo] = useState(existing?.endDate ?? existing?.date ?? initialDate);
  const [choice, setChoice] = useState<Choice>(() => initialChoice(existing, presets));
  const [start, setStart] = useState(existing?.start ?? "09:00");
  const [end, setEnd] = useState(existing?.end ?? "18:00");
  const [title, setTitle] = useState(existing?.title ?? "");
  const [includeWeekends, setIncludeWeekends] = useState(false);
  const [replaceToggle, setReplaceToggle] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedPreset = choice.kind === "preset" ? presets.find((t) => t.id === choice.templateId) : undefined;
  const category: EntryCategory = selectedPreset?.category ?? (choice.kind === "preset" ? "shift" : choice.category);
  const absence = isAbsence(category);
  const isFriday = weekdayIndex(from) === FRIDAY_INDEX;

  /**
   * Отрезок — и у добавления, и у правки, но означает он разное.
   *
   * Добавление заполняет пустые дни (`fill`), правка переписывает занятые
   * (`rewrite`): «изменить запись» на неделю, которая молча пропускает дни, где
   * запись уже есть, не меняет ничего и выглядит поломкой.
   *
   * Отсутствие в оба режима не попадает: в базе оно живёт ОДНОЙ строкой с
   * `endDate`, и правка его срока обязана остаться правкой той же строки — уйди
   * она в расстановку, рядом со старым отпуском появился бы второй.
   */
  const mode: EntryRangeMode = existing ? "rewrite" : "fill";
  const rangeAllowed = onSaveRange != null && !(existing != null && absence);
  const isRange = to > from;

  /**
   * Отсутствие, которому сменили вид на рабочий, — явное намерение заменить
   * (прод, 2026-10-16: отпуск, сохранённый «Днём», не менялся вовсе). Уходит
   * отрезком с заменой даже на один день: правка строки перенесла бы в смену
   * ВЕСЬ отпуск, а суженные «С/По» значат «только эти дни». Человек тот же —
   * иначе это уже не замена его отпуска, а запись другому. Зеркало мини-аппа.
   *
   * Заменяется только ЭТА запись (`replaceAbsenceEntryId`), а не любое
   * отсутствие в «С/По»: «По», заехавшее на соседний отпуск, срезало бы и его,
   * а панель о нём не знает и предпросмотр промолчал бы (решение владельца).
   */
  const replacingEdited =
    rangeAllowed && existing != null && isAbsence(existing.category) && !absence && employeeId === existing.employeeId;
  const viaRange = (rangeAllowed && isRange) || replacingEdited;
  // Про правимое отсутствие панель знает всё, и предпросмотр честно считает его дни.
  const editedDays = replacingEdited ? eachDayIso(existing.date, existing.endDate ?? existing.date) : [];
  const occupied: Record<string, DayOccupancy> | undefined = replacingEdited
    ? Object.fromEntries(editedDays.map((d) => [d, "absence" as const]))
    : undefined;

  /**
   * Предпросмотр считается той же `planEntryRange`, что применит сервер, но без
   * занятых дней: панель не знает расписание за пределами показанной недели, а
   * догадка «наверное, свободно» врала бы ровно там, где человек ей поверит.
   * Поэтому про занятые сказано словами, а точное число приходит в ответе.
   *
   * `calendar` — из недели, показанной на экране (см. `App.tsx`): предпросмотр
   * обязан считать праздник выходным ровно так же, как посчитает сервер, иначе
   * он пообещает пять дней там, где встанет четыре.
   */
  const plan = planEntryRange({
    from, to, category, includeWeekends, mode, occupied, calendar,
    replaceAbsences: !replacingEdited && replaceToggle,
    replaceAbsenceDays: replacingEdited ? new Set(editedDays) : undefined,
  });

  function selectPreset(template: Template) {
    setChoice({ kind: "preset", templateId: template.id });
    setError(null);
    // Место пресета приезжает в подпись — то же, что делал прежний выбор пресета.
    if (template.location) setTitle(template.location);
  }

  function selectCustom() {
    setChoice({ kind: "custom", category: category === "shift" || !isAbsence(category) ? category : "shift" });
    setError(null);
  }

  function selectAbsence(next: EntryCategory) {
    setChoice({ kind: "absence", category: next });
    setError(null);
  }

  /** Общая часть тела для обеих ручек — одна, чтобы они не разъехались. */
  function entryFields(): Omit<NewEntryInput, "date"> & { templateId?: number } {
    // `null`, а не отсутствие поля: у правки пропущенное поле значит «не менять»,
    // и снять человека с записи иначе нельзя. Сервер принимает null и при
    // создании, и при правке (`employeeId: z.number().int().nullish()`).
    const owner = employeeId || null;
    if (selectedPreset) {
      const times = resolveShiftTimes(selectedPreset, from);
      return {
        category: selectedPreset.category,
        templateId: selectedPreset.id,
        start: times.start,
        end: times.end,
        // Подпись всегда идёт за выбранным пресетом: иначе правка записи «День»
        // на пресет «Утро» оставила бы старое имя.
        title: selectedPreset.name,
        employeeId: owner,
      };
    }
    if (absence) return { category, employeeId: owner };
    return {
      category,
      start,
      end,
      // Место дежурства и мероприятия несёт подпись; у смены со своим временем её нет.
      title: category === "duty" || category === "offsite" ? title.trim() || null : null,
      employeeId: owner,
    };
  }

  async function handleSave() {
    setError(null);
    if (!selectedPreset && !absence && (!start || !end)) {
      setError("Укажите время начала и окончания");
      return;
    }
    if (to < from) {
      setError("«По» не может быть раньше, чем «с»");
      return;
    }
    if (viaRange && plan.days.length === 0 && category !== "weekend_work") {
      setError("В этом диапазоне не остаётся ни одного дня");
      return;
    }

    // Расстановка без человека — нет: сервер требует его (`rangeEntrySchema`), а
    // «какие дни заняты» без человека спросить не у кого. Мини-апп говорит то же
    // и теми же словами; одиночная запись и отсутствие без человека допустимы.
    if (viaRange && !employeeId) {
      setError("Выберите работника");
      return;
    }

    setSaving(true);
    try {
      if (viaRange) {
        await onSaveRange!({
          ...entryFields(), employeeId, from, to, includeWeekends, mode,
          // Поле только когда «да»: тело без него — то, что сервер понимает как «нет».
          ...(replacingEdited ? { replaceAbsenceEntryId: existing.id } : replaceToggle ? { replaceAbsences: true } : {}),
        });
      } else {
        const input: NewEntryInput = { ...entryFields(), date: from };
        // Полоса отсутствия — единственный случай, когда `endDate` доезжает до базы.
        // У правки однодневная полоса — явный `null`: пропущенное поле для `PATCH`
        // значит «не менять», и отпуск 12–17, сокращённый до 12-го, оставался 12–17
        // при ответе 200. У создания поле по-прежнему не шлётся — менять нечего.
        if (absence && to !== from) input.endDate = to;
        else if (absence && existing) input.endDate = null;
        await onSave(input);
      }
    } catch (err) {
      if (routeAuthError(err, onAuthRequired)) return;
      setError(err instanceof Error ? err.message : "Не удалось сохранить запись");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!onDelete) return;
    setDeleting(true);
    setError(null);
    try {
      await onDelete();
    } catch (err) {
      if (routeAuthError(err, onAuthRequired)) return;
      setError(err instanceof Error ? err.message : "Не удалось удалить запись");
    } finally {
      setDeleting(false);
    }
  }

  /** ОК и отказ — как удаление: ошибка (чаще «Уже подтвердил(а) …») остаётся в панели. */
  async function decide(action: () => Promise<void>) {
    setDeciding(true);
    setError(null);
    try {
      await action();
      // Успех: кнопки остаются выключенными до закрытия панели — второй тап в этом
      // окне слал бы второй запрос и получал ложное «Уже подтвердил(а)».
    } catch (err) {
      if (routeAuthError(err, onAuthRequired)) return;
      setError(err instanceof Error ? err.message : "Не получилось — попробуй ещё раз");
      setDeciding(false);
    }
  }

  const busy = saving || deleting || deciding;
  useDialogA11y(onCancel, busy);
  /** «По какой день» — у отрезка и у полосы отсутствия; больше негде. */
  const showTo = rangeAllowed || (existing != null && absence);

  return (
    <div className="panel-overlay" onClick={onCancel}>
      <div className="panel" role="dialog" aria-modal="true" aria-labelledby="add-entry-title" onClick={(e) => e.stopPropagation()}>
        <div className="panel-header">
          <span id="add-entry-title" className="panel-title">{existing ? "Изменить запись" : "Добавить запись"}</span>
          <button type="button" className="panel-close" onClick={onCancel} aria-label="Закрыть">
            ×
          </button>
        </div>

        <div className="field-row">
          <div className="field-group" style={{ flex: 1 }}>
            <PersonPicker
              label="Работник"
              people={employees}
              value={employeeId}
              onChange={setEmployeeId}
              emptyOptionLabel="— не назначен —"
            />
          </div>
          <div className="field-group" style={{ flex: showTo ? 0.7 : 1 }}>
            <label className="field-label" htmlFor="entry-from">
              {showTo ? "С" : "День"}
            </label>
            {/* Настоящее поле даты, а не список дней показанной недели: до этой
                правки поставить что-нибудь на следующий месяц через панель было
                нельзя вовсе, а у отпуска, кончающегося позже воскресенья, своего
                варианта в списке не было — селект показывал первый, то есть врал. */}
            <input
              id="entry-from"
              type="date"
              value={from}
              onChange={(e) => {
                const next = e.target.value;
                setFrom(next);
                if (next > to) setTo(next);
              }}
            />
          </div>
          {showTo && (
            <div className="field-group" style={{ flex: 0.7 }}>
              <label className="field-label" htmlFor="entry-to">
                По
              </label>
              <input id="entry-to" type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} />
            </div>
          )}
        </div>

        <div className="field-group">
          <span className="field-label">Что ставим{isFriday ? " · пятница, сокращённый день" : ""}</span>
          {/* Смены и дежурства в одном списке, без заголовков и разделителей: до
              2026-08-21 сюда нельзя было попасть, не выбрав сперва категорию. */}
          <div className="preset-list">
            {presets.map((template) => {
              const times = resolveShiftTimes(template, from);
              return (
                <button
                  key={template.id}
                  type="button"
                  aria-pressed={choice.kind === "preset" && choice.templateId === template.id}
                  className={`preset-option${choice.kind === "preset" && choice.templateId === template.id ? " selected" : ""}`}
                  onClick={() => selectPreset(template)}
                >
                  <span className="preset-name">{template.name}</span>
                  <span className="preset-time">
                    {times.start}–{times.end}
                    {isFriday && <span className="friday-badge" style={{ marginLeft: 6 }}>пт</span>}
                  </span>
                </button>
              );
            })}
            <button
              type="button"
              aria-pressed={choice.kind === "custom"}
              className={`preset-option${choice.kind === "custom" ? " selected" : ""}`}
              onClick={selectCustom}
            >
              <span className="preset-name">Своё время</span>
            </button>
          </div>

          <span className="field-label" style={{ marginTop: 10 }}>Отсутствие</span>
          <div className="category-select">
            {ABSENCE_CATEGORIES.map((c) => (
              <button
                key={c}
                type="button"
                aria-pressed={choice.kind === "absence" && choice.category === c}
                className={`category-option${choice.kind === "absence" && choice.category === c ? " selected" : ""}`}
                onClick={() => selectAbsence(c)}
              >
                {categoryLabel(c)}
              </button>
            ))}
          </div>
        </div>

        {choice.kind === "custom" && (
          <div className="field-group">
            <span className="field-label">Время и вид</span>
            <div className="field-row">
              <input type="time" aria-label="Начало" value={start} onChange={(e) => setStart(e.target.value)} />
              <input type="time" aria-label="Окончание" value={end} onChange={(e) => setEnd(e.target.value)} />
            </div>
            {/* Здесь категорию всё-таки спрашиваем: у записи без пресета взять её
                неоткуда, и это единственное место, где она осталась вопросом. */}
            <div className="category-select" style={{ marginTop: 8 }}>
              {CUSTOM_TIME_CATEGORIES.map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-pressed={category === c}
                  className={`category-option${category === c ? " selected" : ""}`}
                  onClick={() => setChoice({ kind: "custom", category: c })}
                >
                  {categoryLabel(c)}
                </button>
              ))}
            </div>
          </div>
        )}

        {(category === "duty" || category === "offsite") && choice.kind !== "preset" && (
          <div className="field-group">
            <label className="field-label" htmlFor="entry-title">
              Место / примечание
            </label>
            <input
              id="entry-title"
              type="text"
              maxLength={ENTRY_TITLE_MAX}
              value={title}
              placeholder={category === "duty" ? "Например, Вавилова" : "Например, Ярмарка вакансий"}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>
        )}

        {viaRange && !absence && (
          <div className="field-group">
            <label className="range-weekends">
              <input
                type="checkbox"
                checked={includeWeekends}
                onChange={(e) => setIncludeWeekends(e.target.checked)}
              />
              Включая выходные
            </label>
            {/* Выключена по умолчанию: массовая расстановка, молча сносящая отпуска, —
                не то, чего ждут от «Сохранить». При правке отсутствия галочки нет —
                намерение уже сказано сменой вида. */}
            {!replacingEdited && (
              <label className="range-weekends">
                <input type="checkbox" checked={replaceToggle} onChange={(e) => setReplaceToggle(e.target.checked)} />
                Заменить отпуск и больничный
              </label>
            )}
            <div className="range-preview" data-testid="range-preview">
              Поставится {describeEntryRangePlan(plan)}.{" "}
              {replacingEdited && existing ? absenceReplaceHint(existing.category, plan.replacedAbsence.length, rewritesOutsideAbsence(plan.days, existing)) : entryRangeHint(mode, replaceToggle)}
            </div>
          </div>
        )}

        {existing?.pending && onApprove && onReject && (
          <div className="panel-pending">
            <div className="field-label">
              Больничный ждёт ОК{handoverForced ? " · передача запущена без ОК" : ""}
            </div>
            <div className="panel-pending-actions">
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void decide(onApprove)}>
                ✅ ОК
              </button>
              <ConfirmButton
                label="❌ Отклонить"
                question={
                  existing.approvedSpan
                    ? "Отклонить продление? Одобренные дни останутся, работнику придёт письмо."
                    : "Отклонить больничный? Запись удалится, работнику придёт письмо."
                }
                confirmLabel="Да, отклонить"
                className="btn btn-danger"
                disabled={busy}
                onConfirm={() => void decide(onReject)}
              />
            </div>
          </div>
        )}

        {error && <div className="error-text">{error}</div>}

        <div className="panel-actions">
          {existing && onDelete && (
            <ConfirmButton
              label={deleting ? "Удаление…" : "Удалить"}
              question="Удалить запись из графика?"
              confirmLabel="Да, удалить"
              className="btn btn-danger"
              disabled={busy}
              onConfirm={() => void handleDelete()}
            />
          )}
          <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={busy}>
            Отмена
          </button>
          <button type="button" className="btn btn-primary" onClick={() => void handleSave()} disabled={busy}>
            {saving ? "Сохранение…" : "Сохранить"}
          </button>
        </div>
      </div>
    </div>
  );
}
