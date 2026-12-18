//! HISTORY：アイデアの変遷（作成・状態変更・編集）の記録。
//!
//! 記録は `idea::create` / `idea::update` / `idea::set_status` が、変更と同じトランザクションの中で呼ぶ。
//! 「いつ・何が・どう変わったか」だけを残し、本文などの中身は残さない（アイデアは最新の状態だけを持つ）。
//! 編集は自動保存で頻繁に起きるので、直前のイベントが「編集」で一定時間内なら、新しい行を作らず統合する。

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;

use super::common::new_id;
use super::idea::{self, Idea, IdeaStatus};
use crate::error::AppResult;

/// 「編集」イベントを統合する時間。直前のイベントがこれより新しい「編集」なら、行を増やさず統合する。
pub const EDIT_MERGE_MS: i64 = 10 * 60 * 1000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum IdeaEventKind {
    Created,
    StatusChanged,
    Edited,
}

impl IdeaEventKind {
    fn as_str(self) -> &'static str {
        match self {
            IdeaEventKind::Created => "created",
            IdeaEventKind::StatusChanged => "status_changed",
            IdeaEventKind::Edited => "edited",
        }
    }

    fn parse(raw: &str) -> Option<Self> {
        match raw {
            "created" => Some(IdeaEventKind::Created),
            "status_changed" => Some(IdeaEventKind::StatusChanged),
            "edited" => Some(IdeaEventKind::Edited),
            _ => None,
        }
    }
}

/// 編集で変わった項目。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum IdeaField {
    Title,
    Body,
    Category,
    Scene,
    Entity,
}

impl IdeaField {
    /// 表示・保存での並び順。
    const ALL: [IdeaField; 5] = [
        IdeaField::Title,
        IdeaField::Body,
        IdeaField::Category,
        IdeaField::Scene,
        IdeaField::Entity,
    ];

    fn as_str(self) -> &'static str {
        match self {
            IdeaField::Title => "title",
            IdeaField::Body => "body",
            IdeaField::Category => "category",
            IdeaField::Scene => "scene",
            IdeaField::Entity => "entity",
        }
    }

    fn parse(raw: &str) -> Option<Self> {
        IdeaField::ALL.into_iter().find(|f| f.as_str() == raw)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IdeaEvent {
    pub id: String,
    pub idea_id: String,
    pub kind: IdeaEventKind,
    /// 状態変更のときだけ。
    pub from_status: Option<IdeaStatus>,
    pub to_status: Option<IdeaStatus>,
    /// 編集のときだけ。変わった項目（title, body, category, scene, entity の順）。
    pub fields: Vec<IdeaField>,
    /// そのイベントの時点のアイデアのタイトル。
    pub title: String,
    pub created_at: i64,
    /// 編集を統合したときの最後の時刻。統合しないイベントでは created_at と同じ。
    pub updated_at: i64,
}

const COLS: &str = "id, idea_id, kind, from_status, to_status, fields, title, created_at, updated_at";

pub(crate) fn conv_err(idx: usize, msg: String) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(idx, rusqlite::types::Type::Text, msg.into())
}

pub(crate) fn parse_status(idx: usize, raw: Option<String>) -> rusqlite::Result<Option<IdeaStatus>> {
    match raw {
        None => Ok(None),
        Some(s) => IdeaStatus::parse(&s)
            .map(Some)
            .ok_or_else(|| conv_err(idx, format!("未知のアイデア状態: {s}"))),
    }
}

/// カンマ区切りの項目一覧を読む。未知の項目があれば壊れたデータとして扱う。
pub(crate) fn parse_fields(raw: &str) -> Result<Vec<IdeaField>, String> {
    raw.split(',')
        .filter(|s| !s.is_empty())
        .map(|s| IdeaField::parse(s).ok_or_else(|| format!("未知のアイデアの項目: {s}")))
        .collect()
}

fn fields_to_string(fields: &[IdeaField]) -> String {
    fields.iter().map(|f| f.as_str()).collect::<Vec<_>>().join(",")
}

fn from_row(row: &Row<'_>) -> rusqlite::Result<IdeaEvent> {
    let kind: String = row.get(2)?;
    let kind = IdeaEventKind::parse(&kind)
        .ok_or_else(|| conv_err(2, format!("未知のアイデアイベント: {kind}")))?;
    let fields: String = row.get(5)?;
    Ok(IdeaEvent {
        id: row.get(0)?,
        idea_id: row.get(1)?,
        kind,
        from_status: parse_status(3, row.get(3)?)?,
        to_status: parse_status(4, row.get(4)?)?,
        fields: parse_fields(&fields).map_err(|m| conv_err(5, m))?,
        title: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
    })
}

/// 編集前後で変わった項目（決まった順）。
fn changed_fields(before: &Idea, after: &Idea) -> Vec<IdeaField> {
    IdeaField::ALL
        .into_iter()
        .filter(|f| match f {
            IdeaField::Title => before.title != after.title,
            IdeaField::Body => before.body != after.body,
            IdeaField::Category => before.category != after.category,
            IdeaField::Scene => before.scene_id != after.scene_id,
            IdeaField::Entity => before.entity_id != after.entity_id,
        })
        .collect()
}

fn insert(
    conn: &Connection,
    idea: &Idea,
    kind: IdeaEventKind,
    from: Option<IdeaStatus>,
    to: Option<IdeaStatus>,
    fields: &[IdeaField],
    at: i64,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO idea_events
            (id, project_id, idea_id, kind, from_status, to_status, fields, title, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)",
        params![
            new_id(),
            idea.project_id,
            idea.id,
            kind.as_str(),
            from.map(|s| s.as_str()),
            to.map(|s| s.as_str()),
            fields_to_string(fields),
            idea.title,
            at
        ],
    )?;
    Ok(())
}

/// アイデアの作成を記録する（`idea::create` の中から呼ぶ）。
pub(crate) fn record_created(conn: &Connection, idea: &Idea) -> AppResult<()> {
    insert(conn, idea, IdeaEventKind::Created, None, None, &[], idea.created_at)
}

/// 状態の変更を記録する（`idea::set_status` の中から呼ぶ）。状態が変わっていなければ何も記録しない。
pub(crate) fn record_status_changed(conn: &Connection, before: &Idea, after: &Idea) -> AppResult<()> {
    if before.status == after.status {
        return Ok(());
    }
    insert(
        conn,
        after,
        IdeaEventKind::StatusChanged,
        Some(before.status),
        Some(after.status),
        &[],
        after.updated_at,
    )
}

/// 編集を記録する（`idea::update` の中から呼ぶ）。
/// 内容が変わっていなければ何も記録しない。直前のイベントが `EDIT_MERGE_MS` 以内の「編集」なら、
/// 新しい行を作らず、変わった項目を足して時刻とタイトルを更新する（自動保存で行が増え続けないように）。
pub(crate) fn record_edited(conn: &Connection, before: &Idea, after: &Idea) -> AppResult<()> {
    let changed = changed_fields(before, after);
    if changed.is_empty() {
        return Ok(());
    }

    // 直前のイベント（種類を問わない）。間に状態変更が入っていれば統合しない
    let latest: Option<(String, String, i64, String)> = conn
        .query_row(
            "SELECT id, kind, updated_at, fields FROM idea_events
             WHERE idea_id = ?1 ORDER BY updated_at DESC, created_at DESC, rowid DESC LIMIT 1",
            [&after.id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()?;

    if let Some((id, kind, updated_at, fields)) = latest {
        let mergeable = IdeaEventKind::parse(&kind) == Some(IdeaEventKind::Edited)
            && after.updated_at - updated_at < EDIT_MERGE_MS;
        if mergeable {
            // 壊れた項目が混じっているときは、統合せず新しい行として残す
            if let Ok(existing) = parse_fields(&fields) {
                let merged: Vec<IdeaField> = IdeaField::ALL
                    .into_iter()
                    .filter(|f| existing.contains(f) || changed.contains(f))
                    .collect();
                conn.execute(
                    "UPDATE idea_events SET fields = ?1, title = ?2, updated_at = ?3 WHERE id = ?4",
                    params![fields_to_string(&merged), after.title, after.updated_at, id],
                )?;
                return Ok(());
            }
        }
    }

    insert(conn, after, IdeaEventKind::Edited, None, None, &changed, after.updated_at)
}

/// アイデアの変遷（新しい順）。アイデアが存在しなければ NotFound。
pub fn list(conn: &Connection, idea_id: &str) -> AppResult<Vec<IdeaEvent>> {
    idea::project_id_of(conn, idea_id)?;
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLS} FROM idea_events WHERE idea_id = ?1
         ORDER BY updated_at DESC, created_at DESC, rowid DESC"
    ))?;
    let rows = stmt.query_map([idea_id], from_row)?;
    let events = rows.collect::<Result<Vec<_>, _>>()?;
    Ok(events)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use crate::error::AppError;
    use crate::knowledge::entity::{self, EntityKind};
    use crate::knowledge::idea::{IdeaInput, IdeaSource};
    use crate::knowledge::{chapter, project, scene};
    use serde_json::json;

    fn input(title: &str) -> IdeaInput {
        IdeaInput {
            title: title.into(),
            ..Default::default()
        }
    }

    /// (project_id, idea)
    fn setup(conn: &Connection) -> (String, Idea) {
        let p = project::create(conn, "作品").unwrap();
        let i = idea::create(conn, &p.id, &input("最初の題"), &IdeaSource::default()).unwrap();
        (p.id, i)
    }

    fn kinds(events: &[IdeaEvent]) -> Vec<IdeaEventKind> {
        events.iter().map(|e| e.kind).collect()
    }

    #[test]
    fn creating_an_idea_records_a_created_event() {
        let conn = db::open_in_memory().unwrap();
        let (_, i) = setup(&conn);

        let events = list(&conn, &i.id).unwrap();
        assert_eq!(events.len(), 1);
        let e = &events[0];
        assert_eq!(e.kind, IdeaEventKind::Created);
        assert_eq!(e.idea_id, i.id);
        assert_eq!(e.title, "最初の題");
        assert_eq!((e.from_status, e.to_status), (None, None));
        assert!(e.fields.is_empty());
        assert_eq!(e.created_at, i.created_at);
        assert_eq!(e.updated_at, i.created_at);
    }

    #[test]
    fn status_changes_record_from_and_to_newest_first() {
        let conn = db::open_in_memory().unwrap();
        let (_, i) = setup(&conn);

        idea::set_status(&conn, &i.id, IdeaStatus::Adopted).unwrap();
        idea::set_status(&conn, &i.id, IdeaStatus::OnHold).unwrap();

        let events = list(&conn, &i.id).unwrap();
        assert_eq!(
            kinds(&events),
            [IdeaEventKind::StatusChanged, IdeaEventKind::StatusChanged, IdeaEventKind::Created]
        );
        assert_eq!(
            (events[0].from_status, events[0].to_status),
            (Some(IdeaStatus::Adopted), Some(IdeaStatus::OnHold))
        );
        assert_eq!(
            (events[1].from_status, events[1].to_status),
            (Some(IdeaStatus::New), Some(IdeaStatus::Adopted))
        );
    }

    #[test]
    fn setting_the_same_status_records_nothing() {
        let conn = db::open_in_memory().unwrap();
        let (_, i) = setup(&conn);

        idea::set_status(&conn, &i.id, IdeaStatus::New).unwrap();
        assert_eq!(list(&conn, &i.id).unwrap().len(), 1);
    }

    #[test]
    fn edits_record_changed_fields_and_merge_within_the_window() {
        let conn = db::open_in_memory().unwrap();
        let (project_id, i) = setup(&conn);
        let ch = chapter::create(&conn, &project_id, "第一章", "").unwrap();
        let sc = scene::create(&conn, &ch.id, "出発", "").unwrap();
        let en = entity::create(&conn, &project_id, EntityKind::Character, "アキラ", "", &json!({})).unwrap();

        // タイトルだけ変える
        idea::update(&conn, &i.id, &input("次の題")).unwrap();
        let events = list(&conn, &i.id).unwrap();
        assert_eq!(kinds(&events), [IdeaEventKind::Edited, IdeaEventKind::Created]);
        assert_eq!(events[0].fields, [IdeaField::Title]);
        assert_eq!(events[0].title, "次の題");

        // 続けて、本文・分類・対象を変えても、同じ「編集」にまとまる（決まった順に並ぶ）
        idea::update(
            &conn,
            &i.id,
            &IdeaInput {
                title: "最後の題".into(),
                body: "本文".into(),
                category: "伏線".into(),
                scene_id: Some(sc.id.clone()),
                entity_id: Some(en.id.clone()),
            },
        )
        .unwrap();
        let events = list(&conn, &i.id).unwrap();
        assert_eq!(events.len(), 2, "統合されて行は増えない");
        assert_eq!(
            events[0].fields,
            [IdeaField::Title, IdeaField::Body, IdeaField::Category, IdeaField::Scene, IdeaField::Entity]
        );
        assert_eq!(events[0].title, "最後の題", "タイトルは最新に更新される");
        assert!(events[0].updated_at >= events[0].created_at);
    }

    #[test]
    fn an_update_that_changes_nothing_records_nothing() {
        let conn = db::open_in_memory().unwrap();
        let (_, i) = setup(&conn);

        idea::update(&conn, &i.id, &input("最初の題")).unwrap();
        // 前後の空白だけの違いも、保存される値が同じなら変更なし
        idea::update(&conn, &i.id, &input("  最初の題  ")).unwrap();
        assert_eq!(list(&conn, &i.id).unwrap().len(), 1);
    }

    #[test]
    fn a_status_change_in_between_prevents_merging() {
        let conn = db::open_in_memory().unwrap();
        let (_, i) = setup(&conn);

        idea::update(&conn, &i.id, &input("題1")).unwrap();
        idea::set_status(&conn, &i.id, IdeaStatus::Adopted).unwrap();
        idea::update(&conn, &i.id, &input("題2")).unwrap();

        let events = list(&conn, &i.id).unwrap();
        assert_eq!(
            kinds(&events),
            [
                IdeaEventKind::Edited,
                IdeaEventKind::StatusChanged,
                IdeaEventKind::Edited,
                IdeaEventKind::Created
            ]
        );
    }

    #[test]
    fn edits_outside_the_window_start_a_new_event() {
        let conn = db::open_in_memory().unwrap();
        let (_, i) = setup(&conn);
        let mut after = i.clone();
        after.title = "題1".into();
        after.updated_at = i.updated_at + 1000;
        record_edited(&conn, &i, &after).unwrap();
        let first_at = after.updated_at;

        // 窓の内側（あと1ms足りない）は統合
        let mut inside = after.clone();
        inside.body = "本文".into();
        inside.updated_at = first_at + EDIT_MERGE_MS - 1;
        record_edited(&conn, &after, &inside).unwrap();
        let events = list(&conn, &i.id).unwrap();
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].fields, [IdeaField::Title, IdeaField::Body]);
        assert_eq!(events[0].updated_at, inside.updated_at);

        // 窓は「直前のイベントの更新時刻」から数える。そこから窓の長さだけたてば新しい行になる
        let mut outside = inside.clone();
        outside.category = "伏線".into();
        outside.updated_at = inside.updated_at + EDIT_MERGE_MS;
        record_edited(&conn, &inside, &outside).unwrap();
        let events = list(&conn, &i.id).unwrap();
        assert_eq!(events.len(), 3);
        assert_eq!(events[0].fields, [IdeaField::Category]);
        assert_eq!(events[1].fields, [IdeaField::Title, IdeaField::Body], "前の編集はそのまま残る");
    }

    #[test]
    fn ai_created_ideas_also_get_a_created_event() {
        let conn = db::open_in_memory().unwrap();
        let (project_id, parent) = setup(&conn);
        let child = idea::create(
            &conn,
            &project_id,
            &input("展開案"),
            &IdeaSource {
                origin: idea::IdeaOrigin::Ai,
                parent_idea_id: Some(parent.id.clone()),
                ai_run_id: None,
            },
        )
        .unwrap();

        let events = list(&conn, &child.id).unwrap();
        assert_eq!(kinds(&events), [IdeaEventKind::Created]);
        assert_eq!(list(&conn, &parent.id).unwrap().len(), 1, "親のイベントは増えない");
    }

    #[test]
    fn rejected_changes_leave_no_events() {
        let conn = db::open_in_memory().unwrap();
        let (_, i) = setup(&conn);

        // 検証エラー（空のタイトル）
        assert!(matches!(
            idea::update(&conn, &i.id, &input(" ")).unwrap_err(),
            AppError::Validation(_)
        ));
        // 存在しないアイデア
        assert!(matches!(
            idea::set_status(&conn, "nope", IdeaStatus::Adopted).unwrap_err(),
            AppError::NotFound(_)
        ));
        assert!(matches!(
            idea::create(&conn, "nope", &input("題"), &IdeaSource::default()).unwrap_err(),
            AppError::NotFound(_)
        ));

        assert_eq!(list(&conn, &i.id).unwrap().len(), 1);
        let total: i64 = conn
            .query_row("SELECT COUNT(*) FROM idea_events", [], |r| r.get(0))
            .unwrap();
        assert_eq!(total, 1, "他にイベントは作られていない");
    }

    #[test]
    fn list_is_scoped_to_the_idea_and_requires_an_existing_idea() {
        let conn = db::open_in_memory().unwrap();
        let (project_id, a) = setup(&conn);
        let b = idea::create(&conn, &project_id, &input("別のアイデア"), &IdeaSource::default()).unwrap();
        idea::set_status(&conn, &b.id, IdeaStatus::Rejected).unwrap();

        assert_eq!(list(&conn, &a.id).unwrap().len(), 1);
        assert_eq!(list(&conn, &b.id).unwrap().len(), 2);
        assert!(matches!(list(&conn, "nope").unwrap_err(), AppError::NotFound(_)));
    }

    #[test]
    fn deleting_idea_or_project_deletes_its_events() {
        let conn = db::open_in_memory().unwrap();
        let (project_id, a) = setup(&conn);
        idea::set_status(&conn, &a.id, IdeaStatus::Adopted).unwrap();
        idea::delete(&conn, &a.id).unwrap();
        let after_idea: i64 = conn
            .query_row("SELECT COUNT(*) FROM idea_events", [], |r| r.get(0))
            .unwrap();
        assert_eq!(after_idea, 0);

        idea::create(&conn, &project_id, &input("別"), &IdeaSource::default()).unwrap();
        project::delete(&conn, &project_id).unwrap();
        let after_project: i64 = conn
            .query_row("SELECT COUNT(*) FROM idea_events", [], |r| r.get(0))
            .unwrap();
        assert_eq!(after_project, 0);
    }

    #[test]
    fn database_rejects_inconsistent_status_events() {
        let conn = db::open_in_memory().unwrap();
        let (project_id, i) = setup(&conn);

        // 状態変更なのに、変更前後が無い／同じ → CHECK制約で拒否
        for (from, to) in [(None, None), (Some("new"), Some("new")), (Some("new"), None)] {
            let result = conn.execute(
                "INSERT INTO idea_events (id, project_id, idea_id, kind, from_status, to_status, title, created_at, updated_at)
                 VALUES (?1, ?2, ?3, 'status_changed', ?4, ?5, 't', 0, 0)",
                params![new_id(), project_id, i.id, from, to],
            );
            assert!(result.is_err(), "{from:?} -> {to:?} は拒否されるべき");
        }
    }

    #[test]
    fn corrupted_fields_are_reported_instead_of_silently_dropped() {
        let conn = db::open_in_memory().unwrap();
        let (_, i) = setup(&conn);
        conn.execute(
            "UPDATE idea_events SET kind = 'edited', fields = 'title,unknown' WHERE idea_id = ?1",
            [&i.id],
        )
        .unwrap();
        assert!(list(&conn, &i.id).is_err());
    }

    #[test]
    fn json_shape_matches_the_frontend_contract() {
        let conn = db::open_in_memory().unwrap();
        let (_, i) = setup(&conn);
        idea::set_status(&conn, &i.id, IdeaStatus::Adopted).unwrap();
        idea::update(&conn, &i.id, &input("新しい題")).unwrap();

        let events = serde_json::to_value(list(&conn, &i.id).unwrap()).unwrap();
        assert_eq!(events[0]["kind"], "edited");
        assert_eq!(events[0]["fields"], json!(["title"]));
        assert_eq!(events[0]["ideaId"], i.id);
        assert!(events[0]["fromStatus"].is_null());
        assert_eq!(events[1]["kind"], "status_changed");
        assert_eq!(events[1]["fromStatus"], "new");
        assert_eq!(events[1]["toStatus"], "adopted");
        assert_eq!(events[2]["kind"], "created");
    }
}
