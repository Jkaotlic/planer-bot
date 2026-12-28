import { useEffect, useState } from "react";
import { SegmentedControl, Spinner } from "@telegram-apps/telegram-ui";
import { apiClient, type Employee } from "../api/client";
import { AdminScheduleScreen } from "./admin/AdminScheduleScreen";
import { AdminWeekendScreen } from "./admin/AdminWeekendScreen";
import { AdminKindSettings } from "./admin/AdminKindSettings";
import { AdminShiftKinds } from "./admin/AdminShiftKinds";
import { AdminEmployeesScreen } from "./admin/AdminEmployeesScreen";
import { AdminAnnounce } from "./admin/AdminAnnounce";
import { AdminBugs } from "./admin/AdminBugs";
import { AdminJournal } from "./admin/AdminJournal";
import { AdminSettings } from "./admin/AdminSettings";
import { AdminGroups } from "./admin/AdminGroups";
import { AdminChecklists } from "./admin/AdminChecklists";
import { AdminMenu } from "./admin/AdminMenu";
import { AdminSickApprovals } from "./admin/AdminSickApprovals";
import { ActionButton, Card, Hint, Screen, TapHeight } from "../ui";
import { adminSectionTitle, type AdminView } from "./admin-section";

/** Отдельный раздел «Виды смен» в меню админа: нормы/напоминания и допуски людей
 *  в одном месте, чтобы до них не приходилось заходить внутрь дня в расписании. */
function AdminKindsSection({ onClose, onScheduleChanged }: { onClose: () => void; onScheduleChanged?: () => void }) {
  const [tab, setTab] = useState<"norms" | "people">("norms");
  const [employees, setEmployees] = useState<Employee[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (tab !== "people" || employees !== null) return;
    let cancelled = false;
    setLoadError(null);
    apiClient
      .getAdminEmployees()
      .then((list) => {
        if (!cancelled) setEmployees(list);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : "Не удалось загрузить работников");
      });
    return () => {
      cancelled = true;
    };
  }, [tab, employees, attempt]);

  return (
    <>
      <TapHeight>
        <SegmentedControl>
          <SegmentedControl.Item selected={tab === "norms"} onClick={() => setTab("norms")}>
            Нормы
          </SegmentedControl.Item>
          <SegmentedControl.Item selected={tab === "people"} onClick={() => setTab("people")}>
            Кто может
          </SegmentedControl.Item>
        </SegmentedControl>
      </TapHeight>
      {tab === "norms" ? (
        <AdminKindSettings onClose={onClose} embedded onScheduleChanged={onScheduleChanged} />
      ) : loadError ? (
        <Card>
          <div style={{ color: "var(--tgui--destructive_text_color)", fontSize: "var(--app-text-meta)" }}>{loadError}</div>
          <ActionButton stretched onClick={() => setAttempt((n) => n + 1)}>
            Повторить
          </ActionButton>
        </Card>
      ) : employees === null ? (
        <div style={{ display: "flex", justifyContent: "center", padding: 24 }}>
          <Spinner size="m" />
        </div>
      ) : (
        <AdminShiftKinds employees={employees} onClose={onClose} embedded />
      )}
    </>
  );
}

/**
 * Вкладка «Админ»: меню разделов и сами разделы. Каждый раздел сам грузит свои
 * данные и делает свои записи — пока раздел не открыт, ничего не запрашивается,
 * поэтому открыть вкладку дёшево. Рисуется только при `me.isAdmin` (см. `App`), и
 * каждый вызов оттуда проверяется сервером через `requireAdmin`.
 *
 * Что открыто — решает `App` (`view`), чтобы оно пережило уход на другую вкладку.
 */
export function AdminScreen({
  view,
  onViewChange,
  initialDate,
  onInitialDateUsed,
  today,
  onScheduleChanged,
  nearestShortfall,
  sickApprovals,
  onSickApprovalsChanged,
  teamTz,
}: {
  view: AdminView;
  onViewChange: (view: AdminView) => void;
  initialDate?: string;
  /** Дата из ссылки показана — `App` уберёт её, чтобы не прилипла. */
  onInitialDateUsed?: () => void;
  /** Командная дата с сервера (`myShifts.today` из bootstrap) — часы телефона
   *  расходятся с ней рядом с полуночью, и расписание/журнал не должны решать
   *  «какой сегодня день» сами. */
  today: string;
  /** График правили — число нехватки на вкладке «Админ» живёт в `App`. */
  onScheduleChanged?: () => void;
  /** Первый день нехватки на неделю вперёд — для строки «Ближайшая нехватка» в плашке. */
  nearestShortfall?: string | null;
  /** Сколько больничных ждёт ОК — число в строке меню. `null` — не загрузилось. */
  sickApprovals?: number | null;
  /** Решили больничный — `App` перечитает метку на вкладке (и нехватку: отказ удаляет запись). */
  onSickApprovalsChanged?: () => void;
  /** Пояс команды (`me.teamTz`): даты-метки времени в разделах показываются по нему. */
  teamTz?: string;
}) {
  // Дата нужна графику только при первом монтировании (`useState` внутри);
  // сразу после — отдаём, что использовали.
  useEffect(() => {
    if (initialDate) onInitialDateUsed?.();
    // Пустые зависимости намеренно: дата — одна, на монтирование.
  }, []);

  // Открыта ли в расписании панель с набранным вводом: тогда «‹ Разделы» не уходит
  // с первого нажатия — оно стёрло бы форму без единого слова (системная «Назад»
  // закрывает саму панель, см. `useTelegramBack`).
  const [formOpen, setFormOpen] = useState(false);
  const [leaveWarned, setLeaveWarned] = useState(false);
  useEffect(() => { if (!formOpen) setLeaveWarned(false); }, [formOpen]);
  function leaveSection() {
    if (formOpen && !leaveWarned) {
      setLeaveWarned(true);
      return;
    }
    onViewChange("menu");
  }

  if (view === "menu") {
    return (
      <Screen title="Админ">
        <AdminMenu onOpen={onViewChange} badges={sickApprovals ? { "sick-approvals": sickApprovals } : undefined} />
      </Screen>
    );
  }

  return (
    <Screen title={adminSectionTitle(view)} onBack={leaveSection} backLabel="Разделы" tabBar>
      {leaveWarned && <Hint>Открыта форма — нажми «Разделы» ещё раз, чтобы выйти.</Hint>}
      {view === "sick-approvals" && <AdminSickApprovals onChanged={onSickApprovalsChanged} />}
      {view === "schedule" && <AdminScheduleScreen initialDate={initialDate} today={today} onScheduleChanged={onScheduleChanged} nearestShortfall={nearestShortfall} onFormOpenChange={setFormOpen} />}
      {view === "weekend" && <AdminWeekendScreen today={today} />}
      {view === "kinds" && <AdminKindsSection onClose={() => onViewChange("menu")} onScheduleChanged={onScheduleChanged} />}
      {view === "employees" && <AdminEmployeesScreen teamTz={teamTz} />}
      {view === "checklists" && <AdminChecklists />}
      {view === "announce" && <AdminAnnounce />}
      {view === "groups" && <AdminGroups />}
      {view === "bugs" && <AdminBugs />}
      {view === "journal" && <AdminJournal today={today} teamTz={teamTz} />}
      {view === "settings" && <AdminSettings today={today} />}
    </Screen>
  );
}

export default AdminScreen;
