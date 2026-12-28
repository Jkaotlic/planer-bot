import { Modal } from "@telegram-apps/telegram-ui";
import type { TeamEntryView } from "../../lib/team-schedule";
import { formatDayLabel, formatShortDateRange } from "../../lib/week";

export interface TeamEntryDetailRow {
  id: number;
  employeeName: string | null;
  title: string;
  time: string;
  location: string | null;
  dateRange: string;
}

export function toTeamEntryDetailRows(
  entries: readonly TeamEntryView[],
): TeamEntryDetailRow[] {
  return entries.map(({ shift, title, pending, awaitsCover }) => ({
    id: shift.id,
    employeeName: shift.employeeName ?? null,
    // Те же слова, что в aria-label клетки: лист открывают тапом по клетке в рамке, и
    // он должен назвать, что эта рамка значит.
    title: pending ? `${title} (ждёт ОК)` : awaitsCover ? `${title} (ждёт замены)` : title,
    time: shift.start && shift.end ? `${shift.start}–${shift.end}` : "Весь день",
    location: shift.location ? `Место: ${shift.location}` : null,
    dateRange:
      shift.endDate && shift.endDate !== shift.date
        ? formatShortDateRange(shift.date, shift.endDate)
        : formatDayLabel(shift.date),
  }));
}

export function TeamEntryDetails({
  open,
  entries,
  onOpenChange,
}: {
  open: boolean;
  entries: readonly TeamEntryView[];
  onOpenChange: (open: boolean) => void;
}) {
  const rows = toTeamEntryDetailRows(entries);
  const singleName = rows.length === 1 ? rows[0]?.employeeName : null;

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      header={<Modal.Header>{singleName ?? "Смена"}</Modal.Header>}
    >
      <div className="team-details">
        {rows.map((row) => (
          <article key={row.id} className="team-details__entry">
            {row.employeeName && !singleName && <strong>{row.employeeName}</strong>}
            <strong>{row.title}</strong>
            <span>{row.time}</span>
            {row.location && <span>{row.location}</span>}
            <span>{row.dateRange}</span>
          </article>
        ))}
      </div>
    </Modal>
  );
}
