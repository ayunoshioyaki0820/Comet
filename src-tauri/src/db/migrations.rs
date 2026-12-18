use rusqlite::Connection;

use crate::error::{AppError, AppResult};

/// マイグレーション一覧。配列の順番がそのままバージョン番号（1始まり）になる。
/// 既存要素の編集・並べ替えは禁止。変更は必ず末尾に新しいSQLを追加すること。
const MIGRATIONS: &[&str] = &[
    include_str!("../../migrations/0001_init.sql"),
    include_str!("../../migrations/0002_knowledge_core.sql"),
    include_str!("../../migrations/0003_ai.sql"),
    include_str!("../../migrations/0004_ideas.sql"),
    include_str!("../../migrations/0005_scene_snapshots.sql"),
    include_str!("../../migrations/0006_entity_snapshots.sql"),
    include_str!("../../migrations/0007_idea_events.sql"),
    include_str!("../../migrations/0008_entity_aliases.sql"),
];

/// このアプリが対応しているデータ形式のバージョン（適用できるマイグレーションの数）。
pub fn latest_version() -> i64 {
    MIGRATIONS.len() as i64
}

/// 未適用のマイグレーションを順に適用する。
/// 各マイグレーションは1トランザクションで実行され、失敗時はそのマイグレーションだけがロールバックされる。
/// 適用済みバージョンは SQLite の user_version に記録する。
pub fn run(conn: &mut Connection) -> AppResult<()> {
    let current: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;

    // このアプリより新しいバージョンで作られたDBは、中身を解釈できないので開かない（何も変更しない）。
    let latest = MIGRATIONS.len() as i64;
    if current > latest {
        return Err(AppError::Validation(format!(
            "このデータは、より新しいバージョンのCometで作成されています（データ形式 {current}、このCometの対応は {latest} まで）。Cometを最新版に更新してください。"
        )));
    }

    for (index, sql) in MIGRATIONS.iter().enumerate() {
        let version = index as i64 + 1;
        if version <= current {
            continue;
        }
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", version)?;
        tx.commit()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn user_version(conn: &Connection) -> i64 {
        conn.query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap()
    }

    #[test]
    fn applies_all_migrations_on_fresh_db() {
        let mut conn = Connection::open_in_memory().unwrap();
        run(&mut conn).unwrap();
        assert_eq!(user_version(&conn), MIGRATIONS.len() as i64);

        let table_exists: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'projects'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(table_exists, 1);
    }

    #[test]
    fn running_twice_is_idempotent() {
        let mut conn = Connection::open_in_memory().unwrap();
        run(&mut conn).unwrap();
        run(&mut conn).unwrap();
        assert_eq!(user_version(&conn), MIGRATIONS.len() as i64);
    }

    fn table_count(conn: &Connection, name: &str) -> i64 {
        conn.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
            [name],
            |row| row.get(0),
        )
        .unwrap()
    }

    #[test]
    fn refuses_a_database_from_a_newer_version_without_changing_it() {
        let mut conn = Connection::open_in_memory().unwrap();
        let newer = MIGRATIONS.len() as i64 + 1;
        conn.pragma_update(None, "user_version", newer).unwrap();

        let err = run(&mut conn).unwrap_err();
        assert!(matches!(err, crate::error::AppError::Validation(_)));
        assert!(err.to_string().contains("最新版に更新"));
        assert_eq!(user_version(&conn), newer, "バージョンは変わらない");
        assert_eq!(table_count(&conn, "projects"), 0, "何も作られない");
    }

    #[test]
    fn upgrades_an_older_database_to_the_latest() {
        let mut conn = Connection::open_in_memory().unwrap();
        for (index, sql) in MIGRATIONS.iter().take(3).enumerate() {
            conn.execute_batch(sql).unwrap();
            conn.pragma_update(None, "user_version", index as i64 + 1).unwrap();
        }
        assert_eq!(table_count(&conn, "ideas"), 0, "古い版にはまだ無い");

        run(&mut conn).unwrap();
        assert_eq!(user_version(&conn), MIGRATIONS.len() as i64);
        assert_eq!(table_count(&conn, "ideas"), 1);
        assert_eq!(table_count(&conn, "idea_events"), 1);
        assert_eq!(table_count(&conn, "entity_aliases"), 1);
    }

    fn search_body(conn: &Connection, entity_id: &str) -> Option<String> {
        conn.query_row(
            "SELECT body FROM search_index WHERE kind = 'entity' AND ref_id = ?1",
            [entity_id],
            |row| row.get(0),
        )
        .ok()
    }

    fn count(conn: &Connection, sql: &str) -> i64 {
        conn.query_row(sql, [], |row| row.get(0)).unwrap()
    }

    #[test]
    fn upgrading_from_v7_keeps_entities_and_enables_aliases() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        for (index, sql) in MIGRATIONS.iter().take(7).enumerate() {
            conn.execute_batch(sql).unwrap();
            conn.pragma_update(None, "user_version", index as i64 + 1).unwrap();
        }
        assert_eq!(table_count(&conn, "entity_aliases"), 0, "v7にはまだ無い");

        // v7 の時点で登録済みのデータ（別名の列が無い時代のEntity）
        conn.execute_batch(
            "INSERT INTO projects (id, name, created_at, updated_at) VALUES ('p1', '作品', 1, 1);
             INSERT INTO projects (id, name, created_at, updated_at) VALUES ('p2', '別の作品', 1, 1);
             INSERT INTO entities (id, project_id, kind, name, summary, attributes, created_at, updated_at)
             VALUES ('e1', 'p1', 'character', 'アキラ', '剣士', '{}', 1, 1);",
        )
        .unwrap();

        run(&mut conn).unwrap();
        assert_eq!(user_version(&conn), MIGRATIONS.len() as i64);
        assert_eq!(table_count(&conn, "entity_aliases"), 1);

        // 既存のEntityも索引もそのまま（別名が無いので body は概要だけ）
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM entities"), 1);
        assert_eq!(search_body(&conn, "e1").as_deref(), Some("剣士"));

        // 別名を足すと、索引に反映される
        conn.execute(
            "INSERT INTO entity_aliases (entity_id, project_id, alias, position, created_at)
             VALUES ('e1', 'p1', 'あっくん', 0, 1)",
            [],
        )
        .unwrap();
        assert_eq!(search_body(&conn, "e1").as_deref(), Some("剣士\nあっくん"));

        // 名前・概要を更新しても、別名は索引から消えない（作り直したトリガーの確認）
        conn.execute("UPDATE entities SET summary = '騎士' WHERE id = 'e1'", []).unwrap();
        assert_eq!(search_body(&conn, "e1").as_deref(), Some("騎士\nあっくん"));

        // 別名を消すと概要だけに戻る
        conn.execute("DELETE FROM entity_aliases WHERE entity_id = 'e1'", []).unwrap();
        assert_eq!(search_body(&conn, "e1").as_deref(), Some("騎士"));
    }

    #[test]
    fn aliases_cannot_point_to_another_projects_entity_and_cascade_on_delete() {
        let mut conn = Connection::open_in_memory().unwrap();
        conn.pragma_update(None, "foreign_keys", "ON").unwrap();
        run(&mut conn).unwrap();
        conn.execute_batch(
            "INSERT INTO projects (id, name, created_at, updated_at) VALUES ('p1', '作品', 1, 1);
             INSERT INTO projects (id, name, created_at, updated_at) VALUES ('p2', '別の作品', 1, 1);
             INSERT INTO entities (id, project_id, kind, name, summary, attributes, created_at, updated_at)
             VALUES ('e1', 'p1', 'character', 'アキラ', '', '{}', 1, 1);",
        )
        .unwrap();

        // 作品が違うと（複合外部キーにより）登録できない
        let wrong = conn.execute(
            "INSERT INTO entity_aliases (entity_id, project_id, alias, position, created_at)
             VALUES ('e1', 'p2', 'あっくん', 0, 1)",
            [],
        );
        assert!(wrong.is_err());

        conn.execute(
            "INSERT INTO entity_aliases (entity_id, project_id, alias, position, created_at)
             VALUES ('e1', 'p1', 'あっくん', 0, 1)",
            [],
        )
        .unwrap();
        // 同じEntityに同じ別名は登録できない
        let dup = conn.execute(
            "INSERT INTO entity_aliases (entity_id, project_id, alias, position, created_at)
             VALUES ('e1', 'p1', 'あっくん', 1, 1)",
            [],
        );
        assert!(dup.is_err());

        // Entityを消すと別名も消える（索引も残らない）
        conn.execute("DELETE FROM entities WHERE id = 'e1'", []).unwrap();
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM entity_aliases"), 0);
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM search_index WHERE kind = 'entity'"), 0);
        assert_eq!(count(&conn, "SELECT COUNT(*) FROM search_docs WHERE kind = 'entity'"), 0);
    }
}
