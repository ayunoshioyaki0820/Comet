use tauri::State;

use super::with_conn;
use crate::db::Database;
use crate::error::AppResult;
use crate::knowledge::entity::Entity;
use crate::knowledge::scene::{self, Scene, SceneListItem};
use crate::knowledge::scene_entity;
use crate::knowledge::scene_history;

#[tauri::command]
pub fn create_scene(
    db: State<'_, Database>,
    chapter_id: String,
    title: String,
    summary: String,
) -> AppResult<Scene> {
    with_conn(&db, |c| scene::create(c, &chapter_id, &title, &summary))
}

#[tauri::command]
pub fn list_scenes(db: State<'_, Database>, chapter_id: String) -> AppResult<Vec<SceneListItem>> {
    with_conn(&db, |c| scene::list(c, &chapter_id))
}

#[tauri::command]
pub fn get_scene(db: State<'_, Database>, id: String) -> AppResult<Scene> {
    with_conn(&db, |c| scene::get(c, &id))
}

#[tauri::command]
pub fn update_scene_meta(
    db: State<'_, Database>,
    id: String,
    title: String,
    summary: String,
) -> AppResult<SceneListItem> {
    with_conn(&db, |c| scene::update_meta(c, &id, &title, &summary))
}

/// 本文の保存。更新時刻（UNIXミリ秒）を返す。
#[tauri::command]
pub fn save_scene_content(
    db: State<'_, Database>,
    id: String,
    content: String,
    content_text: String,
) -> AppResult<i64> {
    with_conn(&db, |c| {
        let updated_at = scene::save_content(c, &id, &content, &content_text)?;
        // 履歴の自動作成に失敗しても、本文の保存は成功として扱う（保存済みの本文を失わない）
        if let Err(e) = scene_history::auto_snapshot(c, &id) {
            eprintln!("履歴の自動作成に失敗しました: {e}");
        }
        Ok(updated_at)
    })
}

#[tauri::command]
pub fn delete_scene(db: State<'_, Database>, id: String) -> AppResult<()> {
    with_conn(&db, |c| scene::delete(c, &id))
}

/// 章内のシーンの並べ替え。
#[tauri::command]
pub fn reorder_scenes(
    db: State<'_, Database>,
    chapter_id: String,
    ordered_ids: Vec<String>,
) -> AppResult<Vec<SceneListItem>> {
    with_conn(&db, |c| scene::reorder(c, &chapter_id, &ordered_ids))
}

/// シーンを別の章の末尾へ移動する。
#[tauri::command]
pub fn move_scene(
    db: State<'_, Database>,
    id: String,
    chapter_id: String,
) -> AppResult<SceneListItem> {
    with_conn(&db, |c| scene::move_to_chapter(c, &id, &chapter_id))
}

#[tauri::command]
pub fn link_scene_entity(
    db: State<'_, Database>,
    scene_id: String,
    entity_id: String,
) -> AppResult<()> {
    with_conn(&db, |c| scene_entity::link(c, &scene_id, &entity_id))
}

#[tauri::command]
pub fn unlink_scene_entity(
    db: State<'_, Database>,
    scene_id: String,
    entity_id: String,
) -> AppResult<()> {
    with_conn(&db, |c| scene_entity::unlink(c, &scene_id, &entity_id))
}

#[tauri::command]
pub fn list_scene_entities(db: State<'_, Database>, scene_id: String) -> AppResult<Vec<Entity>> {
    with_conn(&db, |c| scene_entity::list_entities_of_scene(c, &scene_id))
}

#[tauri::command]
pub fn list_entity_scenes(
    db: State<'_, Database>,
    entity_id: String,
) -> AppResult<Vec<SceneListItem>> {
    with_conn(&db, |c| scene_entity::list_scenes_of_entity(c, &entity_id))
}
