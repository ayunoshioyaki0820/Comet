//! HISTORY：設定（人物・場所・組織・世界設定）のスナップショット。
//!
//! 仕組みは `scene_history` と同じ（自動・手動・復元前、自動分だけ件数を絞る、復元は明示的な操作のみ）。
//! 保存するのは名前・概要・属性。種類（kind）は変更できないので、履歴にも復元にも含めない。
//! 別名（aliases）は履歴の対象外：履歴にも保存せず、復元しても現在の別名はそのまま残る
//! （復元は `entity::update`＝別名を変えない更新を使う）。

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;
use serde_json::Value;

use super::common::{new_id, now_ms};
use super::entity::{self, Entity};
use super::scene_history::{
    parse_kind, validate_label, SnapshotKind, AUTO_INTERVAL_MS, BEFORE_RESTORE_LABEL,
    MAX_AUTO_SNAPSHOTS,
};
use crate::error::{AppError, AppResult};

/// 一覧用（概要・属性を含まない）。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntitySnapshotItem {
    pub id: String,
    pub entity_id: String,
    pub kind: SnapshotKind,
    pub label: String,
    /// 保存した時点の名前。
    pub name: String,
    pub created_at: i64,
}

/// 名前・概要・属性つき。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntitySnapshot {
    pub id: String,
    pub entity_id: String,
    pub kind: SnapshotKind,
    pub label: String,
    pub name: String,
    pub summary: String,
    pub attributes: Value,
    pub created_at: i64,
}

/// 復元の結果。復元後のEntityと、復元の直前に残した履歴（すでに同じ内容だったときは None）。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntityRestoreOutcome {
    pub entity: Entity,
    pub backup: Option<EntitySnapshotItem>,
}

const ITEM_COLS: &str = "id, entity_id, kind, label, name, created_at";
const FULL_COLS: &str = "id, entity_id, kind, label, name, summary, attributes, created_at";

fn item_from_row(row: &Row<'_>) -> rusqlite::Result<EntitySnapshotItem> {
    let kind: String = row.get(2)?;
    Ok(EntitySnapshotItem {
        id: row.get(0)?,
        entity_id: row.get(1)?,
        kind: parse_kind(&kind)?,
        label: row.get(3)?,
        name: row.get(4)?,
        created_at: row.get(5)?,
    })
}

fn full_from_row(row: &Row<'_>) -> rusqlite::Result<EntitySnapshot> {
    let kind: String = row.get(2)?;
    let attributes_str: String = row.get(6)?;
    let attributes = serde_json::from_str::<Value>(&attributes_str).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(6, rusqlite::types::Type::Text, e.to_string().into())
    })?;
    Ok(EntitySnapshot {
        id: row.get(0)?,
        entity_id: row.get(1)?,
        kind: parse_kind(&kind)?,
        label: row.get(3)?,
        name: row.get(4)?,
        summary: row.get(5)?,
        attributes,
        created_at: row.get(7)?,
    })
}

fn not_found() -> AppError {
    AppError::NotFound("履歴が見つかりません。".into())
}

fn attributes_json(entity: &Entity) -> AppResult<String> {
    serde_json::to_string(&entity.attributes).map_err(|e| AppError::Internal(e.to_string()))
}

/// Entityの現在の内容を、指定の種類・時刻で履歴として保存する。
fn insert(
    conn: &Connection,
    entity: &Entity,
    kind: SnapshotKind,
    label: &str,
    now: i64,
) -> AppResult<EntitySnapshotItem> {
    let item = EntitySnapshotItem {
        id: new_id(),
        entity_id: entity.id.clone(),
        kind,
        label: label.to_string(),
        name: entity.name.clone(),
        created_at: now,
    };
    conn.execute(
        "INSERT INTO entity_snapshots
            (id, project_id, entity_id, kind, label, name, summary, attributes, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            item.id,
            entity.project_id,
            item.entity_id,
            kind.as_str(),
            item.label,
            item.name,
            entity.summary,
            attributes_json(entity)?,
            item.created_at
        ],
    )?;
    Ok(item)
}

/// 自動の履歴を、直近 `MAX_AUTO_SNAPSHOTS` 件だけ残して削除する（手動・復元前は対象外）。
fn prune_auto(conn: &Connection, entity_id: &str) -> AppResult<()> {
    conn.execute(
        "DELETE FROM entity_snapshots
         WHERE entity_id = ?1 AND kind = 'auto'
           AND id NOT IN (
               SELECT id FROM entity_snapshots
               WHERE entity_id = ?1 AND kind = 'auto'
               ORDER BY created_at DESC, id DESC
               LIMIT ?2
           )",
        params![entity_id, MAX_AUTO_SNAPSHOTS as i64],
    )?;
    Ok(())
}

/// 現在の内容を手動の履歴として残す。メモは任意（前後の空白は除く）。内容が直前と同じでも、利用者の操作なので作る。
pub fn create_manual(conn: &Connection, entity_id: &str, label: &str) -> AppResult<EntitySnapshotItem> {
    let label = validate_label(label)?;
    let entity = entity::get(conn, entity_id)?;
    insert(conn, &entity, SnapshotKind::Manual, &label, now_ms())
}

/// 更新の保存直後に呼ぶ。前回の履歴（種類を問わない）から `AUTO_INTERVAL_MS` 以上たち、
/// かつ内容（名前・概要・属性）が最新の履歴と違うときだけ、自動の履歴を作る。
pub fn auto_snapshot(conn: &Connection, entity_id: &str) -> AppResult<Option<EntitySnapshotItem>> {
    auto_snapshot_at(conn, entity_id, now_ms())
}

fn auto_snapshot_at(
    conn: &Connection,
    entity_id: &str,
    now: i64,
) -> AppResult<Option<EntitySnapshotItem>> {
    let latest: Option<(String, i64)> = conn
        .query_row(
            "SELECT id, created_at FROM entity_snapshots
             WHERE entity_id = ?1 ORDER BY created_at DESC, id DESC LIMIT 1",
            [entity_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;

    // 更新のたびに呼ばれるので、間隔が足りない場合は内容を読まずに終える
    if let Some((_, at)) = &latest {
        if now - at < AUTO_INTERVAL_MS {
            return Ok(None);
        }
    }

    let entity = entity::get(conn, entity_id)?;
    if let Some((latest_id, _)) = &latest {
        let same: bool = conn.query_row(
            "SELECT name = ?2 AND summary = ?3 AND attributes = ?4
             FROM entity_snapshots WHERE id = ?1",
            params![latest_id, entity.name, entity.summary, attributes_json(&entity)?],
            |r| r.get(0),
        )?;
        if same {
            return Ok(None);
        }
    }

    let item = insert(conn, &entity, SnapshotKind::Auto, "", now)?;
    prune_auto(conn, entity_id)?;
    Ok(Some(item))
}

/// Entityの履歴（新しい順）。
pub fn list(conn: &Connection, entity_id: &str) -> AppResult<Vec<EntitySnapshotItem>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {ITEM_COLS} FROM entity_snapshots WHERE entity_id = ?1
         ORDER BY created_at DESC, id DESC"
    ))?;
    let rows = stmt.query_map([entity_id], item_from_row)?;
    let items = rows.collect::<Result<Vec<_>, _>>()?;
    Ok(items)
}

pub fn get(conn: &Connection, id: &str) -> AppResult<EntitySnapshot> {
    conn.query_row(
        &format!("SELECT {FULL_COLS} FROM entity_snapshots WHERE id = ?1"),
        [id],
        full_from_row,
    )
    .optional()?
    .ok_or_else(not_found)
}

/// 履歴の名前・概要・属性をEntityに戻す（種類は変えない）。
/// 戻す前の内容は「復元前の状態」として履歴に残す（すでに同じ内容なら残さない）。
/// 履歴の保存と更新は1つのトランザクションで行い、途中で失敗したら何も変わらない。
pub fn restore(conn: &Connection, snapshot_id: &str) -> AppResult<EntityRestoreOutcome> {
    let snapshot = get(conn, snapshot_id)?;

    let tx = conn.unchecked_transaction()?;
    let current = entity::get(&tx, &snapshot.entity_id)?;
    let unchanged = current.name == snapshot.name
        && current.summary == snapshot.summary
        && current.attributes == snapshot.attributes;
    let backup = if unchanged {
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
    entity::update(
        &tx,
        &snapshot.entity_id,
        &snapshot.name,
        &snapshot.summary,
        &snapshot.attributes,
    )?;
    tx.commit()?;

    let entity = entity::get(conn, &snapshot.entity_id)?;
    Ok(EntityRestoreOutcome { entity, backup })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use crate::knowledge::entity::EntityKind;
    use crate::knowledge::scene_history::MAX_LABEL_CHARS;
    use crate::knowledge::{project, search};
    use serde_json::json;

    /// (project_id, entity_id)
    fn setup(conn: &Connection) -> (String, String) {
        let p = project::create(conn, "作品").unwrap();
        let e = entity::create(conn, &p.id, EntityKind::Character, "アキラ", "主人公", &json!({}))
            .unwrap();
        (p.id, e.id)
    }

    fn write(conn: &Connection, entity_id: &str, n: usize) {
        entity::update(
            conn,
            entity_id,
            &format!("名{n}"),
            &format!("概要{n}"),
            &json!({ "n": n }),
        )
        .unwrap();
    }

    fn count(conn: &Connection, entity_id: &str, kind: SnapshotKind) -> usize {
        list(conn, entity_id)
            .unwrap()
            .iter()
            .filter(|s| s.kind == kind)
            .count()
    }

    #[test]
    fn manual_snapshot_keeps_name_summary_attributes_and_label() {
        let conn = db::open_in_memory().unwrap();
        let (_, eid) = setup(&conn);

        let mut attrs = serde_json::Map::new();
        attrs.insert("性格".into(), json!("穏やか"));
        attrs.insert("年齢".into(), json!("17"));
        attrs.insert("口調".into(), json!("丁寧"));
        entity::update(&conn, &eid, "アキラ", "剣士の少年", &Value::Object(attrs)).unwrap();

        let item = create_manual(&conn, &eid, "  初期設定  ").unwrap();
        assert_eq!(item.kind, SnapshotKind::Manual);
        assert_eq!(item.label, "初期設定");
        assert_eq!(item.name, "アキラ");

        let full = get(&conn, &item.id).unwrap();
        assert_eq!(full.summary, "剣士の少年");
        let keys: Vec<String> = full.attributes.as_object().unwrap().keys().cloned().collect();
        assert_eq!(keys, ["性格", "年齢", "口調"], "属性の順番が保たれる");

        // 編集しても、履歴の内容は変わらない
        write(&conn, &eid, 1);
        assert_eq!(get(&conn, &item.id).unwrap().summary, "剣士の少年");
    }

    #[test]
    fn manual_snapshot_validates_label_and_entity() {
        let conn = db::open_in_memory().unwrap();
        let (_, eid) = setup(&conn);

        let too_long = "あ".repeat(MAX_LABEL_CHARS + 1);
        for bad in [too_long.as_str(), "1行目\n2行目"] {
            assert!(matches!(
                create_manual(&conn, &eid, bad).unwrap_err(),
                AppError::Validation(_)
            ));
        }
        assert!(matches!(
            create_manual(&conn, "nope", "").unwrap_err(),
            AppError::NotFound(_)
        ));
        assert!(list(&conn, &eid).unwrap().is_empty(), "拒否時は作られない");
    }

    #[test]
    fn manual_snapshot_allows_empty_label_and_identical_content() {
        let conn = db::open_in_memory().unwrap();
        let (_, eid) = setup(&conn);
        create_manual(&conn, &eid, "").unwrap();
        create_manual(&conn, &eid, "").unwrap();
        assert_eq!(count(&conn, &eid, SnapshotKind::Manual), 2);
    }

    #[test]
    fn auto_snapshot_respects_interval() {
        let conn = db::open_in_memory().unwrap();
        let (_, eid) = setup(&conn);
        write(&conn, &eid, 0);
        let t0 = now_ms();

        // 履歴が1つも無ければ、最初の更新で作る
        let first = auto_snapshot_at(&conn, &eid, t0).unwrap().unwrap();
        assert_eq!(first.kind, SnapshotKind::Auto);
        assert_eq!(first.created_at, t0);

        write(&conn, &eid, 1);
        assert_eq!(auto_snapshot_at(&conn, &eid, t0 + AUTO_INTERVAL_MS - 1).unwrap(), None);
        assert!(auto_snapshot_at(&conn, &eid, t0 + AUTO_INTERVAL_MS).unwrap().is_some());
        assert_eq!(count(&conn, &eid, SnapshotKind::Auto), 2);
    }

    #[test]
    fn auto_snapshot_skips_unchanged_content() {
        let conn = db::open_in_memory().unwrap();
        let (_, eid) = setup(&conn);
        write(&conn, &eid, 0);
        let t0 = now_ms();
        assert!(auto_snapshot_at(&conn, &eid, t0).unwrap().is_some());

        // 時間がたっていても、内容が最新の履歴と同じなら作らない
        assert_eq!(auto_snapshot_at(&conn, &eid, t0 + 3 * AUTO_INTERVAL_MS).unwrap(), None);
        assert_eq!(count(&conn, &eid, SnapshotKind::Auto), 1);

        // 概要だけ・属性だけが変わっても、変化として扱う
        entity::update(&conn, &eid, "名0", "概要0（改）", &json!({ "n": 0 })).unwrap();
        assert!(auto_snapshot_at(&conn, &eid, t0 + 3 * AUTO_INTERVAL_MS).unwrap().is_some());
        entity::update(&conn, &eid, "名0", "概要0（改）", &json!({ "n": 0, "追加": "a" })).unwrap();
        assert!(auto_snapshot_at(&conn, &eid, t0 + 6 * AUTO_INTERVAL_MS).unwrap().is_some());
    }

    #[test]
    fn auto_snapshot_counts_manual_snapshot_as_latest() {
        let conn = db::open_in_memory().unwrap();
        let (_, eid) = setup(&conn);
        write(&conn, &eid, 0);
        let manual = create_manual(&conn, &eid, "手動").unwrap();

        // 手動の直後（間隔内）は作らない
        write(&conn, &eid, 1);
        assert_eq!(auto_snapshot_at(&conn, &eid, manual.created_at + 1000).unwrap(), None);
        // 手動と同じ内容なら、時間がたっても作らない
        write(&conn, &eid, 0);
        assert_eq!(
            auto_snapshot_at(&conn, &eid, manual.created_at + 2 * AUTO_INTERVAL_MS).unwrap(),
            None
        );
        // 違う内容で、間隔がたてば作る
        write(&conn, &eid, 2);
        assert!(
            auto_snapshot_at(&conn, &eid, manual.created_at + 2 * AUTO_INTERVAL_MS)
                .unwrap()
                .is_some()
        );
    }

    #[test]
    fn auto_snapshots_are_pruned_but_manual_ones_are_kept() {
        let conn = db::open_in_memory().unwrap();
        let (_, eid) = setup(&conn);
        write(&conn, &eid, 0);
        create_manual(&conn, &eid, "大事な版").unwrap();
        let base = now_ms();

        let total = MAX_AUTO_SNAPSHOTS + 5;
        for i in 1..=total {
            write(&conn, &eid, i);
            let made = auto_snapshot_at(&conn, &eid, base + i as i64 * AUTO_INTERVAL_MS).unwrap();
            assert!(made.is_some(), "{i}回目で作られるべき");
        }

        assert_eq!(count(&conn, &eid, SnapshotKind::Auto), MAX_AUTO_SNAPSHOTS);
        assert_eq!(count(&conn, &eid, SnapshotKind::Manual), 1);

        let items = list(&conn, &eid).unwrap();
        assert_eq!(get(&conn, &items[0].id).unwrap().name, format!("名{total}"));
        for old in 1..=5 {
            assert!(
                items.iter().all(|s| get(&conn, &s.id).unwrap().name != format!("名{old}")),
                "{old}回目の自動の履歴は削除されているべき"
            );
        }
    }

    #[test]
    fn list_is_newest_first_and_scoped_to_entity() {
        let conn = db::open_in_memory().unwrap();
        let (project_id, eid) = setup(&conn);
        let other = entity::create(&conn, &project_id, EntityKind::Location, "村", "", &json!({}))
            .unwrap();

        let e = entity::get(&conn, &eid).unwrap();
        insert(&conn, &e, SnapshotKind::Manual, "古い", 1000).unwrap();
        insert(&conn, &e, SnapshotKind::Manual, "新しい", 2000).unwrap();
        create_manual(&conn, &other.id, "別").unwrap();

        let labels: Vec<_> = list(&conn, &eid).unwrap().into_iter().map(|i| i.label).collect();
        assert_eq!(labels, ["新しい", "古い"]);
        assert_eq!(list(&conn, &other.id).unwrap().len(), 1);
    }

    #[test]
    fn get_unknown_snapshot_is_not_found() {
        let conn = db::open_in_memory().unwrap();
        assert!(matches!(get(&conn, "nope").unwrap_err(), AppError::NotFound(_)));
    }

    #[test]
    fn restore_brings_back_fields_but_not_kind_and_keeps_previous_state() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        let e = entity::create(
            &conn,
            &p.id,
            EntityKind::Location,
            "ひだまり村",
            "山あいの村",
            &json!({"人口": "300"}),
        )
        .unwrap();
        let snap = create_manual(&conn, &e.id, "A").unwrap();
        entity::update(&conn, &e.id, "ひだまり町", "港町", &json!({"人口": "5000", "名産": "魚"})).unwrap();

        let outcome = restore(&conn, &snap.id).unwrap();

        assert_eq!(outcome.entity.name, "ひだまり村");
        assert_eq!(outcome.entity.summary, "山あいの村");
        assert_eq!(outcome.entity.attributes, json!({"人口": "300"}));
        assert_eq!(outcome.entity.kind, EntityKind::Location);
        assert_eq!(entity::get(&conn, &e.id).unwrap(), outcome.entity);

        // 復元前の内容が履歴に残る
        let backup = outcome.backup.unwrap();
        assert_eq!(backup.kind, SnapshotKind::BeforeRestore);
        assert_eq!(backup.label, "復元前の状態");
        assert_eq!(backup.name, "ひだまり町");
        let saved = get(&conn, &backup.id).unwrap();
        assert_eq!(saved.summary, "港町");
        assert_eq!(saved.attributes, json!({"人口": "5000", "名産": "魚"}));
        assert_eq!(count(&conn, &e.id, SnapshotKind::BeforeRestore), 1);

        // 復元を取り消すこともできる
        let undone = restore(&conn, &backup.id).unwrap();
        assert_eq!(undone.entity.name, "ひだまり町");
        assert_eq!(undone.entity.attributes, json!({"人口": "5000", "名産": "魚"}));
    }

    #[test]
    fn restore_leaves_current_aliases_untouched() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        let e = entity::create_with_aliases(
            &conn,
            &p.id,
            EntityKind::Character,
            "アキラ",
            "剣士",
            &json!({}),
            &["あっくん".to_string()],
        )
        .unwrap();
        let snap = create_manual(&conn, &e.id, "A").unwrap();

        // 履歴を作った後に、別名を変えて概要も書き換える
        entity::update_with_aliases(
            &conn,
            &e.id,
            "アキラ",
            "騎士",
            &json!({}),
            &["剣士様".to_string(), "旧姓".to_string()],
        )
        .unwrap();

        let outcome = restore(&conn, &snap.id).unwrap();
        assert_eq!(outcome.entity.summary, "剣士");
        assert_eq!(outcome.entity.aliases, ["剣士様", "旧姓"], "別名は復元で変わらない");
        assert_eq!(entity::get(&conn, &e.id).unwrap(), outcome.entity);
    }

    #[test]
    fn restore_of_identical_content_adds_no_backup() {
        let conn = db::open_in_memory().unwrap();
        let (_, eid) = setup(&conn);
        let snap = create_manual(&conn, &eid, "").unwrap();

        let outcome = restore(&conn, &snap.id).unwrap();
        assert_eq!(outcome.backup, None);
        assert_eq!(list(&conn, &eid).unwrap().len(), 1);
    }

    #[test]
    fn restore_updates_search_index() {
        let conn = db::open_in_memory().unwrap();
        let (project_id, eid) = setup(&conn);
        let snap = create_manual(&conn, &eid, "").unwrap();
        entity::update(&conn, &eid, "魔王ガルド", "敵", &json!({})).unwrap();

        restore(&conn, &snap.id).unwrap();

        let hits = search::search(&conn, &project_id, "アキラ", None).unwrap();
        assert!(hits.iter().any(|h| h.ref_id == eid));
        let gone = search::search(&conn, &project_id, "ガルド", None).unwrap();
        assert!(!gone.iter().any(|h| h.ref_id == eid));
    }

    #[test]
    fn restore_unknown_snapshot_is_not_found() {
        let conn = db::open_in_memory().unwrap();
        assert!(matches!(restore(&conn, "nope").unwrap_err(), AppError::NotFound(_)));
    }

    #[test]
    fn deleting_entity_or_project_deletes_snapshots() {
        let conn = db::open_in_memory().unwrap();
        let (project_id, eid) = setup(&conn);
        create_manual(&conn, &eid, "").unwrap();

        entity::delete(&conn, &eid).unwrap();
        let after_entity: i64 = conn
            .query_row("SELECT COUNT(*) FROM entity_snapshots", [], |r| r.get(0))
            .unwrap();
        assert_eq!(after_entity, 0);

        let other =
            entity::create(&conn, &project_id, EntityKind::Character, "別", "", &json!({})).unwrap();
        create_manual(&conn, &other.id, "").unwrap();
        project::delete(&conn, &project_id).unwrap();
        let after_project: i64 = conn
            .query_row("SELECT COUNT(*) FROM entity_snapshots", [], |r| r.get(0))
            .unwrap();
        assert_eq!(after_project, 0);
    }
}
