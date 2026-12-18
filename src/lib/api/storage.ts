import { invoke } from "@tauri-apps/api/core";
import type { CleanupOutcome, CleanupSummary, StorageUsage } from "../../types/storage";

/** 履歴の容量と整理のRustコマンド呼び出し。コマンド名と引数はここに集約する。 */

/** 履歴が使っている容量と、データファイル全体のサイズ。 */
export function getStorageUsage(): Promise<StorageUsage> {
  return invoke<StorageUsage>("get_storage_usage");
}

/** 古い自動履歴を整理すると消える件数と容量（実際には消さない）。 */
export function previewHistoryCleanup(olderThanDays: number): Promise<CleanupSummary> {
  return invoke<CleanupSummary>("preview_history_cleanup", { olderThanDays });
}

/** 古い自動履歴を削除し、データファイルを小さくする。手動・復元前の履歴は消さない。 */
export function runHistoryCleanup(olderThanDays: number): Promise<CleanupOutcome> {
  return invoke<CleanupOutcome>("run_history_cleanup", { olderThanDays });
}
