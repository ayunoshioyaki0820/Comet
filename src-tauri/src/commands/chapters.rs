use tauri::State;

use super::with_conn;
use crate::db::Database;
use crate::error::AppResult;
use crate::knowledge::chapter::{self, Chapter};

#[tauri::command]
pub fn create_chapter(
    db: State<'_, Database>,
    project_id: String,
    title: String,
    summary: String,
) -> AppResult<Chapter> {
    with_conn(&db, |c| chapter::create(c, &project_id, &title, &summary))
}

#[tauri::command]
pub fn list_chapters(db: State<'_, Database>, project_id: String) -> AppResult<Vec<Chapter>> {
    with_conn(&db, |c| chapter::list(c, &project_id))
}

#[tauri::command]
pub fn update_chapter(
    db: State<'_, Database>,
    id: String,
    title: String,
    summary: String,
) -> AppResult<Chapter> {
    with_conn(&db, |c| chapter::update(c, &id, &title, &summary))
}

#[tauri::command]
pub fn delete_chapter(db: State<'_, Database>, id: String) -> AppResult<()> {
    with_conn(&db, |c| chapter::delete(c, &id))
}

/// 章の並べ替え。`ordered_ids` は作品内の章IDを新しい順にすべて並べたもの。
#[tauri::command]
pub fn reorder_chapters(
    db: State<'_, Database>,
    project_id: String,
    ordered_ids: Vec<String>,
) -> AppResult<Vec<Chapter>> {
    with_conn(&db, |c| chapter::reorder(c, &project_id, &ordered_ids))
}
