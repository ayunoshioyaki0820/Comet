use serde_json::Value;
use tauri::State;

use super::with_conn;
use crate::db::Database;
use crate::error::AppResult;
use crate::knowledge::entity::{self, Entity, EntityKind};
use crate::knowledge::entity_history;

#[tauri::command]
pub fn create_entity(
    db: State<'_, Database>,
    project_id: String,
    kind: EntityKind,
    name: String,
    summary: String,
    attributes: Value,
    // 省略（null）なら別名なし
    aliases: Option<Vec<String>>,
) -> AppResult<Entity> {
    with_conn(&db, |c| {
        entity::create_with_aliases(
            c,
            &project_id,
            kind,
            &name,
            &summary,
            &attributes,
            aliases.as_deref().unwrap_or(&[]),
        )
    })
}

#[tauri::command]
pub fn list_entities(
    db: State<'_, Database>,
    project_id: String,
    kind: Option<EntityKind>,
) -> AppResult<Vec<Entity>> {
    with_conn(&db, |c| entity::list(c, &project_id, kind))
}

#[tauri::command]
pub fn get_entity(db: State<'_, Database>, id: String) -> AppResult<Entity> {
    with_conn(&db, |c| entity::get(c, &id))
}

#[tauri::command]
pub fn update_entity(
    db: State<'_, Database>,
    id: String,
    name: String,
    summary: String,
    attributes: Value,
    // 省略（null）なら別名は変えない。配列を渡すと、その一覧に置き換える（空配列はすべて削除）
    aliases: Option<Vec<String>>,
) -> AppResult<Entity> {
    with_conn(&db, |c| {
        let updated = match &aliases {
            Some(list) => entity::update_with_aliases(c, &id, &name, &summary, &attributes, list)?,
            None => entity::update(c, &id, &name, &summary, &attributes)?,
        };
        // 履歴の自動作成に失敗しても、更新の保存は成功として扱う（保存済みの内容を失わない）
        if let Err(e) = entity_history::auto_snapshot(c, &id) {
            eprintln!("設定の履歴の自動作成に失敗しました: {e}");
        }
        Ok(updated)
    })
}

#[tauri::command]
pub fn delete_entity(db: State<'_, Database>, id: String) -> AppResult<()> {
    with_conn(&db, |c| entity::delete(c, &id))
}
