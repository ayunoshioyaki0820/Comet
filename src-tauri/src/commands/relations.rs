use tauri::State;

use super::with_conn;
use crate::db::Database;
use crate::error::AppResult;
use crate::knowledge::relation::{self, Relation};

#[tauri::command]
pub fn create_relation(
    db: State<'_, Database>,
    project_id: String,
    source_entity_id: String,
    target_entity_id: String,
    relation_type: String,
    description: String,
) -> AppResult<Relation> {
    with_conn(&db, |c| {
        relation::create(
            c,
            &project_id,
            &source_entity_id,
            &target_entity_id,
            &relation_type,
            &description,
        )
    })
}

#[tauri::command]
pub fn list_relations(db: State<'_, Database>, project_id: String) -> AppResult<Vec<Relation>> {
    with_conn(&db, |c| relation::list(c, &project_id))
}

#[tauri::command]
pub fn list_entity_relations(
    db: State<'_, Database>,
    entity_id: String,
) -> AppResult<Vec<Relation>> {
    with_conn(&db, |c| relation::list_for_entity(c, &entity_id))
}

#[tauri::command]
pub fn update_relation(
    db: State<'_, Database>,
    id: String,
    relation_type: String,
    description: String,
) -> AppResult<Relation> {
    with_conn(&db, |c| relation::update(c, &id, &relation_type, &description))
}

#[tauri::command]
pub fn delete_relation(db: State<'_, Database>, id: String) -> AppResult<()> {
    with_conn(&db, |c| relation::delete(c, &id))
}
