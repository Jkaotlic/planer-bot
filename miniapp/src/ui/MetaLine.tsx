import type { ReactNode } from "react";

/** Приглушённая строка с значком: «📍 ТЦ Авиапарк», «💬 …». */
export function MetaLine({ icon, children }: { icon: string; children: ReactNode }) {
  return (
    <div style={{ display: "flex", gap: 6, fontSize: "var(--app-text-meta)", color: "var(--app-quiet-text)", lineHeight: 1.35, minWidth: 0 }}>
      <span style={{ flex: "none" }}>{icon}</span>
      <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{children}</span>
    </div>
  );
}
