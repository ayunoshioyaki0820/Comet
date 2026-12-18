use tauri::{AppHandle, State};

use super::with_conn;
use crate::backup::{self, BackupInfo};
use crate::db::Database;
use crate::error::AppResult;
use crate::paths::data_dir;

/// 現在のデータを、ユーザーが選んだ場所へバックアップする（.cometbak）。ファイルサイズ（バイト）を返す。
/// 大きなデータでも画面が止まらないよう、非同期コマンドにしている。
#[tauri::command]
pub async fn create_backup(db: State<'_, Database>, path: String) -> AppResult<u64> {
    with_conn(&db, |c| backup::create_manual(c, &path))
}

/// 自動バックアップの一覧（新しい順）。
#[tauri::command]
pub fn list_backups(app: AppHandle) -> AppResult<Vec<BackupInfo>> {
    Ok(backup::list_backups(&data_dir(&app)?))
}

/// 復元の準備。ファイルを検証して、次回起動時に復元されるよう予約する（今のデータはまだ変わらない）。
#[tauri::command]
pub async fn prepare_restore(app: AppHandle, path: String) -> AppResult<()> {
    backup::prepare_restore(&data_dir(&app)?, &path)
}

/// 復元が予約されているか。
#[tauri::command]
pub fn get_restore_pending(app: AppHandle) -> AppResult<bool> {
    Ok(backup::pending_restore_exists(&data_dir(&app)?))
}

/// 予約した復元を取り消す。
#[tauri::command]
pub fn cancel_restore(app: AppHandle) -> AppResult<()> {
    backup::cancel_restore(&data_dir(&app)?)
}
