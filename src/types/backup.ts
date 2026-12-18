/** Rust側 `backup::BackupInfo`（camelCase）と対応する型。backups/ にある自動バックアップ1件。 */
export interface BackupInfo {
  /** ファイルの場所（復元の指定にそのまま使う） */
  path: string;
  fileName: string;
  kind: BackupKind;
  /** ファイル名に含まれる日時。UNIXエポックからのミリ秒（UTC） */
  createdAt: number;
  sizeBytes: number;
}

/** 自動バックアップの種類。 */
export type BackupKind = "startup" | "before-migration" | "before-restore";
