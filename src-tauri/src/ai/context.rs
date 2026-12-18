//! Context Builder：質問に必要な作品情報だけを集めて、AIに渡す文脈を組み立てる。
//!
//! 作品全体を無条件に送るのではなく、次の優先順位で、文字数の予算に収まる範囲だけを集める。
//!   1. 現在開いているシーン（概要・本文）
//!   2. そのシーンに関連付けた人物・場所・組織・設定／画面で選択中の項目／質問文に名前（または登録した別名）が出た項目
//!   3. それらの項目が関わる関係
//!   4. それらが登場するほかのシーン／質問文にタイトルが出たシーン
//!   5. 作品全体の構成（予算の残りがあれば）
//! 集めた項目には、必ず元データの種類とIDを付ける（`[scene:ID]` の形）。
//! DBを読むだけで、何も書き込まない。

use std::collections::{HashMap, HashSet};

use rusqlite::Connection;

use super::types::SourceRef;
use crate::error::{AppError, AppResult};
use crate::knowledge::entity::{self, Entity, EntityKind};
use crate::knowledge::{chapter, project, relation, scene, scene_entity};

const MAX_SELECTED_ENTITIES: usize = 8;
const MAX_RELATIONS: usize = 30;
const MAX_RELATED_SCENES: usize = 8;
const MAX_OUTLINE_LINES: usize = 60;
const ATTRIBUTE_VALUE_MAX_CHARS: usize = 200;
const EXCERPT_CHARS: usize = 120;
/// これより小さい余りには、途中までの切り詰めすら入れない。
const MIN_PARTIAL_CHARS: usize = 120;
const TRUNCATION_MARKER: &str = "…（以下省略）";

pub struct ContextRequest<'a> {
    pub project_id: &'a str,
    /// 現在開いているシーン
    pub scene_id: Option<&'a str>,
    /// 画面で選択中の人物・設定
    pub entity_id: Option<&'a str>,
    pub question: &'a str,
    /// 作品情報に使える最大文字数
    pub budget_chars: usize,
}

#[derive(Debug, Clone, PartialEq)]
pub struct BuiltContext {
    pub text: String,
    /// 実際に文脈へ入れた項目の参照元（元データのID付き）
    pub sources: Vec<SourceRef>,
    /// 予算に収まらず、省略した部分があるか
    pub truncated: bool,
    pub chars: usize,
}

struct Builder {
    remaining: usize,
    parts: Vec<String>,
    sources: Vec<SourceRef>,
    seen: HashSet<(String, String)>,
    truncated: bool,
}

impl Builder {
    fn new(budget: usize) -> Self {
        Self {
            remaining: budget,
            parts: Vec::new(),
            sources: Vec::new(),
            seen: HashSet::new(),
            truncated: false,
        }
    }

    /// 予算が許す範囲で1つの塊を追加する。全部入れば true。
    /// 入りきらなければ、余りが十分あるときだけ途中まで入れ、truncated を立てる。
    fn add(&mut self, source: Option<SourceRef>, text: String) -> bool {
        if let Some(s) = &source {
            if self.seen.contains(&(s.kind.clone(), s.id.clone())) {
                return true;
            }
        }

        let len = text.chars().count();
        let (final_text, complete) = if len <= self.remaining {
            (text, true)
        } else if self.remaining >= MIN_PARTIAL_CHARS {
            (truncate_chars(&text, self.remaining), false)
        } else {
            self.truncated = true;
            return false;
        };

        self.remaining = self.remaining.saturating_sub(final_text.chars().count());
        if !complete {
            self.truncated = true;
        }
        if let Some(s) = source {
            self.seen.insert((s.kind.clone(), s.id.clone()));
            self.sources.push(s);
        }
        self.parts.push(final_text);
        complete
    }
}

/// 先頭から最大 `max` 文字（省略記号を含む）に切り詰める。
fn truncate_chars(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        return text.to_string();
    }
    let keep = max.saturating_sub(TRUNCATION_MARKER.chars().count());
    let mut out: String = text.chars().take(keep).collect();
    out.push_str(TRUNCATION_MARKER);
    out
}

/// 改行を空白にして、最大 `max` 文字に短くする。
fn clip(text: &str, max: usize) -> String {
    let flat: String = text.chars().map(|c| if c == '\n' || c == '\r' { ' ' } else { c }).collect();
    let flat = flat.trim();
    if flat.chars().count() <= max {
        flat.to_string()
    } else {
        let mut out: String = flat.chars().take(max).collect();
        out.push('…');
        out
    }
}

fn kind_label(kind: EntityKind) -> &'static str {
    match kind {
        EntityKind::Character => "人物",
        EntityKind::Location => "場所",
        EntityKind::Organization => "組織",
        EntityKind::WorldSetting => "世界設定",
    }
}

fn or_blank(s: &str) -> &str {
    if s.trim().is_empty() {
        "（未記入）"
    } else {
        s
    }
}

fn chapter_title<'a>(chapters: &'a [chapter::Chapter], id: &str) -> &'a str {
    chapters
        .iter()
        .find(|c| c.id == id)
        .map(|c| c.title.as_str())
        .unwrap_or("")
}

/// 質問文に名前（2文字以上）が含まれているか。大文字小文字は区別しない。
fn mentions(question_lc: &str, name: &str) -> bool {
    let name = name.trim().to_lowercase();
    name.chars().count() >= 2 && question_lc.contains(&name)
}

/// 質問文に、Entityの名前または登録された別名のどれかが含まれているか。
/// 別名も名前と同じ規則（2文字以上・大文字小文字を区別しない）で判定する。
/// 1文字の別名は誤検出が多いので、文脈の選択には使われない（登録はできる）。
fn mentions_entity(question_lc: &str, e: &Entity) -> bool {
    mentions(question_lc, &e.name) || e.aliases.iter().any(|a| mentions(question_lc, a))
}

fn entity_text(e: &Entity) -> String {
    let mut s = format!(
        "[entity:{}] {}（{}）\n",
        e.id,
        e.name,
        kind_label(e.kind)
    );
    if !e.aliases.is_empty() {
        s.push_str(&format!("別名: {}\n", e.aliases.join(" / ")));
    }
    s.push_str(&format!("概要: {}\n", or_blank(&e.summary)));
    if let Some(obj) = e.attributes.as_object() {
        if !obj.is_empty() {
            let attrs: Vec<String> = obj
                .iter()
                .map(|(k, v)| {
                    let value = match v {
                        serde_json::Value::String(s) => s.clone(),
                        other => other.to_string(),
                    };
                    format!("{}={}", k, clip(&value, ATTRIBUTE_VALUE_MAX_CHARS))
                })
                .collect();
            s.push_str(&format!("属性: {}\n", attrs.join(" / ")));
        }
    }
    s.push('\n');
    s
}

pub fn build(conn: &Connection, req: &ContextRequest) -> AppResult<BuiltContext> {
    let project = project::get(conn, req.project_id)?;
    let mut b = Builder::new(req.budget_chars);
    b.add(
        None,
        format!(
            "# 作品情報（各項目の [種類:ID] は元データのIDです）\n作品名: {}\n\n",
            project.name
        ),
    );

    let chapters = chapter::list(conn, req.project_id)?;
    let mut chapter_scenes = Vec::new();
    for ch in &chapters {
        chapter_scenes.push((ch, scene::list(conn, &ch.id)?));
    }
    let entities = entity::list(conn, req.project_id, None)?;
    let by_id: HashMap<&str, &Entity> = entities.iter().map(|e| (e.id.as_str(), e)).collect();
    let question_lc = req.question.to_lowercase();

    // 1. 現在のシーン（見つからない・別の作品のシーンなら無視する）
    let mut focus_scene_id: Option<String> = None;
    if let Some(sid) = req.scene_id {
        match scene::get(conn, sid) {
            Ok(sc) if sc.project_id == req.project_id => {
                let body_limit = req.budget_chars / 2;
                if sc.content_text.chars().count() > body_limit {
                    b.truncated = true;
                }
                let body = if sc.content_text.trim().is_empty() {
                    "（本文はまだありません）".to_string()
                } else {
                    truncate_chars(&sc.content_text, body_limit)
                };
                let text = format!(
                    "## 現在のシーン\n[scene:{}] 「{}」（章: {}）\n概要: {}\n本文:\n{}\n\n",
                    sc.id,
                    sc.title,
                    chapter_title(&chapters, &sc.chapter_id),
                    or_blank(&sc.summary),
                    body
                );
                b.add(
                    Some(SourceRef {
                        kind: "scene".into(),
                        id: sc.id.clone(),
                        title: sc.title.clone(),
                    }),
                    text,
                );
                focus_scene_id = Some(sc.id);
            }
            Ok(_) | Err(AppError::NotFound(_)) => {}
            Err(e) => return Err(e),
        }
    }

    // 2. 関連する人物・場所・組織・設定
    let mut candidates: Vec<String> = Vec::new();
    if let Some(sid) = &focus_scene_id {
        for e in scene_entity::list_entities_of_scene(conn, sid)? {
            candidates.push(e.id);
        }
    }
    if let Some(eid) = req.entity_id {
        if by_id.contains_key(eid) {
            candidates.push(eid.to_string());
        }
    }
    for e in &entities {
        if mentions_entity(&question_lc, e) {
            candidates.push(e.id.clone());
        }
    }
    let mut seen_ids = HashSet::new();
    let selected: Vec<&Entity> = candidates
        .iter()
        .filter(|id| seen_ids.insert((*id).clone()))
        .filter_map(|id| by_id.get(id.as_str()).copied())
        .take(MAX_SELECTED_ENTITIES)
        .collect();

    for (i, e) in selected.iter().enumerate() {
        let mut text = entity_text(e);
        if i == 0 {
            text.insert_str(0, "## 関連する人物・場所・組織・設定\n");
        }
        b.add(
            Some(SourceRef {
                kind: "entity".into(),
                id: e.id.clone(),
                title: e.name.clone(),
            }),
            text,
        );
    }

    // 3. 選んだ項目が関わる関係
    let selected_ids: HashSet<&str> = selected.iter().map(|e| e.id.as_str()).collect();
    if !selected_ids.is_empty() {
        let name_of = |id: &str| -> String {
            by_id.get(id).map(|e| e.name.clone()).unwrap_or_else(|| "（不明）".into())
        };
        let relations = relation::list(conn, req.project_id)?;
        let involved = relations
            .iter()
            .filter(|r| {
                selected_ids.contains(r.source_entity_id.as_str())
                    || selected_ids.contains(r.target_entity_id.as_str())
            })
            .take(MAX_RELATIONS);
        for (i, r) in involved.enumerate() {
            let (src, dst) = (name_of(&r.source_entity_id), name_of(&r.target_entity_id));
            let mut text = format!("[relation:{}] {} --[{}]--> {}", r.id, src, r.relation_type, dst);
            if !r.description.trim().is_empty() {
                text.push_str(&format!("（{}）", clip(&r.description, 100)));
            }
            text.push('\n');
            if i == 0 {
                text.insert_str(0, "## 関係\n");
            }
            b.add(
                Some(SourceRef {
                    kind: "relation".into(),
                    id: r.id.clone(),
                    title: format!("{} → {}（{}）", src, dst, r.relation_type),
                }),
                text,
            );
        }
    }

    // 4. 関連するシーン（質問文にタイトルが出たもの → 選んだ項目が登場するもの）
    let mut related: Vec<String> = Vec::new();
    for (_, scenes) in &chapter_scenes {
        for s in scenes {
            if mentions(&question_lc, &s.title) {
                related.push(s.id.clone());
            }
        }
    }
    for e in selected.iter().take(5) {
        for s in scene_entity::list_scenes_of_entity(conn, &e.id)? {
            related.push(s.id);
        }
    }
    let mut seen_scenes: HashSet<String> = HashSet::new();
    if let Some(f) = &focus_scene_id {
        seen_scenes.insert(f.clone());
    }
    let related: Vec<String> = related
        .into_iter()
        .filter(|id| seen_scenes.insert(id.clone()))
        .take(MAX_RELATED_SCENES)
        .collect();

    for (i, sid) in related.iter().enumerate() {
        let sc = scene::get(conn, sid)?;
        let summary = if sc.summary.trim().is_empty() {
            clip(&sc.content_text, EXCERPT_CHARS)
        } else {
            clip(&sc.summary, EXCERPT_CHARS)
        };
        let mut text = format!(
            "[scene:{}] 「{}」（章: {}）: {}\n",
            sc.id,
            sc.title,
            chapter_title(&chapters, &sc.chapter_id),
            if summary.is_empty() { "（概要・本文なし）".to_string() } else { summary }
        );
        if i == 0 {
            text.insert_str(0, "## 関連するシーン\n");
        }
        b.add(
            Some(SourceRef {
                kind: "scene".into(),
                id: sc.id.clone(),
                title: sc.title.clone(),
            }),
            text,
        );
    }

    // 5. 作品全体の構成（予算の残りで）
    if !chapter_scenes.is_empty() {
        let mut lines: Vec<String> = Vec::new();
        for (ch, scenes) in &chapter_scenes {
            lines.push(format!("- {}", ch.title));
            for s in scenes {
                let summary = clip(&s.summary, 60);
                lines.push(if summary.is_empty() {
                    format!("  - 「{}」", s.title)
                } else {
                    format!("  - 「{}」: {}", s.title, summary)
                });
            }
        }
        if lines.len() > MAX_OUTLINE_LINES {
            lines.truncate(MAX_OUTLINE_LINES);
            lines.push("…（以降省略）".into());
        }
        b.add(
            Some(SourceRef {
                kind: "project".into(),
                id: project.id.clone(),
                title: "作品の構成".into(),
            }),
            format!("## 作品の構成\n{}\n\n", lines.join("\n")),
        );
    }

    let text = b.parts.concat();
    let chars = text.chars().count();
    Ok(BuiltContext {
        text,
        sources: b.sources,
        truncated: b.truncated,
        chars,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use crate::knowledge::entity::EntityKind;
    use serde_json::json;

    struct Fx {
        project_id: String,
        s1: String,
        s2: String,
        hero: String,
        village: String,
        rival: String,
        stranger: String,
        other: String,
    }

    fn fixture(conn: &Connection) -> Fx {
        let p = project::create(conn, "星の旅").unwrap();
        let ch = chapter::create(conn, &p.id, "第一章", "").unwrap();
        let s1 = scene::create(conn, &ch.id, "出発の朝", "主人公が村を出る").unwrap();
        scene::save_content(conn, &s1.id, r#"{"type":"doc"}"#, "朝の光の中で、アキラは村を出た。").unwrap();
        let s2 = scene::create(conn, &ch.id, "森の入口", "森で迷う").unwrap();

        let mk = |kind, name: &str, summary: &str, attrs: serde_json::Value| {
            entity::create(conn, &p.id, kind, name, summary, &attrs).unwrap().id
        };
        let hero = mk(EntityKind::Character, "アキラ", "17歳の剣士", json!({"性格": "穏やか", "年齢": "17"}));
        let village = mk(EntityKind::Location, "ひだまり村", "山あいの小さな村", json!({}));
        let rival = mk(EntityKind::Character, "ユウト", "アキラの幼なじみ", json!({}));
        let stranger = mk(EntityKind::Character, "ミナ", "旅の商人", json!({}));
        let other = mk(EntityKind::Character, "ゼン", "山賊の頭", json!({}));

        scene_entity::link(conn, &s1.id, &hero).unwrap();
        scene_entity::link(conn, &s1.id, &village).unwrap();
        scene_entity::link(conn, &s2.id, &hero).unwrap();

        Fx {
            project_id: p.id,
            s1: s1.id,
            s2: s2.id,
            hero,
            village,
            rival,
            stranger,
            other,
        }
    }

    fn ctx(fx: &Fx, scene: Option<&str>, entity: Option<&str>, question: &str, budget: usize, conn: &Connection) -> BuiltContext {
        build(
            conn,
            &ContextRequest {
                project_id: &fx.project_id,
                scene_id: scene,
                entity_id: entity,
                question,
                budget_chars: budget,
            },
        )
        .unwrap()
    }

    fn has_source(c: &BuiltContext, kind: &str, id: &str) -> bool {
        c.sources.iter().any(|s| s.kind == kind && s.id == id)
    }

    #[test]
    fn includes_focus_scene_linked_and_mentioned_entities_with_ids() {
        let conn = db::open_in_memory().unwrap();
        let fx = fixture(&conn);
        let c = ctx(&fx, Some(&fx.s1), None, "ユウトとアキラの関係は？", 10_000, &conn);

        assert!(c.text.contains(&format!("[scene:{}]", fx.s1)));
        assert!(c.text.contains("朝の光の中で、アキラは村を出た。"));
        assert!(c.text.contains(&format!("[entity:{}]", fx.hero)));
        assert!(c.text.contains(&format!("[entity:{}]", fx.village)), "シーンに関連付けた場所");
        assert!(c.text.contains(&format!("[entity:{}]", fx.rival)), "質問文に名前が出た人物");
        assert!(!c.text.contains(&format!("[entity:{}]", fx.stranger)), "無関係な人物は入らない");
        assert!(c.text.contains("性格=穏やか"));

        assert!(has_source(&c, "scene", &fx.s1));
        assert!(has_source(&c, "entity", &fx.hero));
        assert!(has_source(&c, "entity", &fx.rival));
        assert!(!has_source(&c, "entity", &fx.stranger));
        assert!(!c.truncated);
        assert_eq!(c.chars, c.text.chars().count());
    }

    #[test]
    fn selected_entity_is_included_even_without_a_scene() {
        let conn = db::open_in_memory().unwrap();
        let fx = fixture(&conn);
        let c = ctx(&fx, None, Some(&fx.stranger), "この人物の役割を整理して", 10_000, &conn);

        assert!(has_source(&c, "entity", &fx.stranger));
        assert!(!c.text.contains("## 現在のシーン"));
    }

    #[test]
    fn relations_are_included_only_when_an_endpoint_is_selected() {
        let conn = db::open_in_memory().unwrap();
        let fx = fixture(&conn);
        let near = relation::create(&conn, &fx.project_id, &fx.hero, &fx.village, "出身地", "生まれ育った村").unwrap();
        let far = relation::create(&conn, &fx.project_id, &fx.stranger, &fx.other, "取引", "").unwrap();

        let c = ctx(&fx, Some(&fx.s1), None, "この場面の状況は？", 10_000, &conn);
        assert!(c.text.contains(&format!("[relation:{}]", near.id)));
        assert!(c.text.contains("アキラ --[出身地]--> ひだまり村"));
        assert!(has_source(&c, "relation", &near.id));
        assert!(!c.text.contains(&far.id));
    }

    #[test]
    fn related_scenes_come_from_selected_entities_and_exclude_the_focus_scene() {
        let conn = db::open_in_memory().unwrap();
        let fx = fixture(&conn);
        // s2 には hero が関連付いている。s1 を開いて hero について聞くと、s2 が「関連するシーン」に入る。
        let c = ctx(&fx, Some(&fx.s1), None, "アキラはこの後どうなる？", 10_000, &conn);

        assert!(c.text.contains("## 関連するシーン"));
        assert!(has_source(&c, "scene", &fx.s2));
        assert!(c.text.contains("森で迷う"));
        let s1_mentions = c.text.matches(&format!("[scene:{}]", fx.s1)).count();
        assert_eq!(s1_mentions, 1, "現在のシーンは重複して入らない");
    }

    #[test]
    fn scene_titles_in_the_question_pull_those_scenes_in() {
        let conn = db::open_in_memory().unwrap();
        let fx = fixture(&conn);
        let c = ctx(&fx, None, None, "「森の入口」の場面を要約して", 10_000, &conn);
        assert!(has_source(&c, "scene", &fx.s2));
    }

    #[test]
    fn outline_and_project_source_are_always_available() {
        let conn = db::open_in_memory().unwrap();
        let fx = fixture(&conn);
        let c = ctx(&fx, None, None, "全体の流れは？", 10_000, &conn);

        assert!(c.text.contains("作品名: 星の旅"));
        assert!(c.text.contains("## 作品の構成"));
        assert!(c.text.contains("第一章"));
        assert!(has_source(&c, "project", &fx.project_id));
    }

    #[test]
    fn budget_is_never_exceeded_and_truncation_is_reported() {
        let conn = db::open_in_memory().unwrap();
        let fx = fixture(&conn);
        let long = "あ".repeat(3000);
        scene::save_content(&conn, &fx.s1, r#"{"type":"doc"}"#, &long).unwrap();

        for budget in [300usize, 500, 1000, 2000] {
            let c = ctx(&fx, Some(&fx.s1), None, "アキラについて", budget, &conn);
            assert!(c.chars <= budget, "予算{budget}に対して{}文字", c.chars);
            assert!(c.truncated, "予算{budget}では本文が省略される");
        }
        let c = ctx(&fx, Some(&fx.s1), None, "アキラについて", 300, &conn);
        assert!(c.text.contains("以下省略"));
    }

    #[test]
    fn scenes_from_other_projects_or_missing_are_ignored() {
        let conn = db::open_in_memory().unwrap();
        let fx = fixture(&conn);
        let other = project::create(&conn, "別の作品").unwrap();
        let other_ch = chapter::create(&conn, &other.id, "他の章", "").unwrap();
        let foreign = scene::create(&conn, &other_ch.id, "他作品のシーン", "秘密").unwrap();

        let c = ctx(&fx, Some(&foreign.id), None, "概要は？", 10_000, &conn);
        assert!(!c.text.contains("秘密"));
        assert!(!has_source(&c, "scene", &foreign.id));

        let c = ctx(&fx, Some("no-such-scene"), None, "概要は？", 10_000, &conn);
        assert!(c.text.contains("作品名: 星の旅"));
    }

    #[test]
    fn unknown_project_is_an_error() {
        let conn = db::open_in_memory().unwrap();
        let err = build(
            &conn,
            &ContextRequest {
                project_id: "nope",
                scene_id: None,
                entity_id: None,
                question: "q",
                budget_chars: 1000,
            },
        )
        .unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)));
    }

    #[test]
    fn sources_have_no_duplicates() {
        let conn = db::open_in_memory().unwrap();
        let fx = fixture(&conn);
        let c = ctx(&fx, Some(&fx.s1), Some(&fx.hero), "アキラとアキラとひだまり村", 10_000, &conn);
        let mut keys: Vec<_> = c.sources.iter().map(|s| (s.kind.clone(), s.id.clone())).collect();
        let before = keys.len();
        keys.sort();
        keys.dedup();
        assert_eq!(before, keys.len());
    }

    #[test]
    fn aliases_in_the_question_pull_the_entity_in_and_are_shown_to_the_ai() {
        let conn = db::open_in_memory().unwrap();
        let fx = fixture(&conn);
        entity::update_with_aliases(
            &conn,
            &fx.stranger,
            "ミナ",
            "旅の商人",
            &json!({}),
            &["行商のミナ".to_string(), "商人さん".to_string(), "Mina-chan".to_string()],
        )
        .unwrap();

        // 名前は出ていないが、別名が出ている
        let c = ctx(&fx, None, None, "商人さんはどこから来たの？", 10_000, &conn);
        assert!(has_source(&c, "entity", &fx.stranger));
        assert!(c.text.contains("別名: 行商のミナ / 商人さん / Mina-chan"));
        assert!(!has_source(&c, "entity", &fx.hero), "無関係な人物は入らない");

        // 大文字小文字は区別しない
        let c = ctx(&fx, None, None, "mina-chanについて教えて", 10_000, &conn);
        assert!(has_source(&c, "entity", &fx.stranger));

        // 別名を登録していない言い方では拾わない
        let c = ctx(&fx, None, None, "行商人の話", 10_000, &conn);
        assert!(!has_source(&c, "entity", &fx.stranger));
    }

    #[test]
    fn one_character_aliases_are_not_used_for_matching() {
        let conn = db::open_in_memory().unwrap();
        let fx = fixture(&conn);
        entity::update_with_aliases(
            &conn,
            &fx.stranger,
            "ミナ",
            "旅の商人",
            &json!({}),
            &["商".to_string()],
        )
        .unwrap();

        // 1文字の別名は、名前と同じく誤検出を避けるため対象外
        let c = ctx(&fx, None, None, "商店街の様子を教えて", 10_000, &conn);
        assert!(!has_source(&c, "entity", &fx.stranger));
    }

    #[test]
    fn entities_without_aliases_have_no_alias_line() {
        let conn = db::open_in_memory().unwrap();
        let fx = fixture(&conn);
        let c = ctx(&fx, Some(&fx.s1), None, "アキラについて", 10_000, &conn);
        assert!(c.text.contains(&format!("[entity:{}]", fx.hero)));
        assert!(!c.text.contains("別名:"));
    }

    #[test]
    fn helpers_truncate_and_clip() {
        assert_eq!(truncate_chars("短い", 10), "短い");
        let t = truncate_chars(&"あ".repeat(50), 20);
        assert_eq!(t.chars().count(), 20);
        assert!(t.ends_with(TRUNCATION_MARKER));

        assert_eq!(clip("a\nb\r\nc", 10), "a b  c");
        assert_eq!(clip("あいうえお", 3), "あいう…");

        assert!(mentions("アキラの話", "アキラ"));
        assert!(!mentions("村の話", "村"), "1文字の名前は誤検出が多いので対象外");
        assert!(mentions("hello world", "WORLD"));
    }
}
