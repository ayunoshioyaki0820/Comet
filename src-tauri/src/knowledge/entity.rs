use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

use super::common::{
    new_id, now_ms, require_project, validate_name, validate_text, MAX_ALIASES, MAX_ALIAS_CHARS,
    MAX_ATTRIBUTES_BYTES, MAX_SUMMARY_CHARS, MAX_TITLE_CHARS,
};
use crate::error::{AppError, AppResult};

/// Entityの種類。種類ごとの細かい属性は `attributes`（JSON）に持たせる。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EntityKind {
    Character,
    Location,
    Organization,
    WorldSetting,
}

impl EntityKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            EntityKind::Character => "character",
            EntityKind::Location => "location",
            EntityKind::Organization => "organization",
            EntityKind::WorldSetting => "world_setting",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "character" => Some(EntityKind::Character),
            "location" => Some(EntityKind::Location),
            "organization" => Some(EntityKind::Organization),
            "world_setting" => Some(EntityKind::WorldSetting),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Entity {
    pub id: String,
    pub project_id: String,
    pub kind: EntityKind,
    pub name: String,
    /// 別名・呼称（愛称・苗字だけ・旧姓・略称・異名など）。表示順。名前と同じものや重複は含まない。
    pub aliases: Vec<String>,
    pub summary: String,
    /// 種類ごとの自由な属性（JSONオブジェクト）。
    pub attributes: Value,
    pub created_at: i64,
    pub updated_at: i64,
}

const COLS: &str = "id, project_id, kind, name, summary, attributes, created_at, updated_at";

/// 他テーブルとJOINするとき用（エイリアス e）。列順は COLS と同じ。
pub(crate) const COLS_E: &str =
    "e.id, e.project_id, e.kind, e.name, e.summary, e.attributes, e.created_at, e.updated_at";

fn conv_err(idx: usize, msg: String) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(idx, rusqlite::types::Type::Text, msg.into())
}

pub(crate) fn from_row(row: &Row<'_>) -> rusqlite::Result<Entity> {
    let kind_str: String = row.get(2)?;
    let kind = EntityKind::parse(&kind_str)
        .ok_or_else(|| conv_err(2, format!("未知のEntity種類: {kind_str}")))?;
    let attributes_str: String = row.get(5)?;
    let attributes = serde_json::from_str::<Value>(&attributes_str)
        .map_err(|e| conv_err(5, e.to_string()))?;
    Ok(Entity {
        id: row.get(0)?,
        project_id: row.get(1)?,
        kind,
        name: row.get(3)?,
        // 別名は別テーブル。get / list / attach_aliases が読み込んで付ける。
        aliases: Vec::new(),
        summary: row.get(4)?,
        attributes,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

fn not_found() -> AppError {
    AppError::NotFound("人物・設定が見つかりません。".into())
}

fn serialize_attributes(attributes: &Value) -> AppResult<String> {
    if !attributes.is_object() {
        return Err(AppError::Validation(
            "属性は「項目名と値の組」の形式で指定してください。".into(),
        ));
    }
    let s = serde_json::to_string(attributes).map_err(|e| AppError::Internal(e.to_string()))?;
    if s.len() > MAX_ATTRIBUTES_BYTES {
        return Err(AppError::Validation("属性のデータが大きすぎます。".into()));
    }
    Ok(s)
}

/// 別名を整えて返す。
/// * 前後の空白を除き、空のものは捨てる
/// * 名前と同じもの（大文字小文字は区別しない）は捨てる（名前だけで十分なので、エラーにはしない）
/// * 重複（大文字小文字は区別しない）は最初の1件だけ残す。順番は入力のまま
/// * 改行などの制御文字を含むもの、`MAX_ALIAS_CHARS` を超えるもの、整えた結果が `MAX_ALIASES` 件を超えるときはエラー
pub fn normalize_aliases(name: &str, aliases: &[String]) -> AppResult<Vec<String>> {
    let name_lc = name.trim().to_lowercase();
    let mut seen: HashSet<String> = HashSet::new();
    let mut out: Vec<String> = Vec::new();
    for raw in aliases {
        let alias = raw.trim();
        if alias.is_empty() {
            continue;
        }
        if alias.chars().any(char::is_control) {
            return Err(AppError::Validation(
                "別名に改行などの制御文字は使えません。".into(),
            ));
        }
        if alias.chars().count() > MAX_ALIAS_CHARS {
            return Err(AppError::Validation(format!(
                "別名は{MAX_ALIAS_CHARS}文字以内で入力してください。"
            )));
        }
        let lc = alias.to_lowercase();
        if lc == name_lc || !seen.insert(lc) {
            continue;
        }
        out.push(alias.to_string());
    }
    if out.len() > MAX_ALIASES {
        return Err(AppError::Validation(format!(
            "別名は{MAX_ALIASES}件までです。"
        )));
    }
    Ok(out)
}

fn load_aliases(conn: &Connection, entity_id: &str) -> AppResult<Vec<String>> {
    let mut stmt =
        conn.prepare("SELECT alias FROM entity_aliases WHERE entity_id = ?1 ORDER BY position")?;
    let rows = stmt.query_map([entity_id], |r| r.get::<_, String>(0))?;
    let aliases = rows.collect::<Result<Vec<_>, _>>()?;
    Ok(aliases)
}

/// 作品内のすべての別名を、Entity IDごとにまとめて読む（一覧用）。
fn load_project_aliases(
    conn: &Connection,
    project_id: &str,
) -> AppResult<HashMap<String, Vec<String>>> {
    let mut stmt = conn.prepare(
        "SELECT entity_id, alias FROM entity_aliases WHERE project_id = ?1 ORDER BY entity_id, position",
    )?;
    let rows = stmt.query_map([project_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
    let mut map: HashMap<String, Vec<String>> = HashMap::new();
    for row in rows {
        let (entity_id, alias) = row?;
        map.entry(entity_id).or_default().push(alias);
    }
    Ok(map)
}

/// `from_row` で読んだEntityに、別名を付ける。
pub(crate) fn attach_aliases(conn: &Connection, entities: &mut [Entity]) -> AppResult<()> {
    for entity in entities.iter_mut() {
        entity.aliases = load_aliases(conn, &entity.id)?;
    }
    Ok(())
}

/// Entityの別名を、与えられた（整え済みの）一覧に置き換える。変わらなければ何もしない。
fn write_aliases(
    conn: &Connection,
    entity_id: &str,
    project_id: &str,
    aliases: &[String],
) -> AppResult<()> {
    if load_aliases(conn, entity_id)? == aliases {
        return Ok(());
    }
    conn.execute("DELETE FROM entity_aliases WHERE entity_id = ?1", [entity_id])?;
    let now = now_ms();
    for (position, alias) in aliases.iter().enumerate() {
        conn.execute(
            "INSERT INTO entity_aliases (entity_id, project_id, alias, position, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![entity_id, project_id, alias, position as i64, now],
        )?;
    }
    Ok(())
}

/// 別名なしで作成する。
pub fn create(
    conn: &Connection,
    project_id: &str,
    kind: EntityKind,
    name: &str,
    summary: &str,
    attributes: &Value,
) -> AppResult<Entity> {
    create_with_aliases(conn, project_id, kind, name, summary, attributes, &[])
}

/// 別名つきで作成する。Entityと別名は1つのトランザクションで保存する（途中で失敗したら何も残らない）。
/// すでにトランザクション内の接続には使えない（コマンドから直接呼ぶ想定）。
pub fn create_with_aliases(
    conn: &Connection,
    project_id: &str,
    kind: EntityKind,
    name: &str,
    summary: &str,
    attributes: &Value,
    aliases: &[String],
) -> AppResult<Entity> {
    let name = validate_name("名前", name, MAX_TITLE_CHARS)?;
    let summary = validate_text("概要", summary, MAX_SUMMARY_CHARS)?;
    let attributes_json = serialize_attributes(attributes)?;
    let aliases = normalize_aliases(&name, aliases)?;
    require_project(conn, project_id)?;

    let now = now_ms();
    let entity = Entity {
        id: new_id(),
        project_id: project_id.to_string(),
        kind,
        name,
        aliases,
        summary,
        attributes: attributes.clone(),
        created_at: now,
        updated_at: now,
    };
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "INSERT INTO entities (id, project_id, kind, name, summary, attributes, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            entity.id,
            entity.project_id,
            kind.as_str(),
            entity.name,
            entity.summary,
            attributes_json,
            entity.created_at,
            entity.updated_at
        ],
    )?;
    write_aliases(&tx, &entity.id, &entity.project_id, &entity.aliases)?;
    tx.commit()?;
    Ok(entity)
}

pub fn get(conn: &Connection, id: &str) -> AppResult<Entity> {
    let mut entity = conn
        .query_row(
            &format!("SELECT {COLS} FROM entities WHERE id = ?1"),
            [id],
            from_row,
        )
        .optional()?
        .ok_or_else(not_found)?;
    entity.aliases = load_aliases(conn, &entity.id)?;
    Ok(entity)
}

pub fn project_id_of(conn: &Connection, id: &str) -> AppResult<String> {
    conn.query_row("SELECT project_id FROM entities WHERE id = ?1", [id], |r| {
        r.get(0)
    })
    .optional()?
    .ok_or_else(not_found)
}

/// 作品内のEntity一覧。`kind` を指定すると種類で絞り込む。
pub fn list(
    conn: &Connection,
    project_id: &str,
    kind: Option<EntityKind>,
) -> AppResult<Vec<Entity>> {
    let kind_str = kind.map(|k| k.as_str());
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLS} FROM entities
         WHERE project_id = ?1 AND (?2 IS NULL OR kind = ?2)
         ORDER BY created_at, id"
    ))?;
    let rows = stmt.query_map(params![project_id, kind_str], from_row)?;
    let mut entities = rows.collect::<Result<Vec<_>, _>>()?;
    let mut aliases = load_project_aliases(conn, project_id)?;
    for entity in &mut entities {
        entity.aliases = aliases.remove(&entity.id).unwrap_or_default();
    }
    Ok(entities)
}

/// 別名は変えずに、名前・概要・属性だけを更新する。種類（kind）は変更できない。
pub fn update(
    conn: &Connection,
    id: &str,
    name: &str,
    summary: &str,
    attributes: &Value,
) -> AppResult<Entity> {
    let name = validate_name("名前", name, MAX_TITLE_CHARS)?;
    let summary = validate_text("概要", summary, MAX_SUMMARY_CHARS)?;
    let attributes_json = serialize_attributes(attributes)?;
    let changed = conn.execute(
        "UPDATE entities SET name = ?1, summary = ?2, attributes = ?3, updated_at = ?4 WHERE id = ?5",
        params![name, summary, attributes_json, now_ms(), id],
    )?;
    if changed == 0 {
        return Err(not_found());
    }
    get(conn, id)
}

/// 名前・概要・属性に加えて、別名を渡した一覧に置き換える。
/// 更新と別名の保存は1つのトランザクションで行う。すでにトランザクション内の接続には使えない。
pub fn update_with_aliases(
    conn: &Connection,
    id: &str,
    name: &str,
    summary: &str,
    attributes: &Value,
    aliases: &[String],
) -> AppResult<Entity> {
    let valid_name = validate_name("名前", name, MAX_TITLE_CHARS)?;
    let aliases = normalize_aliases(&valid_name, aliases)?;
    let tx = conn.unchecked_transaction()?;
    update(&tx, id, name, summary, attributes)?;
    let project_id = project_id_of(&tx, id)?;
    write_aliases(&tx, id, &project_id, &aliases)?;
    tx.commit()?;
    get(conn, id)
}

/// Entityと、それに紐づく関係・シーンとの関連付けを削除する。
pub fn delete(conn: &Connection, id: &str) -> AppResult<()> {
    let changed = conn.execute("DELETE FROM entities WHERE id = ?1", [id])?;
    if changed == 0 {
        return Err(not_found());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use crate::knowledge::project;
    use serde_json::json;

    #[test]
    fn create_get_and_filter_by_kind() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();

        let hero = create(
            &conn,
            &p.id,
            EntityKind::Character,
            "アキラ",
            "主人公",
            &json!({"age": 17, "tags": ["剣士"]}),
        )
        .unwrap();
        create(&conn, &p.id, EntityKind::Location, "ひだまり村", "", &json!({})).unwrap();

        let loaded = get(&conn, &hero.id).unwrap();
        assert_eq!(loaded, hero);
        assert_eq!(loaded.attributes["age"], 17);

        assert_eq!(list(&conn, &p.id, None).unwrap().len(), 2);
        let characters = list(&conn, &p.id, Some(EntityKind::Character)).unwrap();
        assert_eq!(characters.len(), 1);
        assert_eq!(characters[0].name, "アキラ");
    }

    #[test]
    fn attributes_must_be_an_object() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();

        for bad in [json!([1, 2]), json!("text"), json!(null), json!(3)] {
            assert!(
                matches!(
                    create(&conn, &p.id, EntityKind::Character, "名前", "", &bad).unwrap_err(),
                    AppError::Validation(_)
                ),
                "{bad} は拒否されるべき"
            );
        }
        assert!(list(&conn, &p.id, None).unwrap().is_empty());
    }

    #[test]
    fn update_changes_fields_but_not_kind() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        let e = create(&conn, &p.id, EntityKind::Organization, "旧名", "", &json!({})).unwrap();

        let updated = update(&conn, &e.id, "新名", "概要", &json!({"founded": 1200})).unwrap();
        assert_eq!(updated.name, "新名");
        assert_eq!(updated.kind, EntityKind::Organization);
        assert_eq!(updated.attributes["founded"], 1200);
    }

    #[test]
    fn validation_and_not_found() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();

        assert!(matches!(
            create(&conn, &p.id, EntityKind::Character, " ", "", &json!({})).unwrap_err(),
            AppError::Validation(_)
        ));
        assert!(matches!(
            create(&conn, "nope", EntityKind::Character, "名", "", &json!({})).unwrap_err(),
            AppError::NotFound(_)
        ));
        assert!(matches!(
            delete(&conn, "nope").unwrap_err(),
            AppError::NotFound(_)
        ));
    }

    #[test]
    fn attributes_keep_insertion_order() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();

        let mut attrs = serde_json::Map::new();
        attrs.insert("性格".into(), json!("穏やか"));
        attrs.insert("年齢".into(), json!("17"));
        attrs.insert("口調".into(), json!("丁寧"));
        let e = create(&conn, &p.id, EntityKind::Character, "アキラ", "", &Value::Object(attrs)).unwrap();

        let loaded = get(&conn, &e.id).unwrap();
        let keys: Vec<String> = loaded.attributes.as_object().unwrap().keys().cloned().collect();
        assert_eq!(keys, ["性格", "年齢", "口調"], "登録した項目の順番が保たれる");
    }

    fn strs(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn normalize_aliases_trims_drops_empty_duplicates_and_the_name_itself() {
        let got = normalize_aliases(
            "アキラ",
            &strs(&["  あっくん ", "", "   ", "あっくん", "アキラ", "剣士様", "Akira", "AKIRA", "akira"]),
        )
        .unwrap();
        // 名前と同じ「アキラ」、重複の「あっくん」「AKIRA」「akira」（大文字小文字違い）は最初の1件だけ残る
        assert_eq!(got, strs(&["あっくん", "剣士様", "Akira"]));

        // 名前との比較は大文字小文字を区別しない
        assert!(normalize_aliases("Akira", &strs(&["akira"])).unwrap().is_empty());
        assert!(normalize_aliases("x", &[]).unwrap().is_empty());
    }

    #[test]
    fn normalize_aliases_enforces_limits() {
        let ok_len = "あ".repeat(MAX_ALIAS_CHARS);
        assert_eq!(normalize_aliases("名", &[ok_len.clone()]).unwrap(), vec![ok_len]);

        let too_long = "あ".repeat(MAX_ALIAS_CHARS + 1);
        assert!(matches!(
            normalize_aliases("名", &[too_long]).unwrap_err(),
            AppError::Validation(_)
        ));

        for bad in ["1行目\n2行目", "タブ\tで区切り", "制御\u{7}文字"] {
            assert!(
                matches!(normalize_aliases("名", &strs(&[bad])).unwrap_err(), AppError::Validation(_)),
                "{bad:?} は拒否されるべき"
            );
        }

        let exactly: Vec<String> = (0..MAX_ALIASES).map(|i| format!("別名{i}")).collect();
        assert_eq!(normalize_aliases("名", &exactly).unwrap().len(), MAX_ALIASES);
        let over: Vec<String> = (0..=MAX_ALIASES).map(|i| format!("別名{i}")).collect();
        assert!(matches!(
            normalize_aliases("名", &over).unwrap_err(),
            AppError::Validation(_)
        ));

        // 重複・空を除いた結果が上限以内なら、入力の行数が多くてもよい
        let mut padded = exactly.clone();
        padded.extend(exactly);
        padded.push("  ".into());
        assert_eq!(normalize_aliases("名", &padded).unwrap().len(), MAX_ALIASES);
    }

    #[test]
    fn aliases_round_trip_in_order_through_create_get_and_list() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();

        let hero = create_with_aliases(
            &conn,
            &p.id,
            EntityKind::Character,
            "アキラ",
            "主人公",
            &json!({}),
            &strs(&[" あっくん ", "剣士様", "あっくん", "アキラ", "旧姓・星野"]),
        )
        .unwrap();
        let plain = create(&conn, &p.id, EntityKind::Location, "ひだまり村", "", &json!({})).unwrap();

        assert_eq!(hero.aliases, strs(&["あっくん", "剣士様", "旧姓・星野"]));
        assert!(plain.aliases.is_empty());

        // 作成直後の返り値と、読み直した値が一致する
        assert_eq!(get(&conn, &hero.id).unwrap(), hero);
        let listed = list(&conn, &p.id, None).unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed.iter().find(|e| e.id == hero.id), Some(&hero));
        assert_eq!(listed.iter().find(|e| e.id == plain.id), Some(&plain));
        let characters = list(&conn, &p.id, Some(EntityKind::Character)).unwrap();
        assert_eq!(characters[0].aliases, hero.aliases);
    }

    #[test]
    fn invalid_aliases_reject_the_whole_create_and_leave_nothing_behind() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();

        let err = create_with_aliases(
            &conn,
            &p.id,
            EntityKind::Character,
            "アキラ",
            "",
            &json!({}),
            &strs(&["よい別名", "改行を\n含む"]),
        )
        .unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
        assert!(list(&conn, &p.id, None).unwrap().is_empty());
        let rows: i64 = conn
            .query_row("SELECT COUNT(*) FROM entity_aliases", [], |r| r.get(0))
            .unwrap();
        assert_eq!(rows, 0);
    }

    #[test]
    fn update_with_aliases_replaces_the_list_and_plain_update_keeps_it() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        let e = create_with_aliases(
            &conn,
            &p.id,
            EntityKind::Character,
            "アキラ",
            "",
            &json!({}),
            &strs(&["あっくん", "剣士様"]),
        )
        .unwrap();

        // 置き換え（順番も入れ替えできる）
        let updated = update_with_aliases(
            &conn,
            &e.id,
            "アキラ",
            "剣士",
            &json!({}),
            &strs(&["剣士様", "旧姓", "あっくん"]),
        )
        .unwrap();
        assert_eq!(updated.aliases, strs(&["剣士様", "旧姓", "あっくん"]));
        assert_eq!(updated.summary, "剣士");
        assert_eq!(get(&conn, &e.id).unwrap(), updated);

        // 別名を渡さない更新（履歴の復元など）では、別名はそのまま
        let kept = update(&conn, &e.id, "アキラ", "騎士", &json!({})).unwrap();
        assert_eq!(kept.aliases, updated.aliases);

        // 空を渡すとすべて消える
        let cleared =
            update_with_aliases(&conn, &e.id, "アキラ", "騎士", &json!({}), &[]).unwrap();
        assert!(cleared.aliases.is_empty());
    }

    #[test]
    fn renaming_to_an_existing_alias_drops_that_alias() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        let e = create_with_aliases(
            &conn,
            &p.id,
            EntityKind::Character,
            "アキラ",
            "",
            &json!({}),
            &strs(&["あっくん"]),
        )
        .unwrap();

        let updated = update_with_aliases(
            &conn,
            &e.id,
            "あっくん",
            "",
            &json!({}),
            &strs(&["あっくん", "アキラ"]),
        )
        .unwrap();
        assert_eq!(updated.name, "あっくん");
        assert_eq!(updated.aliases, strs(&["アキラ"]));
    }

    #[test]
    fn failed_update_with_aliases_changes_nothing() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        let e = create_with_aliases(
            &conn,
            &p.id,
            EntityKind::Character,
            "アキラ",
            "元の概要",
            &json!({}),
            &strs(&["あっくん"]),
        )
        .unwrap();

        let too_many: Vec<String> = (0..=MAX_ALIASES).map(|i| format!("別名{i}")).collect();
        let err =
            update_with_aliases(&conn, &e.id, "新名", "新しい概要", &json!({}), &too_many)
                .unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));

        let after = get(&conn, &e.id).unwrap();
        assert_eq!(after.name, "アキラ");
        assert_eq!(after.summary, "元の概要");
        assert_eq!(after.aliases, strs(&["あっくん"]));

        assert!(matches!(
            update_with_aliases(&conn, "nope", "名", "", &json!({}), &[]).unwrap_err(),
            AppError::NotFound(_)
        ));
        assert!(matches!(
            update_with_aliases(&conn, &e.id, "  ", "", &json!({}), &[]).unwrap_err(),
            AppError::Validation(_)
        ));
    }

    #[test]
    fn aliases_are_per_entity_and_deleted_with_the_entity_or_project() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        let a = create_with_aliases(
            &conn, &p.id, EntityKind::Character, "アキラ", "", &json!({}), &strs(&["共通"]),
        )
        .unwrap();
        // 同じ別名を別のEntityが持ってもよい
        let b = create_with_aliases(
            &conn, &p.id, EntityKind::Character, "ユウト", "", &json!({}), &strs(&["共通", "ゆう"]),
        )
        .unwrap();
        assert_eq!(get(&conn, &a.id).unwrap().aliases, strs(&["共通"]));
        assert_eq!(get(&conn, &b.id).unwrap().aliases, strs(&["共通", "ゆう"]));

        let count = |conn: &Connection| -> i64 {
            conn.query_row("SELECT COUNT(*) FROM entity_aliases", [], |r| r.get(0)).unwrap()
        };
        assert_eq!(count(&conn), 3);
        delete(&conn, &a.id).unwrap();
        assert_eq!(count(&conn), 2);
        project::delete(&conn, &p.id).unwrap();
        assert_eq!(count(&conn), 0);
    }

    #[test]
    fn aliases_are_not_shared_across_projects() {
        let conn = db::open_in_memory().unwrap();
        let p1 = project::create(&conn, "作品A").unwrap();
        let p2 = project::create(&conn, "作品B").unwrap();
        create_with_aliases(
            &conn, &p1.id, EntityKind::Character, "アキラ", "", &json!({}), &strs(&["あっくん"]),
        )
        .unwrap();
        create(&conn, &p2.id, EntityKind::Character, "ユウト", "", &json!({})).unwrap();

        assert_eq!(list(&conn, &p1.id, None).unwrap()[0].aliases, strs(&["あっくん"]));
        assert!(list(&conn, &p2.id, None).unwrap()[0].aliases.is_empty());
    }

    #[test]
    fn kind_round_trips_through_strings() {
        for kind in [
            EntityKind::Character,
            EntityKind::Location,
            EntityKind::Organization,
            EntityKind::WorldSetting,
        ] {
            assert_eq!(EntityKind::parse(kind.as_str()), Some(kind));
        }
        assert_eq!(EntityKind::parse("unknown"), None);
    }
}
