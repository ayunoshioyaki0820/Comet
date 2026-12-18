use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;

use super::common::{
    new_id, now_ms, validate_name, validate_text, MAX_SUMMARY_CHARS, MAX_TITLE_CHARS,
};
use super::entity;
use crate::error::{AppError, AppResult};

/// Entity同士の関係（例：アキラ --[出身地]--> ひだまり村）。向きを持つ。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Relation {
    pub id: String,
    pub project_id: String,
    pub source_entity_id: String,
    pub target_entity_id: String,
    pub relation_type: String,
    pub description: String,
    pub created_at: i64,
    pub updated_at: i64,
}

const COLS: &str =
    "id, project_id, source_entity_id, target_entity_id, relation_type, description, created_at, updated_at";

fn from_row(row: &Row<'_>) -> rusqlite::Result<Relation> {
    Ok(Relation {
        id: row.get(0)?,
        project_id: row.get(1)?,
        source_entity_id: row.get(2)?,
        target_entity_id: row.get(3)?,
        relation_type: row.get(4)?,
        description: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

fn not_found() -> AppError {
    AppError::NotFound("関係が見つかりません。".into())
}

pub fn create(
    conn: &Connection,
    project_id: &str,
    source_entity_id: &str,
    target_entity_id: &str,
    relation_type: &str,
    description: &str,
) -> AppResult<Relation> {
    let relation_type = validate_name("関係の種類", relation_type, MAX_TITLE_CHARS)?;
    let description = validate_text("関係の説明", description, MAX_SUMMARY_CHARS)?;
    if source_entity_id == target_entity_id {
        return Err(AppError::Validation(
            "同じ人物・設定どうしは関連付けできません。".into(),
        ));
    }

    let source_project = entity::project_id_of(conn, source_entity_id)?;
    let target_project = entity::project_id_of(conn, target_entity_id)?;
    if source_project != project_id || target_project != project_id {
        return Err(AppError::Validation(
            "別の作品の人物・設定とは関連付けできません。".into(),
        ));
    }

    let duplicate: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM relations
             WHERE source_entity_id = ?1 AND target_entity_id = ?2 AND relation_type = ?3",
            params![source_entity_id, target_entity_id, relation_type],
            |r| r.get(0),
        )
        .optional()?;
    if duplicate.is_some() {
        return Err(AppError::Validation(
            "同じ関係がすでに登録されています。".into(),
        ));
    }

    let now = now_ms();
    let relation = Relation {
        id: new_id(),
        project_id: project_id.to_string(),
        source_entity_id: source_entity_id.to_string(),
        target_entity_id: target_entity_id.to_string(),
        relation_type,
        description,
        created_at: now,
        updated_at: now,
    };
    conn.execute(
        "INSERT INTO relations (id, project_id, source_entity_id, target_entity_id, relation_type, description, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            relation.id,
            relation.project_id,
            relation.source_entity_id,
            relation.target_entity_id,
            relation.relation_type,
            relation.description,
            relation.created_at,
            relation.updated_at
        ],
    )?;
    Ok(relation)
}

pub fn get(conn: &Connection, id: &str) -> AppResult<Relation> {
    conn.query_row(
        &format!("SELECT {COLS} FROM relations WHERE id = ?1"),
        [id],
        from_row,
    )
    .optional()?
    .ok_or_else(not_found)
}

pub fn list(conn: &Connection, project_id: &str) -> AppResult<Vec<Relation>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLS} FROM relations WHERE project_id = ?1 ORDER BY created_at, id"
    ))?;
    let rows = stmt.query_map([project_id], from_row)?;
    let relations = rows.collect::<Result<Vec<_>, _>>()?;
    Ok(relations)
}

/// 指定したEntityが「元」でも「先」でも含まれる関係をすべて返す（相互参照用）。
pub fn list_for_entity(conn: &Connection, entity_id: &str) -> AppResult<Vec<Relation>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLS} FROM relations
         WHERE source_entity_id = ?1 OR target_entity_id = ?1
         ORDER BY created_at, id"
    ))?;
    let rows = stmt.query_map([entity_id], from_row)?;
    let relations = rows.collect::<Result<Vec<_>, _>>()?;
    Ok(relations)
}

pub fn update(
    conn: &Connection,
    id: &str,
    relation_type: &str,
    description: &str,
) -> AppResult<Relation> {
    let relation_type = validate_name("関係の種類", relation_type, MAX_TITLE_CHARS)?;
    let description = validate_text("関係の説明", description, MAX_SUMMARY_CHARS)?;

    let current = get(conn, id)?;
    if current.relation_type != relation_type {
        let duplicate: Option<i64> = conn
            .query_row(
                "SELECT 1 FROM relations
                 WHERE source_entity_id = ?1 AND target_entity_id = ?2 AND relation_type = ?3",
                params![current.source_entity_id, current.target_entity_id, relation_type],
                |r| r.get(0),
            )
            .optional()?;
        if duplicate.is_some() {
            return Err(AppError::Validation(
                "同じ関係がすでに登録されています。".into(),
            ));
        }
    }

    conn.execute(
        "UPDATE relations SET relation_type = ?1, description = ?2, updated_at = ?3 WHERE id = ?4",
        params![relation_type, description, now_ms(), id],
    )?;
    get(conn, id)
}

pub fn delete(conn: &Connection, id: &str) -> AppResult<()> {
    let changed = conn.execute("DELETE FROM relations WHERE id = ?1", [id])?;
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
    use crate::knowledge::project;
    use serde_json::json;

    fn two_entities(conn: &Connection) -> (String, String, String) {
        let p = project::create(conn, "作品").unwrap();
        let a = entity::create(conn, &p.id, EntityKind::Character, "アキラ", "", &json!({})).unwrap();
        let b = entity::create(conn, &p.id, EntityKind::Location, "ひだまり村", "", &json!({})).unwrap();
        (p.id, a.id, b.id)
    }

    #[test]
    fn create_and_list_both_directions() {
        let conn = db::open_in_memory().unwrap();
        let (pid, a, b) = two_entities(&conn);

        let r = create(&conn, &pid, &a, &b, "出身地", "生まれ育った村").unwrap();
        assert_eq!(list(&conn, &pid).unwrap(), vec![r.clone()]);
        assert_eq!(list_for_entity(&conn, &a).unwrap(), vec![r.clone()]);
        assert_eq!(list_for_entity(&conn, &b).unwrap(), vec![r]);
    }

    #[test]
    fn rejects_self_duplicate_and_empty_type() {
        let conn = db::open_in_memory().unwrap();
        let (pid, a, b) = two_entities(&conn);

        assert!(matches!(
            create(&conn, &pid, &a, &a, "自己", "").unwrap_err(),
            AppError::Validation(_)
        ));
        assert!(matches!(
            create(&conn, &pid, &a, &b, " ", "").unwrap_err(),
            AppError::Validation(_)
        ));

        create(&conn, &pid, &a, &b, "出身地", "").unwrap();
        assert!(matches!(
            create(&conn, &pid, &a, &b, "出身地", "").unwrap_err(),
            AppError::Validation(_)
        ));
        // 種類が違えば登録できる
        create(&conn, &pid, &a, &b, "現住所", "").unwrap();
    }

    #[test]
    fn rejects_entities_from_another_project() {
        let conn = db::open_in_memory().unwrap();
        let (pid, a, _) = two_entities(&conn);
        let other = project::create(&conn, "別の作品").unwrap();
        let foreign = entity::create(&conn, &other.id, EntityKind::Character, "他人", "", &json!({})).unwrap();

        assert!(matches!(
            create(&conn, &pid, &a, &foreign.id, "知人", "").unwrap_err(),
            AppError::Validation(_)
        ));
    }

    #[test]
    fn deleting_entity_removes_its_relations() {
        let conn = db::open_in_memory().unwrap();
        let (pid, a, b) = two_entities(&conn);
        create(&conn, &pid, &a, &b, "出身地", "").unwrap();

        entity::delete(&conn, &b).unwrap();
        assert!(list(&conn, &pid).unwrap().is_empty());
    }

    #[test]
    fn update_and_delete() {
        let conn = db::open_in_memory().unwrap();
        let (pid, a, b) = two_entities(&conn);
        let r = create(&conn, &pid, &a, &b, "出身地", "").unwrap();

        let updated = update(&conn, &r.id, "故郷", "説明").unwrap();
        assert_eq!(updated.relation_type, "故郷");
        assert_eq!(updated.description, "説明");

        delete(&conn, &r.id).unwrap();
        assert!(matches!(get(&conn, &r.id).unwrap_err(), AppError::NotFound(_)));
    }
}
