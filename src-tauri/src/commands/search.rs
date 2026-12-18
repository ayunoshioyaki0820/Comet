use tauri::State;

use super::with_conn;
use crate::db::Database;
use crate::error::AppResult;
use crate::knowledge::search::{self, SearchHit};

#[tauri::command]
pub fn search_project(
    db: State<'_, Database>,
    project_id: String,
    query: String,
    limit: Option<usize>,
) -> AppResult<Vec<SearchHit>> {
    with_conn(&db, |c| search::search(c, &project_id, &query, limit))
}
