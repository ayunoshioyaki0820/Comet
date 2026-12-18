import type { ReactNode } from "react";

/**
 * データが無いときの表示。空白のままにせず、「なぜ何も無いか」「何を追加できるか」「次に何をすればよいか」を短く伝える。
 */
export function EmptyState(props: { title: string; description: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={`mx-auto flex max-w-sm flex-col items-center gap-2 px-6 py-16 text-center ${props.className ?? ""}`}>
      <p className="text-h3 font-semibold text-ink">{props.title}</p>
      <p className="text-small leading-relaxed text-ink-muted">{props.description}</p>
      {props.action && <div className="mt-2">{props.action}</div>}
    </div>
  );
}
