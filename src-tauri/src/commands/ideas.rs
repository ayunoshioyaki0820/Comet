use tauri::State;

use super::with_conn;
use crate::db::Database;
use crate::error::AppResult;
use crate::knowledge::idea::{
    self, CategoryCount, Idea, IdeaFilter, IdeaInput, IdeaSource, IdeaStatus,
};

/// アイデアを作る。`source` を省略すると手入力のアイデアになる。
#[tauri::command]
pub fn create_idea(
    db: State<'_, Database>,
    project_id: String,
    input: IdeaInput,
    source: Option<IdeaSource>,
) -> AppResult<Idea> {
    let source = source.unwrap_or_default();
    with_conn(&db, |c| idea::create(c, &project_id, &input, &source))
}

#[tauri::command]
pub fn list_ideas(
    db: State<'_, Database>,
    project_id: String,
    filter: Option<IdeaFilter>,
) -> AppResult<Vec<Idea>> {
    let filter = filter.unwrap_or_default();
    with_conn(&db, |c| idea::list(c, &project_id, &filter))
}

#[tauri::command]
pub fn list_idea_categories(
    db: State<'_, Database>,
    project_id: String,
) -> AppResult<Vec<CategoryCount>> {
    with_conn(&db, |c| idea::list_categories(c, &project_id))
}

#[tauri::command]
pub fn get_idea(db: State<'_, Database>, id: String) -> AppResult<Idea> {
    with_conn(&db, |c| idea::get(c, &id))
}

#[tauri::command]
pub fn update_idea(db: State<'_, Database>, id: String, input: IdeaInput) -> AppResult<Idea> {
    with_conn(&db, |c| idea::update(c, &id, &input))
}

#[tauri::command]
pub fn set_idea_status(
    db: State<'_, Database>,
    id: String,
    status: IdeaStatus,
) -> AppResult<Idea> {
    with_conn(&db, |c| idea::set_status(c, &id, status))
}

#[tauri::command]
pub fn delete_idea(db: State<'_, Database>, id: String) -> AppResult<()> {
    with_conn(&db, |c| idea::delete(c, &id))
}
