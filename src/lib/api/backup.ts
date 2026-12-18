import { invoke } from "@tauri-apps/api/core";
import type { BackupInfo } from "../../types/backup";

/** バックアップと復元のRustコマンド呼び出し。コマンド名と引数はここに集約する。 */

/** 現在のデータを、ユーザーが選んだ場所（.cometbak）へバックアップする。ファイルサイズ（バイト）を返す。 */
export function createBackup(path: string): Promise<number> {
  return invoke<number>("create_backup", { path });
}

/** 自動バックアップの一覧（新しい順）。 */
export function listBackups(): Promise<BackupInfo[]> {
  return invoke<BackupInfo[]>("list_backups");
}

/** 復元の準備。ファイルを検証し、次回起動時に復元されるよう予約する（今のデータはまだ変わらない）。 */
export function prepareRestore(path: string): Promise<void> {
  return invoke<void>("prepare_restore", { path });
}

/** 復元が予約されているか。 */
export function getRestorePending(): Promise<boolean> {
  return invoke<boolean>("get_restore_pending");
}

/** 予約した復元を取り消す。 */
export function cancelRestore(): Promise<void> {
  return invoke<void>("cancel_restore");
}
