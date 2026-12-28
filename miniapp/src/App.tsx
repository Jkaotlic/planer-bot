import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Placeholder, Spinner } from "@telegram-apps/telegram-ui";
import { ActionButton, Screen } from "./ui";
import { canAddOwnShifts, DEFAULT_QR_STYLE, startTabFor, startTabScreen, startTabTeamWeek, type StartTab } from "@planer/shared";
import { apiClient, type Me, type MyShifts, type NewEntryInput, type SelfEntryInput, type Shift, type SwapRequest, type Template, type TeamEmployee, type WeekendSlotView, type WeekendOffer, type WorkerCollection } from "./api/client";
import { TabBar, type TabKey } from "./components/TabBar";
import { MyShiftsScreen } from "./screens/MyShiftsScreen";
import { ProposeSwapScreen } from "./screens/ProposeSwapScreen";
import { SettingsScreen } from "./screens/SettingsScreen";
import { SelfEntryScreen, handoverDraftsFromSearch, monthStartOf, screenFromSearch, withOwnPast, type SelfEntryMode } from "./screens/SelfEntryScreen";
import { SwapsScreen } from "./screens/SwapsScreen";
import { describeSwapError } from "./screens/ProposeSwapScreen";
import { TeamScreen } from "./screens/TeamScreen";
import { CollectionsTabScreen } from "./screens/CollectionsTabScreen";
import { WeekendScreen } from "./screens/WeekendScreen";
import { adminSectionFromSearch, scheduleDateFromSearch, type AdminView } from "./screens/admin-section";
import { foodRouteFromSearch, type FoodRoute } from "./screens/food/food-route";
import { servicesFromSearch } from "./screens/services/services-route";
import { ServicesScreen } from "./screens/services/ServicesScreen";

/**
 * Вкладка «Админ» грузится отдельным куском и только когда её открыли.
 *
 * Восемь админских экранов — это 218 КБ исходников из 530, и работнику (а их
 * двадцать семь из двадцати восьми) они не нужны никогда. Мини-апп открывают с
 * телефона через облачный релей KeenDNS, у которого измеренная скорость 11–58
 * КБ/с: каждый килобайт основного бандла все платят на входе.
 *
 * Данные админских разделов и раньше грузились только по показу — а вот КОД
 * лежал в общем бандле; комментарий в `AdminScreen` про «открыть вкладку дешёво»
 * говорил про запросы, не про байты.
 */
const AdminScreen = lazy(() => import("./screens/AdminScreen"));
// «Анонс» наблюдателя — своя вкладка, не раздел админки, и её код не должен
// тянуть за собой оставшиеся семь админских экранов: тот же приём, что выше,
// применённый к одному компоненту вместо всех восьми. У админа «Анонс» уже
// доезжает вместе с `AdminScreen`; для наблюдателя это отдельный, более
// мелкий кусок.
const AnnounceScreen = lazy(() => import("./screens/admin/AdminAnnounce"));
// «Заказы и опросы» — оверлей, открытый по ссылке бота (`?screen=orders`), а не
// вкладка: тот же приём, что у «Анонса» наблюдателя — код не должен доезжать
// до тех, кто ссылку не открывал.
const FoodScreen = lazy(() => import("./screens/food/FoodScreen").then((m) => ({ default: m.FoodScreen })));
// «QR-код» — тем же приёмом: `qrcode` едет только к тем, кто открыл экран
// (сторож — `screens/services/qr-bundle.test.ts`).
const QrScreen = lazy(() => import("./screens/services/QrScreen").then((m) => ({ default: m.QrScreen })));
import { addDays, mondayOf, toISODate } from "./lib/week";
import { withBusy, withoutBusy } from "./lib/busy-set";
import { withError, withoutError, weekendOfferErrorMessage } from "./lib/error-map";
import { runRowAction } from "./lib/row-action";
import { createLatestRequestGate } from "./lib/request-gate";
import { nowOnTeamDay, swapCandidates } from "./lib/swap-candidates";
import { adminBadgeMeaning, tabBadges } from "./lib/tab-badges";
import { swapUndeliveredNotice } from "./lib/swap-notice";

interface AppData {
  me: Me;
  myShifts: Shift[];
  /** Праздники и рабочие субботы в размахе своих смен; пусто, если сервер поля не прислал. */
  myCalendar: NonNullable<MyShifts["calendar"]>;
  /** Сегодня в часовом поясе команды — пришло вместе с «моими сменами». */
  today: string;
  // Командного расписания в состоянии нет: вкладка «Команда» грузит свою неделю сама,
  // а копия из bootstrap никем не читалась. Сам `teamSchedule` из ответа не убран —
  // старые кэшированные бандлы и сторож контракта ждут его.
  /** Presets — the entry rows colour themselves by the one each entry came from. */
  templates: Template[];
  swaps: SwapRequest[];
  weekendSlots: WeekendSlotView[];
  weekendOffers: WeekendOffer[];
}

/** App shell: bootstraps the session + this week's data once, then switches
 * between screens via the bottom tab bar. The "Предложить обмен" flow is a
 * lightweight overlay state (not a tab) opened from a shift's "Обменять"
 * affordance, with its own back action instead of the tab bar. */
export function App() {
  // Кнопка «📣 Анонс» в боте открывает мини-апп сразу на нужной вкладке.
  //
  // Личная настройка «открывать сразу» применяется ниже, когда приедет `me`:
  // здесь её ещё неоткуда взять, а ждать первого запроса ради выбора вкладки
  // значило бы держать человека на пустом экране.
  const [tab, setTab] = useState<TabKey>(() =>
    adminSectionFromSearch(window.location.search) ? "admin" : "mine",
  );
  /** Настройку применяем один раз за открытие: иначе возврат на «Смены» руками
   *  отменялся бы следующим же перечитыванием данных. */
  const startTabApplied = useRef(false);
  // Перезагрузка по смене вкладки — тяжёлый bootstrap, и он мог прийти ПОСЛЕ
  // того, как человек нажал «Принять»: снимок «до» возвращал заявку в
  // «ожидает» с живой кнопкой, и второй тап получал отказ. Успешное действие
  // аннулирует всё, что в полёте.
  const reloadGate = useRef(createLatestRequestGate());
  const [proposingFor, setProposingFor] = useState<Shift | null>(null);
  // Тап по своей смене в «Моих сменах» раскрывает «Кто ещё работает» под ней.
  // Живёт здесь, не в `MyShiftsScreen`: данные дня грузятся тем же запросом,
  // что и для «Предложить обмен» (см. эффект ниже), а сеть — забота App.
  const [openCoworkersFor, setOpenCoworkersFor] = useState<Shift | null>(null);
  // Форма больничного/мероприятия — такой же оверлей, как «Предложить обмен».
  // Начальное значение читается из строки запроса: кнопки «🤒 Больничный» и
  // «📌 Мероприятие» в боте открывают мини-апп сразу на нужной форме.
  const [selfEntryMode, setSelfEntryMode] = useState<SelfEntryMode | null>(() =>
    screenFromSearch(window.location.search) ?? (handoverDraftsFromSearch(window.location.search) ? "sick" : null),
  );
  // Ссылка «🤝 Выбрать коллег» из письма об ОК: форме надо поднять черновики
  // передачи с сервера. Читается один раз, как и сам режим формы.
  const [draftsLink] = useState(() => handoverDraftsFromSearch(window.location.search));
  // Кончившиеся свои записи админа за месяц — грузятся, только пока открыта форма.
  const [ownPast, setOwnPast] = useState<Shift[]>([]);
  // «Настройки» — оверлей, как форма больничного: без таб-бара, с системной
  // «Назад». Из ссылки бота не открывается (таких ссылок нет), поэтому
  // начальное значение — всегда `false`.
  const [settingsOpen, setSettingsOpen] = useState(false);
  // «Заказы и опросы» — тот же приём, что у формы больничного выше: ссылка из
  // бота (`?screen=orders`) читается один раз при открытии, на один показ.
  const [foodRoute, setFoodRoute] = useState<FoodRoute | null>(() => foodRouteFromSearch(window.location.search));
  // «Сервисы» — оверлей со списком инструментов; "qr" — экран QR-кода поверх него.
  // Ссылка бота (`?screen=services`) читается один раз при открытии, как у заказов.
  const [services, setServices] = useState<"list" | "qr" | null>(() =>
    servicesFromSearch(window.location.search) ? "list" : null,
  );
  const [data, setData] = useState<AppData | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Sets, not single ids: several rows (two pending swaps, two open weekend
  // slots) can each have their own request in flight, and a shared id would
  // let a tap on one row re-enable another row's buttons mid-request.
  const [busySwapIds, setBusySwapIds] = useState<ReadonlySet<number>>(new Set());
  const [busySlotIds, setBusySlotIds] = useState<ReadonlySet<number>>(new Set());
  const [busyOfferIds, setBusyOfferIds] = useState<ReadonlySet<number>>(new Set());
  // Errors from a user's own tap (Принять/Отклонить/…) — shown right on the
  // card they tapped, in human Russian regardless of what the server actually
  // said (its reason codes, e.g. "not_pending", are not meant for display).
  // Keyed by id for the same reason the busy sets are: this is one long scroll
  // with no overlay anywhere, so a message drawn above the list is off-screen
  // for every card the reader had to scroll to. Cleared on the next attempt on
  // that card and on leaving the tab.
  const [swapErrors, setSwapErrors] = useState<ReadonlyMap<number, string>>(new Map());
  const [slotErrors, setSlotErrors] = useState<ReadonlyMap<number, string>>(new Map());
  const [offerErrors, setOfferErrors] = useState<ReadonlyMap<number, string>>(new Map());
  // Расписание за день отдаваемой смены. Грузится отдельно от недельного:
  // «Обменять» доступно и на смене через три недели, а недельная выборка про неё
  // ничего не знает — раньше в этом случае экран показывал пустой список.
  const [dayShifts, setDayShifts] = useState<{ date: string; shifts: Shift[]; employees: TeamEmployee[] } | null>(null);
  const [dayLoading, setDayLoading] = useState(false);
  const [dayError, setDayError] = useState<string | null>(null);
  // reloadData is a background refresh (tab switch, regained focus) the user
  // never asked for directly, so its failure gets a quieter, app-wide notice
  // instead of a per-screen error — nothing to retry by hand, it just says the
  // data on screen might be stale, and clears itself once a refresh succeeds.
  const [refreshError, setRefreshError] = useState<string | null>(null);
  // Что открыто в админке (раздел или меню) — здесь, а не в `AdminScreen`: тот
  // размонтируется при уходе на другую вкладку, и открытое сбрасывалось бы при
  // каждом возвращении. Первое значение — из ссылки бота (`?screen=…`), иначе
  // «Расписание»: меню — это место, куда выходят, а не где начинают.
  const [adminView, setAdminView] = useState<AdminView>(
    () => adminSectionFromSearch(window.location.search) ?? "schedule",
  );
  // Дата из ссылки бота — на один показ. Раньше её перечитывали из адреса при
  // каждом входе во вкладку, и график навсегда открывался на дате тревоги.
  const [adminDeepDate, setAdminDeepDate] = useState<string | undefined>(
    () => scheduleDateFromSearch(window.location.search) ?? undefined,
  );
  function consumeAdminDeepDate() {
    setAdminDeepDate(undefined);
    const params = new URLSearchParams(window.location.search);
    if (!params.has("date")) return;
    params.delete("date");
    const rest = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${rest ? `?${rest}` : ""}${window.location.hash}`);
  }
  /** «Коллега не получит сообщение» после обмена — до следующей смены вкладки. */
  const [swapNotice, setSwapNotice] = useState<string | null>(null);
  // Сборы для меток «ждёт тебя» на вкладках (`tabBadges`). `null` — ещё не
  // пришли или запрос упал: метка на «Сборах» тогда просто молчит, а не
  // врёт нулём. Не в `AppData`/bootstrap намеренно — см. комментарий в
  // `loadBootstrap` ниже.
  const [collections, setCollections] = useState<WorkerCollection[] | null>(null);
  // Нехватка людей для метки на «Админ». `null` — не загрузилась (или упала).
  const [adminShortfall, setAdminShortfall] = useState<number | null>(null);
  // Первый день этой нехватки: число на вкладке считает сегодня…+6 и пересекает
  // границу недели, а плашка видит только свою — по дате она ведёт к дыре.
  const [adminShortfallFirst, setAdminShortfallFirst] = useState<string | null>(null);
  // Отдельный от `reloadGate` гейт: сборы перечитываются в `reloadData`
  // независимо от bootstrap-запроса (см. там же), и общий счётчик с ним
  // выдавал бы тикеты не по своей, а по чужой последовательности вызовов.
  const collectionsReloadGate = useRef(createLatestRequestGate());
  // Свой гейт и у нехватки: её перечитывают и после каждой правки графика, и при
  // возврате в приложение, и более медленный старый ответ не должен затирать
  // новое число.
  const shortfallGate = useRef(createLatestRequestGate());
  // И у числа ждущих ОК свой гейт — по той же причине: его перечитывают после
  // каждого решения и при возврате в приложение.
  const sickApprovalsGate = useRef(createLatestRequestGate());
  // Больничные, ждущие ОК, — для метки «Админ» и строки меню. `null` — не загрузилось.
  const [sickApprovals, setSickApprovals] = useState<number | null>(null);
  // Отмена предыдущей ещё не завершённой загрузки — целиком, а не только той
  // её ветки, что уже успела вернуться. Кнопка «Повторить» вызывает
  // `loadBootstrap` напрямую, в обход эффекта, поэтому предыдущий возврат
  // cleanup-функции эффектом не подхватывается: без этого рефа два быстрых
  // тапа «Повторить» запускали бы два параллельных запроса, и на экране
  // остался бы тот, чей ответ пришёл позже, а не тот, что запущен позже.
  const cancelLoadRef = useRef<() => void>(() => {});

  // Число ждущих ОК — для метки «Админ» и пункта меню. Вслед за нехваткой, а не
  // параллельно: до релея HTTP/1.1, второй запрос до ответа первого поднимал бы
  // своё TLS-рукопожатие (см. комментарий у `loadBootstrap`).
  const refreshSickApprovals = useCallback(() => {
    const ticket = sickApprovalsGate.current.begin();
    apiClient.getSickApprovals().then(
      (rows) => {
        if (sickApprovalsGate.current.isLatest(ticket)) setSickApprovals(rows.length);
      },
      (err: unknown) => {
        console.error("Sick approvals for badge failed:", err);
        if (sickApprovalsGate.current.isLatest(ticket)) setSickApprovals(null);
      },
    );
  }, []);

  // Отдельно от bootstrap и после него — по той же причине, что сборы: один
  // запрос за раз на HTTP/1.1 до релея. Упало — метки нет, экран не страдает.
  // Ждущие ОК спрашиваются в конце обеих веток — когда этот ответ уже пришёл.
  const refreshAdminShortfall = useCallback(() => {
    const ticket = shortfallGate.current.begin();
    apiClient.getAdminShortfall().then(
      (s) => {
        if (shortfallGate.current.isLatest(ticket)) {
          setAdminShortfall(s.total);
          setAdminShortfallFirst(s.firstDate);
        }
        refreshSickApprovals();
      },
      (err: unknown) => {
        console.error("Shortfall for badge failed:", err);
        if (shortfallGate.current.isLatest(ticket)) {
          setAdminShortfall(null);
          setAdminShortfallFirst(null);
        }
        refreshSickApprovals();
      },
    );
  }, [refreshSickApprovals]);

  /**
   * Вынесено из эффекта в `useCallback`, чтобы кнопка «Повторить» на экране
   * ошибки могла запустить ровно ту же загрузку заново: у админки такая
   * кнопка была с первого дня (`admin/src/App.tsx`), а мини-апп открывают
   * через облачный релей KeenDNS, где первая попытка падает чаще, чем на
   * обычном интернете, — без кнопки единственным выходом была перезагрузка
   * всей страницы.
   */
  const loadBootstrap = useCallback(() => {
    // Новый вызов побеждает по построению: он первым делом гасит тот, что был
    // запущен раньше (если ещё жив), и сам становится тем, что остановит
    // следующий.
    cancelLoadRef.current();
    let cancelled = false;
    cancelLoadRef.current = () => {
      cancelled = true;
      // Ответ нехватки брошенной загрузки (размонтирование, «Повторить») не
      // должен приземлиться после неё.
      shortfallGate.current.invalidate();
      sickApprovalsGate.current.invalidate();
    };
    setError(null);
    const monday = mondayOf(new Date());
    const from = toISODate(monday);
    const to = toISODate(addDays(monday, 6));

    // Одним запросом, а не «getMe, потом шесть параллельно». Дело не в байтах, а в
    // соединениях: мини-апп открывают через облачный релей KeenDNS, у которого
    // измеренное TLS-рукопожатие 1.5–6.8 с на КАЖДОЕ новое соединение и только
    // HTTP/1.1 — под каждый параллельный запрос браузер поднимает своё.
    apiClient
      .getBootstrap(from, to)
      .then(({ me, myShifts, templates, swaps, weekendSlots, weekendOffers }) => {
        if (cancelled) return;
        setData({ me, myShifts: myShifts.shifts, myCalendar: myShifts.calendar ?? [], today: myShifts.today, templates, swaps, weekendSlots, weekendOffers });

        // Не в bootstrap: сборы для работника — уже отдельная ручка (вкладка
        // «Команда»), и тащить её в общий контракт ради одной метки значило бы
        // менять его ради удобства этого экрана. Запущен ПОСЛЕ ответа bootstrap,
        // а не параллельно с ним: соединение до релея — HTTP/1.1, то есть один
        // запрос за раз, и второй, запущенный до того как первый получил ответ,
        // не переиспользует его TLS-рукопожатие, а поднимает своё — bootstrap и
        // сборы наперегонки делили бы то же узкое место. У админа «Сборы» —
        // консоль, а не список для отметки, метки там не бывает вовсе
        // (`tabBadges`), и звать ручку ради неё незачем.
        if (me.isAdmin) {
          refreshAdminShortfall();
          return;
        }
        apiClient
          .getMyCollections()
          .then((cs) => {
            if (!cancelled) setCollections(cs);
          })
          .catch((err: unknown) => {
            console.error("Collections for badges failed:", err);
            if (!cancelled) setCollections(null);
          });
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Не удалось загрузить данные");
      });
  }, [refreshAdminShortfall]);

  useEffect(() => {
    loadBootstrap();
    return () => cancelLoadRef.current();
  }, [loadBootstrap]);

  // `?screen=announce` ставит начальную вкладку в "admin" ДО того, как известно
  // `me.isAdmin` — права могли пропасть между открытием меню бота и тапом по
  // кнопке, а ссылку могли просто переслать не-админу. `AdminScreen` не рисуется
  // без прав, а `TabBar` вовсе не показывает вкладку «Админ» не-админу — без
  // этой поправки человек попадал бы в пустое тело без подсвеченной вкладки.
  //
  // У наблюдателя этот же угад — неправильный, но не ошибка: его копия той же
  // ссылки означает «Анонс», его законную вкладку, а не «admin». Сбрасывать
  // его на «Мои смены» так же, как обычного работника, было бы неправильно —
  // ссылку прислали не по ошибке, просто угадали не ту вкладку.
  useEffect(() => {
    if (!data || tab !== "admin" || data.me.isAdmin) return;
    setTab(data.me.canAnnounce ? "announce" : "mine");
  }, [data, tab]);

  /**
   * Личная настройка «открывать сразу» — применяется, когда приехал `me`.
   *
   * Ссылка из бота побеждает настройку: правило целиком живёт в `startTabFor`,
   * потому что то же самое решает сервер, когда пускает или не пускает вкладку
   * в настройку. Один раз за открытие — иначе уход на другую вкладку руками
   * отменялся бы ближайшим перечитыванием данных.
   */
  useEffect(() => {
    if (!data || startTabApplied.current) return;
    startTabApplied.current = true;
    const search = window.location.search;
    // Ссылка из бота побеждает настройку и обслуживается своим кодом: адресную
    // вкладку («📣 Анонс») ставит эффект выше, форму-оверлей («🤒 Больничный»,
    // «📌 Мероприятие») — `selfEntryMode`. Настройка, перебивающая их, сделала бы
    // кнопку в боте враньём.
    if (adminSectionFromSearch(search) || screenFromSearch(search) || handoverDraftsFromSearch(search) || foodRouteFromSearch(search) || servicesFromSearch(search)) return;
    setTab(startTabScreen(startTabFor({ saved: data.me.startTab, deeplink: null, viewer: data.me })));
  }, [data]);

  useEffect(() => {
    // Один и тот же загрузчик обслуживает «Предложить обмен» и «Кто ещё
    // работает»: оба спрашивают ровно один день. Совпасть по времени они не
    // могут — `MyShiftsScreen` (где раскрывают строку) не рендерится, пока
    // `proposingFor` задан (см. return ниже), так что активен всегда только
    // один из двух.
    const activeShift = proposingFor ?? openCoworkersFor;
    if (!activeShift) {
      setDayShifts(null);
      setDayError(null);
      return;
    }
    let cancelled = false;
    const date = activeShift.date;
    setDayLoading(true);
    setDayError(null);
    apiClient
      .getTeamSchedule(date, date)
      .then((schedule) => {
        if (!cancelled) setDayShifts({ date, shifts: schedule.shifts, employees: schedule.employees });
      })
      .catch((err: unknown) => {
        console.error("Day schedule failed:", err);
        if (!cancelled) setDayError("Не удалось загрузить, кто работает в этот день.");
      })
      .finally(() => {
        if (!cancelled) setDayLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [proposingFor, openCoworkersFor]);

  async function refreshSwaps() {
    const swaps = await apiClient.getSwaps();
    setData((prev) => (prev ? { ...prev, swaps } : prev));
  }

  async function handleConfirmSwap(toShiftId: number, message: string) {
    if (!proposingFor) return;
    const created = await apiClient.proposeSwap(proposingFor.id, toShiftId, message || undefined);
    setSwapNotice(swapUndeliveredNotice(created.notified, created.counterpartyName));
    setProposingFor(null);
    setTab("mine");
    await refreshSwaps();
  }

  /** `failureMessage` is a fixed, already-Russian sentence — never the
   *  server's `err.message` — because a rejected swap action's reason is a
   *  bare code like "not_pending" (the counterparty already answered it),
   *  not something to show a worker verbatim. */
  async function runSwapAction(id: number, action: (id: number) => Promise<void>, failureMessage: string) {
    setBusySwapIds((prev) => withBusy(prev, id));
    setSwapErrors((prev) => withoutError(prev, id));
    await runRowAction({
      action: () => action(id),
      refresh: () => {
        reloadGate.current.invalidate();
        return refreshSwaps();
      },
      onActionFailed: (err) => {
        console.error("Swap action failed:", err);
        setSwapErrors((prev) => withError(prev, id, describeSwapError(err, failureMessage)));
      },
      onRefreshFailed: (err) => {
        console.error("Refresh after action failed:", err);
        setRefreshError("Не получилось обновить данные — показываем то, что уже загружено.");
      },
    });
    setBusySwapIds((prev) => withoutBusy(prev, id));
  }

  /** Свои записи после самозаписи — чтобы список в форме и «Мои смены» сразу
   *  показывали то, что человек только что сделал. */
  async function refreshMyShifts() {
    const myShifts = await apiClient.getMyShifts();
    setData((prev) => (prev ? { ...prev, myShifts: myShifts.shifts, myCalendar: myShifts.calendar ?? [], today: myShifts.today } : prev));
    if (data?.me.isAdmin) await refreshOwnPast(data.me.id, myShifts.today);
  }

  /** Кончившиеся записи админа за этот месяц — он правит себе и прошедшее (`withOwnPast`). */
  async function refreshOwnPast(meId: number, today: string) {
    const schedule = await apiClient.getTeamSchedule(monthStartOf(today), today);
    setOwnPast(withOwnPast([], schedule.shifts, meId, today));
  }

  // Админская ручка — для того, что своей не ставится (`usesAdminRoute`). Ошибку
  // ловит форма, как и у своей ручки.
  async function handleAdminCreateSelf(input: NewEntryInput) {
    await apiClient.createEntry(input);
    await refreshMyShifts();
  }

  async function handleAdminUpdateSelf(id: number, input: NewEntryInput) {
    await apiClient.updateEntry(id, input);
    await refreshMyShifts();
  }

  async function handleAdminDeleteSelf(id: number) {
    await apiClient.deleteEntry(id);
    await refreshMyShifts();
  }

  /** Ошибку показывает сама форма — она её и ловит, поэтому здесь ничего не
   *  перехватываем: проглоченный отказ был бы молчаливым «сохранил». */
  async function handleCreateSelfEntry(input: SelfEntryInput) {
    const { handovers } = await apiClient.createSelfEntry(input);
    await refreshMyShifts();
    // Смены, оставшиеся без человека, — форма спросит про них вторым шагом.
    return handovers;
  }

  async function handleOfferHandover(handoverId: number, toEmployeeId: number) {
    await apiClient.offerHandover(handoverId, toEmployeeId);
  }

  async function handleSkipHandover(handoverId: number) {
    await apiClient.skipHandover(handoverId);
  }

  async function handleUpdateSelfEntry(id: number, input: SelfEntryInput) {
    await apiClient.updateSelfEntry(id, input);
    await refreshMyShifts();
  }

  async function handleDeleteSelfEntry(id: number) {
    await apiClient.deleteSelfEntry(id);
    await refreshMyShifts();
  }

  async function refreshWeekend() {
    const [weekendSlots, weekendOffers] = await Promise.all([apiClient.getWeekendSlots(), apiClient.getWeekendOffers()]);
    setData((prev) => (prev ? { ...prev, weekendSlots, weekendOffers } : prev));
  }

  /** Re-pull every worker-facing view. Called on tab switch and when the app
   * regains focus, so an admin's schedule edits (or a colleague's swap) appear
   * without fully reopening the mini app. */
  async function reloadData() {
    const monday = mondayOf(new Date());
    const from = toISODate(monday);
    const to = toISODate(addDays(monday, 6));
    // `me` живёт вне try — нужен ПОСЛЕ него, чтобы решить, звать ли сборы, а
    // `reloadData` привязан к `visibilitychange` один раз (см. эффект ниже) и
    // не может читать `data` из замыкания: там навсегда осталось бы значение
    // самого первого рендера. Свежий ответ bootstrap — единственный надёжный
    // источник актуального `isAdmin` здесь.
    let me: Me | undefined;
    try {
      // Тем же одним запросом, что и старт: перезагрузка случается на каждом
      // переключении вкладки и возврате в приложение, то есть чаще, чем старт.
      // Пресеты перечитываются вместе с остальным, чтобы правка админа (имя или
      // цвет «Утро»/«День») доезжала и до строк работника.
      const ticket = reloadGate.current.begin();
      const bootstrap = await apiClient.getBootstrap(from, to);
      me = bootstrap.me;
      const { myShifts, templates, swaps, weekendSlots, weekendOffers } = bootstrap;
      if (!reloadGate.current.isLatest(ticket)) return;
      setData((prev) =>
        prev
          ? // `me` тоже: права и запреты, поменянные админом, иначе не доходили
            // до открытого приложения, пока его не закроешь совсем.
            { ...prev, me: bootstrap.me, myShifts: myShifts.shifts, myCalendar: myShifts.calendar ?? [], today: myShifts.today, templates, swaps, weekendSlots, weekendOffers }
          : prev,
      );
      setRefreshError(null);
    } catch (err) {
      console.error("Refresh failed:", err);
      // Quiet, not urgent — the worker didn't ask for this refresh, and what's
      // already on screen is still whatever the last successful load showed.
      setRefreshError("Не получилось обновить данные — показываем то, что уже загружено.");
    }

    // У админа «Сборы» — консоль, а не список для отметки, метки там не
    // бывает вовсе (`tabBadges`), и звать ручку ради неё незачем — та же
    // причина, что у `loadBootstrap`. `me` не пришёл (bootstrap выше упал) —
    // делаем попытку по-старому: узнать админство не от кого, а метка сборов
    // важнее лишнего запроса при и так неудачном обновлении.
    if (me?.isAdmin) {
      refreshAdminShortfall();
      return;
    }

    // Отдельно от bootstrap-запроса выше, по той же причине, что в
    // `loadBootstrap`: правка (кто-то оплатил сбор, пришёл новый) должна
    // дойти без повторного открытия мини-аппа. Свой гейт — `reloadData`
    // может быть вызван повторно (смена вкладки, возврат в приложение) раньше,
    // чем ответил предыдущий вызов, и без тикета более старый, но более
    // медленный ответ переписал бы уже показанное свежее число. Отказ не
    // трогает `collections` вовсе: на экране остаётся то, что показывалось
    // до этого вызова, а не сбрасывается в `null` — метка молчит только тогда,
    // когда сборы не приходили ни разу.
    try {
      const ticket = collectionsReloadGate.current.begin();
      const cs = await apiClient.getMyCollections();
      if (collectionsReloadGate.current.isLatest(ticket)) setCollections(cs);
    } catch (err) {
      console.error("Collections refresh failed:", err);
    }
  }

  // Прошедшее админа — на открытие формы, а не на старт: остальным экранам оно
  // не нужно, а лишний запрос графика на каждом открытии мини-аппа — нужен ещё меньше.
  const selfEntryForAdmin = selfEntryMode != null && data?.me.isAdmin === true;
  useEffect(() => {
    if (!selfEntryForAdmin || !data) return;
    refreshOwnPast(data.me.id, data.today).catch((err: unknown) => console.error("Own past entries load failed:", err));
    // Один раз на открытие формы; дальше — после каждой правки (`refreshMyShifts`).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selfEntryForAdmin]);

  // Refresh when the mini app comes back to the foreground (e.g. after the admin
  // edited shifts, or a reminder pulled the worker back in).
  useEffect(() => {
    function onVisible() {
      if (document.visibilityState === "visible") void reloadData();
    }
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
    // reloadData only closes over stable refs (apiClient/setData); safe to bind once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleWithdrawInterest(slotId: number) {
    setBusySlotIds((prev) => withBusy(prev, slotId));
    setSlotErrors((prev) => withoutError(prev, slotId));
    await runRowAction({
      action: () => apiClient.withdrawInterest(slotId),
      refresh: () => {
        reloadGate.current.invalidate();
        return refreshWeekend();
      },
      onActionFailed: (err) => {
        console.error("Withdraw interest failed:", err);
        setSlotErrors((prev) => withError(prev, slotId, "Не получилось снять отклик — возможно, тебя уже назначили. Обнови экран."));
      },
      onRefreshFailed: (err) => {
        console.error("Refresh after action failed:", err);
        setRefreshError("Не получилось обновить данные — показываем то, что уже загружено.");
      },
    });
    setBusySlotIds((prev) => withoutBusy(prev, slotId));
  }

  async function handleInterest(slotId: number) {
    setBusySlotIds((prev) => withBusy(prev, slotId));
    setSlotErrors((prev) => withoutError(prev, slotId));
    await runRowAction({
      action: () => apiClient.expressInterest(slotId),
      refresh: () => {
        reloadGate.current.invalidate();
        return refreshWeekend();
      },
      onActionFailed: (err) => {
        console.error("Interest action failed:", err);
        setSlotErrors((prev) => withError(prev, slotId, "Не получилось записаться на смену. Попробуй ещё раз."));
      },
      onRefreshFailed: (err) => {
        console.error("Refresh after action failed:", err);
        setRefreshError("Не получилось обновить данные — показываем то, что уже загружено.");
      },
    });
    setBusySlotIds((prev) => withoutBusy(prev, slotId));
  }

  /** See `runSwapAction` — same reasoning for a fixed Russian `failureMessage`,
   *  with one named exception: `weekendOfferErrorMessage` overrides it for
   *  `not_participating` — see that function's comment. */
  async function runOfferAction(id: number, action: (id: number) => Promise<void>, failureMessage: string) {
    setBusyOfferIds((prev) => withBusy(prev, id));
    setOfferErrors((prev) => withoutError(prev, id));
    await runRowAction({
      action: () => action(id),
      refresh: () => {
        reloadGate.current.invalidate();
        return refreshWeekend();
      },
      onActionFailed: (err) => {
        console.error("Offer action failed:", err);
        setOfferErrors((prev) => withError(prev, id, weekendOfferErrorMessage(err, failureMessage)));
      },
      onRefreshFailed: (err) => {
        console.error("Refresh after action failed:", err);
        setRefreshError("Не получилось обновить данные — показываем то, что уже загружено.");
      },
    });
    setBusyOfferIds((prev) => withoutBusy(prev, id));
  }

  if (error) {
    return (
      <div style={centeredStyle}>
        <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 12 }}>
          <Placeholder header="Не удалось загрузить" description={error} />
          <ActionButton onClick={() => loadBootstrap()}>Повторить</ActionButton>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div style={centeredStyle}>
        <Spinner size="l" />
      </div>
    );
  }

  if (foodRoute) {
    return (
      <Suspense fallback={<div style={{ padding: 16, color: "var(--tgui--hint_color)" }}>Загружаю…</div>}>
        <FoodScreen initial={foodRoute} onClose={() => setFoodRoute(null)} today={data.today} />
      </Suspense>
    );
  }

  if (services === "qr") {
    return (
      <Suspense fallback={<div style={{ padding: 16, color: "var(--tgui--hint_color)" }}>Загружаю…</div>}>
        <QrScreen
          initialStyle={data.me.qrStyle ?? DEFAULT_QR_STYLE}
          onClose={(qrStyle) => {
            // Следующее открытие — с тем же выбором, без перечитывания `me`.
            setData((prev) => (prev ? { ...prev, me: { ...prev.me, qrStyle } } : prev));
            setServices("list");
          }}
          // Новый выбор доезжает позже ухода — и только если сервер его принял.
          onSaved={(qrStyle) => setData((prev) => (prev ? { ...prev, me: { ...prev.me, qrStyle } } : prev))}
        />
      </Suspense>
    );
  }

  // Ниже «Заказов»: открытые из списка, они закрываются обратно в список.
  if (services === "list") {
    return (
      <ServicesScreen
        onOpenFood={() => setFoodRoute({ view: "list" })}
        onOpenQr={() => setServices("qr")}
        onClose={() => setServices(null)}
      />
    );
  }

  // `?screen=shift` — единственный из трёх адресов, где право на форму не
  // всеобщее: ссылку могли переслать, а тумблер «Веду свой график сам» —
  // выключить (или роль наблюдателя — снять) между открытием меню бота и
  // тапом, тот же угад, что уже разобран для вкладки «Админ» выше. Без этой
  // проверки форма открылась бы и тут же ответила отказом `selfEntryRefusal`
  // («Такую запись ставит админ») — работающая на вид ссылка, ведущая в
  // тупик, хуже отсутствующей.
  const shiftFormAllowed = selfEntryMode !== "shift" || canAddOwnShifts(data.me);
  if (selfEntryMode && shiftFormAllowed) {
    return (
      <SelfEntryScreen
        mode={selfEntryMode}
        today={data.today}
        shifts={data.me.isAdmin ? withOwnPast(data.myShifts, ownPast, data.me.id, data.today) : data.myShifts}
        templates={data.templates}
        ownShifts={canAddOwnShifts(data.me)}
        isAdmin={data.me.isAdmin}
        myId={data.me.id}
        onCancel={() => setSelfEntryMode(null)}
        onCreate={handleCreateSelfEntry}
        onUpdate={handleUpdateSelfEntry}
        onDelete={handleDeleteSelfEntry}
        onAdminCreate={handleAdminCreateSelf}
        onAdminUpdate={handleAdminUpdateSelf}
        onAdminDelete={handleAdminDeleteSelf}
        onOfferHandover={handleOfferHandover}
        onSkipHandover={handleSkipHandover}
        loadDrafts={draftsLink ? () => apiClient.getMyHandoverDrafts() : undefined}
      />
    );
  }

  if (proposingFor) {
    // Только свой день: пока грузится другой, показывать прежние строки нельзя —
    // это чужой день, и человек предложит обмен не туда.
    const day = dayShifts?.date === proposingFor.date ? dayShifts.shifts : [];
    const dayEmployees = dayShifts?.date === proposingFor.date ? dayShifts.employees : [];
    const excludedIds = new Set(dayEmployees.filter((e) => e.excludedFromSwaps).map((e) => e.id));
    // Командный день (`data.today`), а не часы телефона: баг из ledger — на
    // расходящихся часах уже начавшаяся смена могла выглядеть будущей и
    // предлагалась кандидатом на обмен, или наоборот.
    const { candidates, sameKindCount } = swapCandidates(proposingFor, day, data.me.id, nowOnTeamDay(data.today), excludedIds);
    return (
      <ProposeSwapScreen
        fromShift={proposingFor}
        candidates={candidates}
        templates={data.templates}
        sameKindCount={sameKindCount}
        loading={dayLoading}
        loadError={dayError}
        onCancel={() => setProposingFor(null)}
        onConfirm={handleConfirmSwap}
      />
    );
  }

  if (settingsOpen) {
    return (
      <SettingsScreen
        me={data.me}
        onClose={() => setSettingsOpen(false)}
        onRemindersChanged={(remindersEnabled) =>
          setData((prev) => (prev ? { ...prev, me: { ...prev.me, remindersEnabled } } : prev))
        }
        onSelfScheduleChanged={(selfScheduleEnabled) =>
          setData((prev) => (prev ? { ...prev, me: { ...prev.me, selfScheduleEnabled } } : prev))
        }
        onStartTabChanged={(startTab: StartTab | null) =>
          setData((prev) => (prev ? { ...prev, me: { ...prev.me, startTab } } : prev))
        }
        onAddressChanged={({ preferredName, address }) =>
          setData((prev) => (prev ? { ...prev, me: { ...prev.me, preferredName, address } } : prev))
        }
      />
    );
  }

  const badges = tabBadges({ swaps: data.swaps, weekendOffers: data.weekendOffers, collections, today: data.today, isAdmin: data.me.isAdmin, adminShortfall, sickApprovals });

  return (
    // 100%, а не 100vh: `#root` в полноэкранном режиме уже отдал часть высоты
    // под шапку клиента, и 100vh поверх этого дало бы лишний скролл ровно на её
    // высоту — страница «пружинила» бы, не имея что показать.
    <div style={{ minHeight: "100%", boxSizing: "border-box" }}>
      {/* Сообщения — сверху и прилипают. Снизу они стояли в конце длинной
          прокрутки под панелью вкладок: в DOM есть, глазу нет (замер
          2026-09-28: top 2000 при экране 844). Один блок на оба, чтобы при
          обоих сразу они не легли друг на друга. */}
      {(swapNotice || refreshError) && (
        <div style={{ position: "sticky", top: 0, zIndex: 10, borderBottom: "1px solid var(--tgui--divider)" }}>
          {swapNotice && (
            <div
              role="status"
              style={{
                padding: "10px 16px",
                textAlign: "center",
                fontSize: 13,
                color: "var(--tgui--destructive_text_color)",
                background: "var(--tgui--secondary_bg_color)",
              }}
            >
              {swapNotice}
            </div>
          )}
          {refreshError && (
            <div
              role="status"
              style={{
                padding: "8px 16px",
                textAlign: "center",
                fontSize: 12.5,
                color: "var(--tgui--hint_color)",
                background: "var(--tgui--secondary_bg_color)",
              }}
            >
              {refreshError}
            </div>
          )}
        </div>
      )}
      {tab === "mine" && (
        <MyShiftsScreen
          me={data.me}
          today={data.today}
          shifts={data.myShifts}
          calendar={data.myCalendar}
          templates={data.templates}
          // Обмен и «Кто ещё работает» не бывают открыты вместе (см. эффект
          // загрузки дня выше) — уход в обмен закрывает раскрытую строку, а не
          // оставляет её висеть на дне, которое эффект уже переключил.
          onProposeSwap={(shift) => {
            setOpenCoworkersFor(null);
            setProposingFor(shift);
          }}
          onSelfEntry={setSelfEntryMode}
          onOpenSettings={() => setSettingsOpen(true)}
          onOpenServices={() => setServices("list")}
          openDay={
            openCoworkersFor && dayShifts?.date === openCoworkersFor.date
              ? { date: dayShifts.date, shifts: dayShifts.shifts }
              : null
          }
          openDayLoading={openCoworkersFor != null && dayLoading}
          openDayError={openCoworkersFor != null ? dayError : null}
          onToggleCoworkers={setOpenCoworkersFor}
        />
      )}
      {/* «Команда — неделя» открывает эту вкладку недельной сеткой — и в первый
          раз, и когда на неё возвращаются: выбор человека про то, каким видом
          он смотрит график, а не только про первый экран за сеанс. */}
      {tab === "team" && (
        <TeamScreen templates={data.templates} initialMode={startTabTeamWeek(data.me.startTab) ? "week" : "today"} today={data.today} meId={data.me.id} />
      )}
      {tab === "collections" && (
        <CollectionsTabScreen
          isAdmin={data.me.isAdmin}
          today={data.today}
          onPaidChanged={(id, paid) =>
            setCollections((prev) => (prev ? prev.map((c) => (c.id === id ? { ...c, paid } : c)) : prev))
          }
        />
      )}
      {tab === "swaps" && (
        <SwapsScreen
          swaps={data.swaps}
          swapsLocked={data.me.swapsLocked}
          excludedFromSwaps={data.me.excludedFromSwaps}
          busyIds={busySwapIds}
          actionErrors={swapErrors}
          onAccept={(id) =>
            void runSwapAction(id, apiClient.acceptSwap, "Не получилось принять обмен — возможно, его уже обработали. Обнови экран и попробуй снова.")
          }
          onDecline={(id) =>
            void runSwapAction(id, apiClient.declineSwap, "Не получилось отклонить обмен — возможно, его уже обработали. Обнови экран и попробуй снова.")
          }
          onCancel={(id) =>
            void runSwapAction(id, apiClient.cancelSwap, "Не получилось отменить обмен — возможно, он уже решён. Обнови экран и попробуй снова.")
          }
        />
      )}
      {tab === "weekend" && (
        <WeekendScreen
          slots={data.weekendSlots}
          offers={data.weekendOffers}
          busySlotIds={busySlotIds}
          busyOfferIds={busyOfferIds}
          slotErrors={slotErrors}
          offerErrors={offerErrors}
          onInterest={(id) => void handleInterest(id)}
          onWithdrawInterest={(id) => void handleWithdrawInterest(id)}
          onConfirm={(id) =>
            void runOfferAction(id, apiClient.confirmOffer, "Не получилось подтвердить смену — возможно, её уже забрали. Обнови экран и попробуй снова.")
          }
          onDecline={(id) =>
            void runOfferAction(id, apiClient.declineOffer, "Не получилось отказаться от смены. Попробуй ещё раз.")
          }
        />
      )}
      {tab === "admin" && data.me.isAdmin && (
        // Заглушка — на секунду и только у админа: кусок кэшируется как
        // `immutable`, поэтому платится один раз на устройство.
        <Suspense fallback={<div style={{ padding: 16, color: "var(--tgui--hint_color)" }}>Загружаю админку…</div>}>
          <AdminScreen
            view={adminView}
            onViewChange={setAdminView}
            initialDate={adminDeepDate}
            onInitialDateUsed={consumeAdminDeepDate}
            today={data.today}
            onScheduleChanged={refreshAdminShortfall}
            nearestShortfall={adminShortfallFirst}
            sickApprovals={sickApprovals}
            onSickApprovalsChanged={refreshAdminShortfall}
            teamTz={data.me.teamTz}
          />
        </Suspense>
      )}
      {tab === "announce" && data.me.canAnnounce && !data.me.isAdmin && (
        <Suspense fallback={<div style={{ padding: 16, color: "var(--tgui--hint_color)" }}>Загружаю анонс…</div>}>
          <Screen title="Анонс">
            <AnnounceScreen />
          </Screen>
        </Suspense>
      )}
      <TabBar
        active={tab}
        onChange={(t) => {
          // Повторное нажатие активной «Админ» — «наверх», в меню разделов, как
          // у остальных вкладок повторное нажатие ведёт к корню.
          if (t === "admin" && tab === "admin") setAdminView("menu");
          setTab(t);
          // A stale action error from wherever we're leaving shouldn't greet us
          // on the next visit to that tab.
          setSwapErrors(new Map());
          setSwapNotice(null);
          setSlotErrors(new Map());
          setOfferErrors(new Map());
          // «Моих смен» больше не видно — раскрытая строка и её лог всё равно
          // пропадут при следующем входе (`MyShiftsScreen` монтируется заново),
          // но без этого эффект загрузки дня продолжал бы держать её день в
          // памяти и гонять на него запрос при каждом возврате в приложение.
          setOpenCoworkersFor(null);
          // Leaving the Админ tab (or any switch) re-pulls data so edits show immediately.
          void reloadData();
        }}
        isAdmin={data.me.isAdmin}
        isObserver={data.me.isObserver}
        canAnnounce={data.me.canAnnounce}
        badges={badges}
        adminBadgeMeaning={adminBadgeMeaning({ isAdmin: data.me.isAdmin, sickApprovals, adminShortfall })}
      />
    </div>
  );
}

const centeredStyle = {
  minHeight: "100%",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
} as const;
