import type { ReactNode } from "react";

export type BadgeTone = "neutral" | "accent" | "success" | "warning" | "danger";

const TONE: Record<BadgeTone, string> = {
  neutral: "bg-surface-sub text-ink-muted",
  accent: "bg-accent-soft text-accent",
  success: "bg-success/15 text-ink",
  warning: "bg-warning/20 text-ink",
  danger: "bg-danger/10 text-ink",
};

/** 種類・状態を示す小さなラベル。色だけで伝えないよう、必ず文字を入れる。 */
export function Badge({ tone = "neutral", children, className }: { tone?: BadgeTone; children: ReactNode; className?: string }) {
  return (
    <span className={`inline-flex shrink-0 items-center rounded px-1.5 py-0.5 text-caption ${TONE[tone]} ${className ?? ""}`}>
      {children}
    </span>
  );
}
