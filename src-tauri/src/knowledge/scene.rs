use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;

use super::chapter;
use super::common::{
    ensure_same_set, new_id, now_ms, validate_name, validate_text, MAX_CONTENT_BYTES,
    MAX_SUMMARY_CHARS, MAX_TITLE_CHARS,
};
use crate::error::{AppError, AppResult};

/// シーン（本文つき）。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Scene {
    pub id: String,
    pub project_id: String,
    pub chapter_id: String,
    pub title: String,
    pub summary: String,
    /// Tiptap JSON（正本）。未編集なら空文字。
    pub content: String,
    /// 検索・文字数用のプレーンテキスト。
    pub content_text: String,
    pub position: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

/// 一覧用（本文を含まない軽量版）。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneListItem {
    pub id: String,
    pub project_id: String,
    pub chapter_id: String,
    pub title: String,
    pub summary: String,
    pub position: i64,
    /// 本文の文字数（改行を除く content_text の文字数）。
    pub char_count: i64,
}

const COLS: &str =
    "id, project_id, chapter_id, title, summary, content, content_text, position, created_at, updated_at";

/// 他テーブルとJOINするとき用（エイリアス s）。
pub(crate) const ITEM_COLS_S: &str =
    "s.id, s.project_id, s.chapter_id, s.title, s.summary, s.position, length(replace(s.content_text, char(10), ''))";

fn from_row(row: &Row<'_>) -> rusqlite::Result<Scene> {
    Ok(Scene {
        id: row.get(0)?,
        project_id: row.get(1)?,
        chapter_id: row.get(2)?,
        title: row.get(3)?,
        summary: row.get(4)?,
        content: row.get(5)?,
        content_text: row.get(6)?,
        position: row.get(7)?,
        created_at: row.get(8)?,
        updated_at: row.get(9)?,
    })
}

pub(crate) fn item_from_row(row: &Row<'_>) -> rusqlite::Result<SceneListItem> {
    Ok(SceneListItem {
        id: row.get(0)?,
        project_id: row.get(1)?,
        chapter_id: row.get(2)?,
        title: row.get(3)?,
        summary: row.get(4)?,
        position: row.get(5)?,
        char_count: row.get(6)?,
    })
}

fn not_found() -> AppError {
    AppError::NotFound("シーンが見つかりません。".into())
}

/// 本文がTiptap JSON（オブジェクト）として妥当か検証する。空文字は「未編集」として許可。
fn validate_content(content: &str, content_text: &str) -> AppResult<()> {
    if content.len() > MAX_CONTENT_BYTES || content_text.len() > MAX_CONTENT_BYTES {
        return Err(AppError::Validation("本文が大きすぎます。".into()));
    }
    if content.is_empty() {
        return Ok(());
    }
    match serde_json::from_str::<serde_json::Value>(content) {
        Ok(v) if v.is_object() => Ok(()),
        _ => Err(AppError::Validation(
            "本文データの形式が正しくありません。".into(),
        )),
    }
}

/// 章の末尾にシーンを追加する。
pub fn create(
    conn: &Connection,
    chapter_id: &str,
    title: &str,
    summary: &str,
) -> AppResult<Scene> {
    let title = validate_name("シーンタイトル", title, MAX_TITLE_CHARS)?;
    let summary = validate_text("シーンの概要", summary, MAX_SUMMARY_CHARS)?;
    let project_id = chapter::project_id_of(conn, chapter_id)?;

    let position: i64 = conn.query_row(
        "SELECT COALESCE(MAX(position), -1) + 1 FROM scenes WHERE chapter_id = ?1",
        [chapter_id],
        |r| r.get(0),
    )?;
    let now = now_ms();
    let scene = Scene {
        id: new_id(),
        project_id,
        chapter_id: chapter_id.to_string(),
        title,
        summary,
        content: String::new(),
        content_text: String::new(),
        position,
        created_at: now,
        updated_at: now,
    };
    conn.execute(
        "INSERT INTO scenes
            (id, project_id, chapter_id, title, summary, content, content_text, position, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        params![
            scene.id,
            scene.project_id,
            scene.chapter_id,
            scene.title,
            scene.summary,
            scene.content,
            scene.content_text,
            scene.position,
            scene.created_at,
            scene.updated_at
        ],
    )?;
    Ok(scene)
}

pub fn get(conn: &Connection, id: &str) -> AppResult<Scene> {
    conn.query_row(
        &format!("SELECT {COLS} FROM scenes WHERE id = ?1"),
        [id],
        from_row,
    )
    .optional()?
    .ok_or_else(not_found)
}

pub fn get_item(conn: &Connection, id: &str) -> AppResult<SceneListItem> {
    conn.query_row(
        &format!("SELECT {ITEM_COLS_S} FROM scenes s WHERE s.id = ?1"),
        [id],
        item_from_row,
    )
    .optional()?
    .ok_or_else(not_found)
}

pub fn project_id_of(conn: &Connection, id: &str) -> AppResult<String> {
    conn.query_row("SELECT project_id FROM scenes WHERE id = ?1", [id], |r| {
        r.get(0)
    })
    .optional()?
    .ok_or_else(not_found)
}

pub fn list(conn: &Connection, chapter_id: &str) -> AppResult<Vec<SceneListItem>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {ITEM_COLS_S} FROM scenes s WHERE s.chapter_id = ?1 ORDER BY s.position, s.id"
    ))?;
    let rows = stmt.query_map([chapter_id], item_from_row)?;
    let items = rows.collect::<Result<Vec<_>, _>>()?;
    Ok(items)
}

/// タイトルと概要の更新（本文は変更しない）。
pub fn update_meta(
    conn: &Connection,
    id: &str,
    title: &str,
    summary: &str,
) -> AppResult<SceneListItem> {
    let title = validate_name("シーンタイトル", title, MAX_TITLE_CHARS)?;
    let summary = validate_text("シーンの概要", summary, MAX_SUMMARY_CHARS)?;
    let changed = conn.execute(
        "UPDATE scenes SET title = ?1, summary = ?2, updated_at = ?3 WHERE id = ?4",
        params![title, summary, now_ms(), id],
    )?;
    if changed == 0 {
        return Err(not_found());
    }
    get_item(conn, id)
}

/// 本文の保存（自動保存から呼ばれる）。更新時刻（ミリ秒）を返す。
pub fn save_content(
    conn: &Connection,
    id: &str,
    content: &str,
    content_text: &str,
) -> AppResult<i64> {
    validate_content(content, content_text)?;
    let now = now_ms();
    let changed = conn.execute(
        "UPDATE scenes SET content = ?1, content_text = ?2, updated_at = ?3 WHERE id = ?4",
        params![content, content_text, now, id],
    )?;
    if changed == 0 {
        return Err(not_found());
    }
    Ok(now)
}

pub fn delete(conn: &Connection, id: &str) -> AppResult<()> {
    let changed = conn.execute("DELETE FROM scenes WHERE id = ?1", [id])?;
    if changed == 0 {
        return Err(not_found());
    }
    Ok(())
}

/// 章内のシーンの順序を `ordered_ids` の順にする。章内のシーンをすべて過不足なく指定すること。
pub fn reorder(
    conn: &Connection,
    chapter_id: &str,
    ordered_ids: &[String],
) -> AppResult<Vec<SceneListItem>> {
    chapter::project_id_of(conn, chapter_id)?;
    let current = list(conn, chapter_id)?;
    ensure_same_set(current.iter().map(|s| s.id.as_str()), ordered_ids)?;

    let tx = conn.unchecked_transaction()?;
    for (index, id) in ordered_ids.iter().enumerate() {
        tx.execute(
            "UPDATE scenes SET position = ?1 WHERE id = ?2 AND chapter_id = ?3",
            params![index as i64, id, chapter_id],
        )?;
    }
    tx.commit()?;
    list(conn, chapter_id)
}

/// シーンを同じ作品内の別の章の末尾へ移動する。
pub fn move_to_chapter(
    conn: &Connection,
    id: &str,
    chapter_id: &str,
) -> AppResult<SceneListItem> {
    let scene_project = project_id_of(conn, id)?;
    let chapter_project = chapter::project_id_of(conn, chapter_id)?;
    if scene_project != chapter_project {
        return Err(AppError::Validation(
            "別の作品の章へは移動できません。".into(),
        ));
    }
    let position: i64 = conn.query_row(
        "SELECT COALESCE(MAX(position), -1) + 1 FROM scenes WHERE chapter_id = ?1",
        [chapter_id],
        |r| r.get(0),
    )?;
    conn.execute(
        "UPDATE scenes SET chapter_id = ?1, position = ?2, updated_at = ?3 WHERE id = ?4",
        params![chapter_id, position, now_ms(), id],
    )?;
    get_item(conn, id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use crate::knowledge::project;

    fn setup(conn: &Connection) -> (String, String) {
        let p = project::create(conn, "作品").unwrap();
        let c = chapter::create(conn, &p.id, "第一章", "").unwrap();
        (p.id, c.id)
    }

    #[test]
    fn create_list_and_positions() {
        let conn = db::open_in_memory().unwrap();
        let (project_id, chapter_id) = setup(&conn);

        let a = create(&conn, &chapter_id, "出発", "").unwrap();
        let b = create(&conn, &chapter_id, "到着", "").unwrap();
        assert_eq!(a.project_id, project_id);
        assert_eq!((a.position, b.position), (0, 1));
        assert!(a.content.is_empty());

        let items = list(&conn, &chapter_id).unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].title, "出発");
        assert_eq!(items[0].char_count, 0);
    }

    #[test]
    fn save_content_updates_text_and_count() {
        let conn = db::open_in_memory().unwrap();
        let (_, chapter_id) = setup(&conn);
        let s = create(&conn, &chapter_id, "出発", "").unwrap();

        let content = r#"{"type":"doc","content":[]}"#;
        save_content(&conn, &s.id, content, "朝が来た").unwrap();

        let loaded = get(&conn, &s.id).unwrap();
        assert_eq!(loaded.content, content);
        assert_eq!(loaded.content_text, "朝が来た");
        assert_eq!(get_item(&conn, &s.id).unwrap().char_count, 4);
    }

    #[test]
    fn save_content_rejects_invalid_json() {
        let conn = db::open_in_memory().unwrap();
        let (_, chapter_id) = setup(&conn);
        let s = create(&conn, &chapter_id, "出発", "").unwrap();

        for bad in ["not json", "[1,2,3]", "\"text\""] {
            assert!(
                matches!(
                    save_content(&conn, &s.id, bad, "").unwrap_err(),
                    AppError::Validation(_)
                ),
                "{bad} は拒否されるべき"
            );
        }
        assert!(get(&conn, &s.id).unwrap().content.is_empty(), "拒否時は保存されない");
    }

    #[test]
    fn update_meta_keeps_content() {
        let conn = db::open_in_memory().unwrap();
        let (_, chapter_id) = setup(&conn);
        let s = create(&conn, &chapter_id, "旧題", "").unwrap();
        save_content(&conn, &s.id, r#"{"type":"doc"}"#, "本文").unwrap();

        let item = update_meta(&conn, &s.id, "新題", "概要").unwrap();
        assert_eq!(item.title, "新題");
        assert_eq!(get(&conn, &s.id).unwrap().content_text, "本文");
    }

    #[test]
    fn deleting_chapter_deletes_scenes() {
        let conn = db::open_in_memory().unwrap();
        let (_, chapter_id) = setup(&conn);
        let s = create(&conn, &chapter_id, "出発", "").unwrap();

        chapter::delete(&conn, &chapter_id).unwrap();
        assert!(matches!(get(&conn, &s.id).unwrap_err(), AppError::NotFound(_)));
    }

    #[test]
    fn create_requires_existing_chapter() {
        let conn = db::open_in_memory().unwrap();
        assert!(matches!(
            create(&conn, "nope", "題", "").unwrap_err(),
            AppError::NotFound(_)
        ));
    }

    #[test]
    fn char_count_ignores_newlines() {
        let conn = db::open_in_memory().unwrap();
        let (_, chapter_id) = setup(&conn);
        let s = create(&conn, &chapter_id, "出発", "").unwrap();
        save_content(&conn, &s.id, r#"{"type":"doc"}"#, "朝\nが\n来た").unwrap();
        assert_eq!(get_item(&conn, &s.id).unwrap().char_count, 4);
    }

    #[test]
    fn reorder_changes_order_and_rejects_bad_sets() {
        let conn = db::open_in_memory().unwrap();
        let (_, chapter_id) = setup(&conn);
        let a = create(&conn, &chapter_id, "A", "").unwrap();
        let b = create(&conn, &chapter_id, "B", "").unwrap();
        let c = create(&conn, &chapter_id, "C", "").unwrap();

        let items = reorder(&conn, &chapter_id, &[b.id.clone(), c.id.clone(), a.id.clone()]).unwrap();
        let titles: Vec<_> = items.iter().map(|s| s.title.as_str()).collect();
        assert_eq!(titles, ["B", "C", "A"]);

        assert!(matches!(
            reorder(&conn, &chapter_id, &[a.id.clone(), b.id.clone()]).unwrap_err(),
            AppError::Validation(_)
        ));
    }

    #[test]
    fn move_to_chapter_appends_and_keeps_content() {
        let conn = db::open_in_memory().unwrap();
        let (project_id, chapter1) = setup(&conn);
        let chapter2 = chapter::create(&conn, &project_id, "第二章", "").unwrap().id;
        let existing = create(&conn, &chapter2, "既存", "").unwrap();
        let moving = create(&conn, &chapter1, "移動する", "").unwrap();
        save_content(&conn, &moving.id, r#"{"type":"doc"}"#, "本文").unwrap();

        let moved = move_to_chapter(&conn, &moving.id, &chapter2).unwrap();
        assert_eq!(moved.chapter_id, chapter2);
        assert_eq!(moved.position, existing.position + 1);
        assert_eq!(get(&conn, &moving.id).unwrap().content_text, "本文");
        assert!(list(&conn, &chapter1).unwrap().is_empty());
    }

    #[test]
    fn move_to_chapter_rejects_other_project() {
        let conn = db::open_in_memory().unwrap();
        let (_, chapter1) = setup(&conn);
        let other = project::create(&conn, "別の作品").unwrap();
        let foreign = chapter::create(&conn, &other.id, "他の章", "").unwrap();
        let s = create(&conn, &chapter1, "出発", "").unwrap();

        assert!(matches!(
            move_to_chapter(&conn, &s.id, &foreign.id).unwrap_err(),
            AppError::Validation(_)
        ));
        assert_eq!(get(&conn, &s.id).unwrap().chapter_id, chapter1);
    }

    /// 指定バイト数ちょうどの、妥当なTiptap JSON（オブジェクト）。
    fn doc_of_bytes(bytes: usize) -> String {
        let head = r#"{"type":"doc","pad":""#;
        let tail = r#""}"#;
        let doc = format!("{head}{}{tail}", "a".repeat(bytes - head.len() - tail.len()));
        assert_eq!(doc.len(), bytes);
        doc
    }

    #[test]
    fn save_content_accepts_the_maximum_size_and_rejects_one_byte_more() {
        let conn = db::open_in_memory().unwrap();
        let (_, chapter_id) = setup(&conn);
        let s = create(&conn, &chapter_id, "長編", "").unwrap();

        let max = doc_of_bytes(MAX_CONTENT_BYTES);
        save_content(&conn, &s.id, &max, "本文").unwrap();
        assert_eq!(get(&conn, &s.id).unwrap().content.len(), MAX_CONTENT_BYTES);

        // 1バイトでも超えると拒否され、直前の本文はそのまま残る
        let over = doc_of_bytes(MAX_CONTENT_BYTES + 1);
        let err = save_content(&conn, &s.id, &over, "別の本文").unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
        assert!(err.to_string().contains("大きすぎ"));
        let kept = get(&conn, &s.id).unwrap();
        assert_eq!(kept.content.len(), MAX_CONTENT_BYTES);
        assert_eq!(kept.content_text, "本文");
    }

    #[test]
    fn save_content_limits_the_plain_text_by_bytes_too() {
        let conn = db::open_in_memory().unwrap();
        let (_, chapter_id) = setup(&conn);
        let s = create(&conn, &chapter_id, "長編", "").unwrap();
        let doc = r#"{"type":"doc"}"#;

        // 日本語は1文字3バイト。上限以下なら保存でき、あと1文字でも超えると拒否される
        let fits = "あ".repeat(MAX_CONTENT_BYTES / 3);
        assert!(fits.len() <= MAX_CONTENT_BYTES);
        save_content(&conn, &s.id, doc, &fits).unwrap();
        assert_eq!(get(&conn, &s.id).unwrap().content_text.chars().count(), MAX_CONTENT_BYTES / 3);

        let over = "あ".repeat(MAX_CONTENT_BYTES / 3 + 1);
        assert!(over.len() > MAX_CONTENT_BYTES);
        assert!(matches!(
            save_content(&conn, &s.id, doc, &over).unwrap_err(),
            AppError::Validation(_)
        ));
        assert_eq!(get(&conn, &s.id).unwrap().content_text.chars().count(), MAX_CONTENT_BYTES / 3);
    }

    #[test]
    fn multibyte_text_and_emoji_round_trip_without_loss() {
        let conn = db::open_in_memory().unwrap();
        let (_, chapter_id) = setup(&conn);
        let s = create(&conn, &chapter_id, "記号", "").unwrap();

        let text = "朝🌅が来た\n日本語と English と 👨‍👩‍👧";
        let content = serde_json::json!({
            "type": "doc",
            "content": [{ "type": "paragraph", "content": [{ "type": "text", "text": text }] }]
        })
        .to_string();
        save_content(&conn, &s.id, &content, text).unwrap();

        let loaded = get(&conn, &s.id).unwrap();
        assert_eq!(loaded.content, content);
        assert_eq!(loaded.content_text, text);
        assert_eq!(get_item(&conn, &s.id).unwrap().char_count, text.chars().filter(|c| *c != '\n').count() as i64);
    }
}
