//! 全文検索。
//!
//! * 3文字以上: FTS5（trigram）による部分一致検索。関連度順。
//! * 3文字未満: trigramでは検索できないため LIKE で検索（関連度順は付かない）。

use rusqlite::{params, Connection};
use serde::Serialize;

use crate::error::AppResult;

const DEFAULT_LIMIT: usize = 50;
const MAX_LIMIT: usize = 200;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    /// "chapter" | "scene" | "entity"
    pub kind: String,
    pub ref_id: String,
    pub title: String,
    pub snippet: String,
}

type Row4 = (String, String, String, String);

pub fn search(
    conn: &Connection,
    project_id: &str,
    query: &str,
    limit: Option<usize>,
) -> AppResult<Vec<SearchHit>> {
    let q = query.trim();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let limit = limit.unwrap_or(DEFAULT_LIMIT).clamp(1, MAX_LIMIT) as i64;

    let rows: Vec<Row4> = if q.chars().count() >= 3 {
        // フレーズとして扱い、FTS構文の誤解釈を避ける
        let phrase = format!("\"{}\"", q.replace('"', "\"\""));
        let mut stmt = conn.prepare(
            "SELECT kind, ref_id, title, body FROM search_index
             WHERE search_index MATCH ?1 AND project_id = ?2
             ORDER BY rank
             LIMIT ?3",
        )?;
        let mapped = stmt.query_map(params![phrase, project_id, limit], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })?;
        let collected = mapped.collect::<Result<Vec<_>, _>>()?;
        collected
    } else {
        let pattern = format!("%{}%", escape_like(q));
        let mut stmt = conn.prepare(
            "SELECT kind, ref_id, title, body FROM search_index
             WHERE project_id = ?1 AND (title LIKE ?2 ESCAPE '\\' OR body LIKE ?2 ESCAPE '\\')
             LIMIT ?3",
        )?;
        let mapped = stmt.query_map(params![project_id, pattern, limit], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
        })?;
        let collected = mapped.collect::<Result<Vec<_>, _>>()?;
        collected
    };

    Ok(rows
        .into_iter()
        .map(|(kind, ref_id, title, body)| SearchHit {
            kind,
            ref_id,
            snippet: make_snippet(&body, q),
            title,
        })
        .collect())
}

fn escape_like(s: &str) -> String {
    s.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")
}

/// 大文字小文字を区別せず、文字単位で部分一致の開始位置を探す。
fn find_char_index(hay: &[char], needle: &[char]) -> Option<usize> {
    if needle.is_empty() || hay.len() < needle.len() {
        return None;
    }
    (0..=hay.len() - needle.len()).find(|&i| {
        hay[i..i + needle.len()]
            .iter()
            .zip(needle)
            .all(|(a, b)| a.to_lowercase().eq(b.to_lowercase()))
    })
}

/// 一致箇所の前後を切り出した抜粋。本文に無ければ（タイトル一致）先頭部分を返す。
fn make_snippet(body: &str, query: &str) -> String {
    const BEFORE: usize = 20;
    const AFTER: usize = 40;

    let hay: Vec<char> = body.chars().collect();
    let needle: Vec<char> = query.chars().collect();

    let (start, end) = match find_char_index(&hay, &needle) {
        Some(idx) => (
            idx.saturating_sub(BEFORE),
            (idx + needle.len() + AFTER).min(hay.len()),
        ),
        None => (0, (BEFORE + AFTER).min(hay.len())),
    };

    let mut text: String = hay[start..end].iter().collect();
    text = text.replace(['\n', '\r'], " ");
    let mut out = String::new();
    if start > 0 {
        out.push('…');
    }
    out.push_str(text.trim());
    if end < hay.len() {
        out.push('…');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use crate::knowledge::entity::{self, EntityKind};
    use crate::knowledge::{chapter, project, scene};
    use serde_json::json;

    #[test]
    fn empty_query_returns_nothing() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        assert!(search(&conn, &p.id, "   ", None).unwrap().is_empty());
    }

    #[test]
    fn finds_substrings_in_japanese_text() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        let c = chapter::create(&conn, &p.id, "第一章", "旅立ちの章").unwrap();
        let s = scene::create(&conn, &c.id, "出発の朝", "").unwrap();
        scene::save_content(
            &conn,
            &s.id,
            r#"{"type":"doc"}"#,
            "朝の光の中で、アキラは静かに村を出た。",
        )
        .unwrap();

        let hits = search(&conn, &p.id, "アキラ", None).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].kind, "scene");
        assert_eq!(hits[0].ref_id, s.id);
        assert!(hits[0].snippet.contains("アキラ"));

        // タイトルでも見つかる（途中からの部分一致）
        let by_title = search(&conn, &p.id, "発の朝", None).unwrap();
        assert_eq!(by_title.len(), 1);
    }

    #[test]
    fn short_queries_fall_back_to_like() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        let e = entity::create(&conn, &p.id, EntityKind::Location, "ひだまり村", "", &json!({})).unwrap();

        let hits = search(&conn, &p.id, "村", None).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].kind, "entity");
        assert_eq!(hits[0].ref_id, e.id);

        // LIKEのワイルドカードは文字として扱われる
        assert!(search(&conn, &p.id, "%", None).unwrap().is_empty());
    }

    #[test]
    fn index_follows_updates_and_deletes() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        let e = entity::create(&conn, &p.id, EntityKind::Character, "アキラ", "剣士", &json!({})).unwrap();

        assert_eq!(search(&conn, &p.id, "アキラ", None).unwrap().len(), 1);

        entity::update(&conn, &e.id, "ユウト", "剣士", &json!({})).unwrap();
        assert!(search(&conn, &p.id, "アキラ", None).unwrap().is_empty());
        assert_eq!(search(&conn, &p.id, "ユウト", None).unwrap().len(), 1);

        entity::delete(&conn, &e.id).unwrap();
        assert!(search(&conn, &p.id, "ユウト", None).unwrap().is_empty());
    }

    #[test]
    fn entities_are_found_by_alias() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        let e = entity::create_with_aliases(
            &conn,
            &p.id,
            EntityKind::Character,
            "アキラ",
            "剣士",
            &json!({}),
            &["剣士様".to_string(), "あっくん".to_string(), "旧姓・星野".to_string()],
        )
        .unwrap();

        // 3文字以上（FTS5）
        let hits = search(&conn, &p.id, "旧姓・星野", None).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].kind, "entity");
        assert_eq!(hits[0].ref_id, e.id);
        assert_eq!(hits[0].title, "アキラ", "タイトルは本名のまま");
        assert!(hits[0].snippet.contains("旧姓・星野"));
        // 途中からの部分一致
        assert_eq!(search(&conn, &p.id, "っくん", None).unwrap().len(), 1);
        // 3文字未満（LIKE）
        assert_eq!(search(&conn, &p.id, "あっ", None).unwrap().len(), 1);
        // 名前・概要での検索は従来どおり
        assert_eq!(search(&conn, &p.id, "アキラ", None).unwrap().len(), 1);
        assert_eq!(search(&conn, &p.id, "剣士", None).unwrap().len(), 1);
    }

    #[test]
    fn alias_index_follows_alias_edits_and_other_field_updates() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        let e = entity::create_with_aliases(
            &conn,
            &p.id,
            EntityKind::Character,
            "アキラ",
            "剣士",
            &json!({}),
            &["あっくん".to_string()],
        )
        .unwrap();
        assert_eq!(search(&conn, &p.id, "あっくん", None).unwrap().len(), 1);

        // 別名を入れ替えると、古い別名では見つからず、新しい別名で見つかる
        entity::update_with_aliases(&conn, &e.id, "アキラ", "剣士", &json!({}), &["アキちゃん".to_string()]).unwrap();
        assert!(search(&conn, &p.id, "あっくん", None).unwrap().is_empty());
        assert_eq!(search(&conn, &p.id, "アキちゃん", None).unwrap().len(), 1);

        // 名前・概要だけを更新（別名を渡さない更新）しても、別名の検索は維持される
        entity::update(&conn, &e.id, "アキラ・改", "騎士", &json!({})).unwrap();
        assert_eq!(search(&conn, &p.id, "アキちゃん", None).unwrap().len(), 1);
        assert_eq!(search(&conn, &p.id, "騎士", None).unwrap().len(), 1);
        assert!(search(&conn, &p.id, "剣士", None).unwrap().is_empty());

        // 別名をすべて消すと、別名では見つからない
        entity::update_with_aliases(&conn, &e.id, "アキラ・改", "騎士", &json!({}), &[]).unwrap();
        assert!(search(&conn, &p.id, "アキちゃん", None).unwrap().is_empty());

        // Entityを消すと、別名でも見つからない
        entity::update_with_aliases(&conn, &e.id, "アキラ・改", "騎士", &json!({}), &["アキちゃん".to_string()]).unwrap();
        assert_eq!(search(&conn, &p.id, "アキちゃん", None).unwrap().len(), 1);
        entity::delete(&conn, &e.id).unwrap();
        assert!(search(&conn, &p.id, "アキちゃん", None).unwrap().is_empty());
    }

    #[test]
    fn alias_search_is_scoped_to_the_project() {
        let conn = db::open_in_memory().unwrap();
        let a = project::create(&conn, "作品A").unwrap();
        let b = project::create(&conn, "作品B").unwrap();
        entity::create_with_aliases(
            &conn,
            &a.id,
            EntityKind::Character,
            "アキラ",
            "",
            &json!({}),
            &["あっくん".to_string()],
        )
        .unwrap();

        assert_eq!(search(&conn, &a.id, "あっくん", None).unwrap().len(), 1);
        assert!(search(&conn, &b.id, "あっくん", None).unwrap().is_empty());
    }

    #[test]
    fn search_is_scoped_to_the_project() {
        let conn = db::open_in_memory().unwrap();
        let a = project::create(&conn, "作品A").unwrap();
        let b = project::create(&conn, "作品B").unwrap();
        entity::create(&conn, &a.id, EntityKind::Character, "アキラ", "", &json!({})).unwrap();

        assert_eq!(search(&conn, &a.id, "アキラ", None).unwrap().len(), 1);
        assert!(search(&conn, &b.id, "アキラ", None).unwrap().is_empty());
    }

    #[test]
    fn quotes_in_query_do_not_break_fts() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        assert!(search(&conn, &p.id, "\"abc\" OR NEAR(", None).unwrap().is_empty());
    }

    #[test]
    fn snippet_trims_around_match() {
        let body = format!("{}目的の語{}", "あ".repeat(50), "い".repeat(80));
        let s = make_snippet(&body, "目的の語");
        assert!(s.starts_with('…') && s.ends_with('…'));
        assert!(s.contains("目的の語"));
        assert!(s.chars().count() < 80);
    }
}
