//! 決定論的チェッカー（AIを使わない）。
//!
//! シーンの本文・概要・タイトルを走査して、登録済みの人物・場所・組織・設定（Entity）の名前や別名が
//! 出てくるのに、まだシーンに関連付けていないものを見つける。結果は「候補」として返すだけで、
//! 何も書き込まない（関連付けは、ユーザーが操作したときだけ `scene_entity::link` で行う）。
//!
//! * 照合は文字列の部分一致（大文字小文字を区別しない）。2文字未満の名前・別名は誤検出が多いので対象外。
//! * 長い表記から先に照合し、すでに照合した範囲と重なる短い表記は数えない
//!   （「アキラ・星野」の中の「アキラ」を、別の項目「アキラ」の出現として数えない）。
//! * 関連付け済みなのに本文に出てこない項目は「未言及」として別に返す（回想などで意図的な場合もあるため、参考情報）。
//! * 表記揺れのヒントは、全角／半角・大文字小文字・空白・中黒の違いだけで一致するものに限る。

use std::collections::{HashMap, HashSet};

use rusqlite::Connection;
use serde::Serialize;

use super::entity::{self, Entity, EntityKind};
use super::scene::{self, Scene};
use super::scene_entity;
use crate::error::AppResult;

/// この文字数未満の名前・別名は照合しない。
pub const MIN_NAME_CHARS: usize = 2;
const SNIPPET_BEFORE: usize = 20;
const SNIPPET_AFTER: usize = 40;
/// 1つの項目について出す、表記揺れのヒントの最大数。
const MAX_VARIANTS_PER_ENTITY: usize = 3;
/// ヒントの合計の最大数。
const MAX_HINTS: usize = 12;
/// 表記揺れとみなす範囲：本文中の表記が、登録した表記（正規化後）よりこの文字数以上長いものは対象外。
const MAX_VARIANT_EXTRA_CHARS: usize = 4;

/// どの表記で、何回一致したか。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NameMatch {
    /// 登録されている表記（名前または別名）。
    pub text: String,
    pub count: usize,
}

/// 本文などに出てくるが、まだ関連付けていない項目。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkCandidate {
    pub entity_id: String,
    pub entity_name: String,
    pub kind: EntityKind,
    /// 一致した表記ごとの回数（多い順）。
    pub matches: Vec<NameMatch>,
    /// 出現回数の合計。
    pub count: usize,
    /// 最初の出現の前後の抜粋（本文を優先し、無ければ概要・タイトル）。
    pub snippet: String,
}

/// 関連付け済みだが、本文・概要・タイトルのどこにも名前が見つからない項目（参考情報）。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnmentionedLink {
    pub entity_id: String,
    pub entity_name: String,
    pub kind: EntityKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum HintKind {
    /// 全角／半角・大文字小文字・空白・中黒の違いだけで、登録した表記と一致する表記が本文にある。
    Variant,
    /// 同じ表記が、複数の項目に登録されている（どの項目を指すか決められない）。
    SharedName,
}

/// 表記についての参考ヒント。エラーではない。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NameHint {
    pub kind: HintKind,
    pub entity_id: String,
    pub entity_name: String,
    /// Variant：本文中の表記／SharedName：共通の表記。
    pub text: String,
    /// Variant：登録されている表記／SharedName：同じ表記を持つほかの項目の名前。
    pub related: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SceneCheck {
    pub candidates: Vec<LinkCandidate>,
    pub unmentioned: Vec<UnmentionedLink>,
    pub hints: Vec<NameHint>,
}

/// 大文字小文字をそろえる。1文字ずつ対応づけるので、文字数は変わらない。
fn fold(s: &str) -> String {
    s.chars().map(fold_char).collect()
}

fn fold_char(c: char) -> char {
    c.to_lowercase().next().unwrap_or(c)
}

/// 照合する表記（名前または別名）。同じ表記は1つにまとめ、持ち主（Entityの番号）を覚える。
struct Surface {
    key: String,
    key_chars: usize,
    /// 登録されている表記（大文字小文字などはそのまま）。
    shown: String,
    owners: Vec<usize>,
}

fn build_surfaces(entities: &[Entity]) -> Vec<Surface> {
    let mut by_key: HashMap<String, usize> = HashMap::new();
    let mut out: Vec<Surface> = Vec::new();
    for (i, e) in entities.iter().enumerate() {
        for raw in std::iter::once(&e.name).chain(e.aliases.iter()) {
            let shown = raw.trim();
            if shown.chars().count() < MIN_NAME_CHARS {
                continue;
            }
            let key = fold(shown);
            if let Some(&idx) = by_key.get(&key) {
                if !out[idx].owners.contains(&i) {
                    out[idx].owners.push(i);
                }
            } else {
                by_key.insert(key.clone(), out.len());
                out.push(Surface {
                    key_chars: key.chars().count(),
                    key,
                    shown: shown.to_string(),
                    owners: vec![i],
                });
            }
        }
    }
    // 長い表記から先に照合する（同じ長さなら表記の順で、結果を安定させる）
    out.sort_by(|a, b| b.key_chars.cmp(&a.key_chars).then_with(|| a.key.cmp(&b.key)));
    out
}

#[derive(Default)]
struct Hits {
    /// 表記の番号 → 回数
    counts: HashMap<usize, usize>,
    /// 最初の出現：（対象の文章の番号, 先頭のバイト位置, 表記の番号）。文章の番号が小さいほど優先。
    first: Option<(usize, usize, usize)>,
}

impl Hits {
    fn total(&self) -> usize {
        self.counts.values().sum()
    }
}

/// 各文章（本文→概要→タイトルの順）を走査して、Entityごとの一致を数える。
fn scan(texts: &[&str], surfaces: &[Surface], entity_count: usize) -> Vec<Hits> {
    let mut hits: Vec<Hits> = (0..entity_count).map(|_| Hits::default()).collect();
    for (field, text) in texts.iter().enumerate() {
        if text.is_empty() {
            continue;
        }
        let hay = fold(text);
        let mut covered = vec![false; hay.len()];
        for (si, surface) in surfaces.iter().enumerate() {
            for (start, _) in hay.match_indices(surface.key.as_str()) {
                let end = start + surface.key.len();
                if covered[start..end].iter().any(|&c| c) {
                    continue;
                }
                covered[start..end].fill(true);
                for &owner in &surface.owners {
                    let h = &mut hits[owner];
                    *h.counts.entry(si).or_insert(0) += 1;
                    let earlier = h.first.map_or(true, |f| (field, start) < (f.0, f.1));
                    if earlier {
                        h.first = Some((field, start, si));
                    }
                }
            }
        }
    }
    hits
}

/// 一致箇所の前後を切り出した抜粋。`char_start` は文字単位の位置。
fn snippet(text: &str, char_start: usize, char_len: usize) -> String {
    let start = char_start.saturating_sub(SNIPPET_BEFORE);
    let end = char_start + char_len + SNIPPET_AFTER;
    let piece: String = text
        .chars()
        .skip(start)
        .take(end - start)
        .map(|c| if c == '\n' || c == '\r' { ' ' } else { c })
        .collect();
    let more_after = text.chars().nth(end).is_some();
    let mut out = String::new();
    if start > 0 {
        out.push('…');
    }
    out.push_str(piece.trim());
    if more_after {
        out.push('…');
    }
    out
}

/// 表記揺れの照合用に、全角英数記号を半角にし、空白・中黒を除き、大文字小文字をそろえる。
/// 戻り値は（None＝除く文字）。
fn norm_char(c: char) -> Option<char> {
    match c {
        ' ' | '\t' | '\u{3000}' | '\u{30fb}' | '\u{ff65}' | '\u{00b7}' => None,
        '\u{ff01}'..='\u{ff5e}' => char::from_u32(c as u32 - 0xFEE0).map(fold_char),
        _ => Some(fold_char(c)),
    }
}

fn normalize(s: &str) -> String {
    s.chars().filter_map(norm_char).collect()
}

/// 本文の正規化ビュー：正規化した文字列と、正規化後の各文字が元の何文字目かの対応。
struct NormView {
    norm: String,
    raw_index: Vec<usize>,
    raw: Vec<char>,
}

fn norm_view(text: &str) -> NormView {
    let raw: Vec<char> = text.chars().collect();
    let mut norm = String::new();
    let mut raw_index = Vec::new();
    for (i, &c) in raw.iter().enumerate() {
        if let Some(n) = norm_char(c) {
            norm.push(n);
            raw_index.push(i);
        }
    }
    NormView { norm, raw_index, raw }
}

fn variant_hints(texts: &[&str], entities: &[Entity]) -> Vec<NameHint> {
    let views: Vec<NormView> = texts.iter().map(|t| norm_view(t)).collect();
    let mut out = Vec::new();
    for e in entities {
        // この項目の登録済みの表記（そのまま一致するものは揺れではない）
        let own: Vec<&str> = std::iter::once(e.name.as_str())
            .chain(e.aliases.iter().map(String::as_str))
            .map(str::trim)
            .collect();
        let own_keys: HashSet<String> = own.iter().map(|s| fold(s)).collect();

        let mut found_here: Vec<String> = Vec::new();
        for registered in &own {
            let nkey = normalize(registered);
            let nkey_chars = nkey.chars().count();
            if nkey_chars < MIN_NAME_CHARS || registered.chars().count() < MIN_NAME_CHARS {
                continue;
            }
            for view in &views {
                for (byte, _) in view.norm.match_indices(nkey.as_str()) {
                    let n_start = view.norm[..byte].chars().count();
                    let n_end = n_start + nkey_chars;
                    let raw_start = view.raw_index[n_start];
                    let raw_end = view.raw_index[n_end - 1];
                    if raw_end + 1 - raw_start > nkey_chars + MAX_VARIANT_EXTRA_CHARS {
                        continue;
                    }
                    let found: String = view.raw[raw_start..=raw_end].iter().collect();
                    if own_keys.contains(&fold(found.trim())) || found_here.contains(&found) {
                        continue;
                    }
                    found_here.push(found.clone());
                    out.push(NameHint {
                        kind: HintKind::Variant,
                        entity_id: e.id.clone(),
                        entity_name: e.name.clone(),
                        text: found,
                        related: vec![(*registered).to_string()],
                    });
                    if found_here.len() >= MAX_VARIANTS_PER_ENTITY {
                        break;
                    }
                }
                if found_here.len() >= MAX_VARIANTS_PER_ENTITY {
                    break;
                }
            }
            if found_here.len() >= MAX_VARIANTS_PER_ENTITY {
                break;
            }
        }
    }
    out
}

/// 純粋な検査。DBには触れない。
pub fn analyze(scene: &Scene, entities: &[Entity], linked: &HashSet<String>) -> SceneCheck {
    // 本文 → 概要 → タイトルの順（抜粋は、本文に出てくるものを優先する）
    let texts = [
        scene.content_text.as_str(),
        scene.summary.as_str(),
        scene.title.as_str(),
    ];
    let surfaces = build_surfaces(entities);
    let hits = scan(&texts, &surfaces, entities.len());

    let mut checkable = vec![false; entities.len()];
    for s in &surfaces {
        for &o in &s.owners {
            checkable[o] = true;
        }
    }

    let mut candidates: Vec<LinkCandidate> = Vec::new();
    let mut unmentioned: Vec<UnmentionedLink> = Vec::new();
    for (i, e) in entities.iter().enumerate() {
        let h = &hits[i];
        let total = h.total();
        if linked.contains(&e.id) {
            if total == 0 && checkable[i] {
                unmentioned.push(UnmentionedLink {
                    entity_id: e.id.clone(),
                    entity_name: e.name.clone(),
                    kind: e.kind,
                });
            }
            continue;
        }
        let Some((field, byte_start, si)) = h.first else {
            continue;
        };
        let mut matches: Vec<NameMatch> = h
            .counts
            .iter()
            .map(|(&s, &count)| NameMatch {
                text: surfaces[s].shown.clone(),
                count,
            })
            .collect();
        matches.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.text.cmp(&b.text)));

        // 抜粋の位置は、照合に使った（大文字小文字をそろえた）文章の文字位置。文字数は元の文章と同じ。
        let hay = fold(texts[field]);
        let char_start = hay[..byte_start].chars().count();
        candidates.push(LinkCandidate {
            entity_id: e.id.clone(),
            entity_name: e.name.clone(),
            kind: e.kind,
            matches,
            count: total,
            snippet: snippet(texts[field], char_start, surfaces[si].key_chars),
        });
    }
    // 出現が多い順。同数なら登録順（sort は安定）
    candidates.sort_by(|a, b| b.count.cmp(&a.count));

    let mut hints = variant_hints(&texts, entities);
    for s in &surfaces {
        if s.owners.len() < 2 || !s.owners.iter().any(|&o| hits[o].total() > 0) {
            continue;
        }
        let first = &entities[s.owners[0]];
        hints.push(NameHint {
            kind: HintKind::SharedName,
            entity_id: first.id.clone(),
            entity_name: first.name.clone(),
            text: s.shown.clone(),
            related: s.owners[1..].iter().map(|&o| entities[o].name.clone()).collect(),
        });
    }
    hints.truncate(MAX_HINTS);

    SceneCheck {
        candidates,
        unmentioned,
        hints,
    }
}

/// シーンを検査する。DBを読むだけで、何も書き込まない。
pub fn check_scene(conn: &Connection, scene_id: &str) -> AppResult<SceneCheck> {
    let sc = scene::get(conn, scene_id)?;
    // 同じ作品のEntityだけを対象にする
    let entities = entity::list(conn, &sc.project_id, None)?;
    let linked: HashSet<String> = scene_entity::list_entities_of_scene(conn, scene_id)?
        .into_iter()
        .map(|e| e.id)
        .collect();
    Ok(analyze(&sc, &entities, &linked))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use crate::knowledge::entity::EntityKind;
    use crate::knowledge::{chapter, project};
    use serde_json::json;

    struct Fx {
        conn: Connection,
        project_id: String,
        chapter_id: String,
    }

    fn fx() -> Fx {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        let c = chapter::create(&conn, &p.id, "第一章", "").unwrap();
        Fx {
            conn,
            project_id: p.id,
            chapter_id: c.id,
        }
    }

    impl Fx {
        fn scene(&self, title: &str, summary: &str, body: &str) -> String {
            let s = scene::create(&self.conn, &self.chapter_id, title, summary).unwrap();
            scene::save_content(&self.conn, &s.id, r#"{"type":"doc"}"#, body).unwrap();
            s.id
        }

        fn entity(&self, kind: EntityKind, name: &str, aliases: &[&str]) -> String {
            let aliases: Vec<String> = aliases.iter().map(|a| a.to_string()).collect();
            entity::create_with_aliases(&self.conn, &self.project_id, kind, name, "", &json!({}), &aliases)
                .unwrap()
                .id
        }

        fn check(&self, scene_id: &str) -> SceneCheck {
            check_scene(&self.conn, scene_id).unwrap()
        }
    }

    fn names(check: &SceneCheck) -> Vec<&str> {
        check.candidates.iter().map(|c| c.entity_name.as_str()).collect()
    }

    #[test]
    fn finds_unlinked_entities_by_name_and_alias_with_counts() {
        let f = fx();
        let hero = f.entity(EntityKind::Character, "アキラ", &["あっくん", "剣士様"]);
        let village = f.entity(EntityKind::Location, "ひだまり村", &[]);
        f.entity(EntityKind::Character, "ユウト", &[]);
        let s = f.scene("出発の朝", "", "アキラは村を出た。あっくんと呼ばれた彼は、あっくんと笑った。ひだまり村が遠ざかる。");

        let c = f.check(&s);
        assert_eq!(names(&c), ["アキラ", "ひだまり村"], "出現が多い順（ユウトは出てこない）");
        let hero_c = &c.candidates[0];
        assert_eq!(hero_c.entity_id, hero);
        assert_eq!(hero_c.count, 3);
        assert_eq!(
            hero_c.matches,
            vec![
                NameMatch { text: "あっくん".into(), count: 2 },
                NameMatch { text: "アキラ".into(), count: 1 },
            ],
            "どの表記で何回一致したか"
        );
        assert_eq!(c.candidates[1].entity_id, village);
        assert_eq!(c.candidates[1].kind, EntityKind::Location);
    }

    #[test]
    fn already_linked_entities_are_not_candidates() {
        let f = fx();
        let hero = f.entity(EntityKind::Character, "アキラ", &[]);
        let mina = f.entity(EntityKind::Character, "ミナ", &[]);
        let s = f.scene("朝", "", "アキラとミナが歩く。");
        scene_entity::link(&f.conn, &s, &hero).unwrap();

        let c = f.check(&s);
        assert_eq!(c.candidates.len(), 1);
        assert_eq!(c.candidates[0].entity_id, mina);
        assert!(c.unmentioned.is_empty(), "関連付け済みで本文に出ているものは未言及ではない");
    }

    #[test]
    fn matches_title_and_summary_too_and_prefers_the_body_for_the_snippet() {
        let f = fx();
        f.entity(EntityKind::Character, "アキラ", &[]);
        f.entity(EntityKind::Location, "ひだまり村", &[]);
        let s = f.scene("ひだまり村の朝", "アキラが出発する", "朝の光が差した。アキラは立ち上がった。");

        let c = f.check(&s);
        let hero = c.candidates.iter().find(|x| x.entity_name == "アキラ").unwrap();
        assert_eq!(hero.count, 2, "本文と概要の合計");
        assert!(hero.snippet.contains("立ち上がった"), "抜粋は本文から: {}", hero.snippet);
        let village = c.candidates.iter().find(|x| x.entity_name == "ひだまり村").unwrap();
        assert_eq!(village.count, 1, "タイトルだけに出ていても候補になる");
        assert!(village.snippet.contains("ひだまり村の朝"));
    }

    #[test]
    fn matching_ignores_case() {
        let f = fx();
        f.entity(EntityKind::Character, "Akira", &["Aki-chan"]);
        let s = f.scene("t", "", "AKIRA は笑った。aki-chan と呼ぶ声。");
        let c = f.check(&s);
        assert_eq!(c.candidates.len(), 1);
        assert_eq!(c.candidates[0].count, 2);
        assert!(c.candidates[0].snippet.contains("AKIRA"), "抜粋は元の表記のまま: {}", c.candidates[0].snippet);
    }

    #[test]
    fn one_character_names_and_aliases_are_never_matched() {
        let f = fx();
        f.entity(EntityKind::Location, "村", &["森"]);
        f.entity(EntityKind::Character, "ミ", &[]);
        let s = f.scene("t", "村の森でミは笑った", "村へ行く。森を抜ける。ミナが来た。");
        let c = f.check(&s);
        assert!(c.candidates.is_empty());
        assert!(c.hints.is_empty());
    }

    #[test]
    fn two_character_names_are_matched() {
        let f = fx();
        f.entity(EntityKind::Character, "ミナ", &[]);
        let s = f.scene("t", "", "ミナが来た。");
        assert_eq!(f.check(&s).candidates.len(), 1);
    }

    #[test]
    fn entities_of_other_projects_never_appear() {
        let f = fx();
        let other = project::create(&f.conn, "別の作品").unwrap();
        entity::create(&f.conn, &other.id, EntityKind::Character, "アキラ", "", &json!({})).unwrap();
        let mine = f.entity(EntityKind::Character, "ミナ", &[]);
        let s = f.scene("t", "", "アキラとミナ。");

        let c = f.check(&s);
        assert_eq!(c.candidates.len(), 1);
        assert_eq!(c.candidates[0].entity_id, mine);
    }

    #[test]
    fn longer_names_take_priority_over_shorter_overlapping_ones() {
        let f = fx();
        f.entity(EntityKind::Character, "アキラ", &[]);
        let full = f.entity(EntityKind::Character, "アキラ・星野", &[]);

        // 「アキラ・星野」の中の「アキラ」は、別の項目「アキラ」の出現として数えない
        let only_full = f.scene("a", "", "アキラ・星野は走った。");
        let c = f.check(&only_full);
        assert_eq!(c.candidates.len(), 1);
        assert_eq!(c.candidates[0].entity_id, full);

        // 単独の「アキラ」もあれば、両方が候補になる
        let both = f.scene("b", "", "アキラ・星野は走った。アキラは笑った。");
        let c = f.check(&both);
        assert_eq!(c.candidates.len(), 2);
        assert!(c.candidates.iter().all(|x| x.count == 1));
    }

    #[test]
    fn linked_but_unmentioned_entities_are_reported_separately() {
        let f = fx();
        let hero = f.entity(EntityKind::Character, "アキラ", &[]);
        let ghost = f.entity(EntityKind::Character, "亡き師匠", &[]);
        let short_only = f.entity(EntityKind::Location, "村", &[]);
        let s = f.scene("朝", "", "アキラは歩いた。");
        for id in [&hero, &ghost, &short_only] {
            scene_entity::link(&f.conn, &s, id).unwrap();
        }

        let c = f.check(&s);
        assert!(c.candidates.is_empty());
        assert_eq!(c.unmentioned.len(), 1, "名前が見つからない関連付け済みの項目だけ");
        assert_eq!(c.unmentioned[0].entity_id, ghost);
        assert_ne!(c.unmentioned[0].entity_id, short_only, "1文字の名前だけの項目は、判定できないので出さない");
    }

    #[test]
    fn snippet_is_trimmed_around_the_first_match() {
        let f = fx();
        f.entity(EntityKind::Character, "アキラ", &[]);
        let body = format!("{}アキラ{}", "あ".repeat(50), "い".repeat(80));
        let s = f.scene("t", "", &body);

        let c = f.check(&s);
        let snippet = &c.candidates[0].snippet;
        assert!(snippet.starts_with('…') && snippet.ends_with('…'));
        assert_eq!(snippet, &format!("…{}アキラ{}…", "あ".repeat(20), "い".repeat(40)));
    }

    #[test]
    fn snippet_has_no_ellipsis_for_short_text_and_flattens_newlines() {
        let f = fx();
        f.entity(EntityKind::Character, "アキラ", &[]);
        let s = f.scene("t", "", "朝\nアキラは起きた。");
        let c = f.check(&s);
        assert_eq!(c.candidates[0].snippet, "朝 アキラは起きた。");
    }

    #[test]
    fn variant_hints_catch_width_space_and_middle_dot_differences_only() {
        let f = fx();
        f.entity(EntityKind::Character, "アキラ", &[]);
        f.entity(EntityKind::Character, "Akira Hoshino", &[]);
        let s = f.scene("t", "", "ア・キ・ラが来た。Ａｋｉｒａ　Ｈｏｓｈｉｎｏは座った。");

        let c = f.check(&s);
        let variants: Vec<(&str, &str)> = c
            .hints
            .iter()
            .filter(|h| h.kind == HintKind::Variant)
            .map(|h| (h.text.as_str(), h.related[0].as_str()))
            .collect();
        assert!(variants.contains(&("ア・キ・ラ", "アキラ")), "{variants:?}");
        assert!(variants.contains(&("Ａｋｉｒａ　Ｈｏｓｈｉｎｏ", "Akira Hoshino")), "{variants:?}");
        // 揺れだけの出現は、候補（確実な一致）にはしない
        assert!(c.candidates.is_empty());
    }

    #[test]
    fn exact_forms_and_unrelated_text_produce_no_variant_hints() {
        let f = fx();
        f.entity(EntityKind::Character, "アキラ", &["あっくん"]);
        let s = f.scene("t", "", "アキラが来た。あっくんも来た。アキとラン。");
        let c = f.check(&s);
        assert!(c.hints.is_empty(), "{:?}", c.hints);
        assert_eq!(c.candidates.len(), 1);
    }

    #[test]
    fn variant_hint_is_limited_to_nearby_spans() {
        let f = fx();
        f.entity(EntityKind::Character, "アキラ", &[]);
        // 空白と中黒を除くと「アキラ」になるが、元の表記が長すぎるものは揺れとみなさない
        let s = f.scene("t", "", "ア                 キラ");
        let c = f.check(&s);
        assert!(c.hints.is_empty());
    }

    #[test]
    fn shared_names_across_entities_are_hinted() {
        let f = fx();
        f.entity(EntityKind::Character, "アキラ", &["先生"]);
        f.entity(EntityKind::Character, "ユウト", &["先生"]);
        let s = f.scene("t", "", "先生が来た。");

        let c = f.check(&s);
        assert_eq!(c.candidates.len(), 2, "同じ表記は、持ち主すべての候補にする");
        let shared: Vec<_> = c.hints.iter().filter(|h| h.kind == HintKind::SharedName).collect();
        assert_eq!(shared.len(), 1);
        assert_eq!(shared[0].text, "先生");
        assert_eq!(shared[0].entity_name, "アキラ");
        assert_eq!(shared[0].related, ["ユウト"]);

        // 本文に出てこなければ、ヒントも出さない
        let quiet = f.scene("u", "", "誰も来なかった。");
        assert!(f.check(&quiet).hints.is_empty());
    }

    #[test]
    fn checking_never_writes_anything() {
        let f = fx();
        f.entity(EntityKind::Character, "アキラ", &[]);
        let s = f.scene("t", "", "アキラが来た。");
        let before = scene::get(&f.conn, &s).unwrap();

        f.check(&s);
        f.check(&s);

        let links: i64 = f
            .conn
            .query_row("SELECT COUNT(*) FROM scene_entities", [], |r| r.get(0))
            .unwrap();
        assert_eq!(links, 0, "関連付けは自動では増えない");
        assert_eq!(scene::get(&f.conn, &s).unwrap(), before);
    }

    #[test]
    fn linking_a_candidate_removes_it_from_the_next_check() {
        let f = fx();
        let hero = f.entity(EntityKind::Character, "アキラ", &[]);
        let s = f.scene("t", "", "アキラが来た。");
        assert_eq!(f.check(&s).candidates.len(), 1);

        scene_entity::link(&f.conn, &s, &hero).unwrap();
        let c = f.check(&s);
        assert!(c.candidates.is_empty());
        assert!(c.unmentioned.is_empty());
    }

    #[test]
    fn alias_added_later_is_used_immediately() {
        let f = fx();
        let hero = f.entity(EntityKind::Character, "アキラ", &[]);
        let s = f.scene("t", "", "あっくんが来た。");
        assert!(f.check(&s).candidates.is_empty());

        entity::update_with_aliases(&f.conn, &hero, "アキラ", "", &json!({}), &["あっくん".to_string()]).unwrap();
        assert_eq!(f.check(&s).candidates.len(), 1);
    }

    #[test]
    fn empty_scene_and_unknown_scene() {
        let f = fx();
        f.entity(EntityKind::Character, "アキラ", &[]);
        let s = f.scene("題", "", "");
        assert_eq!(f.check(&s), SceneCheck::default());

        assert!(matches!(
            check_scene(&f.conn, "nope").unwrap_err(),
            crate::error::AppError::NotFound(_)
        ));
    }

    #[test]
    fn handles_multibyte_and_emoji_text() {
        let f = fx();
        f.entity(EntityKind::Character, "アキラ", &[]);
        let s = f.scene("t", "", "🌅朝🌅 😀アキラ😀 🌅");
        let c = f.check(&s);
        assert_eq!(c.candidates.len(), 1);
        assert_eq!(c.candidates[0].snippet, "🌅朝🌅 😀アキラ😀 🌅");
    }

    #[test]
    fn result_serializes_in_camel_case_for_the_frontend() {
        let f = fx();
        f.entity(EntityKind::Character, "アキラ", &[]);
        let s = f.scene("t", "", "アキラが来た。");
        let v = serde_json::to_value(f.check(&s)).unwrap();
        let first = &v["candidates"][0];
        assert_eq!(first["entityName"], "アキラ");
        assert_eq!(first["kind"], "character");
        assert_eq!(first["count"], 1);
        assert_eq!(first["matches"][0], json!({"text": "アキラ", "count": 1}));
        assert!(v["unmentioned"].as_array().unwrap().is_empty());
        assert!(v["hints"].as_array().unwrap().is_empty());
    }
}
