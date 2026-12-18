//! LAB のアイデア（Idea）。保存・分類・状態管理の土台。
//!
//! * 状態は new（未判断）／adopted（採用）／on_hold（保留）／rejected（却下）。
//! * 分類（category）は自由入力のラベル。空文字は「未分類」。
//! * ideas は最新の状態だけを持つ。作成・状態変更・編集の変遷は idea_events（idea_event.rs）に、変更と同じトランザクションで記録する。
//! * AIが作った案も、ユーザーが選んで保存するときはここを通る（origin = ai）。

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use super::common::{
    new_id, now_ms, require_project, validate_name, validate_text, MAX_TITLE_CHARS,
};
use super::{entity, idea_event, scene};
use crate::error::{AppError, AppResult};

pub const MAX_BODY_CHARS: usize = 10_000;
pub const MAX_CATEGORY_CHARS: usize = 50;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IdeaStatus {
    New,
    Adopted,
    OnHold,
    Rejected,
}

impl IdeaStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            IdeaStatus::New => "new",
            IdeaStatus::Adopted => "adopted",
            IdeaStatus::OnHold => "on_hold",
            IdeaStatus::Rejected => "rejected",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "new" => Some(IdeaStatus::New),
            "adopted" => Some(IdeaStatus::Adopted),
            "on_hold" => Some(IdeaStatus::OnHold),
            "rejected" => Some(IdeaStatus::Rejected),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IdeaOrigin {
    #[default]
    Manual,
    Ai,
}

impl IdeaOrigin {
    pub fn as_str(&self) -> &'static str {
        match self {
            IdeaOrigin::Manual => "manual",
            IdeaOrigin::Ai => "ai",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "manual" => Some(IdeaOrigin::Manual),
            "ai" => Some(IdeaOrigin::Ai),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Idea {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub body: String,
    /// 自由入力のラベル。空文字は未分類。
    pub category: String,
    pub status: IdeaStatus,
    pub origin: IdeaOrigin,
    /// 展開元のアイデア（任意）。展開元が削除されるとNULLになる。
    pub parent_idea_id: Option<String>,
    /// このアイデアが対象とするシーン・設定（任意。同じ作品のものだけ）。
    pub scene_id: Option<String>,
    pub entity_id: Option<String>,
    /// このアイデアを生成したAI実行（任意）。
    pub ai_run_id: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// 作成・更新で指定する、利用者が編集できる項目。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IdeaInput {
    pub title: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub scene_id: Option<String>,
    #[serde(default)]
    pub entity_id: Option<String>,
}

/// 作成時だけ指定できる、アイデアの出どころ。作成後は変更できない。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IdeaSource {
    pub origin: IdeaOrigin,
    pub parent_idea_id: Option<String>,
    pub ai_run_id: Option<String>,
}

/// 一覧の絞り込み条件。`category` に空文字を指定すると「未分類」だけを返す。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IdeaFilter {
    pub status: Option<IdeaStatus>,
    pub category: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryCount {
    pub category: String,
    pub count: i64,
}

const COLS: &str = "id, project_id, title, body, category, status, origin, parent_idea_id, scene_id, entity_id, ai_run_id, created_at, updated_at";

fn conv_err(idx: usize, msg: String) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(idx, rusqlite::types::Type::Text, msg.into())
}

fn from_row(row: &Row<'_>) -> rusqlite::Result<Idea> {
    let status_str: String = row.get(5)?;
    let status = IdeaStatus::parse(&status_str)
        .ok_or_else(|| conv_err(5, format!("未知のアイデア状態: {status_str}")))?;
    let origin_str: String = row.get(6)?;
    let origin = IdeaOrigin::parse(&origin_str)
        .ok_or_else(|| conv_err(6, format!("未知のアイデアの出どころ: {origin_str}")))?;
    Ok(Idea {
        id: row.get(0)?,
        project_id: row.get(1)?,
        title: row.get(2)?,
        body: row.get(3)?,
        category: row.get(4)?,
        status,
        origin,
        parent_idea_id: row.get(7)?,
        scene_id: row.get(8)?,
        entity_id: row.get(9)?,
        ai_run_id: row.get(10)?,
        created_at: row.get(11)?,
        updated_at: row.get(12)?,
    })
}

fn not_found() -> AppError {
    AppError::NotFound("アイデアが見つかりません。".into())
}

/// タイトル・本文・分類を検証して返す（タイトルと分類は前後の空白を除去）。
fn validate_fields(input: &IdeaInput) -> AppResult<(String, String, String)> {
    let title = validate_name("アイデアのタイトル", &input.title, MAX_TITLE_CHARS)?;
    let body = validate_text("アイデアの本文", &input.body, MAX_BODY_CHARS)?;
    let category = input.category.trim();
    if category.contains('\n') || category.contains('\r') {
        return Err(AppError::Validation("分類に改行は使えません。".into()));
    }
    let category = validate_text("分類", category, MAX_CATEGORY_CHARS)?;
    Ok((title, body, category))
}

/// シーン・設定が、このアイデアと同じ作品のものか検証する。
fn check_links(
    conn: &Connection,
    project_id: &str,
    scene_id: Option<&str>,
    entity_id: Option<&str>,
) -> AppResult<()> {
    if let Some(id) = scene_id {
        if scene::project_id_of(conn, id)? != project_id {
            return Err(AppError::Validation(
                "別の作品のシーンとは関連付けできません。".into(),
            ));
        }
    }
    if let Some(id) = entity_id {
        if entity::project_id_of(conn, id)? != project_id {
            return Err(AppError::Validation(
                "別の作品の人物・設定とは関連付けできません。".into(),
            ));
        }
    }
    Ok(())
}

/// 展開元のアイデア・AI実行が、同じ作品のものか検証する。
fn check_source(conn: &Connection, project_id: &str, source: &IdeaSource) -> AppResult<()> {
    if source.origin == IdeaOrigin::Manual && source.ai_run_id.is_some() {
        return Err(AppError::Validation(
            "手入力のアイデアにAIの実行履歴は紐づけできません。".into(),
        ));
    }
    if let Some(parent) = source.parent_idea_id.as_deref() {
        if project_id_of(conn, parent)? != project_id {
            return Err(AppError::Validation(
                "別の作品のアイデアからは展開できません。".into(),
            ));
        }
    }
    if let Some(run) = source.ai_run_id.as_deref() {
        let run_project: Option<String> = conn
            .query_row("SELECT project_id FROM ai_runs WHERE id = ?1", [run], |r| {
                r.get(0)
            })
            .optional()?;
        match run_project {
            None => {
                return Err(AppError::NotFound(
                    "AIの実行履歴が見つかりません。".into(),
                ))
            }
            Some(p) if p != project_id => {
                return Err(AppError::Validation(
                    "別の作品のAI実行履歴とは紐づけできません。".into(),
                ))
            }
            Some(_) => {}
        }
    }
    Ok(())
}

/// アイデアを作る。状態は常に「未判断（new）」で始まる。
pub fn create(
    conn: &Connection,
    project_id: &str,
    input: &IdeaInput,
    source: &IdeaSource,
) -> AppResult<Idea> {
    let (title, body, category) = validate_fields(input)?;
    require_project(conn, project_id)?;
    check_links(
        conn,
        project_id,
        input.scene_id.as_deref(),
        input.entity_id.as_deref(),
    )?;
    check_source(conn, project_id, source)?;

    let now = now_ms();
    let idea = Idea {
        id: new_id(),
        project_id: project_id.to_string(),
        title,
        body,
        category,
        status: IdeaStatus::New,
        origin: source.origin,
        parent_idea_id: source.parent_idea_id.clone(),
        scene_id: input.scene_id.clone(),
        entity_id: input.entity_id.clone(),
        ai_run_id: source.ai_run_id.clone(),
        created_at: now,
        updated_at: now,
    };
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "INSERT INTO ideas (id, project_id, title, body, category, status, origin, parent_idea_id, scene_id, entity_id, ai_run_id, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
        params![
            idea.id,
            idea.project_id,
            idea.title,
            idea.body,
            idea.category,
            idea.status.as_str(),
            idea.origin.as_str(),
            idea.parent_idea_id,
            idea.scene_id,
            idea.entity_id,
            idea.ai_run_id,
            idea.created_at,
            idea.updated_at
        ],
    )?;
    idea_event::record_created(&tx, &idea)?;
    tx.commit()?;
    Ok(idea)
}

pub fn get(conn: &Connection, id: &str) -> AppResult<Idea> {
    conn.query_row(
        &format!("SELECT {COLS} FROM ideas WHERE id = ?1"),
        [id],
        from_row,
    )
    .optional()?
    .ok_or_else(not_found)
}

pub fn project_id_of(conn: &Connection, id: &str) -> AppResult<String> {
    conn.query_row("SELECT project_id FROM ideas WHERE id = ?1", [id], |r| {
        r.get(0)
    })
    .optional()?
    .ok_or_else(not_found)
}

/// 作品内のアイデア一覧（新しい順）。状態・分類で絞り込める。
pub fn list(conn: &Connection, project_id: &str, filter: &IdeaFilter) -> AppResult<Vec<Idea>> {
    let status = filter.status.map(|s| s.as_str());
    let category = filter.category.as_deref().map(str::trim);
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLS} FROM ideas
         WHERE project_id = ?1 AND (?2 IS NULL OR status = ?2) AND (?3 IS NULL OR category = ?3)
         ORDER BY created_at DESC, id DESC"
    ))?;
    let rows = stmt.query_map(params![project_id, status, category], from_row)?;
    let ideas = rows.collect::<Result<Vec<_>, _>>()?;
    Ok(ideas)
}

/// 使われている分類と件数（未分類は含めない）。分類名の順。
pub fn list_categories(conn: &Connection, project_id: &str) -> AppResult<Vec<CategoryCount>> {
    let mut stmt = conn.prepare(
        "SELECT category, COUNT(*) FROM ideas
         WHERE project_id = ?1 AND category <> ''
         GROUP BY category ORDER BY category",
    )?;
    let rows = stmt.query_map([project_id], |r| {
        Ok(CategoryCount {
            category: r.get(0)?,
            count: r.get(1)?,
        })
    })?;
    let categories = rows.collect::<Result<Vec<_>, _>>()?;
    Ok(categories)
}

/// タイトル・本文・分類・対象シーン/設定の更新。状態・出どころ・展開元は変更しない。
pub fn update(conn: &Connection, id: &str, input: &IdeaInput) -> AppResult<Idea> {
    let (title, body, category) = validate_fields(input)?;
    let project_id = project_id_of(conn, id)?;
    check_links(
        conn,
        &project_id,
        input.scene_id.as_deref(),
        input.entity_id.as_deref(),
    )?;
    let before = get(conn, id)?;
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "UPDATE ideas
         SET title = ?1, body = ?2, category = ?3, scene_id = ?4, entity_id = ?5, updated_at = ?6
         WHERE id = ?7",
        params![
            title,
            body,
            category,
            input.scene_id,
            input.entity_id,
            now_ms(),
            id
        ],
    )?;
    let after = get(&tx, id)?;
    idea_event::record_edited(&tx, &before, &after)?;
    tx.commit()?;
    Ok(after)
}

/// 状態（未判断・採用・保留・却下）の変更。
pub fn set_status(conn: &Connection, id: &str, status: IdeaStatus) -> AppResult<Idea> {
    let before = get(conn, id)?;
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "UPDATE ideas SET status = ?1, updated_at = ?2 WHERE id = ?3",
        params![status.as_str(), now_ms(), id],
    )?;
    let after = get(&tx, id)?;
    // 状態が変わったときだけ記録される（同じ状態への変更は記録しない）
    idea_event::record_status_changed(&tx, &before, &after)?;
    tx.commit()?;
    Ok(after)
}

/// アイデアを削除する。このアイデアから展開された案は残り、展開元の参照だけが外れる。
pub fn delete(conn: &Connection, id: &str) -> AppResult<()> {
    let changed = conn.execute("DELETE FROM ideas WHERE id = ?1", [id])?;
    if changed == 0 {
        return Err(not_found());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use crate::knowledge::entity::EntityKind;
    use crate::knowledge::{chapter, project};
    use serde_json::json;

    fn input(title: &str) -> IdeaInput {
        IdeaInput {
            title: title.into(),
            ..Default::default()
        }
    }

    fn manual() -> IdeaSource {
        IdeaSource::default()
    }

    fn insert_run(conn: &Connection, project_id: &str) -> String {
        let id = new_id();
        conn.execute(
            "INSERT INTO ai_runs (id, project_id, kind, model, status, prompt, started_at)
             VALUES (?1, ?2, 'ideas', 'm', 'completed', 'p', 0)",
            params![id, project_id],
        )
        .unwrap();
        id
    }

    #[test]
    fn create_and_get_with_defaults() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();

        let idea = create(&conn, &p.id, &input("  裏切りの展開  "), &manual()).unwrap();
        assert_eq!(idea.title, "裏切りの展開", "前後の空白は除去される");
        assert_eq!(idea.status, IdeaStatus::New);
        assert_eq!(idea.origin, IdeaOrigin::Manual);
        assert_eq!(idea.category, "");
        assert!(idea.parent_idea_id.is_none() && idea.scene_id.is_none() && idea.ai_run_id.is_none());
        assert_eq!(get(&conn, &idea.id).unwrap(), idea);
    }

    #[test]
    fn validation_rules() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();

        let bad_inputs = [
            input(" "),
            input(&"あ".repeat(201)),
            IdeaInput {
                body: "あ".repeat(MAX_BODY_CHARS + 1),
                ..input("題")
            },
            IdeaInput {
                category: "あ".repeat(MAX_CATEGORY_CHARS + 1),
                ..input("題")
            },
            IdeaInput {
                category: "a\nb".into(),
                ..input("題")
            },
        ];
        for bad in &bad_inputs {
            assert!(
                matches!(
                    create(&conn, &p.id, bad, &manual()).unwrap_err(),
                    AppError::Validation(_)
                ),
                "{bad:?} は拒否されるべき"
            );
        }
        // 上限ちょうどは通る
        let ok = IdeaInput {
            body: "あ".repeat(MAX_BODY_CHARS),
            category: "あ".repeat(MAX_CATEGORY_CHARS),
            ..input(&"あ".repeat(200))
        };
        create(&conn, &p.id, &ok, &manual()).unwrap();

        assert!(matches!(
            create(&conn, "nope", &input("題"), &manual()).unwrap_err(),
            AppError::NotFound(_)
        ));
        assert!(list(&conn, &p.id, &IdeaFilter::default()).unwrap().len() == 1);
    }

    #[test]
    fn scene_and_entity_links_must_be_in_same_project() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        let ch = chapter::create(&conn, &p.id, "第一章", "").unwrap();
        let sc = scene::create(&conn, &ch.id, "出発", "").unwrap();
        let en = entity::create(&conn, &p.id, EntityKind::Character, "アキラ", "", &json!({})).unwrap();

        let other = project::create(&conn, "別の作品").unwrap();
        let o_ch = chapter::create(&conn, &other.id, "他の章", "").unwrap();
        let o_sc = scene::create(&conn, &o_ch.id, "他のシーン", "").unwrap();
        let o_en = entity::create(&conn, &other.id, EntityKind::Character, "他人", "", &json!({})).unwrap();

        let linked = IdeaInput {
            scene_id: Some(sc.id.clone()),
            entity_id: Some(en.id.clone()),
            ..input("関連あり")
        };
        let idea = create(&conn, &p.id, &linked, &manual()).unwrap();
        assert_eq!(idea.scene_id.as_deref(), Some(sc.id.as_str()));
        assert_eq!(idea.entity_id.as_deref(), Some(en.id.as_str()));

        let foreign_scene = IdeaInput {
            scene_id: Some(o_sc.id.clone()),
            ..input("x")
        };
        let foreign_entity = IdeaInput {
            entity_id: Some(o_en.id.clone()),
            ..input("x")
        };
        for bad in [&foreign_scene, &foreign_entity] {
            assert!(matches!(
                create(&conn, &p.id, bad, &manual()).unwrap_err(),
                AppError::Validation(_)
            ));
            assert!(matches!(
                update(&conn, &idea.id, bad).unwrap_err(),
                AppError::Validation(_)
            ));
        }
        let missing = IdeaInput {
            scene_id: Some("nope".into()),
            ..input("x")
        };
        assert!(matches!(
            create(&conn, &p.id, &missing, &manual()).unwrap_err(),
            AppError::NotFound(_)
        ));
    }

    #[test]
    fn database_itself_rejects_cross_project_links() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        let other = project::create(&conn, "別の作品").unwrap();
        let o_ch = chapter::create(&conn, &other.id, "他の章", "").unwrap();
        let o_sc = scene::create(&conn, &o_ch.id, "他のシーン", "").unwrap();
        let o_en = entity::create(&conn, &other.id, EntityKind::Character, "他人", "", &json!({})).unwrap();

        // Rust側の検証を通さず、SQLを直接実行しても拒否される
        for column in ["scene_id", "entity_id"] {
            let target = if column == "scene_id" { &o_sc.id } else { &o_en.id };
            let result = conn.execute(
                &format!(
                    "INSERT INTO ideas (id, project_id, title, {column}, created_at, updated_at)
                     VALUES (?1, ?2, 't', ?3, 0, 0)"
                ),
                params![new_id(), p.id, target],
            );
            assert!(result.is_err(), "{column} が別の作品を指せてしまう");
        }
    }

    #[test]
    fn update_changes_content_but_not_status_or_origin() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        let ch = chapter::create(&conn, &p.id, "第一章", "").unwrap();
        let sc = scene::create(&conn, &ch.id, "出発", "").unwrap();

        let idea = create(&conn, &p.id, &input("旧題"), &manual()).unwrap();
        set_status(&conn, &idea.id, IdeaStatus::OnHold).unwrap();

        let updated = update(
            &conn,
            &idea.id,
            &IdeaInput {
                title: "新題".into(),
                body: "本文".into(),
                category: " 伏線 ".into(),
                scene_id: Some(sc.id.clone()),
                entity_id: None,
            },
        )
        .unwrap();
        assert_eq!(updated.title, "新題");
        assert_eq!(updated.body, "本文");
        assert_eq!(updated.category, "伏線");
        assert_eq!(updated.scene_id.as_deref(), Some(sc.id.as_str()));
        assert_eq!(updated.status, IdeaStatus::OnHold, "編集では状態は変わらない");
        assert_eq!(updated.origin, IdeaOrigin::Manual);
        assert!(updated.updated_at >= idea.updated_at);

        // 関連を外せる
        let cleared = update(&conn, &idea.id, &input("新題")).unwrap();
        assert!(cleared.scene_id.is_none());

        assert!(matches!(
            update(&conn, "nope", &input("題")).unwrap_err(),
            AppError::NotFound(_)
        ));
        assert!(matches!(
            update(&conn, &idea.id, &input(" ")).unwrap_err(),
            AppError::Validation(_)
        ));
        assert_eq!(get(&conn, &idea.id).unwrap().title, "新題", "拒否時は変更されない");
    }

    #[test]
    fn status_changes_and_filtering() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        let other = project::create(&conn, "別の作品").unwrap();

        let mk = |title: &str, category: &str| {
            create(
                &conn,
                &p.id,
                &IdeaInput {
                    category: category.into(),
                    ..input(title)
                },
                &manual(),
            )
            .unwrap()
        };
        let a = mk("A", "伏線");
        let b = mk("B", "伏線");
        mk("C", "");
        let d = mk("D", "結末");
        create(&conn, &other.id, &input("他作品のアイデア"), &manual()).unwrap();

        set_status(&conn, &a.id, IdeaStatus::Adopted).unwrap();
        set_status(&conn, &b.id, IdeaStatus::Rejected).unwrap();
        set_status(&conn, &d.id, IdeaStatus::Adopted).unwrap();

        let titles = |filter: IdeaFilter| -> Vec<String> {
            let mut t: Vec<String> = list(&conn, &p.id, &filter)
                .unwrap()
                .into_iter()
                .map(|i| i.title)
                .collect();
            t.sort();
            t
        };
        assert_eq!(titles(IdeaFilter::default()), ["A", "B", "C", "D"], "他の作品は含まれない");
        assert_eq!(
            titles(IdeaFilter { status: Some(IdeaStatus::Adopted), category: None }),
            ["A", "D"]
        );
        assert_eq!(
            titles(IdeaFilter { status: None, category: Some("伏線".into()) }),
            ["A", "B"]
        );
        assert_eq!(
            titles(IdeaFilter { status: Some(IdeaStatus::Adopted), category: Some("伏線".into()) }),
            ["A"]
        );
        assert_eq!(
            titles(IdeaFilter { status: None, category: Some("".into()) }),
            ["C"],
            "空文字は未分類"
        );
        assert_eq!(
            titles(IdeaFilter { status: Some(IdeaStatus::OnHold), category: None }),
            Vec::<String>::new()
        );

        assert_eq!(
            list_categories(&conn, &p.id).unwrap(),
            vec![
                CategoryCount { category: "伏線".into(), count: 2 },
                CategoryCount { category: "結末".into(), count: 1 },
            ]
        );

        assert!(matches!(
            set_status(&conn, "nope", IdeaStatus::Adopted).unwrap_err(),
            AppError::NotFound(_)
        ));
    }

    #[test]
    fn ai_source_is_validated() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        let other = project::create(&conn, "別の作品").unwrap();
        let parent = create(&conn, &p.id, &input("起点"), &manual()).unwrap();
        let foreign_parent = create(&conn, &other.id, &input("他作品"), &manual()).unwrap();
        let run = insert_run(&conn, &p.id);
        let foreign_run = insert_run(&conn, &other.id);

        let ai = IdeaSource {
            origin: IdeaOrigin::Ai,
            parent_idea_id: Some(parent.id.clone()),
            ai_run_id: Some(run.clone()),
        };
        let idea = create(&conn, &p.id, &input("AIの案"), &ai).unwrap();
        assert_eq!(idea.origin, IdeaOrigin::Ai);
        assert_eq!(idea.status, IdeaStatus::New, "AIの案も未判断から始まる");
        assert_eq!(idea.parent_idea_id.as_deref(), Some(parent.id.as_str()));
        assert_eq!(idea.ai_run_id.as_deref(), Some(run.as_str()));

        let bad_sources = [
            IdeaSource { parent_idea_id: Some(foreign_parent.id.clone()), ..ai.clone() },
            IdeaSource { ai_run_id: Some(foreign_run), ..ai.clone() },
            // 手入力にAI実行履歴は付けられない
            IdeaSource { origin: IdeaOrigin::Manual, ..ai.clone() },
        ];
        for bad in &bad_sources {
            assert!(matches!(
                create(&conn, &p.id, &input("x"), bad).unwrap_err(),
                AppError::Validation(_)
            ));
        }
        for missing in [
            IdeaSource { parent_idea_id: Some("nope".into()), ..ai.clone() },
            IdeaSource { ai_run_id: Some("nope".into()), ..ai.clone() },
        ] {
            assert!(matches!(
                create(&conn, &p.id, &input("x"), &missing).unwrap_err(),
                AppError::NotFound(_)
            ));
        }
    }

    #[test]
    fn deleting_parent_or_run_keeps_the_idea() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        let parent = create(&conn, &p.id, &input("起点"), &manual()).unwrap();
        let run = insert_run(&conn, &p.id);
        let child = create(
            &conn,
            &p.id,
            &input("展開案"),
            &IdeaSource {
                origin: IdeaOrigin::Ai,
                parent_idea_id: Some(parent.id.clone()),
                ai_run_id: Some(run.clone()),
            },
        )
        .unwrap();

        delete(&conn, &parent.id).unwrap();
        assert!(matches!(get(&conn, &parent.id).unwrap_err(), AppError::NotFound(_)));
        let loaded = get(&conn, &child.id).unwrap();
        assert!(loaded.parent_idea_id.is_none(), "展開元が消えても案は残る");
        assert_eq!(loaded.ai_run_id.as_deref(), Some(run.as_str()));

        conn.execute("DELETE FROM ai_runs WHERE id = ?1", [&run]).unwrap();
        assert!(get(&conn, &child.id).unwrap().ai_run_id.is_none());

        assert!(matches!(delete(&conn, "nope").unwrap_err(), AppError::NotFound(_)));
    }

    #[test]
    fn deleting_scene_chapter_or_entity_keeps_the_idea() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        let ch1 = chapter::create(&conn, &p.id, "第一章", "").unwrap();
        let ch2 = chapter::create(&conn, &p.id, "第二章", "").unwrap();
        let s1 = scene::create(&conn, &ch1.id, "場面1", "").unwrap();
        let s2 = scene::create(&conn, &ch2.id, "場面2", "").unwrap();
        let en = entity::create(&conn, &p.id, EntityKind::Character, "アキラ", "", &json!({})).unwrap();

        let mk = |scene_id: &str, entity_id: Option<&str>| {
            create(
                &conn,
                &p.id,
                &IdeaInput {
                    scene_id: Some(scene_id.into()),
                    entity_id: entity_id.map(String::from),
                    ..input("案")
                },
                &manual(),
            )
            .unwrap()
        };
        let on_scene = mk(&s1.id, Some(&en.id));
        let on_chapter = mk(&s2.id, None);

        // シーンの削除：関連だけ外れ、設定への関連は残る
        scene::delete(&conn, &s1.id).unwrap();
        let a = get(&conn, &on_scene.id).unwrap();
        assert!(a.scene_id.is_none());
        assert_eq!(a.entity_id.as_deref(), Some(en.id.as_str()));

        // 設定の削除
        entity::delete(&conn, &en.id).unwrap();
        assert!(get(&conn, &on_scene.id).unwrap().entity_id.is_none());

        // 章の削除（配下のシーンが連鎖削除される）
        chapter::delete(&conn, &ch2.id).unwrap();
        assert!(get(&conn, &on_chapter.id).unwrap().scene_id.is_none());
    }

    #[test]
    fn deleting_project_removes_its_ideas() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        let ch = chapter::create(&conn, &p.id, "第一章", "").unwrap();
        let sc = scene::create(&conn, &ch.id, "場面", "").unwrap();
        let en = entity::create(&conn, &p.id, EntityKind::Location, "村", "", &json!({})).unwrap();
        let parent = create(&conn, &p.id, &input("起点"), &manual()).unwrap();
        create(
            &conn,
            &p.id,
            &IdeaInput {
                scene_id: Some(sc.id.clone()),
                entity_id: Some(en.id.clone()),
                ..input("案")
            },
            &IdeaSource {
                origin: IdeaOrigin::Ai,
                parent_idea_id: Some(parent.id.clone()),
                ai_run_id: Some(insert_run(&conn, &p.id)),
            },
        )
        .unwrap();

        let keep = project::create(&conn, "残す作品").unwrap();
        create(&conn, &keep.id, &input("残る案"), &manual()).unwrap();

        project::delete(&conn, &p.id).unwrap();
        let remaining: i64 = conn
            .query_row("SELECT COUNT(*) FROM ideas WHERE project_id = ?1", [&p.id], |r| r.get(0))
            .unwrap();
        assert_eq!(remaining, 0);
        assert_eq!(list(&conn, &keep.id, &IdeaFilter::default()).unwrap().len(), 1);
    }

    #[test]
    fn enums_round_trip_through_strings() {
        for s in [IdeaStatus::New, IdeaStatus::Adopted, IdeaStatus::OnHold, IdeaStatus::Rejected] {
            assert_eq!(IdeaStatus::parse(s.as_str()), Some(s));
        }
        for o in [IdeaOrigin::Manual, IdeaOrigin::Ai] {
            assert_eq!(IdeaOrigin::parse(o.as_str()), Some(o));
        }
        assert_eq!(IdeaStatus::parse("unknown"), None);
        assert_eq!(IdeaOrigin::parse("unknown"), None);
    }

    #[test]
    fn json_shapes_match_the_frontend_contract() {
        // フロントとやり取りするJSONの形（camelCase・snake_caseの列挙値）
        let filter: IdeaFilter =
            serde_json::from_value(json!({"status": "on_hold", "category": "伏線"})).unwrap();
        assert_eq!(filter.status, Some(IdeaStatus::OnHold));
        let source: IdeaSource =
            serde_json::from_value(json!({"origin": "ai", "parentIdeaId": "p", "aiRunId": "r"})).unwrap();
        assert_eq!(source.origin, IdeaOrigin::Ai);
        assert_eq!(source.parent_idea_id.as_deref(), Some("p"));
        let empty: IdeaSource = serde_json::from_value(json!({})).unwrap();
        assert_eq!(empty.origin, IdeaOrigin::Manual);
        let parsed: IdeaInput = serde_json::from_value(json!({"title": "題", "sceneId": "s"})).unwrap();
        assert_eq!(parsed.scene_id.as_deref(), Some("s"));
        assert_eq!(parsed.body, "");

        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        let idea = create(&conn, &p.id, &input("題"), &manual()).unwrap();
        let v = serde_json::to_value(&idea).unwrap();
        assert_eq!(v["status"], "new");
        assert_eq!(v["origin"], "manual");
        assert!(v["parentIdeaId"].is_null() && v["projectId"].is_string());
    }
}
