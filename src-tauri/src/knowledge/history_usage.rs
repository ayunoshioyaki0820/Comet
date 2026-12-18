//! 履歴（シーン・設定のスナップショット）の容量の集計と、古い自動履歴の整理。
//!
//! 整理は、利用者が日数を決めて実行したときだけ行う（自動では消さない）。
//! - 消すのは **自動（auto）の履歴だけ**。手動・復元前の履歴は、どんなに古くても消さない。
//! - さらに、各シーン・各設定の「最新の自動履歴」1件は、古くても残す
//!   （自動履歴が1件もなくなるシーン・設定を作らない）。
//! - 対象の件数と容量は、実行前に `preview_cleanup` で確認できる。

use rusqlite::Connection;
use serde::Serialize;

use super::common::now_ms;
use crate::error::{AppError, AppResult};

const DAY_MS: i64 = 86_400_000;
/// 整理の日数に指定できる最大値（約10年）。
pub const MAX_DAYS: i64 = 3650;
/// 集計に含める履歴の種類（この順で返す）。
const KINDS: [&str; 3] = ["auto", "manual", "before_restore"];

/// 履歴1件あたりの容量（バイト）の数え方。本文・タイトル・メモなど、履歴が持つ文字列の合計。
const SCENE_BYTES: &str = "length(CAST(s.content AS BLOB)) + length(CAST(s.content_text AS BLOB)) \
     + length(CAST(s.title AS BLOB)) + length(CAST(s.label AS BLOB))";
const ENTITY_BYTES: &str = "length(CAST(s.name AS BLOB)) + length(CAST(s.summary AS BLOB)) \
     + length(CAST(s.attributes AS BLOB)) + length(CAST(s.label AS BLOB))";

/// 整理で消してよい履歴：自動で、期限より古く、かつ「より新しい自動履歴が同じシーン・設定にある」もの。
/// 作成時刻が同じときは、id の大きい方を新しいものとして扱う。`?1` は期限（UNIXミリ秒）。
const SCENE_REMOVABLE: &str = "FROM scene_snapshots s \
     WHERE s.kind = 'auto' AND s.created_at < ?1 \
       AND EXISTS (SELECT 1 FROM scene_snapshots n \
                   WHERE n.scene_id = s.scene_id AND n.kind = 'auto' \
                     AND (n.created_at > s.created_at OR (n.created_at = s.created_at AND n.id > s.id)))";
const ENTITY_REMOVABLE: &str = "FROM entity_snapshots s \
     WHERE s.kind = 'auto' AND s.created_at < ?1 \
       AND EXISTS (SELECT 1 FROM entity_snapshots n \
                   WHERE n.entity_id = s.entity_id AND n.kind = 'auto' \
                     AND (n.created_at > s.created_at OR (n.created_at = s.created_at AND n.id > s.id)))";

/// 種類ごとの件数と容量。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KindUsage {
    /// "auto" | "manual" | "before_restore"
    pub kind: String,
    pub count: i64,
    pub bytes: i64,
}

/// 履歴が使っている容量。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryUsage {
    pub scene_snapshots: Vec<KindUsage>,
    pub entity_snapshots: Vec<KindUsage>,
    /// アイデアの変遷（本文は持たず、容量は小さい）の件数
    pub idea_event_count: i64,
}

/// 整理の対象（または、削除した）件数と容量。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanupSummary {
    pub scene_count: i64,
    pub entity_count: i64,
    pub bytes: i64,
}

fn kind_usage(conn: &Connection, table: &str, bytes_expr: &str) -> AppResult<Vec<KindUsage>> {
    let sql = format!(
        "SELECT s.kind, COUNT(*), COALESCE(SUM({bytes_expr}), 0) FROM {table} s GROUP BY s.kind"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?))
    })?;
    let found = rows.collect::<Result<Vec<_>, _>>()?;

    Ok(KINDS
        .iter()
        .map(|kind| {
            let (count, bytes) = found
                .iter()
                .find(|row| row.0 == *kind)
                .map(|row| (row.1, row.2))
                .unwrap_or((0, 0));
            KindUsage {
                kind: kind.to_string(),
                count,
                bytes,
            }
        })
        .collect())
}

/// 履歴が使っている容量を、種類（自動・手動・復元前）ごとに集計する。
pub fn usage(conn: &Connection) -> AppResult<HistoryUsage> {
    Ok(HistoryUsage {
        scene_snapshots: kind_usage(conn, "scene_snapshots", SCENE_BYTES)?,
        entity_snapshots: kind_usage(conn, "entity_snapshots", ENTITY_BYTES)?,
        idea_event_count: conn.query_row("SELECT COUNT(*) FROM idea_events", [], |r| r.get(0))?,
    })
}

/// 「N日より古い」の期限（UNIXミリ秒）。日数の範囲を検証する。
fn cutoff(older_than_days: i64, now: i64) -> AppResult<i64> {
    if !(1..=MAX_DAYS).contains(&older_than_days) {
        return Err(AppError::Validation(format!(
            "日数は1〜{MAX_DAYS}の範囲で指定してください。"
        )));
    }
    Ok(now - older_than_days * DAY_MS)
}

fn removable(conn: &Connection, removable_sql: &str, bytes_expr: &str, cutoff: i64) -> AppResult<(i64, i64)> {
    let sql = format!("SELECT COUNT(*), COALESCE(SUM({bytes_expr}), 0) {removable_sql}");
    Ok(conn.query_row(&sql, [cutoff], |r| Ok((r.get(0)?, r.get(1)?)))?)
}

fn summarize(conn: &Connection, cutoff: i64) -> AppResult<CleanupSummary> {
    let (scene_count, scene_bytes) = removable(conn, SCENE_REMOVABLE, SCENE_BYTES, cutoff)?;
    let (entity_count, entity_bytes) = removable(conn, ENTITY_REMOVABLE, ENTITY_BYTES, cutoff)?;
    Ok(CleanupSummary {
        scene_count,
        entity_count,
        bytes: scene_bytes + entity_bytes,
    })
}

/// 整理すると消える履歴の件数と容量（実際には消さない）。
pub fn preview_cleanup(conn: &Connection, older_than_days: i64) -> AppResult<CleanupSummary> {
    preview_cleanup_at(conn, older_than_days, now_ms())
}

fn preview_cleanup_at(conn: &Connection, older_than_days: i64, now: i64) -> AppResult<CleanupSummary> {
    summarize(conn, cutoff(older_than_days, now)?)
}

/// 古い自動履歴を削除する。実際に削除した件数と容量を返す。
/// 集計と削除は同じトランザクションで行うので、返す値は実際に消えたものと一致する。
pub fn cleanup(conn: &Connection, older_than_days: i64) -> AppResult<CleanupSummary> {
    cleanup_at(conn, older_than_days, now_ms())
}

fn cleanup_at(conn: &Connection, older_than_days: i64, now: i64) -> AppResult<CleanupSummary> {
    let cutoff = cutoff(older_than_days, now)?;
    let tx = conn.unchecked_transaction()?;
    let summary = summarize(&tx, cutoff)?;
    tx.execute(
        &format!("DELETE FROM scene_snapshots WHERE id IN (SELECT s.id {SCENE_REMOVABLE})"),
        [cutoff],
    )?;
    tx.execute(
        &format!("DELETE FROM entity_snapshots WHERE id IN (SELECT s.id {ENTITY_REMOVABLE})"),
        [cutoff],
    )?;
    tx.commit()?;
    Ok(summary)
}

/// 削除で空いた領域を解放して、データファイルを小さくする（VACUUM）。
/// WALに残った分も書き戻して縮める（書き戻しは失敗しても、縮小自体には影響しないので無視する）。
pub fn compact(conn: &Connection) -> AppResult<()> {
    conn.execute_batch("VACUUM")?;
    let _ = conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use crate::knowledge::common::new_id;
    use crate::knowledge::entity::{self, EntityKind};
    use crate::knowledge::{chapter, project, scene};
    use serde_json::json;

    const NOW: i64 = 1_800_000_000_000;

    fn ago(days: i64) -> i64 {
        NOW - days * DAY_MS
    }

    /// (project_id, scene_id, entity_id)
    fn setup(conn: &Connection) -> (String, String, String) {
        let p = project::create(conn, "作品").unwrap();
        let ch = chapter::create(conn, &p.id, "章", "").unwrap();
        let s = scene::create(conn, &ch.id, "場面", "").unwrap();
        let e = entity::create(conn, &p.id, EntityKind::Character, "人物", "", &json!({})).unwrap();
        (p.id, s.id, e.id)
    }

    fn another_scene(conn: &Connection, project_id: &str) -> String {
        let ch = chapter::create(conn, project_id, "別の章", "").unwrap();
        scene::create(conn, &ch.id, "別の場面", "").unwrap().id
    }

    /// 1件の容量は、本文 n バイト + 本文テキスト 6バイト（「あい」）+ タイトル 1バイト = n + 7。
    fn scene_snapshot(conn: &Connection, project_id: &str, scene_id: &str, kind: &str, created_at: i64, n: usize) {
        conn.execute(
            "INSERT INTO scene_snapshots
                (id, project_id, scene_id, kind, label, title, content, content_text, char_count, created_at)
             VALUES (?1, ?2, ?3, ?4, '', 't', ?5, 'あい', 2, ?6)",
            rusqlite::params![new_id(), project_id, scene_id, kind, "a".repeat(n), created_at],
        )
        .unwrap();
    }

    /// 1件の容量は、名前 1 + 概要 1 + 属性 2（{}）= 4バイト。
    fn entity_snapshot(conn: &Connection, project_id: &str, entity_id: &str, kind: &str, created_at: i64) {
        conn.execute(
            "INSERT INTO entity_snapshots
                (id, project_id, entity_id, kind, label, name, summary, attributes, created_at)
             VALUES (?1, ?2, ?3, ?4, '', 'n', 's', '{}', ?5)",
            rusqlite::params![new_id(), project_id, entity_id, kind, created_at],
        )
        .unwrap();
    }

    fn scene_count(conn: &Connection, scene_id: &str, kind: &str) -> i64 {
        conn.query_row(
            "SELECT COUNT(*) FROM scene_snapshots WHERE scene_id = ?1 AND kind = ?2",
            [scene_id, kind],
            |r| r.get(0),
        )
        .unwrap()
    }

    fn entity_count(conn: &Connection, entity_id: &str, kind: &str) -> i64 {
        conn.query_row(
            "SELECT COUNT(*) FROM entity_snapshots WHERE entity_id = ?1 AND kind = ?2",
            [entity_id, kind],
            |r| r.get(0),
        )
        .unwrap()
    }

    #[test]
    fn usage_of_an_empty_db_is_all_zero_in_a_fixed_order() {
        let conn = db::open_in_memory().unwrap();

        let u = usage(&conn).unwrap();
        let kinds: Vec<&str> = u.scene_snapshots.iter().map(|k| k.kind.as_str()).collect();
        assert_eq!(kinds, ["auto", "manual", "before_restore"]);
        assert!(u.scene_snapshots.iter().all(|k| k.count == 0 && k.bytes == 0));
        assert!(u.entity_snapshots.iter().all(|k| k.count == 0 && k.bytes == 0));
        assert_eq!(u.idea_event_count, 0);
    }

    #[test]
    fn usage_counts_and_sizes_each_kind() {
        let conn = db::open_in_memory().unwrap();
        let (pid, sid, eid) = setup(&conn);
        scene_snapshot(&conn, &pid, &sid, "auto", ago(2), 100);
        scene_snapshot(&conn, &pid, &sid, "auto", ago(1), 100);
        scene_snapshot(&conn, &pid, &sid, "manual", ago(3), 50);
        entity_snapshot(&conn, &pid, &eid, "auto", ago(1));
        entity_snapshot(&conn, &pid, &eid, "before_restore", ago(1));

        let u = usage(&conn).unwrap();
        let scenes: Vec<(i64, i64)> = u.scene_snapshots.iter().map(|k| (k.count, k.bytes)).collect();
        assert_eq!(scenes, [(2, 214), (1, 57), (0, 0)]);
        let entities: Vec<(i64, i64)> = u.entity_snapshots.iter().map(|k| (k.count, k.bytes)).collect();
        assert_eq!(entities, [(1, 4), (0, 0), (1, 4)]);
    }

    #[test]
    fn multibyte_content_is_counted_in_bytes_not_characters() {
        let conn = db::open_in_memory().unwrap();
        let (pid, sid, _) = setup(&conn);
        conn.execute(
            "INSERT INTO scene_snapshots
                (id, project_id, scene_id, kind, label, title, content, content_text, char_count, created_at)
             VALUES (?1, ?2, ?3, 'manual', '', 't', 'あいう', '', 0, ?4)",
            rusqlite::params![new_id(), pid, sid, ago(1)],
        )
        .unwrap();

        let manual = &usage(&conn).unwrap().scene_snapshots[1];
        assert_eq!(manual.bytes, 9 + 1, "本文9バイト + タイトル1バイト");
    }

    #[test]
    fn cleanup_removes_only_old_auto_snapshots_and_keeps_the_newest_auto_of_each_item() {
        let conn = db::open_in_memory().unwrap();
        let (pid, scene_a, entity_a) = setup(&conn);
        let scene_b = another_scene(&conn, &pid);
        let scene_c = another_scene(&conn, &pid);

        // シーンA：期限（90日）より古い自動3件 + 新しい自動1件 + 古い手動・復元前
        for age in [200, 150, 100, 10] {
            scene_snapshot(&conn, &pid, &scene_a, "auto", ago(age), 100);
        }
        scene_snapshot(&conn, &pid, &scene_a, "manual", ago(300), 100);
        scene_snapshot(&conn, &pid, &scene_a, "before_restore", ago(250), 100);
        // シーンB：自動がすべて古い → 最新の1件（150日前）だけ残る
        for age in [200, 150] {
            scene_snapshot(&conn, &pid, &scene_b, "auto", ago(age), 100);
        }
        // シーンC：古い自動が1件だけ → 最新なので残る
        scene_snapshot(&conn, &pid, &scene_c, "auto", ago(400), 100);
        // 設定：古い自動2件 + 新しい自動1件
        for age in [300, 200, 5] {
            entity_snapshot(&conn, &pid, &entity_a, "auto", ago(age));
        }
        entity_snapshot(&conn, &pid, &entity_a, "manual", ago(400));

        let preview = preview_cleanup_at(&conn, 90, NOW).unwrap();
        assert_eq!(
            preview,
            CleanupSummary { scene_count: 4, entity_count: 2, bytes: 4 * 107 + 2 * 4 }
        );
        assert_eq!(scene_count(&conn, &scene_a, "auto"), 4, "確認だけでは消えない");

        let done = cleanup_at(&conn, 90, NOW).unwrap();
        assert_eq!(done, preview, "確認した内容と、実際に消えた内容が一致する");

        assert_eq!(scene_count(&conn, &scene_a, "auto"), 1);
        assert_eq!(scene_count(&conn, &scene_a, "manual"), 1, "手動は消えない");
        assert_eq!(scene_count(&conn, &scene_a, "before_restore"), 1, "復元前は消えない");
        assert_eq!(scene_count(&conn, &scene_b, "auto"), 1);
        assert_eq!(scene_count(&conn, &scene_c, "auto"), 1);
        assert_eq!(entity_count(&conn, &entity_a, "auto"), 1);
        assert_eq!(entity_count(&conn, &entity_a, "manual"), 1);

        // 残ったシーンBの1件は、新しい方（150日前）
        let kept: i64 = conn
            .query_row(
                "SELECT created_at FROM scene_snapshots WHERE scene_id = ?1",
                [&scene_b],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(kept, ago(150));

        // もう一度やっても、何も消えない
        assert_eq!(
            cleanup_at(&conn, 90, NOW).unwrap(),
            CleanupSummary { scene_count: 0, entity_count: 0, bytes: 0 }
        );
    }

    #[test]
    fn snapshots_made_exactly_at_the_cutoff_or_later_are_kept() {
        let conn = db::open_in_memory().unwrap();
        let (pid, sid, _) = setup(&conn);
        scene_snapshot(&conn, &pid, &sid, "auto", ago(90), 10); // ちょうど期限
        scene_snapshot(&conn, &pid, &sid, "auto", ago(30), 10);
        scene_snapshot(&conn, &pid, &sid, "auto", ago(1), 10);

        assert_eq!(cleanup_at(&conn, 90, NOW).unwrap().scene_count, 0);
        assert_eq!(scene_count(&conn, &sid, "auto"), 3);
    }

    #[test]
    fn exactly_one_survives_when_the_newest_auto_snapshots_share_a_timestamp() {
        let conn = db::open_in_memory().unwrap();
        let (pid, sid, _) = setup(&conn);
        scene_snapshot(&conn, &pid, &sid, "auto", ago(200), 10);
        scene_snapshot(&conn, &pid, &sid, "auto", ago(200), 10);

        assert_eq!(cleanup_at(&conn, 90, NOW).unwrap().scene_count, 1);
        assert_eq!(scene_count(&conn, &sid, "auto"), 1, "自動の履歴が0件にはならない");
    }

    #[test]
    fn cleanup_rejects_out_of_range_days_without_changing_anything() {
        let conn = db::open_in_memory().unwrap();
        let (pid, sid, _) = setup(&conn);
        scene_snapshot(&conn, &pid, &sid, "auto", ago(500), 10);
        scene_snapshot(&conn, &pid, &sid, "auto", ago(400), 10);

        for days in [0, -1, MAX_DAYS + 1] {
            assert!(matches!(cleanup_at(&conn, days, NOW).unwrap_err(), AppError::Validation(_)), "{days}");
            assert!(matches!(preview_cleanup_at(&conn, days, NOW).unwrap_err(), AppError::Validation(_)), "{days}");
        }
        assert_eq!(scene_count(&conn, &sid, "auto"), 2);
        assert_eq!(cleanup_at(&conn, 1, NOW).unwrap().scene_count, 1, "1日と最大値は有効");
        assert_eq!(cleanup_at(&conn, MAX_DAYS, NOW).unwrap().scene_count, 0);
    }

    #[test]
    fn deleting_a_scene_still_removes_its_snapshots_after_cleanup() {
        let conn = db::open_in_memory().unwrap();
        let (pid, sid, _) = setup(&conn);
        scene_snapshot(&conn, &pid, &sid, "auto", ago(200), 10);
        scene_snapshot(&conn, &pid, &sid, "auto", ago(100), 10);
        cleanup_at(&conn, 30, NOW).unwrap();

        scene::delete(&conn, &sid).unwrap();
        let left: i64 = conn
            .query_row("SELECT COUNT(*) FROM scene_snapshots", [], |r| r.get(0))
            .unwrap();
        assert_eq!(left, 0);
    }

    fn file_bytes(path: &std::path::Path) -> u64 {
        let size = |p: &std::path::Path| std::fs::metadata(p).map(|m| m.len()).unwrap_or(0);
        let mut wal = path.as_os_str().to_owned();
        wal.push("-wal");
        size(path) + size(std::path::Path::new(&wal))
    }

    #[test]
    fn compact_shrinks_the_database_file_after_cleanup() {
        let dir = std::env::temp_dir().join(format!("comet-usage-{}", new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("comet.db");
        let conn = db::open(&path).unwrap();
        let (pid, sid, _) = setup(&conn);

        // 古い自動履歴 300件（1件約20KB）+ 新しい1件
        let tx = conn.unchecked_transaction().unwrap();
        for i in 0..300 {
            scene_snapshot(&tx, &pid, &sid, "auto", ago(300) + i, 20_000);
        }
        scene_snapshot(&tx, &pid, &sid, "auto", ago(1), 20_000);
        tx.commit().unwrap();
        let _ = conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()));
        let before = file_bytes(&path);
        assert!(before > 5_000_000, "試験用のデータが十分に大きい（{before}バイト）");

        let done = cleanup_at(&conn, 90, NOW).unwrap();
        assert_eq!(done.scene_count, 300);
        compact(&conn).unwrap();

        let after = file_bytes(&path);
        assert!(after * 10 < before, "ファイルが小さくなっている（{before} → {after}）");
        assert_eq!(scene_count(&conn, &sid, "auto"), 1);

        // 縮小後も、データベースは壊れていない
        crate::db::check_integrity(&conn).unwrap();

        drop(conn);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn compact_keeps_search_and_ordering_working() {
        let conn = db::open_in_memory().unwrap();
        let (pid, sid, _) = setup(&conn);
        scene::save_content(&conn, &sid, r#"{"type":"doc"}"#, "朝の光の中で、アキラは村を出た。").unwrap();
        compact(&conn).unwrap();

        let hits = crate::knowledge::search::search(&conn, &pid, "アキラ", None).unwrap();
        assert!(hits.iter().any(|h| h.kind == "scene" && h.ref_id == sid));
    }
}
