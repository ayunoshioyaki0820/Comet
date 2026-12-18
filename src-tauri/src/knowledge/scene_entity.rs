//! シーンと人物・場所・組織・設定の関連付け（相互参照）。

use rusqlite::{params, Connection};

use super::common::now_ms;
use super::entity::{self, Entity};
use super::scene::{self, SceneListItem};
use crate::error::{AppError, AppResult};

/// シーンにEntityを関連付ける。すでに関連付け済みなら何もしない。
pub fn link(conn: &Connection, scene_id: &str, entity_id: &str) -> AppResult<()> {
    let scene_project = scene::project_id_of(conn, scene_id)?;
    let entity_project = entity::project_id_of(conn, entity_id)?;
    if scene_project != entity_project {
        return Err(AppError::Validation(
            "別の作品の人物・設定は関連付けできません。".into(),
        ));
    }
    conn.execute(
        "INSERT OR IGNORE INTO scene_entities (scene_id, entity_id, project_id, created_at)
         VALUES (?1, ?2, ?3, ?4)",
        params![scene_id, entity_id, scene_project, now_ms()],
    )?;
    Ok(())
}

/// 関連付けを解除する。関連付けが無くてもエラーにしない。
pub fn unlink(conn: &Connection, scene_id: &str, entity_id: &str) -> AppResult<()> {
    conn.execute(
        "DELETE FROM scene_entities WHERE scene_id = ?1 AND entity_id = ?2",
        params![scene_id, entity_id],
    )?;
    Ok(())
}

/// シーンに関連付けられたEntity一覧。
pub fn list_entities_of_scene(conn: &Connection, scene_id: &str) -> AppResult<Vec<Entity>> {
    scene::project_id_of(conn, scene_id)?;
    let mut stmt = conn.prepare(&format!(
        "SELECT {} FROM scene_entities se
         JOIN entities e ON e.id = se.entity_id
         WHERE se.scene_id = ?1
         ORDER BY se.created_at, e.id",
        entity::COLS_E
    ))?;
    let rows = stmt.query_map([scene_id], entity::from_row)?;
    let mut entities = rows.collect::<Result<Vec<_>, _>>()?;
    entity::attach_aliases(conn, &mut entities)?;
    Ok(entities)
}

/// Entityが関連付けられたシーン一覧（章の順、シーンの順）。
pub fn list_scenes_of_entity(conn: &Connection, entity_id: &str) -> AppResult<Vec<SceneListItem>> {
    entity::project_id_of(conn, entity_id)?;
    let mut stmt = conn.prepare(&format!(
        "SELECT {} FROM scene_entities se
         JOIN scenes s ON s.id = se.scene_id
         JOIN chapters c ON c.id = s.chapter_id
         WHERE se.entity_id = ?1
         ORDER BY c.position, s.position, s.id",
        scene::ITEM_COLS_S
    ))?;
    let rows = stmt.query_map([entity_id], scene::item_from_row)?;
    let scenes = rows.collect::<Result<Vec<_>, _>>()?;
    Ok(scenes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use crate::knowledge::entity::EntityKind;
    use crate::knowledge::{chapter, project};
    use serde_json::json;

    struct Fixture {
        project_id: String,
        scene_id: String,
        hero_id: String,
        village_id: String,
    }

    fn fixture(conn: &Connection) -> Fixture {
        let p = project::create(conn, "作品").unwrap();
        let c = chapter::create(conn, &p.id, "第一章", "").unwrap();
        let s = scene::create(conn, &c.id, "出発", "").unwrap();
        let hero = entity::create(conn, &p.id, EntityKind::Character, "アキラ", "", &json!({})).unwrap();
        let village = entity::create(conn, &p.id, EntityKind::Location, "ひだまり村", "", &json!({})).unwrap();
        Fixture {
            project_id: p.id,
            scene_id: s.id,
            hero_id: hero.id,
            village_id: village.id,
        }
    }

    #[test]
    fn link_is_visible_from_both_sides_and_idempotent() {
        let conn = db::open_in_memory().unwrap();
        let f = fixture(&conn);

        link(&conn, &f.scene_id, &f.hero_id).unwrap();
        link(&conn, &f.scene_id, &f.hero_id).unwrap();
        link(&conn, &f.scene_id, &f.village_id).unwrap();

        let entities = list_entities_of_scene(&conn, &f.scene_id).unwrap();
        assert_eq!(entities.len(), 2);

        let scenes = list_scenes_of_entity(&conn, &f.hero_id).unwrap();
        assert_eq!(scenes.len(), 1);
        assert_eq!(scenes[0].id, f.scene_id);
    }

    #[test]
    fn entities_of_a_scene_include_their_aliases() {
        let conn = db::open_in_memory().unwrap();
        let f = fixture(&conn);
        entity::update_with_aliases(
            &conn,
            &f.hero_id,
            "アキラ",
            "",
            &json!({}),
            &["あっくん".to_string(), "剣士様".to_string()],
        )
        .unwrap();
        link(&conn, &f.scene_id, &f.hero_id).unwrap();
        link(&conn, &f.scene_id, &f.village_id).unwrap();

        let entities = list_entities_of_scene(&conn, &f.scene_id).unwrap();
        let hero = entities.iter().find(|e| e.id == f.hero_id).unwrap();
        let village = entities.iter().find(|e| e.id == f.village_id).unwrap();
        assert_eq!(hero.aliases, ["あっくん", "剣士様"]);
        assert!(village.aliases.is_empty());
    }

    #[test]
    fn unlink_removes_only_the_link() {
        let conn = db::open_in_memory().unwrap();
        let f = fixture(&conn);
        link(&conn, &f.scene_id, &f.hero_id).unwrap();

        unlink(&conn, &f.scene_id, &f.hero_id).unwrap();
        unlink(&conn, &f.scene_id, &f.hero_id).unwrap(); // 2回目もエラーにならない

        assert!(list_entities_of_scene(&conn, &f.scene_id).unwrap().is_empty());
        assert!(entity::get(&conn, &f.hero_id).is_ok());
    }

    #[test]
    fn rejects_entity_from_another_project() {
        let conn = db::open_in_memory().unwrap();
        let f = fixture(&conn);
        let other = project::create(&conn, "別の作品").unwrap();
        let foreign = entity::create(&conn, &other.id, EntityKind::Character, "他人", "", &json!({})).unwrap();

        assert!(matches!(
            link(&conn, &f.scene_id, &foreign.id).unwrap_err(),
            AppError::Validation(_)
        ));
        assert_eq!(f.project_id, scene::get(&conn, &f.scene_id).unwrap().project_id);
    }

    #[test]
    fn deleting_either_side_removes_the_link() {
        let conn = db::open_in_memory().unwrap();
        let f = fixture(&conn);
        link(&conn, &f.scene_id, &f.hero_id).unwrap();
        link(&conn, &f.scene_id, &f.village_id).unwrap();

        entity::delete(&conn, &f.hero_id).unwrap();
        assert_eq!(list_entities_of_scene(&conn, &f.scene_id).unwrap().len(), 1);

        scene::delete(&conn, &f.scene_id).unwrap();
        assert!(list_scenes_of_entity(&conn, &f.village_id).unwrap().is_empty());
    }

    #[test]
    fn unknown_ids_are_not_found() {
        let conn = db::open_in_memory().unwrap();
        let f = fixture(&conn);
        assert!(matches!(
            link(&conn, "nope", &f.hero_id).unwrap_err(),
            AppError::NotFound(_)
        ));
        assert!(matches!(
            link(&conn, &f.scene_id, "nope").unwrap_err(),
            AppError::NotFound(_)
        ));
    }
}
