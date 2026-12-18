/** Rust側 `knowledge::history_usage` と `commands::storage`（camelCase）に対応する型。 */

/** 履歴の種類。自動・手動・復元前。 */
export type HistoryKind = "auto" | "manual" | "before_restore";

/** 種類ごとの件数と容量（バイト）。 */
export interface KindUsage {
  kind: HistoryKind;
  count: number;
  bytes: number;
}

/** 履歴が使っている容量。 */
export interface HistoryUsage {
  sceneSnapshots: KindUsage[];
  entitySnapshots: KindUsage[];
  /** アイデアの変遷（本文を持たず、容量は小さい）の件数 */
  ideaEventCount: number;
}

/** 履歴の容量と、データファイル全体のサイズ（バイト）。 */
export interface StorageUsage {
  history: HistoryUsage;
  dbFileBytes: number;
}

/** 整理の対象（または、削除した）件数と容量。 */
export interface CleanupSummary {
  sceneCount: number;
  entityCount: number;
  bytes: number;
}

/** 整理を実行した結果。 */
export interface CleanupOutcome {
  deleted: CleanupSummary;
  /** データファイルを小さくできたか（失敗しても、削除は完了している） */
  compacted: boolean;
  dbFileBytesBefore: number;
  dbFileBytesAfter: number;
}
