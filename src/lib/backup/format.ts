import type { BackupKind } from "../../types/backup";
import type { CleanupOutcome, HistoryKind } from "../../types/storage";

const KIND_LABELS: Record<BackupKind, string> = {
  startup: "起動時",
  "before-migration": "更新前",
  "before-restore": "復元前",
};

/** 自動バックアップの種類の表示名。知らない種類はそのまま表示する。 */
export function backupKindLabel(kind: string): string {
  return KIND_LABELS[kind as BackupKind] ?? kind;
}

/** ファイルサイズを読みやすくする（1024進。小数点以下1桁）。 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "-";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(1)} ${units[unit]}`;
}

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/** 現地時刻の「YYYY/MM/DD HH:mm」。 */
export function formatDateTime(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 手動バックアップの保存ダイアログで提案するファイル名（現地時刻）。 */
export function defaultBackupFileName(nowMs: number): string {
  const d = new Date(nowMs);
  const date = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
  const time = `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `comet-${date}-${time}.cometbak`;
}

const HISTORY_KIND_LABELS: Record<HistoryKind, string> = {
  auto: "自動",
  manual: "手動",
  before_restore: "復元前",
};

/** 履歴の種類（自動・手動・復元前）の表示名。知らない種類はそのまま返す。 */
export function historyKindLabel(kind: string): string {
  return HISTORY_KIND_LABELS[kind as HistoryKind] ?? kind;
}

/** 履歴の整理を実行した結果を、利用者向けの文にする。 */
export function describeCleanupOutcome(outcome: CleanupOutcome): string {
  const { sceneCount, entityCount, bytes } = outcome.deleted;
  const total = sceneCount + entityCount;
  if (total === 0) return "整理の対象になる自動履歴はありませんでした。";

  const deleted = `自動履歴 ${total}件（約${formatBytes(bytes)}）を削除しました。`;
  const file = outcome.compacted
    ? `データファイルを ${formatBytes(outcome.dbFileBytesBefore)} → ${formatBytes(outcome.dbFileBytesAfter)} に縮めました。`
    : "データファイルの縮小はできませんでした（削除は完了しています）。";
  return `${deleted}${file}`;
}
