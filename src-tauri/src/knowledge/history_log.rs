//! HISTORY：作品全体の履歴を、新しい順の1本の時系列にまとめる（読み取り専用）。
//!
//! シーン本文の履歴（scene_snapshots）・設定の履歴（entity_snapshots）・アイデアの変遷（idea_events）を
//! `UNION ALL` で横断して返す。種類での絞り込み・ページ送り・種類ごとの件数に対応する。
//! 項目（シーン・設定・アイデア）を削除すると、その履歴も連鎖して削除されるので、ここにも出ない。

use rusqlite::{params, Connection, Row};
use serde::{Deserialize, Serialize};

use super::common::require_project;
use super::idea::IdeaStatus;
use super::idea_event::{conv_err, parse_fields, parse_status, IdeaField};
use crate::error::{AppError, AppResult};

pub const DEFAULT_LIMIT: i64 = 50;
pub const MAX_LIMIT: i64 = 200;

/// 履歴の出どころ（どの種類の項目の履歴か）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HistorySource {
    Scene,
    Entity,
    Idea,
}

impl HistorySource {
    /// 表示・集計での並び順。
    const ALL: [HistorySource; 3] = [HistorySource::Scene, HistorySource::Entity, HistorySource::Idea];

    fn parse(raw: &str) -> Option<Self> {
        match raw {
            "scene" => Some(HistorySource::Scene),
            "entity" => Some(HistorySource::Entity),
            "idea" => Some(HistorySource::Idea),
            _ => None,
        }
    }

    /// 共通の12列（src, id, ref_id, kind, label, title, char_count, from_status, to_status, fields, started_at, event_at）
    /// に揃えた SELECT。作品IDは `?1`。
    fn select_sql(self) -> &'static str {
        match self {
            HistorySource::Scene => {
                "SELECT 'scene' AS src, id, scene_id AS ref_id, kind, label, title, char_count,
                        NULL AS from_status, NULL AS to_status, '' AS fields,
                        created_at AS started_at, created_at AS event_at
                 FROM scene_snapshots WHERE project_id = ?1"
            }
            HistorySource::Entity => {
                "SELECT 'entity' AS src, id, entity_id AS ref_id, kind, label, name AS title, NULL AS char_count,
                        NULL AS from_status, NULL AS to_status, '' AS fields,
                        created_at AS started_at, created_at AS event_at
                 FROM entity_snapshots WHERE project_id = ?1"
            }
            HistorySource::Idea => {
                "SELECT 'idea' AS src, id, idea_id AS ref_id, kind, '' AS label, title, NULL AS char_count,
                        from_status, to_status, fields,
                        created_at AS started_at, updated_at AS event_at
                 FROM idea_events WHERE project_id = ?1"
            }
        }
    }

    fn count_sql(self) -> &'static str {
        match self {
            HistorySource::Scene => "SELECT COUNT(*) FROM scene_snapshots WHERE project_id = ?1",
            HistorySource::Entity => "SELECT COUNT(*) FROM entity_snapshots WHERE project_id = ?1",
            HistorySource::Idea => "SELECT COUNT(*) FROM idea_events WHERE project_id = ?1",
        }
    }
}

/// 履歴の種類。シーン・設定は auto / manual / before_restore、アイデアは created / status_changed / edited。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HistoryKind {
    Auto,
    Manual,
    BeforeRestore,
    Created,
    StatusChanged,
    Edited,
}

impl HistoryKind {
    fn parse(raw: &str) -> Option<Self> {
        match raw {
            "auto" => Some(HistoryKind::Auto),
            "manual" => Some(HistoryKind::Manual),
            "before_restore" => Some(HistoryKind::BeforeRestore),
            "created" => Some(HistoryKind::Created),
            "status_changed" => Some(HistoryKind::StatusChanged),
            "edited" => Some(HistoryKind::Edited),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    /// 履歴（スナップショット／イベント）自体のID。
    pub id: String,
    pub source: HistorySource,
    /// 履歴の対象（シーン・設定・アイデア）のID。
    pub ref_id: String,
    pub kind: HistoryKind,
    /// 手動の履歴のメモ（シーン・設定のみ。無ければ空）。
    pub label: String,
    /// その時点のタイトル（シーン・アイデア）または名前（設定）。
    pub title: String,
    /// その時点の文字数（シーンの履歴のみ）。
    pub char_count: Option<i64>,
    /// 状態変更のときだけ（アイデア）。
    pub from_status: Option<IdeaStatus>,
    pub to_status: Option<IdeaStatus>,
    /// 編集で変わった項目（アイデアのみ）。
    pub fields: Vec<IdeaField>,
    /// 記録の開始時刻。
    pub started_at: i64,
    /// 並び順に使う時刻。統合されたアイデアの編集では、最後の編集の時刻（それ以外は started_at と同じ）。
    pub at: i64,
}

/// 種類ごとの総件数（絞り込みに関係なく、作品全体）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryCounts {
    pub scene: i64,
    pub entity: i64,
    pub idea: i64,
}

impl HistoryCounts {
    fn of(&self, source: HistorySource) -> i64 {
        match source {
            HistorySource::Scene => self.scene,
            HistorySource::Entity => self.entity,
            HistorySource::Idea => self.idea,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryPage {
    /// 新しい順。
    pub entries: Vec<HistoryEntry>,
    /// 絞り込んだ範囲の総件数。
    pub total: i64,
    pub counts: HistoryCounts,
}

fn from_row(row: &Row<'_>) -> rusqlite::Result<HistoryEntry> {
    let src: String = row.get(0)?;
    let source = HistorySource::parse(&src).ok_or_else(|| conv_err(0, format!("未知の履歴の出どころ: {src}")))?;
    let kind_raw: String = row.get(3)?;
    let kind = HistoryKind::parse(&kind_raw).ok_or_else(|| conv_err(3, format!("未知の履歴の種類: {kind_raw}")))?;
    let fields_raw: String = row.get(9)?;
    Ok(HistoryEntry {
        id: row.get(1)?,
        source,
        ref_id: row.get(2)?,
        kind,
        label: row.get(4)?,
        title: row.get(5)?,
        char_count: row.get(6)?,
        from_status: parse_status(7, row.get(7)?)?,
        to_status: parse_status(8, row.get(8)?)?,
        fields: parse_fields(&fields_raw).map_err(|m| conv_err(9, m))?,
        started_at: row.get(10)?,
        at: row.get(11)?,
    })
}

fn counts(conn: &Connection, project_id: &str) -> AppResult<HistoryCounts> {
    let count = |source: HistorySource| -> AppResult<i64> {
        Ok(conn.query_row(source.count_sql(), [project_id], |r| r.get(0))?)
    };
    Ok(HistoryCounts {
        scene: count(HistorySource::Scene)?,
        entity: count(HistorySource::Entity)?,
        idea: count(HistorySource::Idea)?,
    })
}

/// 作品全体の履歴（新しい順）。`sources` が空なら、すべての種類。
/// `limit` は 1〜`MAX_LIMIT`、`offset` は 0 以上。
pub fn list(
    conn: &Connection,
    project_id: &str,
    sources: &[HistorySource],
    limit: i64,
    offset: i64,
) -> AppResult<HistoryPage> {
    require_project(conn, project_id)?;
    if !(1..=MAX_LIMIT).contains(&limit) {
        return Err(AppError::Validation(format!(
            "取得する件数は1〜{MAX_LIMIT}で指定してください。"
        )));
    }
    if offset < 0 {
        return Err(AppError::Validation("取得の開始位置が正しくありません。".into()));
    }

    let selected: Vec<HistorySource> = HistorySource::ALL
        .into_iter()
        .filter(|s| sources.is_empty() || sources.contains(s))
        .collect();

    let counts = counts(conn, project_id)?;
    let total = selected.iter().map(|s| counts.of(*s)).sum();

    let union = selected
        .iter()
        .map(|s| s.select_sql())
        .collect::<Vec<_>>()
        .join("\n UNION ALL \n");
    let sql = format!(
        "{union}\n ORDER BY event_at DESC, started_at DESC, src ASC, id DESC\n LIMIT ?2 OFFSET ?3"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params![project_id, limit, offset], from_row)?;
    let entries = rows.collect::<Result<Vec<_>, _>>()?;

    Ok(HistoryPage { entries, total, counts })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use crate::knowledge::entity::{self, EntityKind};
    use crate::knowledge::idea::{self, IdeaInput, IdeaSource};
    use crate::knowledge::{chapter, entity_history, project, scene, scene_history};
    use serde_json::json;

    struct Fixture {
        project_id: String,
        scene_id: String,
        entity_id: String,
        idea_id: String,
    }

    /// 3種類の履歴を1件ずつ（アイデアは作成と状態変更の2件）作る。時刻は fix_times で固定する。
    fn setup(conn: &Connection) -> Fixture {
        let p = project::create(conn, "作品").unwrap();
        let ch = chapter::create(conn, &p.id, "第一章", "").unwrap();
        let sc = scene::create(conn, &ch.id, "出発", "").unwrap();
        scene::save_content(conn, &sc.id, r#"{"type":"doc"}"#, "朝が来た").unwrap();
        scene_history::create_manual(conn, &sc.id, "初稿").unwrap();

        let en = entity::create(conn, &p.id, EntityKind::Character, "アキラ", "", &json!({})).unwrap();
        entity_history::create_manual(conn, &en.id, "").unwrap();

        let i = idea::create(
            conn,
            &p.id,
            &IdeaInput {
                title: "案".into(),
                ..Default::default()
            },
            &IdeaSource::default(),
        )
        .unwrap();
        idea::set_status(conn, &i.id, IdeaStatus::Adopted).unwrap();

        Fixture {
            project_id: p.id,
            scene_id: sc.id,
            entity_id: en.id,
            idea_id: i.id,
        }
    }

    /// 並び順を確定させるため、すべての時刻を別々の値にそろえる（新しい順：状態変更→作成→設定→シーン）。
    fn fix_times(conn: &Connection) {
        conn.execute("UPDATE scene_snapshots SET created_at = 100", []).unwrap();
        conn.execute("UPDATE entity_snapshots SET created_at = 200", []).unwrap();
        conn.execute(
            "UPDATE idea_events SET created_at = 300, updated_at = 300 WHERE kind = 'created'",
            [],
        )
        .unwrap();
        conn.execute(
            "UPDATE idea_events SET created_at = 400, updated_at = 400 WHERE kind = 'status_changed'",
            [],
        )
        .unwrap();
    }

    fn sources_of(page: &HistoryPage) -> Vec<(HistorySource, HistoryKind)> {
        page.entries.iter().map(|e| (e.source, e.kind)).collect()
    }

    #[test]
    fn lists_every_kind_of_history_newest_first() {
        let conn = db::open_in_memory().unwrap();
        let f = setup(&conn);
        fix_times(&conn);

        let page = list(&conn, &f.project_id, &[], 50, 0).unwrap();
        assert_eq!(
            sources_of(&page),
            [
                (HistorySource::Idea, HistoryKind::StatusChanged),
                (HistorySource::Idea, HistoryKind::Created),
                (HistorySource::Entity, HistoryKind::Manual),
                (HistorySource::Scene, HistoryKind::Manual),
            ]
        );
        assert_eq!(page.total, 4);
        assert_eq!(page.counts, HistoryCounts { scene: 1, entity: 1, idea: 2 });

        let status = &page.entries[0];
        assert_eq!(status.ref_id, f.idea_id);
        assert_eq!((status.from_status, status.to_status), (Some(IdeaStatus::New), Some(IdeaStatus::Adopted)));
        assert_eq!(status.title, "案");
        assert_eq!(status.at, 400);

        let entity = &page.entries[2];
        assert_eq!(entity.ref_id, f.entity_id);
        assert_eq!(entity.title, "アキラ");
        assert_eq!(entity.char_count, None);
        assert_eq!((entity.started_at, entity.at), (200, 200));

        let scene = &page.entries[3];
        assert_eq!(scene.ref_id, f.scene_id);
        assert_eq!(scene.label, "初稿");
        assert_eq!(scene.title, "出発");
        assert_eq!(scene.char_count, Some(4));
        assert!(scene.fields.is_empty());
    }

    #[test]
    fn filters_by_source_and_keeps_counts_for_the_whole_project() {
        let conn = db::open_in_memory().unwrap();
        let f = setup(&conn);
        fix_times(&conn);

        let scene_only = list(&conn, &f.project_id, &[HistorySource::Scene], 50, 0).unwrap();
        assert_eq!(sources_of(&scene_only), [(HistorySource::Scene, HistoryKind::Manual)]);
        assert_eq!(scene_only.total, 1);
        assert_eq!(scene_only.counts, HistoryCounts { scene: 1, entity: 1, idea: 2 }, "件数は絞り込みに関係しない");

        let idea_only = list(&conn, &f.project_id, &[HistorySource::Idea], 50, 0).unwrap();
        assert_eq!(idea_only.total, 2);
        assert!(idea_only.entries.iter().all(|e| e.source == HistorySource::Idea));

        // 複数を選ぶと、その合計を新しい順に（重複して指定しても、二重に数えない）
        let two = list(
            &conn,
            &f.project_id,
            &[HistorySource::Scene, HistorySource::Entity, HistorySource::Scene],
            50,
            0,
        )
        .unwrap();
        assert_eq!(
            sources_of(&two),
            [
                (HistorySource::Entity, HistoryKind::Manual),
                (HistorySource::Scene, HistoryKind::Manual)
            ]
        );
        assert_eq!(two.total, 2);
    }

    #[test]
    fn paginates_with_limit_and_offset() {
        let conn = db::open_in_memory().unwrap();
        let f = setup(&conn);
        fix_times(&conn);

        let first = list(&conn, &f.project_id, &[], 2, 0).unwrap();
        let second = list(&conn, &f.project_id, &[], 2, 2).unwrap();
        let beyond = list(&conn, &f.project_id, &[], 2, 4).unwrap();

        assert_eq!(first.entries.iter().map(|e| e.at).collect::<Vec<_>>(), [400, 300]);
        assert_eq!(second.entries.iter().map(|e| e.at).collect::<Vec<_>>(), [200, 100]);
        assert!(beyond.entries.is_empty());
        for page in [&first, &second, &beyond] {
            assert_eq!(page.total, 4, "総件数はページに関係しない");
        }
    }

    #[test]
    fn validates_limit_offset_and_project() {
        let conn = db::open_in_memory().unwrap();
        let f = setup(&conn);

        for bad_limit in [0, -1, MAX_LIMIT + 1] {
            assert!(matches!(
                list(&conn, &f.project_id, &[], bad_limit, 0).unwrap_err(),
                AppError::Validation(_)
            ));
        }
        assert!(list(&conn, &f.project_id, &[], MAX_LIMIT, 0).is_ok());
        assert!(matches!(
            list(&conn, &f.project_id, &[], 10, -1).unwrap_err(),
            AppError::Validation(_)
        ));
        assert!(matches!(
            list(&conn, "nope", &[], 10, 0).unwrap_err(),
            AppError::NotFound(_)
        ));
    }

    #[test]
    fn is_scoped_to_the_project() {
        let conn = db::open_in_memory().unwrap();
        let f = setup(&conn);
        let other = project::create(&conn, "別の作品").unwrap();

        let page = list(&conn, &other.id, &[], 50, 0).unwrap();
        assert!(page.entries.is_empty());
        assert_eq!(page.total, 0);
        assert_eq!(page.counts, HistoryCounts { scene: 0, entity: 0, idea: 0 });
        assert_eq!(list(&conn, &f.project_id, &[], 50, 0).unwrap().total, 4);
    }

    #[test]
    fn merged_idea_edits_are_ordered_by_their_last_edit_and_show_the_period() {
        let conn = db::open_in_memory().unwrap();
        let f = setup(&conn);
        idea::update(
            &conn,
            &f.idea_id,
            &IdeaInput {
                title: "案2".into(),
                body: "本文".into(),
                ..Default::default()
            },
        )
        .unwrap();
        fix_times(&conn);
        conn.execute(
            "UPDATE idea_events SET created_at = 350, updated_at = 450 WHERE kind = 'edited'",
            [],
        )
        .unwrap();

        let page = list(&conn, &f.project_id, &[HistorySource::Idea], 50, 0).unwrap();
        let edited = &page.entries[0];
        assert_eq!(edited.kind, HistoryKind::Edited);
        assert_eq!((edited.started_at, edited.at), (350, 450), "最後の編集の時刻で並ぶ");
        assert_eq!(edited.fields, [IdeaField::Title, IdeaField::Body]);
        assert_eq!(edited.title, "案2");
        assert_eq!(page.entries[1].kind, HistoryKind::StatusChanged);
    }

    #[test]
    fn includes_before_restore_and_auto_snapshots() {
        let conn = db::open_in_memory().unwrap();
        let f = setup(&conn);
        let snap = scene_history::list(&conn, &f.scene_id).unwrap().remove(0);
        scene::save_content(&conn, &f.scene_id, r#"{"type":"doc","n":2}"#, "夜になった").unwrap();
        scene_history::restore(&conn, &snap.id).unwrap();
        scene_history::auto_snapshot(&conn, &f.scene_id).unwrap();

        let page = list(&conn, &f.project_id, &[HistorySource::Scene], 50, 0).unwrap();
        let kinds: Vec<_> = page.entries.iter().map(|e| e.kind).collect();
        assert!(kinds.contains(&HistoryKind::Manual));
        assert!(kinds.contains(&HistoryKind::BeforeRestore));
        let restore_entry = page.entries.iter().find(|e| e.kind == HistoryKind::BeforeRestore).unwrap();
        assert_eq!(restore_entry.label, "復元前の状態");
        assert_eq!(restore_entry.char_count, Some(5));
    }

    #[test]
    fn deleting_an_item_removes_its_history_from_the_log() {
        let conn = db::open_in_memory().unwrap();
        let f = setup(&conn);

        scene::delete(&conn, &f.scene_id).unwrap();
        idea::delete(&conn, &f.idea_id).unwrap();

        let page = list(&conn, &f.project_id, &[], 50, 0).unwrap();
        assert_eq!(sources_of(&page), [(HistorySource::Entity, HistoryKind::Manual)]);
        assert_eq!(page.counts, HistoryCounts { scene: 0, entity: 1, idea: 0 });
    }

    #[test]
    fn empty_project_returns_an_empty_page() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "空の作品").unwrap();
        let page = list(&conn, &p.id, &[], DEFAULT_LIMIT, 0).unwrap();
        assert!(page.entries.is_empty());
        assert_eq!(page.total, 0);
    }

    #[test]
    fn json_shape_matches_the_frontend_contract() {
        let conn = db::open_in_memory().unwrap();
        let f = setup(&conn);
        fix_times(&conn);

        let page = serde_json::to_value(list(&conn, &f.project_id, &[], 50, 0).unwrap()).unwrap();
        assert_eq!(page["total"], 4);
        assert_eq!(page["counts"], json!({ "scene": 1, "entity": 1, "idea": 2 }));

        let status = &page["entries"][0];
        assert_eq!(status["source"], "idea");
        assert_eq!(status["kind"], "status_changed");
        assert_eq!(status["refId"], f.idea_id);
        assert_eq!(status["fromStatus"], "new");
        assert_eq!(status["toStatus"], "adopted");
        assert_eq!(status["fields"], json!([]));
        assert_eq!(status["startedAt"], 400);
        assert_eq!(status["at"], 400);

        let scene = &page["entries"][3];
        assert_eq!(scene["source"], "scene");
        assert_eq!(scene["kind"], "manual");
        assert_eq!(scene["charCount"], 4);
        assert!(page["entries"][2]["charCount"].is_null());
    }

    #[test]
    fn source_deserializes_from_the_frontend_values() {
        let sources: Vec<HistorySource> = serde_json::from_value(json!(["scene", "entity", "idea"])).unwrap();
        assert_eq!(sources, HistorySource::ALL);
        assert!(serde_json::from_value::<HistorySource>(json!("other")).is_err());
    }
}
