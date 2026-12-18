import { ask } from "@tauri-apps/plugin-dialog";
import { useEffect, useRef, useState, type ReactNode } from "react";

/** 小さな操作ボタン（上へ・下へ・追加・削除など）。アイコンを子要素に渡す。名前は label で伝える。 */
export function IconButton(props: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={props.label}
      aria-label={props.label}
      disabled={props.disabled}
      onClick={props.onClick}
      className="c-icon-btn c-icon-btn--sm"
    >
      {props.children}
    </button>
  );
}

/** ダブルクリックで編集できるテキスト（シングルクリックは onClick）。Enterで確定、Escで取り消し、フォーカスが外れたら確定。 */
export function InlineEdit(props: {
  value: string;
  onCommit: (value: string) => void;
  onClick?: () => void;
  className?: string;
  label: string;
  /** 一覧で選択中の項目か（読み上げ用） */
  current?: boolean;
  /** 編集中かを外から操作したいとき（メニューの「名前を変更」など）。省略すると、ダブルクリックで内部的に切り替わる。 */
  editing?: boolean;
  onEditingChange?: (editing: boolean) => void;
}) {
  const [innerEditing, setInnerEditing] = useState(false);
  const editing = props.editing ?? innerEditing;
  const setEditing = (next: boolean) => {
    setInnerEditing(next);
    props.onEditingChange?.(next);
  };
  const [draft, setDraft] = useState(props.value);
  const cancelled = useRef(false);

  useEffect(() => {
    if (!editing) setDraft(props.value);
  }, [props.value, editing]);

  function commit() {
    if (cancelled.current) {
      cancelled.current = false;
      setEditing(false);
      return;
    }
    setEditing(false);
    const next = draft.trim();
    if (next !== "" && next !== props.value) props.onCommit(next);
  }

  if (!editing) {
    return (
      <button
        type="button"
        title={`${props.label}（ダブルクリックで編集）`}
        aria-current={props.current ? "true" : undefined}
        onClick={props.onClick}
        onDoubleClick={() => setEditing(true)}
        className={`truncate text-left ${props.className ?? ""}`}
      >
        {props.value}
      </button>
    );
  }

  return (
    <input
      autoFocus
      aria-label={props.label}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          cancelled.current = true;
          e.currentTarget.blur();
        }
      }}
      className={`c-input c-input--inline min-w-0 ${props.className ?? ""}`}
    />
  );
}

/** 削除などの確認ダイアログ。OKなら true。 */
export function confirmDanger(message: string, okLabel = "削除"): Promise<boolean> {
  return ask(message, { title: "Comet", kind: "warning", okLabel, cancelLabel: "キャンセル" });
}
