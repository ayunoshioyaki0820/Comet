import type { HistoryEntry, HistorySource, IdeaEventKind, SnapshotKind } from "../../types/history";
import { describeEvent, PERIOD_MIN_MS } from "./ideaEvents";
import { KIND_LABEL } from "./snapshots";

export const SOURCE_LABEL: Record<HistorySource, string> = {
  scene: "シーン",
  entity: "設定",
  idea: "アイデア",
};

/** 履歴の1行の説明（何についての、どんな記録か）。 */
export function describeEntry(entry: HistoryEntry): string {
  switch (entry.source) {
    case "scene":
      return `本文の履歴（${KIND_LABEL[entry.kind as SnapshotKind]}）`;
    case "entity":
      return `設定の履歴（${KIND_LABEL[entry.kind as SnapshotKind]}）`;
    case "idea":
      // アイデアの変遷は、アイデアの履歴タブと同じ文言にそろえる
      return describeEvent({
        id: entry.id,
        ideaId: entry.refId,
        kind: entry.kind as IdeaEventKind,
        fromStatus: entry.fromStatus,
        toStatus: entry.toStatus,
        fields: entry.fields,
        title: entry.title,
        createdAt: entry.startedAt,
        updatedAt: entry.at,
      });
  }
}

/** 補足の説明（メモ・文字数など）。無ければ空配列。 */
export function entryNotes(entry: HistoryEntry): string[] {
  const notes: string[] = [];
  if (entry.label !== "") notes.push(`メモ：${entry.label}`);
  if (entry.source === "scene" && entry.charCount !== null) {
    notes.push(`${entry.charCount.toLocaleString("ja-JP")} 文字`);
  }
  return notes;
}

/** 時刻（時:分）。 */
export function timeOfDay(ms: number): string {
  return new Date(ms).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
}

/** 1日の中の時刻の表示。統合されて1分以上にわたる編集は「開始〜終了」にする。 */
export function entryTimeText(entry: HistoryEntry): string {
  const start = timeOfDay(entry.startedAt);
  return entry.at - entry.startedAt >= PERIOD_MIN_MS ? `${start}〜${timeOfDay(entry.at)}` : start;
}

/** 端末の時刻での日付（YYYY-MM-DD）。日付ごとにまとめるためのキー。 */
export function dayKey(ms: number): string {
  const d = new Date(ms);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

/** 日付の見出し（今日・昨日・それ以外は「2026年6月15日（月）」）。 */
export function dayLabel(ms: number, now: number = Date.now()): string {
  const key = dayKey(ms);
  if (key === dayKey(now)) return "今日";
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  if (key === dayKey(yesterday.getTime())) return "昨日";
  return new Date(ms).toLocaleDateString("ja-JP", {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "short",
  });
}

export interface DayGroup {
  key: string;
  label: string;
  entries: HistoryEntry[];
}

/** 新しい順の履歴を、日付ごとのグループにする（順序は保つ）。並び順に使う `at` の日付で分ける。 */
export function groupByDay(entries: readonly HistoryEntry[], now: number = Date.now()): DayGroup[] {
  const groups: DayGroup[] = [];
  for (const entry of entries) {
    const key = dayKey(entry.at);
    const last = groups[groups.length - 1];
    if (last && last.key === key) {
      last.entries.push(entry);
    } else {
      groups.push({ key, label: dayLabel(entry.at, now), entries: [entry] });
    }
  }
  return groups;
}
