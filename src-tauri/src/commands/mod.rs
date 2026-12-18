//! フロントエンドへ公開するTauriコマンド。ここでは入出力の受け渡しだけを行い、
//! 業務ロジックは `knowledge` や `ai` モジュールに置く。

pub mod ai;
pub mod backup;
pub mod chapters;
pub mod entities;
pub mod export;
pub mod history;
pub mod storage;
pub mod ideas;
pub mod projects;
pub mod relations;
pub mod scenes;
pub mod search;

use rusqlite::Connection;
use tauri::State;

use crate::db::Database;
use crate::error::AppResult;

/// DB接続のロックを取得して処理を実行する。
pub(crate) fn with_conn<T>(
    db: &State<'_, Database>,
    f: impl FnOnce(&Connection) -> AppResult<T>,
) -> AppResult<T> {
    db.with(f)
}
