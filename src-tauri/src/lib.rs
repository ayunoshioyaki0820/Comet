mod ai;
mod backup;
mod commands;
#[cfg(test)]
mod config_tests;
mod db;
mod error;
mod export;
mod knowledge;
mod paths;

use std::sync::Mutex;

use tauri::Manager;
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

/// DBを開き、前回の異常終了で残った実行履歴を整理する。
fn init_database(path: &std::path::Path) -> error::AppResult<rusqlite::Connection> {
    let conn = db::open(path)?;
    // 生成の途中でアプリが終了していた場合に、実行履歴を整理する
    ai::runs::mark_interrupted(&conn)?;
    Ok(conn)
}

/// DBを使えないときに、理由を表示して終了する。
/// ダイアログは待たずに表示し、閉じられたらプロセスを終了する（macOSではメインスレッドで待つと止まるため）。
fn report_startup_failure(app: &tauri::AppHandle, path: &std::path::Path, error: &error::AppError) {
    eprintln!("データベースを開けませんでした: {error}");
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
    let message = format!(
        "データベースを開けなかったため、Cometを起動できません。\n\n{error}\n\nデータファイル：{}\n\nファイルは削除せず、コピーを取ってから対処してください。",
        path.display()
    );
    app.dialog()
        .message(message)
        .title("Comet")
        .kind(MessageDialogKind::Error)
        .show(|_| std::process::exit(1));
}

/// 復元の結果を知らせる。
fn report_restore_outcome(app: &tauri::AppHandle, outcome: &backup::RestoreOutcome) {
    let (kind, message) = match outcome {
        backup::RestoreOutcome::Restored => (
            MessageDialogKind::Info,
            "バックアップから復元しました。復元前のデータは、データフォルダの backups に保管してあります。".to_string(),
        ),
        backup::RestoreOutcome::Failed(reason) => (
            MessageDialogKind::Warning,
            format!("バックアップからの復元に失敗したため、これまでのデータのまま起動しました。\n\n{reason}"),
        ),
    };
    app.dialog()
        .message(message)
        .title("Comet")
        .kind(kind)
        .show(|_| {});
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let data_dir = paths::data_dir(app.handle())?;
            std::fs::create_dir_all(&data_dir)?;
            // APIキーは、バックアップに混ざらないよう、DBとは別のファイルから読み込む
            ai::secrets::init(&data_dir);
            let db_path = data_dir.join("comet.db");
            let now = knowledge::common::now_ms();
            // 前回予約された復元は、DBを開く前に適用する
            let restore = backup::apply_pending_restore(&data_dir, now);
            // 古い形式のDBは、更新（マイグレーション）の前に保管する
            if let Err(e) = backup::backup_before_migration(&data_dir, &db_path, now) {
                eprintln!("更新前のバックアップを作れませんでした: {e}");
            }
            let conn = match init_database(&db_path) {
                Ok(conn) => conn,
                Err(e) => {
                    // DBが使えないと何もできないので、理由を表示して終了する
                    report_startup_failure(app.handle(), &db_path, &e);
                    return Ok(());
                }
            };
            // 起動時のバックアップ（失敗しても起動は続ける）
            if let Err(e) = backup::startup_backup(&conn, &data_dir, now) {
                eprintln!("起動時のバックアップを作れませんでした: {e}");
            }
            app.manage(db::Database(Mutex::new(conn)));
            app.manage(ai::chat::ActiveRuns::default());
            if let Some(outcome) = &restore {
                report_restore_outcome(app.handle(), outcome);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // projects
            commands::projects::create_project,
            commands::projects::list_projects,
            commands::projects::rename_project,
            commands::projects::delete_project,
            // chapters
            commands::chapters::create_chapter,
            commands::chapters::list_chapters,
            commands::chapters::update_chapter,
            commands::chapters::delete_chapter,
            commands::chapters::reorder_chapters,
            // scenes
            commands::scenes::create_scene,
            commands::scenes::list_scenes,
            commands::scenes::get_scene,
            commands::scenes::update_scene_meta,
            commands::scenes::save_scene_content,
            commands::scenes::delete_scene,
            commands::scenes::reorder_scenes,
            commands::scenes::move_scene,
            commands::scenes::link_scene_entity,
            commands::scenes::unlink_scene_entity,
            commands::scenes::list_scene_entities,
            commands::scenes::list_entity_scenes,
            // history
            commands::history::create_scene_snapshot,
            commands::history::list_scene_snapshots,
            commands::history::get_scene_snapshot,
            commands::history::restore_scene_snapshot,
            commands::history::create_entity_snapshot,
            commands::history::list_entity_snapshots,
            commands::history::get_entity_snapshot,
            commands::history::restore_entity_snapshot,
            commands::history::list_idea_events,
            commands::history::list_history,
            // entities
            commands::entities::create_entity,
            commands::entities::list_entities,
            commands::entities::get_entity,
            commands::entities::update_entity,
            commands::entities::delete_entity,
            // relations
            commands::relations::create_relation,
            commands::relations::list_relations,
            commands::relations::list_entity_relations,
            commands::relations::update_relation,
            commands::relations::delete_relation,
            // ideas
            commands::ideas::create_idea,
            commands::ideas::list_ideas,
            commands::ideas::list_idea_categories,
            commands::ideas::get_idea,
            commands::ideas::update_idea,
            commands::ideas::set_idea_status,
            commands::ideas::delete_idea,
            // search
            commands::search::search_project,
            // export
            commands::export::export_markdown_file,
            // backup
            commands::backup::create_backup,
            commands::backup::list_backups,
            commands::backup::prepare_restore,
            commands::backup::get_restore_pending,
            commands::backup::cancel_restore,
            // storage
            commands::storage::get_storage_usage,
            commands::storage::preview_history_cleanup,
            commands::storage::run_history_cleanup,
            // ai
            commands::ai::ai_status,
            commands::ai::ai_list_models,
            commands::ai::ai_get_settings,
            commands::ai::ai_save_settings,
            commands::ai::ai_save_provider,
            commands::ai::ai_set_api_key,
            commands::ai::ai_clear_api_key,
            commands::ai::ai_chat,
            commands::ai::ai_cancel,
            commands::ai::ai_expand_ideas,
            commands::ai::ai_list_runs,
            commands::ai::ai_probe_decision,
            commands::ai::ai_list_capabilities,
            commands::ai::ai_decide,
            commands::ai::ai_get_decision_config,
            commands::ai::ai_save_decision_config,
            commands::ai::ai_evaluate_decision,
        ])
        .run(tauri::generate_context!())
        .expect("Cometの起動に失敗しました");
}
