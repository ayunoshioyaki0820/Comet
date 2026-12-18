use tauri::State;

use super::with_conn;
use crate::db::Database;
use crate::error::AppResult;
use crate::knowledge::entity_history::{
    self, EntityRestoreOutcome, EntitySnapshot, EntitySnapshotItem,
};
use crate::knowledge::history_log::{self, HistoryPage, HistorySource};
use crate::knowledge::idea_event::{self, IdeaEvent};
use crate::knowledge::scene_history::{self, RestoreOutcome, SceneSnapshot, SceneSnapshotItem};

// ---- シーン本文 ----

/// 現在の本文を手動の履歴として残す。`label`（メモ）は省略できる。
#[tauri::command]
pub fn create_scene_snapshot(
    db: State<'_, Database>,
    scene_id: String,
    label: Option<String>,
) -> AppResult<SceneSnapshotItem> {
    let label = label.unwrap_or_default();
    with_conn(&db, |c| scene_history::create_manual(c, &scene_id, &label))
}

/// シーンの履歴の一覧（新しい順、本文は含まない）。
#[tauri::command]
pub fn list_scene_snapshots(
    db: State<'_, Database>,
    scene_id: String,
) -> AppResult<Vec<SceneSnapshotItem>> {
    with_conn(&db, |c| scene_history::list(c, &scene_id))
}

/// 履歴1件（本文つき）。
#[tauri::command]
pub fn get_scene_snapshot(db: State<'_, Database>, id: String) -> AppResult<SceneSnapshot> {
    with_conn(&db, |c| scene_history::get(c, &id))
}

/// 履歴の本文をシーンに戻す。戻す前の本文も履歴に残る。利用者が明示的に実行したときだけ呼ぶこと。
#[tauri::command]
pub fn restore_scene_snapshot(db: State<'_, Database>, id: String) -> AppResult<RestoreOutcome> {
    with_conn(&db, |c| scene_history::restore(c, &id))
}

// ---- 設定（人物・場所・組織・世界設定） ----

/// 現在の内容を手動の履歴として残す。`label`（メモ）は省略できる。
#[tauri::command]
pub fn create_entity_snapshot(
    db: State<'_, Database>,
    entity_id: String,
    label: Option<String>,
) -> AppResult<EntitySnapshotItem> {
    let label = label.unwrap_or_default();
    with_conn(&db, |c| entity_history::create_manual(c, &entity_id, &label))
}

/// 設定の履歴の一覧（新しい順、概要・属性は含まない）。
#[tauri::command]
pub fn list_entity_snapshots(
    db: State<'_, Database>,
    entity_id: String,
) -> AppResult<Vec<EntitySnapshotItem>> {
    with_conn(&db, |c| entity_history::list(c, &entity_id))
}

/// 履歴1件（名前・概要・属性つき）。
#[tauri::command]
pub fn get_entity_snapshot(db: State<'_, Database>, id: String) -> AppResult<EntitySnapshot> {
    with_conn(&db, |c| entity_history::get(c, &id))
}

/// 履歴の名前・概要・属性を設定に戻す（種類は変わらない）。戻す前の内容も履歴に残る。
/// 利用者が明示的に実行したときだけ呼ぶこと。
#[tauri::command]
pub fn restore_entity_snapshot(
    db: State<'_, Database>,
    id: String,
) -> AppResult<EntityRestoreOutcome> {
    with_conn(&db, |c| entity_history::restore(c, &id))
}

// ---- アイデア ----

/// アイデアの変遷（作成・状態変更・編集。新しい順）。記録はアイデアの作成・更新・状態変更と同時に自動で行われる。
#[tauri::command]
pub fn list_idea_events(db: State<'_, Database>, idea_id: String) -> AppResult<Vec<IdeaEvent>> {
    with_conn(&db, |c| idea_event::list(c, &idea_id))
}

// ---- 作品全体 ----

/// 作品全体の履歴（シーン本文・設定・アイデアの変遷）を、新しい順の1本の時系列で返す。
/// `sources` を省略するとすべての種類。`limit` は既定50（最大200）、`offset` は既定0。
#[tauri::command]
pub fn list_history(
    db: State<'_, Database>,
    project_id: String,
    sources: Option<Vec<HistorySource>>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> AppResult<HistoryPage> {
    let sources = sources.unwrap_or_default();
    with_conn(&db, |c| {
        history_log::list(
            c,
            &project_id,
            &sources,
            limit.unwrap_or(history_log::DEFAULT_LIMIT),
            offset.unwrap_or(0),
        )
    })
}
