import { Button } from "../../components/ui/Button";
import type { SaveStatus } from "../../lib/editor/autosave";

const STATUS_LABEL: Record<SaveStatus, string> = {
  idle: "保存済み",
  dirty: "未保存の変更あり",
  saving: "保存中…",
  saved: "保存済み",
  error: "保存に失敗しました",
};

/** 状態を示す小さな点。色だけで伝えないよう、必ず文字のラベルと並べて使う。 */
const STATUS_DOT: Record<SaveStatus, string> = {
  idle: "bg-success",
  dirty: "bg-warning",
  saving: "bg-accent animate-pulse",
  saved: "bg-success",
  error: "bg-danger",
};

/**
 * 本文の保存状態の表示。失敗したときは、理由（「本文が大きすぎます」など、再保存では直らない原因もある）と
 * 「再保存」ボタンを出す。理由は、失敗の状態のときだけ表示する。
 */
export function SaveIndicator(props: { status: SaveStatus; error: string | null; onRetry: () => void }) {
  const failed = props.status === "error";
  return (
    <span role="status" className="flex items-center gap-2 text-caption">
      <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${STATUS_DOT[props.status]}`} />
      <span className={failed ? "font-medium text-danger" : "text-ink-muted"}>{STATUS_LABEL[props.status]}</span>
      {failed && props.error && (
        <span title={props.error} className="max-w-[22rem] truncate text-danger">
          （{props.error}）
        </span>
      )}
      {failed && (
        <Button variant="secondary" onClick={props.onRetry}>
          再保存
        </Button>
      )}
    </span>
  );
}
