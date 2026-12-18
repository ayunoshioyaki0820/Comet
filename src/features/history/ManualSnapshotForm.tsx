import { useState, type FormEvent } from "react";
import { Button } from "../../components/ui/Button";
import { PlusIcon } from "../../components/ui/icons";
import { labelProblem, MAX_LABEL_CHARS } from "../../lib/history/snapshots";

/**
 * 「いまの状態を履歴に残す」。メモ入力欄は、ボタンを押したときだけ開く（普段は目立たせない）。
 * 保存のルール（自動で残る条件など）は、読みたい人だけが開ける説明にまとめる。
 * 対象（シーン・設定）が変わったら作り直す（呼び出し側で key を指定する）。
 */
export function ManualSnapshotForm(props: {
  placeholder: string;
  busy: boolean;
  /** 保存のルールの説明 */
  note: string;
  /** メモを付けて履歴に残す。成功したら true。 */
  onCreate: (label: string) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const problem = labelProblem(label);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (problem || props.busy) return;
    if (await props.onCreate(label.trim())) {
      setLabel("");
      setOpen(false);
    }
  }

  return (
    <div className="space-y-2">
      {open ? (
        <form onSubmit={onSubmit} className="c-card space-y-2">
          <input
            autoFocus
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setOpen(false);
                setLabel("");
              }
            }}
            placeholder={props.placeholder}
            aria-label="履歴のメモ"
            className="c-input c-input--sm"
          />
          <div className="flex items-center justify-between gap-2">
            <span className={`text-caption ${problem ? "text-danger" : "text-ink-muted"}`}>
              {problem ?? `${MAX_LABEL_CHARS}文字まで`}
            </span>
            <div className="flex gap-2">
              <Button
                variant="ghost"
                onClick={() => {
                  setOpen(false);
                  setLabel("");
                }}
              >
                キャンセル
              </Button>
              <Button type="submit" variant="primary" disabled={props.busy || problem !== null}>
                {props.busy ? "処理中…" : "履歴に残す"}
              </Button>
            </div>
          </div>
        </form>
      ) : (
        <Button className="w-full" onClick={() => setOpen(true)}>
          <PlusIcon />
          いまの状態を履歴に残す
        </Button>
      )}
      <details className="text-caption text-ink-muted">
        <summary className="cursor-pointer select-none">履歴の保存ルール</summary>
        <p className="mt-1 leading-relaxed">{props.note}</p>
      </details>
    </div>
  );
}
