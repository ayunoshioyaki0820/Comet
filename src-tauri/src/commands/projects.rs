use tauri::State;

use super::with_conn;
use crate::db::Database;
use crate::error::AppResult;
use crate::knowledge::project::{self, Project};

#[tauri::command]
pub fn create_project(db: State<'_, Database>, name: String) -> AppResult<Project> {
    with_conn(&db, |c| project::create(c, &name))
}

#[tauri::command]
pub fn list_projects(db: State<'_, Database>) -> AppResult<Vec<Project>> {
    with_conn(&db, project::list)
}

#[tauri::command]
pub fn rename_project(db: State<'_, Database>, id: String, name: String) -> AppResult<Project> {
    with_conn(&db, |c| project::rename(c, &id, &name))
}

#[tauri::command]
pub fn delete_project(db: State<'_, Database>, id: String) -> AppResult<()> {
    with_conn(&db, |c| project::delete(c, &id))
}
