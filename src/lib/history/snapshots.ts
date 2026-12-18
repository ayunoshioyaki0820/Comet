import type { SnapshotKind } from "../../types/history";

/** 手動の履歴につけるメモの最大文字数（Rust側 `MAX_LABEL_CHARS` と同じ）。 */
export const MAX_LABEL_CHARS = 100;

export const KIND_LABEL: Record<SnapshotKind, string> = {
  auto: "自動",
  manual: "手動",
  before_restore: "復元前",
};

/** メモに問題があればその理由、なければ null。前後の空白は保存時に除かれるので、数えるときも除く。 */
export function labelProblem(label: string): string | null {
  if (/[\r\n]/.test(label)) return "メモに改行は使えません。";
  if (Array.from(label.trim()).length > MAX_LABEL_CHARS) {
    return `メモは${MAX_LABEL_CHARS}文字以内にしてください。`;
  }
  return null;
}

/** 履歴の日時の表示（例：2026年6月15日 21:30）。 */
export function formatSnapshotTime(ms: number): string {
  return new Date(ms).toLocaleString("ja-JP", { dateStyle: "medium", timeStyle: "short" });
}
