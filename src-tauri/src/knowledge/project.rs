use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;

use super::common::{new_id, now_ms, validate_name};
use crate::error::{AppError, AppResult};

pub const MAX_NAME_CHARS: usize = 200;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub created_at: i64,
    pub updated_at: i64,
}

const COLS: &str = "id, name, created_at, updated_at";

fn from_row(row: &Row<'_>) -> rusqlite::Result<Project> {
    Ok(Project {
        id: row.get(0)?,
        name: row.get(1)?,
        created_at: row.get(2)?,
        updated_at: row.get(3)?,
    })
}

pub fn create(conn: &Connection, name: &str) -> AppResult<Project> {
    let name = validate_name("作品名", name, MAX_NAME_CHARS)?;
    let now = now_ms();
    let project = Project {
        id: new_id(),
        name,
        created_at: now,
        updated_at: now,
    };

    conn.execute(
        "INSERT INTO projects (id, name, created_at, updated_at) VALUES (?1, ?2, ?3, ?4)",
        params![
            project.id,
            project.name,
            project.created_at,
            project.updated_at
        ],
    )?;
    Ok(project)
}

pub fn get(conn: &Connection, id: &str) -> AppResult<Project> {
    conn.query_row(
        &format!("SELECT {COLS} FROM projects WHERE id = ?1"),
        [id],
        from_row,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound("作品が見つかりません。".into()))
}

/// 新しい作品が先頭になる順で返す。
pub fn list(conn: &Connection) -> AppResult<Vec<Project>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLS} FROM projects ORDER BY created_at DESC, id DESC"
    ))?;
    let rows = stmt.query_map([], from_row)?;
    let projects = rows.collect::<Result<Vec<_>, _>>()?;
    Ok(projects)
}

pub fn rename(conn: &Connection, id: &str, name: &str) -> AppResult<Project> {
    let name = validate_name("作品名", name, MAX_NAME_CHARS)?;
    let changed = conn.execute(
        "UPDATE projects SET name = ?1, updated_at = ?2 WHERE id = ?3",
        params![name, now_ms(), id],
    )?;
    if changed == 0 {
        return Err(AppError::NotFound("作品が見つかりません。".into()));
    }
    get(conn, id)
}

/// 作品と、その配下の章・シーン・人物・関係などをすべて削除する。
pub fn delete(conn: &Connection, id: &str) -> AppResult<()> {
    let changed = conn.execute("DELETE FROM projects WHERE id = ?1", [id])?;
    if changed == 0 {
        return Err(AppError::NotFound("作品が見つかりません。".into()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    #[test]
    fn create_then_list() {
        let conn = db::open_in_memory().unwrap();
        let a = create(&conn, "星の旅").unwrap();
        let b = create(&conn, "  彗星の記録  ").unwrap();

        assert_eq!(b.name, "彗星の記録", "前後の空白は除去される");
        assert_ne!(a.id, b.id);

        let projects = list(&conn).unwrap();
        assert_eq!(projects.len(), 2);
        assert!(projects.iter().any(|p| p.id == a.id));
        assert!(projects.iter().any(|p| p.id == b.id));
    }

    #[test]
    fn rejects_empty_name() {
        let conn = db::open_in_memory().unwrap();
        let err = create(&conn, "   ").unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
        assert!(list(&conn).unwrap().is_empty());
    }

    #[test]
    fn rejects_too_long_name() {
        let conn = db::open_in_memory().unwrap();
        let long = "あ".repeat(MAX_NAME_CHARS + 1);
        assert!(matches!(
            create(&conn, &long).unwrap_err(),
            AppError::Validation(_)
        ));
    }

    #[test]
    fn rename_and_delete() {
        let conn = db::open_in_memory().unwrap();
        let p = create(&conn, "旧題").unwrap();

        let renamed = rename(&conn, &p.id, "新題").unwrap();
        assert_eq!(renamed.name, "新題");
        assert!(renamed.updated_at >= p.updated_at);
        assert!(matches!(
            rename(&conn, &p.id, " ").unwrap_err(),
            AppError::Validation(_)
        ));

        delete(&conn, &p.id).unwrap();
        assert!(matches!(
            get(&conn, &p.id).unwrap_err(),
            AppError::NotFound(_)
        ));
        assert!(matches!(
            delete(&conn, &p.id).unwrap_err(),
            AppError::NotFound(_)
        ));
    }

    #[test]
    fn data_persists_after_reopen() {
        let path = std::env::temp_dir().join(format!("comet-test-{}.db", super::super::common::new_id()));

        {
            let conn = db::open(&path).unwrap();
            create(&conn, "永続化テスト").unwrap();
        }
        {
            let conn = db::open(&path).unwrap();
            let projects = list(&conn).unwrap();
            assert_eq!(projects.len(), 1);
            assert_eq!(projects[0].name, "永続化テスト");
        }

        for suffix in ["", "-wal", "-shm"] {
            let mut p = path.clone().into_os_string();
            p.push(suffix);
            let _ = std::fs::remove_file(p);
        }
    }
}
