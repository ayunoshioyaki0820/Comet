//! HISTORY：シーン本文のスナップショット（保存・一覧・取得・復元・保持ルール）。
//!
//! 履歴は「その時点の本文」を丸ごと保存する。自動の履歴は、本文の保存直後に
//! 「前回の履歴から一定時間がたち、かつ本文が変わっている」ときだけ作る。
//! 復元は利用者が明示的に実行したときだけ行い、復元の直前の状態も必ず履歴に残す。

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;

use super::common::{new_id, now_ms, validate_text};
use super::scene::{self, Scene};
use crate::error::{AppError, AppResult};

/// 自動の履歴を作る最短の間隔（前回の履歴から）。
pub const AUTO_INTERVAL_MS: i64 = 5 * 60 * 1000;
/// 1シーンあたり保持する自動の履歴の件数。超えた分は古いものから削除する（手動・復元前は削除しない）。
pub const MAX_AUTO_SNAPSHOTS: usize = 50;
/// 手動の履歴につけるメモの最大文字数。
pub const MAX_LABEL_CHARS: usize = 100;
/// 復元の直前の状態につけるメモ。
pub(crate) const BEFORE_RESTORE_LABEL: &str = "復元前の状態";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SnapshotKind {
    Auto,
    Manual,
    BeforeRestore,
}

impl SnapshotKind {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            SnapshotKind::Auto => "auto",
            SnapshotKind::Manual => "manual",
            SnapshotKind::BeforeRestore => "before_restore",
        }
    }

    pub(crate) fn parse(raw: &str) -> Option<Self> {
        match raw {
            "auto" => Some(SnapshotKind::Auto),
            "manual" => Some(SnapshotKind::Manual),
            "before_restore" => Some(SnapshotKind::BeforeRestore),
            _ => None,
        }
    }
}

/// 一覧用（本文を含まない）。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneSnapshotItem {
    pub id: String,
    pub scene_id: String,
    pub kind: SnapshotKind,
    pub label: String,
    /// 保存した時点のシーンタイトル（表示用。復元では戻さない）。
    pub title: String,
    pub char_count: i64,
    pub created_at: i64,
}

/// 本文つき。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneSnapshot {
    pub id: String,
    pub scene_id: String,
    pub kind: SnapshotKind,
    pub label: String,
    pub title: String,
    /// Tiptap JSON。
    pub content: String,
    /// プレーンテキスト（確認・比較表示用）。
    pub content_text: String,
    pub char_count: i64,
    pub created_at: i64,
}

/// 復元の結果。復元後のシーンと、復元の直前に残した履歴（すでに同じ内容だったときは None）。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreOutcome {
    pub scene: Scene,
    pub backup: Option<SceneSnapshotItem>,
}

/// 履歴の種類列（列番号 2）を読む。シーンと設定の履歴で共通。
pub(crate) fn parse_kind(raw: &str) -> rusqlite::Result<SnapshotKind> {
    SnapshotKind::parse(raw).ok_or_else(|| {
        rusqlite::Error::FromSqlConversionFailure(
            2,
            rusqlite::types::Type::Text,
            format!("不明な履歴の種類です: {raw}").into(),
        )
    })
}

const ITEM_COLS: &str = "id, scene_id, kind, label, title, char_count, created_at";
const FULL_COLS: &str =
    "id, scene_id, kind, label, title, content, content_text, char_count, created_at";

fn item_from_row(row: &Row<'_>) -> rusqlite::Result<SceneSnapshotItem> {
    let kind: String = row.get(2)?;
    Ok(SceneSnapshotItem {
        id: row.get(0)?,
        scene_id: row.get(1)?,
        kind: parse_kind(&kind)?,
        label: row.get(3)?,
        title: row.get(4)?,
        char_count: row.get(5)?,
        created_at: row.get(6)?,
    })
}

fn full_from_row(row: &Row<'_>) -> rusqlite::Result<SceneSnapshot> {
    let kind: String = row.get(2)?;
    Ok(SceneSnapshot {
        id: row.get(0)?,
        scene_id: row.get(1)?,
        kind: parse_kind(&kind)?,
        label: row.get(3)?,
        title: row.get(4)?,
        content: row.get(5)?,
        content_text: row.get(6)?,
        char_count: row.get(7)?,
        created_at: row.get(8)?,
    })
}

/// 本文の文字数（改行を除く。シーン一覧の文字数と同じ数え方）。
fn count_chars(content_text: &str) -> i64 {
    content_text.chars().filter(|c| *c != '\n').count() as i64
}

fn not_found() -> AppError {
    AppError::NotFound("履歴が見つかりません。".into())
}

/// 手動のメモの検証。前後の空白は除き、改行は使えない。
pub(crate) fn validate_label(label: &str) -> AppResult<String> {
    let label = validate_text("メモ", label.trim(), MAX_LABEL_CHARS)?;
    if label.contains(['\r', '\n']) {
        return Err(AppError::Validation("メモに改行は使えません。".into()));
    }
    Ok(label)
}

/// シーンの現在の本文を、指定の種類・時刻で履歴として保存する。
fn insert(
    conn: &Connection,
    scene: &Scene,
    kind: SnapshotKind,
    label: &str,
    now: i64,
) -> AppResult<SceneSnapshotItem> {
    let item = SceneSnapshotItem {
        id: new_id(),
        scene_id: scene.id.clone(),
        kind,
        label: label.to_string(),
        title: scene.title.clone(),
        char_count: count_chars(&scene.content_text),
        created_at: now,
    };
    conn.execute(
        "INSERT INTO scene_snapshots
            (id, project_id, scene_id, kind, label, title, content, content_text, char_count, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            item.id,
            scene.project_id,
            item.scene_id,
            kind.as_str(),
            item.label,
            item.title,
            scene.content,
            scene.content_text,
            item.char_count,
            item.created_at
        ],
    )?;
    Ok(item)
}

/// 自動の履歴を、直近 `MAX_AUTO_SNAPSHOTS` 件だけ残して削除する（手動・復元前は対象外）。
fn prune_auto(conn: &Connection, scene_id: &str) -> AppResult<()> {
    conn.execute(
        "DELETE FROM scene_snapshots
         WHERE scene_id = ?1 AND kind = 'auto'
           AND id NOT IN (
               SELECT id FROM scene_snapshots
               WHERE scene_id = ?1 AND kind = 'auto'
               ORDER BY created_at DESC, id DESC
               LIMIT ?2
           )",
        params![scene_id, MAX_AUTO_SNAPSHOTS as i64],
    )?;
    Ok(())
}

/// 現在の本文を手動の履歴として残す。メモは任意（前後の空白は除く）。内容が直前と同じでも、利用者の操作なので作る。
pub fn create_manual(conn: &Connection, scene_id: &str, label: &str) -> AppResult<SceneSnapshotItem> {
    let label = validate_label(label)?;
    let scene = scene::get(conn, scene_id)?;
    insert(conn, &scene, SnapshotKind::Manual, &label, now_ms())
}

/// 本文の保存直後に呼ぶ。前回の履歴（種類を問わない）から `AUTO_INTERVAL_MS` 以上たち、
/// かつ本文が最新の履歴と違うときだけ、自動の履歴を作る。未編集（空）の本文は作らない。
pub fn auto_snapshot(conn: &Connection, scene_id: &str) -> AppResult<Option<SceneSnapshotItem>> {
    auto_snapshot_at(conn, scene_id, now_ms())
}

fn auto_snapshot_at(
    conn: &Connection,
    scene_id: &str,
    now: i64,
) -> AppResult<Option<SceneSnapshotItem>> {
    let latest: Option<(String, i64)> = conn
        .query_row(
            "SELECT id, created_at FROM scene_snapshots
             WHERE scene_id = ?1 ORDER BY created_at DESC, id DESC LIMIT 1",
            [scene_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;

    // 保存のたびに呼ばれるので、間隔が足りない場合は本文を読まずに終える
    if let Some((_, at)) = &latest {
        if now - at < AUTO_INTERVAL_MS {
            return Ok(None);
        }
    }

    let scene = scene::get(conn, scene_id)?;
    if scene.content.is_empty() {
        return Ok(None);
    }
    if let Some((latest_id, _)) = &latest {
        let same: bool = conn.query_row(
            "SELECT content = ?2 FROM scene_snapshots WHERE id = ?1",
            params![latest_id, scene.content],
            |r| r.get(0),
        )?;
        if same {
            return Ok(None);
        }
    }

    let item = insert(conn, &scene, SnapshotKind::Auto, "", now)?;
    prune_auto(conn, scene_id)?;
    Ok(Some(item))
}

/// シーンの履歴（新しい順）。
pub fn list(conn: &Connection, scene_id: &str) -> AppResult<Vec<SceneSnapshotItem>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {ITEM_COLS} FROM scene_snapshots WHERE scene_id = ?1
         ORDER BY created_at DESC, id DESC"
    ))?;
    let rows = stmt.query_map([scene_id], item_from_row)?;
    let items = rows.collect::<Result<Vec<_>, _>>()?;
    Ok(items)
}

pub fn get(conn: &Connection, id: &str) -> AppResult<SceneSnapshot> {
    conn.query_row(
        &format!("SELECT {FULL_COLS} FROM scene_snapshots WHERE id = ?1"),
        [id],
        full_from_row,
    )
    .optional()?
    .ok_or_else(not_found)
}

/// 履歴の本文をシーンに戻す（タイトル・概要は変えない）。
/// 戻す前の本文は「復元前の状態」として履歴に残す（すでに同じ内容なら残さない）。
/// 履歴の保存と本文の更新は1つのトランザクションで行い、途中で失敗したら何も変わらない。
pub fn restore(conn: &Connection, snapshot_id: &str) -> AppResult<RestoreOutcome> {
    let snapshot = get(conn, snapshot_id)?;

    let tx = conn.unchecked_transaction()?;
    let current = scene::get(&tx, &snapshot.scene_id)?;
    let backup = if current.content == snapshot.content {
        None
    } else {
        Some(insert(
            &tx,
            &current,
            SnapshotKind::BeforeRestore,
            BEFORE_RESTORE_LABEL,
            now_ms(),
        )?)
    };
    scene::save_content(&tx, &snapshot.scene_id, &snapshot.content, &snapshot.content_text)?;
    tx.commit()?;

    let scene = scene::get(conn, &snapshot.scene_id)?;
    Ok(RestoreOutcome { scene, backup })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use crate::knowledge::{chapter, project};

    /// (project_id, scene_id)
    fn setup(conn: &Connection) -> (String, String) {
        let p = project::create(conn, "作品").unwrap();
        let c = chapter::create(conn, &p.id, "第一章", "").unwrap();
        let s = scene::create(conn, &c.id, "出発", "").unwrap();
        (p.id, s.id)
    }

    fn doc(n: usize) -> String {
        format!(r#"{{"type":"doc","n":{n}}}"#)
    }

    fn write(conn: &Connection, scene_id: &str, n: usize) {
        scene::save_content(conn, scene_id, &doc(n), &format!("本文{n}")).unwrap();
    }

    fn count(conn: &Connection, scene_id: &str, kind: SnapshotKind) -> usize {
        list(conn, scene_id)
            .unwrap()
            .iter()
            .filter(|s| s.kind == kind)
            .count()
    }

    #[test]
    fn manual_snapshot_keeps_current_content_and_label() {
        let conn = db::open_in_memory().unwrap();
        let (_, sid) = setup(&conn);
        scene::save_content(&conn, &sid, &doc(1), "朝\nが来た").unwrap();

        let item = create_manual(&conn, &sid, "  初稿  ").unwrap();
        assert_eq!(item.kind, SnapshotKind::Manual);
        assert_eq!(item.label, "初稿");
        assert_eq!(item.title, "出発");
        assert_eq!(item.char_count, 4);

        let full = get(&conn, &item.id).unwrap();
        assert_eq!(full.content, doc(1));
        assert_eq!(full.content_text, "朝\nが来た");
        assert_eq!(full.scene_id, sid);

        // 本文を変えても、履歴の内容は変わらない
        write(&conn, &sid, 2);
        assert_eq!(get(&conn, &item.id).unwrap().content, doc(1));
    }

    #[test]
    fn manual_snapshot_allows_empty_label_and_identical_content() {
        let conn = db::open_in_memory().unwrap();
        let (_, sid) = setup(&conn);
        write(&conn, &sid, 1);
        create_manual(&conn, &sid, "").unwrap();
        create_manual(&conn, &sid, "").unwrap();
        assert_eq!(count(&conn, &sid, SnapshotKind::Manual), 2);
    }

    #[test]
    fn manual_snapshot_validates_label_and_scene() {
        let conn = db::open_in_memory().unwrap();
        let (_, sid) = setup(&conn);

        let too_long = "あ".repeat(MAX_LABEL_CHARS + 1);
        for bad in [too_long.as_str(), "1行目\n2行目"] {
            assert!(matches!(
                create_manual(&conn, &sid, bad).unwrap_err(),
                AppError::Validation(_)
            ));
        }
        assert!(matches!(
            create_manual(&conn, "nope", "").unwrap_err(),
            AppError::NotFound(_)
        ));
        assert!(list(&conn, &sid).unwrap().is_empty(), "拒否時は作られない");
    }

    #[test]
    fn auto_snapshot_skips_unedited_scene() {
        let conn = db::open_in_memory().unwrap();
        let (_, sid) = setup(&conn);
        assert_eq!(auto_snapshot_at(&conn, &sid, now_ms()).unwrap(), None);
        assert!(list(&conn, &sid).unwrap().is_empty());
    }

    #[test]
    fn auto_snapshot_respects_interval() {
        let conn = db::open_in_memory().unwrap();
        let (_, sid) = setup(&conn);
        write(&conn, &sid, 0);
        let t0 = now_ms();

        // 履歴が1つも無ければ、最初の保存で作る
        let first = auto_snapshot_at(&conn, &sid, t0).unwrap().unwrap();
        assert_eq!(first.kind, SnapshotKind::Auto);
        assert_eq!(first.created_at, t0);

        write(&conn, &sid, 1);
        assert_eq!(auto_snapshot_at(&conn, &sid, t0 + AUTO_INTERVAL_MS - 1).unwrap(), None);
        assert!(auto_snapshot_at(&conn, &sid, t0 + AUTO_INTERVAL_MS).unwrap().is_some());
        assert_eq!(count(&conn, &sid, SnapshotKind::Auto), 2);
    }

    #[test]
    fn auto_snapshot_skips_unchanged_content() {
        let conn = db::open_in_memory().unwrap();
        let (_, sid) = setup(&conn);
        write(&conn, &sid, 0);
        let t0 = now_ms();
        assert!(auto_snapshot_at(&conn, &sid, t0).unwrap().is_some());

        // 時間がたっていても、本文が最新の履歴と同じなら作らない
        assert_eq!(auto_snapshot_at(&conn, &sid, t0 + 3 * AUTO_INTERVAL_MS).unwrap(), None);
        assert_eq!(count(&conn, &sid, SnapshotKind::Auto), 1);
    }

    #[test]
    fn auto_snapshot_counts_manual_snapshot_as_latest() {
        let conn = db::open_in_memory().unwrap();
        let (_, sid) = setup(&conn);
        write(&conn, &sid, 0);
        let manual = create_manual(&conn, &sid, "手動").unwrap();

        // 手動の直後（間隔内）は作らない
        write(&conn, &sid, 1);
        assert_eq!(auto_snapshot_at(&conn, &sid, manual.created_at + 1000).unwrap(), None);
        // 手動の本文と同じなら、時間がたっても作らない
        write(&conn, &sid, 0);
        assert_eq!(
            auto_snapshot_at(&conn, &sid, manual.created_at + 2 * AUTO_INTERVAL_MS).unwrap(),
            None
        );
        // 違う本文で、間隔がたてば作る
        write(&conn, &sid, 2);
        assert!(
            auto_snapshot_at(&conn, &sid, manual.created_at + 2 * AUTO_INTERVAL_MS)
                .unwrap()
                .is_some()
        );
    }

    #[test]
    fn auto_snapshots_are_pruned_but_manual_ones_are_kept() {
        let conn = db::open_in_memory().unwrap();
        let (_, sid) = setup(&conn);
        write(&conn, &sid, 0);
        create_manual(&conn, &sid, "大事な版").unwrap();
        let base = now_ms();

        let total = MAX_AUTO_SNAPSHOTS + 5;
        for i in 1..=total {
            write(&conn, &sid, i);
            let made = auto_snapshot_at(&conn, &sid, base + i as i64 * AUTO_INTERVAL_MS).unwrap();
            assert!(made.is_some(), "{i}回目で作られるべき");
        }

        assert_eq!(count(&conn, &sid, SnapshotKind::Auto), MAX_AUTO_SNAPSHOTS);
        assert_eq!(count(&conn, &sid, SnapshotKind::Manual), 1);

        let items = list(&conn, &sid).unwrap();
        // 新しい順。先頭が最新の自動、最も古い自動（1〜5回目）は消えている
        assert_eq!(get(&conn, &items[0].id).unwrap().content, doc(total));
        for old in 1..=5 {
            assert!(
                items.iter().all(|s| get(&conn, &s.id).unwrap().content != doc(old)),
                "{old}回目の自動の履歴は削除されているべき"
            );
        }
    }

    #[test]
    fn list_is_newest_first_and_scoped_to_scene() {
        let conn = db::open_in_memory().unwrap();
        let (project_id, sid) = setup(&conn);
        let chapter_id = scene::get(&conn, &sid).unwrap().chapter_id;
        let other = scene::create(&conn, &chapter_id, "別のシーン", "").unwrap();
        write(&conn, &sid, 1);
        write(&conn, &other.id, 9);

        let s = scene::get(&conn, &sid).unwrap();
        insert(&conn, &s, SnapshotKind::Manual, "古い", 1000).unwrap();
        insert(&conn, &s, SnapshotKind::Manual, "新しい", 2000).unwrap();
        create_manual(&conn, &other.id, "別").unwrap();

        let labels: Vec<_> = list(&conn, &sid).unwrap().into_iter().map(|i| i.label).collect();
        assert_eq!(labels, ["新しい", "古い"]);
        assert_eq!(list(&conn, &other.id).unwrap().len(), 1);
        assert_eq!(project_id, scene::get(&conn, &other.id).unwrap().project_id);
    }

    #[test]
    fn get_unknown_snapshot_is_not_found() {
        let conn = db::open_in_memory().unwrap();
        assert!(matches!(get(&conn, "nope").unwrap_err(), AppError::NotFound(_)));
    }

    #[test]
    fn restore_brings_back_content_and_keeps_previous_state() {
        let conn = db::open_in_memory().unwrap();
        let (_, sid) = setup(&conn);
        write(&conn, &sid, 1);
        let snap = create_manual(&conn, &sid, "A").unwrap();
        write(&conn, &sid, 2);
        scene::update_meta(&conn, &sid, "新しい題", "概要").unwrap();

        let outcome = restore(&conn, &snap.id).unwrap();

        // 本文は戻り、タイトル・概要は変わらない
        assert_eq!(outcome.scene.content, doc(1));
        assert_eq!(outcome.scene.content_text, "本文1");
        assert_eq!(outcome.scene.title, "新しい題");
        assert_eq!(outcome.scene.summary, "概要");
        assert_eq!(scene::get(&conn, &sid).unwrap().content, doc(1));

        // 復元前の本文が履歴に残る（その時点のタイトルで）
        let backup = outcome.backup.unwrap();
        assert_eq!(backup.kind, SnapshotKind::BeforeRestore);
        assert_eq!(backup.label, "復元前の状態");
        assert_eq!(backup.title, "新しい題");
        assert_eq!(get(&conn, &backup.id).unwrap().content, doc(2));
        assert_eq!(count(&conn, &sid, SnapshotKind::BeforeRestore), 1);

        // 復元を取り消すこともできる
        let undone = restore(&conn, &backup.id).unwrap();
        assert_eq!(undone.scene.content, doc(2));
    }

    #[test]
    fn restore_of_identical_content_adds_no_backup() {
        let conn = db::open_in_memory().unwrap();
        let (_, sid) = setup(&conn);
        write(&conn, &sid, 1);
        let snap = create_manual(&conn, &sid, "").unwrap();

        let outcome = restore(&conn, &snap.id).unwrap();
        assert_eq!(outcome.backup, None);
        assert_eq!(list(&conn, &sid).unwrap().len(), 1);
    }

    #[test]
    fn restore_updates_search_text() {
        let conn = db::open_in_memory().unwrap();
        let (project_id, sid) = setup(&conn);
        scene::save_content(&conn, &sid, &doc(1), "朝の光の中で村を出た").unwrap();
        let snap = create_manual(&conn, &sid, "").unwrap();
        scene::save_content(&conn, &sid, &doc(2), "夜の森で迷子になった").unwrap();

        restore(&conn, &snap.id).unwrap();

        let hits = crate::knowledge::search::search(&conn, &project_id, "朝の光", None).unwrap();
        assert!(hits.iter().any(|h| h.ref_id == sid));
        let gone = crate::knowledge::search::search(&conn, &project_id, "夜の森", None).unwrap();
        assert!(!gone.iter().any(|h| h.ref_id == sid));
    }

    #[test]
    fn restore_unknown_snapshot_is_not_found() {
        let conn = db::open_in_memory().unwrap();
        assert!(matches!(restore(&conn, "nope").unwrap_err(), AppError::NotFound(_)));
    }

    #[test]
    fn deleting_scene_or_project_deletes_snapshots() {
        let conn = db::open_in_memory().unwrap();
        let (project_id, sid) = setup(&conn);
        write(&conn, &sid, 1);
        create_manual(&conn, &sid, "").unwrap();

        scene::delete(&conn, &sid).unwrap();
        let after_scene: i64 = conn
            .query_row("SELECT COUNT(*) FROM scene_snapshots", [], |r| r.get(0))
            .unwrap();
        assert_eq!(after_scene, 0);

        let (_, sid2) = {
            let c = chapter::create(&conn, &project_id, "第二章", "").unwrap();
            let s = scene::create(&conn, &c.id, "別", "").unwrap();
            (c.id, s.id)
        };
        write(&conn, &sid2, 1);
        create_manual(&conn, &sid2, "").unwrap();
        project::delete(&conn, &project_id).unwrap();
        let after_project: i64 = conn
            .query_row("SELECT COUNT(*) FROM scene_snapshots", [], |r| r.get(0))
            .unwrap();
        assert_eq!(after_project, 0);
    }

    #[test]
    fn snapshot_kind_round_trips_and_serializes_in_snake_case() {
        for kind in [SnapshotKind::Auto, SnapshotKind::Manual, SnapshotKind::BeforeRestore] {
            assert_eq!(SnapshotKind::parse(kind.as_str()), Some(kind));
        }
        assert_eq!(SnapshotKind::parse("other"), None);
        assert_eq!(
            serde_json::to_string(&SnapshotKind::BeforeRestore).unwrap(),
            "\"before_restore\""
        );
    }

    #[test]
    fn near_limit_content_can_be_snapshotted_and_restored_exactly() {
        let conn = db::open_in_memory().unwrap();
        let (_, sid) = setup(&conn);
        let big_json = format!(r#"{{"type":"doc","pad":"{}"}}"#, "a".repeat(4_000_000));
        let big_text = "あ".repeat(1_000_000);
        scene::save_content(&conn, &sid, &big_json, &big_text).unwrap();

        let snap = create_manual(&conn, &sid, "長編の版").unwrap();
        assert_eq!(snap.char_count, 1_000_000);

        // 一覧は本文を運ばない（サイズに依存せず軽い）
        let listed = serde_json::to_string(&list(&conn, &sid).unwrap()).unwrap();
        assert!(listed.len() < 2_000, "{}", listed.len());

        write(&conn, &sid, 1);
        let outcome = restore(&conn, &snap.id).unwrap();
        assert_eq!(outcome.scene.content, big_json);
        assert_eq!(outcome.scene.content_text, big_text);

        // 復元前の（小さい）本文も、履歴に残っている
        let backup = outcome.backup.unwrap();
        assert_eq!(get(&conn, &backup.id).unwrap().content, doc(1));
        assert_eq!(get(&conn, &snap.id).unwrap().content, big_json);
    }
}
