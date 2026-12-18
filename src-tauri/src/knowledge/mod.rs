//! Creative Knowledge Core（作品データの中心層）。
//!
//! Project / Chapter / Scene / Entity / Relation と、それらを横断する全文検索。
//! LAB の Idea は Phase 6 で追加。Revision / AI Analysis などは今後追加する。

pub mod chapter;
pub mod common;
pub mod entity;
pub mod entity_history;
pub mod history_log;
pub mod history_usage;
pub mod idea;
pub mod idea_event;
pub mod project;
pub mod relation;
pub mod scene;
pub mod scene_entity;
pub mod scene_checker;
pub mod scene_history;
pub mod search;

/// Phase 1 の完了条件
/// 「作品・人物・場所・設定・シーンを登録し、相互参照できる」を通しで確認するテスト。
#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::entity::{self, EntityKind};
    use super::*;
    use crate::db;

    #[test]
    fn phase1_completion_scenario() {
        let conn = db::open_in_memory().unwrap();

        // 作品・章・シーンを登録
        let p = project::create(&conn, "星の旅").unwrap();
        let ch = chapter::create(&conn, &p.id, "第一章", "旅立ち").unwrap();
        let s1 = scene::create(&conn, &ch.id, "出発の朝", "主人公が村を出る").unwrap();
        let s2 = scene::create(&conn, &ch.id, "森の入口", "").unwrap();

        // 人物・場所・組織・設定を登録
        let hero = entity::create(&conn, &p.id, EntityKind::Character, "アキラ", "主人公", &json!({"age": 17})).unwrap();
        let village = entity::create(&conn, &p.id, EntityKind::Location, "ひだまり村", "", &json!({})).unwrap();
        let guild = entity::create(&conn, &p.id, EntityKind::Organization, "星見の会", "", &json!({})).unwrap();
        let law = entity::create(&conn, &p.id, EntityKind::WorldSetting, "魔法の代償", "魔法は記憶を削る", &json!({})).unwrap();

        // Entity同士を関係づけ、シーンに関連付ける
        relation::create(&conn, &p.id, &hero.id, &village.id, "出身地", "").unwrap();
        relation::create(&conn, &p.id, &hero.id, &guild.id, "所属", "").unwrap();
        scene_entity::link(&conn, &s1.id, &hero.id).unwrap();
        scene_entity::link(&conn, &s1.id, &village.id).unwrap();
        scene_entity::link(&conn, &s2.id, &hero.id).unwrap();
        scene_entity::link(&conn, &s2.id, &law.id).unwrap();

        // シーン → Entity
        let in_s1: Vec<_> = scene_entity::list_entities_of_scene(&conn, &s1.id)
            .unwrap()
            .into_iter()
            .map(|e| e.name)
            .collect();
        assert_eq!(in_s1.len(), 2);
        assert!(in_s1.contains(&"アキラ".to_string()));
        assert!(in_s1.contains(&"ひだまり村".to_string()));

        // Entity → シーン
        let hero_scenes: Vec<_> = scene_entity::list_scenes_of_entity(&conn, &hero.id)
            .unwrap()
            .into_iter()
            .map(|s| s.title)
            .collect();
        assert_eq!(hero_scenes, ["出発の朝", "森の入口"]);

        // Entity ↔ Entity（どちら側からも見える）
        assert_eq!(relation::list_for_entity(&conn, &hero.id).unwrap().len(), 2);
        assert_eq!(relation::list_for_entity(&conn, &village.id).unwrap().len(), 1);

        // 全文検索（本文・設定・タイトルを横断）
        scene::save_content(&conn, &s1.id, r#"{"type":"doc"}"#, "朝の光の中で、アキラは村を出た。").unwrap();
        let hits = search::search(&conn, &p.id, "アキラ", None).unwrap();
        assert!(hits.iter().any(|h| h.kind == "entity" && h.ref_id == hero.id));
        assert!(hits.iter().any(|h| h.kind == "scene" && h.ref_id == s1.id));
        assert!(!search::search(&conn, &p.id, "記憶", None).unwrap().is_empty());

        // 作品を削除すると、配下のデータと検索索引がすべて消える
        project::delete(&conn, &p.id).unwrap();
        for table in [
            "chapters",
            "scenes",
            "entities",
            "relations",
            "scene_entities",
            "search_docs",
            "search_index",
        ] {
            let count: i64 = conn
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
                .unwrap();
            assert_eq!(count, 0, "{table} に行が残っている");
        }
    }
}
