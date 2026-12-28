import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SickApprovalRow } from "@planer/shared";
import { calendarFrom, describeEntryRangeResult, pluralRecords, readCsvFile, rosterImportSummaryLine, specialDays, type CsvEncoding } from "@planer/shared";
import {
  apiClient,
  type CalendarDayDto,
  AuthRequiredError,
  type Employee,
  type FeedEvent,
  type RosterImportPreview,
  type RosterPersonResolution,
  type Shift,
  type Template,
  type TemplateRolesView,
  type Viewer,
} from "./api/client";
import { AddEntryPanel } from "./components/AddEntryPanel";
import { FillWeekPanel } from "./components/FillWeekPanel";
import { EventsFeed } from "./components/EventsFeed";
import { PersonSearch } from "./components/PersonSearch";
import { ScheduleGrid } from "./components/ScheduleGrid";
import { WeekShortfallBar } from "./components/WeekShortfallBar";
import { Sidebar, navLabel, type NavKey } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { SickApprovalsScreen } from "./screens/SickApprovalsScreen";
import { EmployeesScreen } from "./screens/EmployeesScreen";
import { ShiftKindsScreen } from "./screens/ShiftKindsScreen";
import { ChecklistScreen } from "./screens/ChecklistScreen";
import { GroupsScreen } from "./screens/GroupsScreen";
import { JournalScreen } from "./screens/JournalScreen";
import { CollectionsScreen } from "./screens/CollectionsScreen";
import { AnnounceScreen } from "./screens/AnnounceScreen";
import { OrdersPollsScreen } from "./screens/food/OrdersPollsScreen";
import { BugsScreen } from "./screens/BugsScreen";
import { SettingsScreen } from "./screens/SettingsScreen";
import { WeekendAdminScreen } from "./screens/WeekendAdminScreen";
import { addDays, formatPeriod, formatWeekRangeLabel, mondayOf, monthRangeOf, parseISODate, toISODate } from "./lib/week";
import { CrashBoundary } from "./components/CrashBoundary";
import { AuthRequiredProvider } from "./auth-required";
import { TeamTodayContext, TeamTzContext } from "./lib/team-today";
import { BOT_USERNAME } from "./lib/bot";
import { withNotifyNotice } from "./lib/notify-text";

// Отдельным куском: `qrcode` весил +32,5 КБ в стартовом бандле консоли ради экрана, который
// открывают раз в неделю. Не загрузившийся кусок (после выкатки старого файла уже нет) ловит
// `CrashBoundary` на месте экрана — с просьбой обновить страницу, а не белым экраном.
const QrScreen = lazy(() => import("./screens/QrScreen").then((m) => ({ default: m.QrScreen })));

interface PanelTarget {
  /** `null` — «＋» из строки «Не назначено». */
  employeeId: number | null;
  date: string;
}

interface RosterImportState {
  fileName: string;
  csv: string;
  encoding: CsvEncoding;
  preview: RosterImportPreview;
  resolutions: RosterPersonResolution[];
  /** Explicitly confirmed «заменить то, что уже стоит в этом периоде». */
  overwrite: boolean;
  busy: boolean;
  error: string | null;
}

export function createInitialRosterResolutions(preview: RosterImportPreview): RosterPersonResolution[] {
  return preview.people.map((person) =>
    person.suggestedEmployeeId == null
      ? { csvName: person.csvName, action: "create" }
      : { csvName: person.csvName, action: "rename", employeeId: person.suggestedEmployeeId },
  );
}

export function validateRosterResolutions(resolutions: RosterPersonResolution[]): string | null {
  const employeeIds = resolutions
    .filter((item): item is Extract<RosterPersonResolution, { action: "rename" }> => item.action === "rename")
    .map((item) => item.employeeId);
  if (new Set(employeeIds).size !== employeeIds.length) {
    return "Один сотрудник выбран для нескольких строк CSV";
  }
  return null;
}

/**
 * Why «Применить» is blocked, or null when it isn't. An occupied period is not an
 * error — it just has to be confirmed, because applying will replace what's there.
 */
export function rosterImportBlocker(state: Pick<RosterImportState, "preview" | "overwrite" | "resolutions">): string | null {
  if (state.preview.existingCount > 0 && !state.overwrite) {
    return `За этот период уже есть ${state.preview.existingCount} записей — отметь «перезаписать», чтобы заменить их`;
  }
  return validateRosterResolutions(state.resolutions);
}


/** App shell: sidebar nav + top bar + the schedule grid (this task's scope). */
export function App() {
  const [nav, setNav] = useState<NavKey>("schedule");
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const [weekMonday, setWeekMonday] = useState(() => mondayOf(new Date()));
  const [employees, setEmployees] = useState<Employee[] | null>(null);
  const [templates, setTemplates] = useState<Template[] | null>(null);
  /** Нормы дня по видам смен — из них сетка рисует «чего в дне не хватает». */
  const [templateRoles, setTemplateRoles] = useState<TemplateRolesView[]>([]);
  /**
   * Понедельник недели, к которой относятся `shifts`. При листании записи прежней
   * недели стоят в состоянии до ответа сервера; посчитанные против дат новой,
   * они дают «никого нет», и закрытая неделя на время запроса открывалась бы
   * красной. Нехватку считаем только по записям показанной недели.
   */
  const [shiftsFrom, setShiftsFrom] = useState<string | null>(null);
  /** День, на который показали из строки нехватки, — его колонка выделена в сетке. */
  const [pointedDate, setPointedDate] = useState<string | null>(null);
  const [shifts, setShifts] = useState<Shift[] | null>(null);
  // Праздники показанной недели: приезжают вместе с расписанием (см. `loadWeek`).
  const [calendarDays, setCalendarDays] = useState<CalendarDayDto[]>([]);
  const dayCalendar = calendarFrom(calendarDays);
  const [events, setEvents] = useState<FeedEvent[]>([]);
  // Две разные беды, и раньше они лежали в одном поле, которое рисовалось вместо
  // всей `main-column`. Загрузка людей и пресетов не удалась — показывать
  // действительно нечего, ни один раздел без них не работает. Не подгрузилась
  // неделя расписания — это беда одного раздела, и «Работники», «Журнал»,
  // «Выходные», «Сборы» обязаны открываться как ни в чём не бывало.
  const [bootError, setBootError] = useState<string | null>(null);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [needLogin, setNeedLogin] = useState(false);
  // Устойчивая ссылка: её получают экраны через контекст и держат в эффектах загрузки.
  const requestLogin = useCallback(() => setNeedLogin(true), []);
  /** Кто вошёл — для подписи в футере сайдбара. */
  const [viewer, setViewer] = useState<Viewer | null>(null);
  /** Командная «сегодня» с сервера; `null` — ещё не пришла (см. `TeamTodayContext`). */
  const [teamToday, setTeamToday] = useState<string | null>(null);
  const [panelTarget, setPanelTarget] = useState<PanelTarget | null>(null);
  /** The entry currently open for editing (clicking a chip in the grid). */
  const [editingEntry, setEditingEntry] = useState<Shift | null>(null);
  /** «Заполнить неделю» открыта — на показанную неделю. */
  const [fillOpen, setFillOpen] = useState(false);
  const [rosterImport, setRosterImport] = useState<RosterImportState | null>(null);
  const [screenNotice, setScreenNotice] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  /** Filters `ScheduleGrid`'s rows — see `PersonSearch` there for why `BalanceRail` doesn't get it. */
  const [scheduleQuery, setScheduleQuery] = useState("");
  const rosterFileInput = useRef<HTMLInputElement>(null);
  /** Число нехватки на пункте «Расписание» сайдбара; `null` — не знаем (ручка упала). */
  const [adminShortfall, setAdminShortfall] = useState<number | null>(null);
  // Первый день этой нехватки — для строки «Ближайшая нехватка»: число считает
  // сегодня…+6 и пересекает границу недели, а плашка видит только показанную.
  const [adminShortfallFirst, setAdminShortfallFirst] = useState<string | null>(null);
  // Номер последнего запроса: медленный ответ на старый запрос не должен затереть
  // число из нового — после правки записи два запроса идут почти подряд.
  const shortfallSeq = useRef(0);
  /** Больничные, ждущие ОК, — метка на «На подтверждение»; null — не знаем (ручка упала). */
  const [sickApprovals, setSickApprovals] = useState<SickApprovalRow[] | null>(null);
  const sickSeq = useRef(0);

  const weekDates = Array.from({ length: 7 }, (_, i) => toISODate(addDays(weekMonday, i)));
  // Выделение принадлежит неделе, на которой его поставили: на соседней той
  // даты нет, и «нажатый» день в строке указывал бы в никуда.
  // «Знаю про дату» показанной недели: дни закрыты и в плашке, и в шапках колонок, как в бейдже.
  // Ключ — понедельник: пока ответ чужой недели, плашки нет вовсе (а не красной на секунду).
  // Ошибка чтения — «отметок нет»: лишний красный день лучше экрана без нехватки.
  const [acks, setAcks] = useState<{ from: string; dates: string[] } | null>(null);
  const shortfallReady = shiftsFrom === weekDates[0] && acks?.from === weekDates[0];
  // Записи показанной недели; записи прежней при листании в состоянии стоят до ответа.
  const weekShifts = shifts && shiftsFrom === weekDates[0] ? shifts : null;
  // Понедельник, который открыт сейчас: перечитывание, начатое на прежней неделе,
  // не должно приземлиться после листания (см. `refreshSchedule`).
  const shownMonday = useRef(weekDates[0]!);
  shownMonday.current = weekDates[0]!;
  const ackedDates = useMemo(() => new Set(acks?.from === weekDates[0] ? acks.dates : []), [acks, weekDates[0]]);
  useEffect(() => {
    let cancelled = false;
    const from = weekDates[0]!;
    apiClient
      .getCoverageAcks(from, weekDates[6]!)
      .then((res) => { if (!cancelled) setAcks({ from, dates: res?.dates ?? [] }); })
      .catch(() => { if (!cancelled) setAcks({ from, dates: [] }); });
    return () => { cancelled = true; };
    // weekDates is derived fresh each render; the Monday is the real dependency.
  }, [weekDates[0]]);
  const pointedInWeek = pointedDate && weekDates.includes(pointedDate) ? pointedDate : null;
  const weekLabel = formatWeekRangeLabel(weekMonday, addDays(weekMonday, 6));

  // Employees + presets + events load once; the schedule reloads whenever the visible week changes.
  useEffect(() => {
    let cancelled = false;
    void loadBootstrap(() => cancelled);
    return () => {
      cancelled = true;
    };
    // loadBootstrap only closes over stable setters; safe to bind once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function closeMobileMenu() {
    setMenuOpen(false);
    menuButton.current?.focus();
  }

  useEffect(() => {
    if (!menuOpen || needLogin) return;
    const mobile = window.matchMedia?.("(max-width: 900px)");
    if (mobile && !mobile.matches) {
      setMenuOpen(false);
      return;
    }
    const sidebar = document.getElementById("admin-sidebar");
    const items = sidebar?.querySelectorAll<HTMLButtonElement>("nav button");
    sidebar?.querySelector<HTMLButtonElement>("button[aria-current=page]")?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeMobileMenu();
      if (event.key !== "Tab" || !items?.length) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const edge = event.shiftKey ? first : last;
      if (document.activeElement === edge || !sidebar?.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    };
    const onResize = (event: MediaQueryListEvent) => {
      if (!event.matches) setMenuOpen(false);
    };
    mobile?.addEventListener?.("change", onResize);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      mobile?.removeEventListener?.("change", onResize);
    };
  }, [menuOpen, needLogin]);

  async function loadBootstrap(cancelled: () => boolean = () => false) {
    setBootError(null);
    try {
      const [e, t, ev, roles] = await Promise.all([
        apiClient.getEmployees(),
        apiClient.getTemplates(),
        apiClient.getEvents(),
        apiClient.getTemplateRoles(),
      ]);
      if (cancelled()) return;
      setEmployees(e);
      setTemplates(t);
      setEvents(ev);
      setTemplateRoles(roles);
      // Своим запросом и отдельным catch: «кто я» — это подпись в футере, и её
      // отказ не повод показать экран «Повторить» вместо всей консоли. Не сумев
      // спросить, консоль остаётся безымянной — это честнее чужого имени.
      void apiClient
        .getMe()
        .then((me) => {
          if (cancelled()) return;
          setViewer(me);
          if (me.teamToday) {
            setTeamToday(me.teamToday);
            // Неделя открыта по часам браузера, пока сервер не ответил: если человек
            // ещё не листал и неделя команды другая — переходим на неё.
            setWeekMonday((current) =>
              toISODate(current) === toISODate(mondayOf(new Date())) ? mondayOf(parseISODate(me.teamToday!)) : current,
            );
          }
        })
        .catch(() => {});
    } catch (err) {
      if (cancelled()) return;
      if (err instanceof AuthRequiredError) setNeedLogin(true);
      else setBootError(err instanceof Error ? err.message : "Не удалось загрузить данные");
    }
  }

  /** Метка в сайдбаре — отдельным запросом: упал — метки нет, а расписание работает. */
  function refreshAdminShortfall() {
    const seq = ++shortfallSeq.current;
    apiClient.getAdminShortfall().then(
      (s) => {
        if (seq !== shortfallSeq.current) return;
        setAdminShortfall(s.total);
        setAdminShortfallFirst(s.firstDate);
      },
      (err: unknown) => {
        if (seq !== shortfallSeq.current) return;
        setAdminShortfall(null);
        setAdminShortfallFirst(null);
        // Метка может быть единственным запросом, который идёт на скрытой вкладке:
        // молча проглоченный отказ сессии оставил бы вкладку, где следующая правка падает.
        if (err instanceof AuthRequiredError) setNeedLogin(true);
      },
    );
  }

  /** Копия `refreshAdminShortfall`: тот же отдельный запрос и та же защита от устаревшего ответа. */
  function refreshSickApprovals() {
    const seq = ++sickSeq.current;
    apiClient.getSickApprovals().then(
      (rows) => {
        if (seq !== sickSeq.current) return;
        setSickApprovals(rows);
      },
      (err: unknown) => {
        if (seq !== sickSeq.current) return;
        setSickApprovals(null);
        if (err instanceof AuthRequiredError) setNeedLogin(true);
      },
    );
  }

  // Консоль годами висит открытой вкладкой: возвращаясь к ней, человек ждёт
  // свежего числа, а не того, что было при уходе. Тот же запрос с защитой от
  // устаревшего ответа, что и везде.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        refreshAdminShortfall();
        refreshSickApprovals();
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
    // refreshAdminShortfall держится на рефе и сеттере — привязка один раз безопасна.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function refreshEmployees() {
    setEmployees(await apiClient.getEmployees());
  }

  /**
   * Patches a saved restriction flag straight into local state instead of
   * re-fetching. The server already confirmed the value by returning 200 —
   * a `refreshEmployees()` here would be unnecessary work that reopens a
   * stale-render window between the PATCH resolving and the GET's response
   * landing, during which the checkbox could flash back to its old value.
   * Mirrors the Mini App's `AdminEmployeesScreen.setRestriction`.
   */
  function patchEmployeeRestrictions(id: number, patch: Partial<Pick<Employee, "excludedFromAssignment" | "excludedFromSwaps">>) {
    setEmployees((prev) => prev?.map((e) => (e.id === id ? { ...e, ...patch } : e)) ?? prev);
  }

  /** Same reasoning as `patchEmployeeRestrictions` — patches the confirmed role
   *  straight into local state instead of re-fetching. Mirrors the Mini App's
   *  `AdminEmployeesScreen.setObserver`. */
  function patchEmployeeObserver(id: number, isObserver: boolean) {
    setEmployees((prev) => prev?.map((e) => (e.id === id ? { ...e, isObserver } : e)) ?? prev);
  }

  useEffect(() => {
    let cancelled = false;
    void loadWeek(() => cancelled);
    return () => {
      cancelled = true;
    };
    // weekDates is derived fresh each render from weekMonday; depend on the Monday itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [weekMonday]);

  // Нормы правят на другом экране («Виды смен»), а считает по ним этот. Без
  // перечитывания по возвращении сетка показывала бы нехватку по нормам,
  // какими они были при загрузке консоли. Первый показ пропускаем: нормы
  // только что пришли в `loadBootstrap`.
  // Метка «На подтверждение» живёт отдельно от экрана: открыв его, человек видит
  // свежий список, и число в сайдбаре должно совпасть с ним.
  useEffect(() => {
    if (nav === "approvals") refreshSickApprovals();
    // refreshSickApprovals держится на рефе и сеттере — привязка к nav безопасна.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nav]);

  const scheduleShown = useRef(false);
  const weekRequestRef = useRef(0);
  useEffect(() => {
    if (nav !== "schedule") return;
    // И на первом показе: метке нужен свой первый запрос, а нормы могли
    // поправить на «Видах смен» — число в сайдбаре считает по ним же.
    refreshAdminShortfall();
    refreshSickApprovals();
    if (!scheduleShown.current) {
      scheduleShown.current = true;
      return;
    }
    let cancelled = false;
    apiClient.getTemplateRoles().then(
      (roles) => { if (!cancelled) setTemplateRoles(roles); },
      // Не сумели — остаются прежние нормы: устаревшая метка лучше пустой сетки.
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [nav]);

  /** Записи показанной недели. При отказе `shifts` сбрасываются, а при листании
   *  прежние записи не рисуются, пока `shiftsFrom` не совпал с неделей (`weekShifts`). */
  async function loadWeek(cancelled: () => boolean = () => false) {
    const reqId = ++weekRequestRef.current;
    const from = weekDates[0]!;
    const to = weekDates[6]!;
    const stale = () => cancelled() || reqId !== weekRequestRef.current;
    setScheduleError(null);
    try {
      const [s, calendar] = await Promise.all([apiClient.getTeamSchedule(from, to), apiClient.getDayCalendar(from, to)]);
      if (!stale()) {
        setShifts(s);
        setShiftsFrom(from);
        setCalendarDays(calendar);
      }
    } catch (err) {
      if (stale()) return;
      setShifts(null);
      if (err instanceof AuthRequiredError) setNeedLogin(true);
      else setScheduleError(err instanceof Error ? err.message : "Не удалось загрузить расписание");
    }
  }

  async function refreshSchedule(): Promise<Shift[]> {
    const reqId = ++weekRequestRef.current;
    const from = weekDates[0]!;
    const to = weekDates[6]!;
    const [next, calendar] = await Promise.all([apiClient.getTeamSchedule(from, to), apiClient.getDayCalendar(from, to)]);
    // Админ успел перелистнуть или ушёл более свежий запрос: ответ старой
    // недели затёр бы состояние новой (а `shiftsFrom` соврал бы, что оно ей принадлежит).
    if (shownMonday.current === from && reqId === weekRequestRef.current) {
      setShifts(next);
      setShiftsFrom(from);
      setCalendarDays(calendar);
    }
    // Все правки записей кончаются здесь (сохранение, диапазон, удаление,
    // «Заполнить неделю», импорт CSV), и каждая меняет число нехватки; удаление
    // ждущего больничного заодно убирает его из очереди «На подтверждение».
    refreshAdminShortfall();
    refreshSickApprovals();
    return next;
  }

  /**
   * ОК/отказ из карточки записи. Отказ сервера (409 «Уже подтвердил(а) …», 404) значит,
   * что запись уже решена или снята: панель не должна висеть над устаревшей записью
   * с живыми кнопками — перечитываем, и запись либо перестаёт быть ждущей (кнопок нет,
   * ошибка остаётся в панели), либо исчезла (панель закрываем, текст — на экране).
   */
  async function decideEntry(entry: Shift, action: () => Promise<void>) {
    try {
      await action();
    } catch (err) {
      try {
        const next = await refreshSchedule();
        const fresh = next.find((s) => s.id === entry.id);
        if (fresh) setEditingEntry(fresh);
        else {
          setEditingEntry(null);
          setScreenNotice({ kind: "error", text: err instanceof Error ? err.message : "Больничного уже нет" });
        }
      } catch {
        // Перечитать не вышло — ошибка решения остаётся в панели, её и покажем.
      }
      throw err;
    }
    setEditingEntry(null);
    try {
      await refreshSchedule();
    } catch {
      // Решение принято: ошибку панели («не получилось») тут показывать нельзя.
      setScreenNotice({ kind: "error", text: "Решение принято, но расписание не удалось обновить — обнови страницу." });
    }
  }

  async function previewRosterFile(file: File) {
    setScreenNotice(null);
    if (file.size > 1_000_000) {
      setScreenNotice({ kind: "error", text: "CSV больше 1 МБ — выбери файл поменьше" });
      return;
    }
    try {
      // NOT file.text(): that assumes UTF-8, and Excel on Windows still writes
      // windows-1251. Mojibake ФИО match nobody, so the import would silently
      // duplicate the whole team instead of updating it.
      const { text: csv, encoding } = await readCsvFile(file);
      const preview = await apiClient.previewRosterImport(csv);
      setRosterImport({
        fileName: file.name,
        csv,
        encoding,
        preview,
        resolutions: createInitialRosterResolutions(preview),
        overwrite: false,
        busy: false,
        error: null,
      });
    } catch (err) {
      if (err instanceof AuthRequiredError) setNeedLogin(true);
      else setScreenNotice({ kind: "error", text: err instanceof Error ? err.message : "Не удалось прочитать CSV" });
    }
  }

  function changeRosterResolution(index: number, value: string) {
    setRosterImport((current) => {
      if (!current) return current;
      const person = current.preview.people[index];
      if (!person) return current;
      const resolutions = [...current.resolutions];
      resolutions[index] =
        value === "create"
          ? { csvName: person.csvName, action: "create" }
          : { csvName: person.csvName, action: "rename", employeeId: Number(value) };
      return { ...current, resolutions, error: null };
    });
  }

  async function confirmRosterImport() {
    if (!rosterImport) return;
    const blocker = rosterImportBlocker(rosterImport);
    if (blocker) {
      setRosterImport({ ...rosterImport, error: blocker });
      return;
    }
    setRosterImport({ ...rosterImport, busy: true, error: null });
    let summary;
    try {
      summary = await apiClient.applyRosterImport(
        rosterImport.csv,
        rosterImport.resolutions,
        rosterImport.overwrite,
      );
    } catch (err) {
      if (err instanceof AuthRequiredError) {
        setNeedLogin(true);
        return;
      }
      setRosterImport((current) =>
        current
          ? {
              ...current,
              busy: false,
              error: err instanceof Error ? err.message : "Не удалось применить CSV",
            }
          : current,
      );
      return;
    }
    // Импорт уже прошёл — панель закрывается и успех говорится безусловно. Отказ
    // ниже (перечитать сотрудников/расписание/журнал) — другая беда: `rosterImport`
    // уже null, писать туда `error` было бы `current ? {...} : current` на null,
    // то есть в никуда. `scheduleError` — то же место, где уже показывают отказ
    // загрузки расписания, поэтому отказ здесь не теряется молча, как раньше.
    setRosterImport(null);
    // Одна сводка на обе консоли (`@planer/shared`). Здесь была своя сборка с
    // комментарием «Mirror of `summaryLine`», и зеркалом она не была: хвоста про
    // нераспознанные клетки в ней не хватало, то есть после файла со знаками «?»
    // консоль говорила только «CSV загружен».
    setScreenNotice({
      kind: "success",
      text: withNotifyNotice(rosterImportSummaryLine(summary), summary.notified),
    });
    try {
      await Promise.all([
        refreshEmployees(),
        refreshSchedule(),
        apiClient.getEvents().then(setEvents),
      ]);
    } catch (err) {
      if (err instanceof AuthRequiredError) {
        setNeedLogin(true);
        return;
      }
      setScheduleError(
        err instanceof Error ? err.message : "Импорт прошёл, но не удалось обновить список — обновите страницу",
      );
    }
  }

  function openAddPanel(employeeId: number | null, date: string) {
    setPanelTarget({ employeeId, date });
  }

  /** Downloads the shown week's month as CSV — same Blob+anchor pattern as the weekend payroll export. */
  async function exportRoster() {
    setScreenNotice(null);
    try {
      // Месяц показанной недели, а не по системным часам: кнопка стоит в одной
      // полосе с переключателем недель, и качают файл ровно затем, чтобы
      // расписать СЛЕДУЮЩИЙ месяц. По часам его было не выгрузить вовсе.
      // Мобильное зеркало (`monthRangeOf` в `AdminRosterCsv`) так и делает.
      const { from, to } = monthRangeOf(weekDates[0]!);
      const csv = await apiClient.getRosterCsv(from, to);
      // BOM so Excel reads UTF-8 (Cyrillic) correctly.
      const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `roster-${from}_${to}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      // Какой месяц уехал в файл — вслух: неделя на экране и месяц в файле
      // совпадают не всегда (неделя на стыке принадлежит месяцу понедельника).
      setScreenNotice({ kind: "success", text: `Выгружен график за ${formatPeriod(from, to)}` });
    } catch (err) {
      // В ту же полосу, что и отказы «Загрузить CSV» рядом: скачивание не удалось —
      // на экране от этого ничего не изменилось, и уносить с собой всю консоль
      // (`error` рисуется вместо любого раздела) ему не за что.
      if (err instanceof AuthRequiredError) setNeedLogin(true);
      else setScreenNotice({ kind: "error", text: err instanceof Error ? err.message : "Не удалось выгрузить ростер" });
    }
  }

  // Кто вошёл, а не «кто-нибудь из админов»: прежде здесь стоял
  // `employees.find((e) => e.isAdmin && e.isActive)`, и при двух админах футер
  // показывал чужое имя.
  // Archived workers don't appear in the live schedule or the add-entry picker.
  const activeEmployees = employees?.filter((e) => e.isActive) ?? null;

  if (needLogin) return <LoginScreen />;

  return (
    <AuthRequiredProvider value={requestLogin}>
    <TeamTodayContext.Provider value={teamToday}>
    <TeamTzContext.Provider value={viewer?.teamTz}>
    <div className="app-shell">
      <Sidebar
        active={nav}
        onChange={(key) => {
          setNav(key);
          // Закрываем сразу: иначе шторка остаётся поверх экрана, ради которого
          // её и открывали.
          if (menuOpen) closeMobileMenu();
        }}
        adminLabel={viewer ? `${viewer.address} · админ` : "Админ"}
        open={menuOpen}
        badges={{
          ...(adminShortfall ? { schedule: adminShortfall } : {}),
          ...(sickApprovals?.length ? { approvals: sickApprovals.length } : {}),
        }}
      />
      {menuOpen && (
        <button type="button" className="sidebar-scrim" aria-label="Закрыть меню" tabIndex={-1} onClick={closeMobileMenu} />
      )}
      <div className="main-column">
        {/* Шапка узкого режима: на телефоне сайдбар спрятан, и без неё нет ни
            входа в меню, ни единого указания на то, где человек находится.
            Прячется медиазапросом, а не условием по ширине окна — ширина в
            React потребовала бы `matchMedia` и ререндера на каждый поворот. */}
        <div className="mobile-topbar">
          <button
            type="button"
            className="mobile-menu-btn"
            ref={menuButton}
            aria-label="Меню"
            aria-expanded={menuOpen}
            aria-controls="admin-sidebar"
            onClick={() => setMenuOpen((v) => !v)}
          >
            <span />
            <span />
            <span />
          </button>
          <span className="mobile-topbar-title">{navLabel(nav)}</span>
        </div>
        {bootError ? (
          <div className="centered-fill">
            <span>{bootError}</span>
            <button type="button" className="btn btn-secondary" onClick={() => void loadBootstrap()}>
              Повторить
            </button>
          </div>
        ) : !employees || !templates ? (
          <div className="centered-fill">Загрузка…</div>
        ) : nav === "employees" ? (
          <EmployeesScreen
            employees={employees}
            onChanged={refreshEmployees}
            onRestrictionsSaved={patchEmployeeRestrictions}
            onObserverSaved={patchEmployeeObserver}
          />
        ) : nav === "groups" ? (
          <GroupsScreen employees={employees} />
        ) : nav === "kinds" ? (
          <ShiftKindsScreen employees={employees ?? []} onNormSaved={refreshAdminShortfall} />
        ) : nav === "checklist" ? (
          <ChecklistScreen templates={templates ?? []} />
        ) : nav === "weekend" ? (
          <WeekendAdminScreen />
        ) : nav === "collections" ? (
          <CollectionsScreen />
        ) : nav === "announce" ? (
          <AnnounceScreen />
        ) : nav === "orders" ? (
          // Истёкшая сессия посреди экрана — вход через контекст `AuthRequiredProvider`.
          <OrdersPollsScreen />
        ) : nav === "approvals" ? (
          <SickApprovalsScreen
            onChanged={() => {
              // refreshSchedule сам перечитывает и метку ждущих, и нехватку — второй раз не зовём.
              refreshSchedule().catch(() => {
                // Сетка обновится при возврате на «Расписание»; экран решений своё уже показал.
              });
            }}
          />
        ) : nav === "qr" ? (
          <CrashBoundary>
            <Suspense fallback={<div className="centered-fill in-section">Загрузка…</div>}>
              <QrScreen />
            </Suspense>
          </CrashBoundary>
        ) : nav === "bugs" ? (
          <BugsScreen />
        ) : nav === "log" ? (
          <JournalScreen />
        ) : nav === "settings" ? (
          <SettingsScreen />
        ) : !activeEmployees ? (
          <div className="centered-fill">Загрузка…</div>
        ) : (
          <>
            <TopBar
              weekLabel={weekLabel}
              onPrevWeek={() => setWeekMonday((m) => addDays(m, -7))}
              onNextWeek={() => setWeekMonday((m) => addDays(m, 7))}
              onToday={
                teamToday && toISODate(weekMonday) !== toISODate(mondayOf(parseISODate(teamToday)))
                  ? () => setWeekMonday(mondayOf(parseISODate(teamToday)))
                  : undefined
              }
              onAddEntry={() => openAddPanel(activeEmployees[0]?.id ?? null, weekDates[0]!)}
              onFillWeek={() => {
                setScreenNotice(null);
                setFillOpen(true);
              }}
              onImportRoster={() => rosterFileInput.current?.click()}
              onExportRoster={() => void exportRoster()}
            />
            <div className="schedule-search">
              <PersonSearch value={scheduleQuery} onChange={setScheduleQuery} count={activeEmployees.length} />
            </div>
            <input
              ref={rosterFileInput}
              className="visually-hidden"
              type="file"
              accept=".csv,text/csv"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void previewRosterFile(file);
              }}
            />
            {screenNotice && (
              <div className={`roster-notice roster-notice-${screenNotice.kind}`} role="status">
                {screenNotice.text}
                <button type="button" onClick={() => setScreenNotice(null)} aria-label="Закрыть сообщение">×</button>
              </div>
            )}
            {scheduleError ? (
              // Неделя не пришла — сетку не рисуем вовсе: пустые клетки читались бы
              // как «на этой неделе никто не работает». Переключатель недель и левое
              // меню остаются на месте, так что выход отсюда есть и без F5.
              <div className="centered-fill in-section">
                <span>{scheduleError}</span>
                <button type="button" className="btn btn-secondary" onClick={() => void loadWeek()}>
                  Повторить
                </button>
              </div>
            ) : !weekShifts ? (
              // `shifts` при листании ещё хранит прежнюю неделю: рисовать её под
              // датами новой значило бы показать чужие записи за свои.
              <div className="centered-fill in-section">Загрузка…</div>
            ) : (
              <>
              {/* Над сеткой, а не в правой колонке: ниже 1600px колонка уезжает
                  под сетку, и нехватку пришлось бы искать прокруткой. */}
              {shortfallReady && <WeekShortfallBar
                shifts={weekShifts}
                templates={templateRoles}
                weekDates={weekDates}
                calendar={dayCalendar}
                ackedDates={ackedDates}
                pointedDate={pointedInWeek}
                onPointDay={setPointedDate}
                onOpenKinds={() => setNav("kinds")}
                nearestDate={adminShortfallFirst}
                onJumpNearest={(date) => {
                  setWeekMonday(mondayOf(parseISODate(date)));
                  setPointedDate(date);
                }}
              />}
              <div className="schedule-layout">
                <ScheduleGrid
                  highlightDate={pointedInWeek}
                  employees={activeEmployees}
                  shifts={weekShifts}
                  templates={templates}
                  weekDates={weekDates}
                  onAddClick={openAddPanel}
                  onEntryClick={setEditingEntry}
                  query={scheduleQuery}
                  coverage={shortfallReady ? templateRoles : []}
                  calendar={dayCalendar}
                  ackedDates={ackedDates}
                  special={specialDays(weekDates, calendarDays)}
                />
                <aside className="right-rail">
                  <EventsFeed events={events} onOpenJournal={() => setNav("log")} />
                </aside>
              </div>
              </>
            )}
          </>
        )}
      </div>

      {(panelTarget || editingEntry) && activeEmployees && templates && (
        <AddEntryPanel
          // Remount per target so the form re-seeds from the clicked entry.
          key={editingEntry ? `edit-${editingEntry.id}` : `new-${panelTarget?.employeeId}-${panelTarget?.date}`}
          employees={activeEmployees}
          templates={templates}
          // Из строки «Не назначено» приходит null — это 0 («никого»), а не
          // «первый из списка»: `??` тут подставил бы работника вместо пустоты.
          initialEmployeeId={panelTarget ? (panelTarget.employeeId ?? 0) : (activeEmployees[0]?.id ?? 0)}
          initialDate={panelTarget?.date ?? weekDates[0]!}
          calendar={dayCalendar}
          existing={editingEntry}
          onCancel={() => {
            setPanelTarget(null);
            setEditingEntry(null);
          }}
          onSave={async (input) => {
            const { notified } = editingEntry
              ? await apiClient.updateEntry(editingEntry.id, input)
              : await apiClient.createEntry(input);
            setPanelTarget(null);
            setEditingEntry(null);
            await refreshSchedule();
            const notice = withNotifyNotice(editingEntry ? "Запись обновлена" : "Запись добавлена", notified);
            if (notice !== (editingEntry ? "Запись обновлена" : "Запись добавлена")) {
              setScreenNotice({ kind: "success", text: notice });
            }
          }}
          onSaveRange={async (input) => {
            const result = await apiClient.createEntryRange(input);
            setPanelTarget(null);
            setEditingEntry(null);
            await refreshSchedule();
            // Итог говорится вслух: часть дней могла быть пропущена (выходные,
            // занятые), и молчаливое закрытие панели читалось бы как «встало всё».
            setScreenNotice({
              kind: "success",
              text: withNotifyNotice(describeEntryRangeResult(result), result.notified),
            });
          }}
          handoverForced={editingEntry ? sickApprovals?.find((r) => r.id === editingEntry.id)?.handoverForced : undefined}
          onApprove={editingEntry?.pending ? () => decideEntry(editingEntry, () => apiClient.approveSickLeave(editingEntry.id)) : undefined}
          onReject={editingEntry?.pending ? () => decideEntry(editingEntry, () => apiClient.rejectSickLeave(editingEntry.id)) : undefined}
          onDelete={
            editingEntry
              ? async () => {
                  const { notified } = await apiClient.deleteEntry(editingEntry.id);
                  setEditingEntry(null);
                  await refreshSchedule();
                  const notice = withNotifyNotice("Запись удалена", notified);
                  if (notice !== "Запись удалена") {
                    setScreenNotice({ kind: "success", text: notice });
                  }
                }
              : undefined
          }
        />
      )}

      {fillOpen && activeEmployees && templates && (
        <FillWeekPanel
          // Неделя берётся один раз при открытии: переключатель недель стоит
          // под затемнением, и панель, съехавшая на другую неделю под рукой,
          // заполнила бы не те дни.
          key={weekDates[0]}
          employees={activeEmployees}
          templates={templates}
          weekDates={weekDates}
          calendar={dayCalendar}
          onCancel={() => setFillOpen(false)}
          onFilled={async (count, notified) => {
            setFillOpen(false);
            // Итог вслух, как у расстановки диапазоном: молча закрытая панель
            // читалась бы как «встало всё», даже если письмо дошло не до всех.
            setScreenNotice({ kind: "success", text: withNotifyNotice(`Заполнено дней: ${count}.`, notified) });
            try {
              await refreshSchedule();
            } catch (err) {
              if (err instanceof AuthRequiredError) setNeedLogin(true);
              else setScheduleError(err instanceof Error ? err.message : "Неделя заполнена, но не удалось обновить график");
            }
          }}
        />
      )}

      {rosterImport && activeEmployees && (
        <div
          className="panel-overlay"
          onClick={() => !rosterImport.busy && setRosterImport(null)}
          onKeyDown={(event) => {
            if (event.key === "Escape" && !rosterImport.busy) setRosterImport(null);
          }}
        >
          <section className="panel roster-import-panel" onClick={(event) => event.stopPropagation()} aria-modal="true" role="dialog" aria-label="Загрузка расписания из CSV" tabIndex={-1}>
            <div className="panel-header">
              <div>
                <div className="panel-title">Загрузка расписания из CSV</div>
                <div className="roster-import-file">{rosterImport.fileName}</div>
              </div>
              <button
                type="button"
                className="panel-close"
                onClick={() => setRosterImport(null)}
                disabled={rosterImport.busy}
                aria-label="Закрыть"
              >
                ×
              </button>
            </div>

            <div className="roster-import-summary">
              <span><b>{rosterImport.preview.from}</b> — <b>{rosterImport.preview.to}</b></span>
              <span>{rosterImport.preview.people.length} сотрудников · {pluralRecords(rosterImport.preview.entryCount)}</span>
            </div>
            <p className="roster-import-hint">
              Проверь сопоставление ФИО. До нажатия «Применить» база не меняется; импорт выполняется целиком одной транзакцией.
            </p>

            {rosterImport.encoding === "windows-1251" && (
              <p className="roster-import-hint" role="status">
                Файл сохранён в windows-1251 (так делает Excel) — прочитал его правильно, но проверь ФИО в списке ниже.
              </p>
            )}

            {rosterImport.preview.unknownsMessage && (
              // A warning, not a blocker: the month still imports, and these cells
              // land as «?» so they are visible in the grid until somebody fixes them.
              <p className="roster-import-warning" role="status">
                ⚠ {rosterImport.preview.unknownsMessage}
              </p>
            )}

            {rosterImport.preview.preservedCount > 0 && (
              <p className="roster-import-hint">
                Клеток «?» — {rosterImport.preview.preservedCount}. Это записи, которые CSV не умеет описать (работа в
                выходной, своё время, две записи в один день). Импорт их не тронет.
              </p>
            )}

            {rosterImport.preview.existingCount > 0 && (
              <label className="roster-overwrite">
                <input
                  type="checkbox"
                  checked={rosterImport.overwrite}
                  disabled={rosterImport.busy}
                  onChange={(event) =>
                    setRosterImport((current) =>
                      current ? { ...current, overwrite: event.target.checked, error: null } : current,
                    )
                  }
                />
                <span>
                  За этот период уже есть <b>{pluralRecords(rosterImport.preview.existingCount)}</b>. Перезаписать —
                  старые записи периода будут удалены и заменены содержимым файла.
                </span>
              </label>
            )}

            <div className="roster-reconcile-list">
              {rosterImport.preview.people.map((person, index) => {
                const resolution = rosterImport.resolutions[index]!;
                return (
                  <label className="roster-reconcile-row" key={`${person.csvName}-${index}`}>
                    <span>{person.csvName}</span>
                    <select
                      value={resolution.action === "create" ? "create" : String(resolution.employeeId)}
                      onChange={(event) => changeRosterResolution(index, event.target.value)}
                      disabled={rosterImport.busy}
                    >
                      <option value="create">＋ Создать нового</option>
                      {activeEmployees.map((employee) => (
                        <option value={employee.id} key={employee.id}>
                          ↔ {employee.displayName}
                        </option>
                      ))}
                    </select>
                  </label>
                );
              })}
            </div>

            {rosterImport.error && <div className="roster-import-error">{rosterImport.error}</div>}

            <div className="panel-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setRosterImport(null)} disabled={rosterImport.busy}>
                Отмена
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void confirmRosterImport()}
                disabled={rosterImport.busy || rosterImportBlocker(rosterImport) !== null}
                title={rosterImportBlocker(rosterImport) ?? undefined}
              >
                {rosterImport.busy
                  ? "Загружаю…"
                  : rosterImport.overwrite
                    ? "Перезаписать период"
                    : "Применить CSV"}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
    </TeamTzContext.Provider>
    </TeamTodayContext.Provider>
    </AuthRequiredProvider>
  );
}


/** Shown when the console has no session — points the admin at the bot's /admin login link. */
function LoginScreen() {
  return (
    <div className="login-screen">
      <div className="login-card">
        <h1 className="login-title">Панель администратора</h1>
        <p className="login-text">
          Открой бота <b>@{BOT_USERNAME}</b>, отправь команду <code>/admin</code> и нажми присланную ссылку — она
          откроет эту панель уже с доступом.
        </p>
        <a className="btn btn-primary login-btn" href={`https://t.me/${BOT_USERNAME}?start=admin`} target="_blank" rel="noreferrer">
          Открыть бота
        </a>
        <p className="login-hint">Либо открой панель как веб-приложение прямо из Telegram.</p>
      </div>
    </div>
  );
}
