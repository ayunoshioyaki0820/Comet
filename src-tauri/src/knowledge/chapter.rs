use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;

use super::common::{
    ensure_same_set, new_id, now_ms, require_project, validate_name, validate_text,
    MAX_SUMMARY_CHARS, MAX_TITLE_CHARS,
};
use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Chapter {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub summary: String,
    pub position: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

const COLS: &str = "id, project_id, title, summary, position, created_at, updated_at";

fn from_row(row: &Row<'_>) -> rusqlite::Result<Chapter> {
    Ok(Chapter {
        id: row.get(0)?,
        project_id: row.get(1)?,
        title: row.get(2)?,
        summary: row.get(3)?,
        position: row.get(4)?,
        created_at: row.get(5)?,
        updated_at: row.get(6)?,
    })
}

fn not_found() -> AppError {
    AppError::NotFound("章が見つかりません。".into())
}

/// 末尾に追加する。
pub fn create(
    conn: &Connection,
    project_id: &str,
    title: &str,
    summary: &str,
) -> AppResult<Chapter> {
    let title = validate_name("章タイトル", title, MAX_TITLE_CHARS)?;
    let summary = validate_text("章の概要", summary, MAX_SUMMARY_CHARS)?;
    require_project(conn, project_id)?;

    let position: i64 = conn.query_row(
        "SELECT COALESCE(MAX(position), -1) + 1 FROM chapters WHERE project_id = ?1",
        [project_id],
        |r| r.get(0),
    )?;
    let now = now_ms();
    let chapter = Chapter {
        id: new_id(),
        project_id: project_id.to_string(),
        title,
        summary,
        position,
        created_at: now,
        updated_at: now,
    };
    conn.execute(
        "INSERT INTO chapters (id, project_id, title, summary, position, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            chapter.id,
            chapter.project_id,
            chapter.title,
            chapter.summary,
            chapter.position,
            chapter.created_at,
            chapter.updated_at
        ],
    )?;
    Ok(chapter)
}

pub fn get(conn: &Connection, id: &str) -> AppResult<Chapter> {
    conn.query_row(
        &format!("SELECT {COLS} FROM chapters WHERE id = ?1"),
        [id],
        from_row,
    )
    .optional()?
    .ok_or_else(not_found)
}

pub fn project_id_of(conn: &Connection, id: &str) -> AppResult<String> {
    conn.query_row("SELECT project_id FROM chapters WHERE id = ?1", [id], |r| {
        r.get(0)
    })
    .optional()?
    .ok_or_else(not_found)
}

pub fn list(conn: &Connection, project_id: &str) -> AppResult<Vec<Chapter>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLS} FROM chapters WHERE project_id = ?1 ORDER BY position, id"
    ))?;
    let rows = stmt.query_map([project_id], from_row)?;
    let chapters = rows.collect::<Result<Vec<_>, _>>()?;
    Ok(chapters)
}

pub fn update(conn: &Connection, id: &str, title: &str, summary: &str) -> AppResult<Chapter> {
    let title = validate_name("章タイトル", title, MAX_TITLE_CHARS)?;
    let summary = validate_text("章の概要", summary, MAX_SUMMARY_CHARS)?;
    let changed = conn.execute(
        "UPDATE chapters SET title = ?1, summary = ?2, updated_at = ?3 WHERE id = ?4",
        params![title, summary, now_ms(), id],
    )?;
    if changed == 0 {
        return Err(not_found());
    }
    get(conn, id)
}

/// 章と、その配下のシーンを削除する。
pub fn delete(conn: &Connection, id: &str) -> AppResult<()> {
    let changed = conn.execute("DELETE FROM chapters WHERE id = ?1", [id])?;
    if changed == 0 {
        return Err(not_found());
    }
    Ok(())
}

/// 章の順序を `ordered_ids` の順にする。作品内の章をすべて過不足なく指定すること。
pub fn reorder(
    conn: &Connection,
    project_id: &str,
    ordered_ids: &[String],
) -> AppResult<Vec<Chapter>> {
    let current = list(conn, project_id)?;
    ensure_same_set(current.iter().map(|c| c.id.as_str()), ordered_ids)?;

    let tx = conn.unchecked_transaction()?;
    for (index, id) in ordered_ids.iter().enumerate() {
        tx.execute(
            "UPDATE chapters SET position = ?1 WHERE id = ?2 AND project_id = ?3",
            params![index as i64, id, project_id],
        )?;
    }
    tx.commit()?;
    list(conn, project_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use crate::knowledge::project;

    #[test]
    fn positions_increase_and_list_is_ordered() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        let a = create(&conn, &p.id, "第一章", "").unwrap();
        let b = create(&conn, &p.id, "第二章", "概要").unwrap();
        assert_eq!((a.position, b.position), (0, 1));

        let titles: Vec<_> = list(&conn, &p.id)
            .unwrap()
            .into_iter()
            .map(|c| c.title)
            .collect();
        assert_eq!(titles, ["第一章", "第二章"]);
    }

    #[test]
    fn validation_and_not_found() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();

        assert!(matches!(
            create(&conn, &p.id, "  ", "").unwrap_err(),
            AppError::Validation(_)
        ));
        assert!(matches!(
            create(&conn, "no-such-project", "章", "").unwrap_err(),
            AppError::NotFound(_)
        ));
        assert!(matches!(
            update(&conn, "no-such-chapter", "章", "").unwrap_err(),
            AppError::NotFound(_)
        ));
    }

    #[test]
    fn update_and_delete() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        let c = create(&conn, &p.id, "旧題", "").unwrap();

        let updated = update(&conn, &c.id, "新題", "新しい概要").unwrap();
        assert_eq!(updated.title, "新題");
        assert_eq!(updated.summary, "新しい概要");

        delete(&conn, &c.id).unwrap();
        assert!(list(&conn, &p.id).unwrap().is_empty());
    }

    #[test]
    fn reorder_changes_list_order() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        let a = create(&conn, &p.id, "A", "").unwrap();
        let b = create(&conn, &p.id, "B", "").unwrap();
        let c = create(&conn, &p.id, "C", "").unwrap();

        let reordered = reorder(&conn, &p.id, &[c.id.clone(), a.id.clone(), b.id.clone()]).unwrap();
        let titles: Vec<_> = reordered.iter().map(|c| c.title.as_str()).collect();
        assert_eq!(titles, ["C", "A", "B"]);
        assert_eq!(reordered.iter().map(|c| c.position).collect::<Vec<_>>(), [0, 1, 2]);
    }

    #[test]
    fn reorder_rejects_missing_duplicate_or_foreign_ids() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        let a = create(&conn, &p.id, "A", "").unwrap();
        let b = create(&conn, &p.id, "B", "").unwrap();

        for bad in [
            vec![a.id.clone()],
            vec![a.id.clone(), a.id.clone()],
            vec![a.id.clone(), b.id.clone(), "other".to_string()],
        ] {
            assert!(matches!(
                reorder(&conn, &p.id, &bad).unwrap_err(),
                AppError::Validation(_)
            ));
        }
        // 拒否時は順序が変わらない
        let titles: Vec<_> = list(&conn, &p.id).unwrap().into_iter().map(|c| c.title).collect();
        assert_eq!(titles, ["A", "B"]);
    }
}
