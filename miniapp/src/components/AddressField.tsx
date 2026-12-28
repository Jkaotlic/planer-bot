import { useState } from "react";
import { Input } from "@telegram-apps/telegram-ui";
import { PREFERRED_NAME_MAX } from "@planer/shared";
import { apiClient } from "../api/client";
import { ActionButton } from "../ui";

/**
 * «Как ко мне обращаться» — the one thing a worker can tell the bot about
 * themselves besides the reminders switch.
 *
 * It exists because neither source we had is reliable: the roster is «Фамилия
 * Имя» and cannot be split without guessing, and a Telegram first name can be a
 * surname in Latin («Petrov») or missing entirely. So we ask.
 *
 * Saved by an explicit button, not on blur: this is the string the bot will use
 * in every message, and a half-typed name committed by a stray tap is worse than
 * one extra press.
 */
export function AddressField({
  preferredName,
  address,
  onSaved,
}: {
  preferredName: string | null;
  /** What the bot says today — shown as the placeholder when nothing is set. */
  address: string;
  onSaved: (next: { preferredName: string | null; address: string }) => void;
}) {
  const [draft, setDraft] = useState(preferredName ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const trimmed = draft.trim();
  const changed = trimmed !== (preferredName ?? "");

  async function save() {
    setBusy(true);
    setError(null);
    try {
      onSaved(await apiClient.setPreferredName(trimmed || null));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось сохранить");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ padding: "10px 24px 14px", display: "flex", flexDirection: "column", gap: 8 }}>
      {/* У `Input` свои боковые поля — по замеру 22px (обёртка), а не 20: с -20 рамка поля
          стояла на 42..278 при кнопке «Сохранить» на 40..280, то есть на 2px внутрь с каждой
          стороны. Ровно -22 ставит рамку на края кнопки; значение выведено из замера, а не
          из `--app-gutter`: тот 16px, и рамка с ним ушла бы ещё на 6px внутрь. */}
      <div style={{ margin: "0 -22px" }}>
      <Input
        header="Как ко мне обращаться"
        placeholder={address}
        maxLength={PREFERRED_NAME_MAX}
        value={draft}
        disabled={busy}
        onChange={(e) => setDraft(e.target.value)}
      />
      </div>
      <div style={{ color: "var(--tgui--hint_color)", fontSize: 13, lineHeight: 1.4 }}>
        Так бот будет здороваться и подписывать напоминания. Оставь пустым — вернётся имя из Telegram.
      </div>
      {error && <div style={{ color: "var(--tgui--destructive_text_color)", fontSize: 13 }}>{error}</div>}
      <ActionButton kind="primary" stretched loading={busy} disabled={busy || !changed} onClick={() => void save()}>
        Сохранить
      </ActionButton>
    </div>
  );
}
