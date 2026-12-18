use std::path::Path;

use serde::Serialize;
use tauri::{AppHandle, State};

use super::with_conn;
use crate::db::Database;
use crate::error::AppResult;
use crate::knowledge::history_usage::{self, CleanupSummary, HistoryUsage};
use crate::paths::data_dir;

/// データファイル（comet.db と、書き込み中の一時領域 WAL）の合計サイズ（バイト）。
fn db_file_bytes(dir: &Path) -> u64 {
    ["comet.db", "comet.db-wal"]
        .iter()
        .map(|name| std::fs::metadata(dir.join(name)).map(|m| m.len()).unwrap_or(0))
        .sum()
}

/// 履歴の容量と、データファイル全体のサイズ。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageUsage {
    pub history: HistoryUsage,
    pub db_file_bytes: u64,
}

/// 整理を実行した結果。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanupOutcome {
    pub deleted: CleanupSummary,
    /// データファイルを小さくできたか（失敗しても、削除は完了している）
    pub compacted: bool,
    pub db_file_bytes_before: u64,
    pub db_file_bytes_after: u64,
}

/// 履歴が使っている容量。件数が多いと読み込みに時間がかかるので、非同期コマンドにしている。
#[tauri::command]
pub async fn get_storage_usage(app: AppHandle, db: State<'_, Database>) -> AppResult<StorageUsage> {
    let dir = data_dir(&app)?;
    let history = with_conn(&db, |c| history_usage::usage(c))?;
    Ok(StorageUsage {
        history,
        db_file_bytes: db_file_bytes(&dir),
    })
}

/// 古い自動履歴を整理すると消える件数と容量（実際には消さない）。
#[tauri::command]
pub async fn preview_history_cleanup(
    db: State<'_, Database>,
    older_than_days: i64,
) -> AppResult<CleanupSummary> {
    with_conn(&db, |c| history_usage::preview_cleanup(c, older_than_days))
}

/// 古い自動履歴を削除し、データファイルを小さくする。手動・復元前の履歴は消さない。
#[tauri::command]
pub async fn run_history_cleanup(
    app: AppHandle,
    db: State<'_, Database>,
    older_than_days: i64,
) -> AppResult<CleanupOutcome> {
    let dir = data_dir(&app)?;
    let before = db_file_bytes(&dir);

    let deleted = with_conn(&db, |c| history_usage::cleanup(c, older_than_days))?;
    // ファイルの縮小に失敗しても、削除は完了している。何も消えなかったときは縮小しない。
    let compacted = deleted.scene_count + deleted.entity_count > 0
        && with_conn(&db, |c| history_usage::compact(c)).is_ok();

    Ok(CleanupOutcome {
        deleted,
        compacted,
        db_file_bytes_before: before,
        db_file_bytes_after: db_file_bytes(&dir),
    })
}
