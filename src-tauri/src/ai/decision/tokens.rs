//! トークン（モデルが出力する文字列の最小単位）の表記ゆれを吸収して、Yes/Noや選択肢の確率にまとめる。
//! モデルごとに「Yes」「 Yes」「yes」「▁Yes」のように分かれ方が違うため、ここで正規化する。
//! 確率が高いことは正しいことを意味しない。ここは「確率をどう集計するか」だけを扱う。

use crate::ai::types::{TokenCandidate, TokenLogprob};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Polarity {
    Yes,
    No,
}

/// 前後の空白・単語境界記号・引用符・句読点を取り除き、小文字にする。
pub fn normalize_token(token: &str) -> String {
    token
        .trim_matches(|c: char| {
            c.is_whitespace()
                || matches!(
                    c,
                    '▁' | 'Ġ' | '"' | '\'' | '「' | '」' | '『' | '』' | '.' | '。' | '、' | ',' | '!' | '！' | '?' | '？' | ':' | '：' | '*' | '`'
                )
        })
        .to_lowercase()
}

/// トークンが Yes / No を表すか。モデルによる分割（"Y"+"es" など）の先頭も Yes/No の候補として扱う。
pub fn classify_yes_no(token: &str) -> Option<Polarity> {
    match normalize_token(token).as_str() {
        "yes" | "ye" | "y" | "はい" => Some(Polarity::Yes),
        "no" | "n" | "いいえ" => Some(Polarity::No),
        _ => None,
    }
}

/// 上位候補に含まれる確率を、Yes系・No系・それ以外に分けて合計したもの。
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct YesNoMass {
    pub yes: f64,
    pub no: f64,
    pub other: f64,
}

impl YesNoMass {
    /// Yes/No に入った確率の合計。小さいほど「Yes/Noで答えていない」可能性が高い。
    pub fn coverage(&self) -> f64 {
        self.yes + self.no
    }

    /// Yes と No だけで正規化した、Yes の確率。どちらも候補に無ければ None。
    pub fn p_yes(&self) -> Option<f64> {
        let c = self.coverage();
        (c > 0.0).then(|| self.yes / c)
    }

    /// `p_yes` と同じだが、Yes/No に入った確率の合計が `min_coverage` に満たないときは None。
    /// 「いいえ」が「いい」+「え」に分かれるなど、Noが候補に現れないモデルでは、
    /// Yesだけが残って「ほぼ確実にYes」と誤って見えるため、信頼できない値を返さないようにする。
    pub fn p_yes_if_covered(&self, min_coverage: f64) -> Option<f64> {
        if self.coverage() < min_coverage {
            None
        } else {
            self.p_yes()
        }
    }
}

pub fn yes_no_mass(top: &[TokenCandidate]) -> YesNoMass {
    mass_by(top, classify_yes_no)
}

/// JSON の true / false を表すトークンか（構造化出力の値用）。
pub fn classify_bool(token: &str) -> Option<Polarity> {
    match normalize_token(token).as_str() {
        "true" => Some(Polarity::Yes),
        "false" => Some(Polarity::No),
        _ => None,
    }
}

/// `yes_no_mass` の true/false 版（yes = true、no = false として集計する）。
pub fn true_false_mass(top: &[TokenCandidate]) -> YesNoMass {
    mass_by(top, classify_bool)
}

fn mass_by(top: &[TokenCandidate], classify: fn(&str) -> Option<Polarity>) -> YesNoMass {
    let mut mass = YesNoMass::default();
    for c in top {
        let p = c.logprob.exp();
        if !p.is_finite() {
            continue;
        }
        match classify(&c.token) {
            Some(Polarity::Yes) => mass.yes += p,
            Some(Polarity::No) => mass.no += p,
            None => mass.other += p,
        }
    }
    mass
}

/// 選択肢ごとの確率の合計（`labels` と同じ順）。「A」「 a」のような表記ゆれは同じ選択肢として扱う。
pub fn label_masses(top: &[TokenCandidate], labels: &[&str]) -> Vec<f64> {
    let normalized: Vec<String> = labels.iter().map(|l| normalize_token(l)).collect();
    let mut masses = vec![0.0; labels.len()];
    for c in top {
        let p = c.logprob.exp();
        if !p.is_finite() {
            continue;
        }
        let n = normalize_token(&c.token);
        if let Some(i) = normalized.iter().position(|l| *l == n) {
            masses[i] += p;
        }
    }
    masses
}

/// 判定に使う最初のトークン（空白・改行だけのトークンは飛ばす）と、その位置。
pub fn first_decision_token(tokens: &[TokenLogprob]) -> Option<(usize, &TokenLogprob)> {
    tokens
        .iter()
        .enumerate()
        .find(|(_, t)| !t.token.trim().is_empty())
}

/// 構造化出力（JSON）の中で、キー `key` の値（true/false）を生成したトークンを探す。
/// 生成されたトークンをつなげた文字列の中でキーとコロンの位置を調べ、値の最初の文字を含むトークンを返す。
/// キーが見つからない場合や、コロンと値が同じトークンに入っていて切り分けられない場合は None。
pub fn json_value_candidates<'a>(tokens: &'a [TokenLogprob], key: &str) -> Option<&'a TokenLogprob> {
    let mut text = String::new();
    let mut starts = Vec::with_capacity(tokens.len());
    for t in tokens {
        starts.push(text.len());
        text.push_str(&t.token);
    }
    let marker = format!("\"{key}\"");
    let marker_end = text.find(&marker)? + marker.len();
    let colon = marker_end + text[marker_end..].find(':')?;
    // 値の最初の文字（コロンの後ろの空白は飛ばす）
    let value_pos = colon + 1 + text[colon + 1..].find(|c: char| !c.is_whitespace())?;
    let idx = starts.iter().rposition(|&s| s <= value_pos)?;
    // 値のトークンがコロンより後ろから始まっていなければ、確率を切り分けられない
    (starts[idx] > colon).then(|| &tokens[idx])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cand(token: &str, p: f64) -> TokenCandidate {
        TokenCandidate { token: token.into(), logprob: p.ln() }
    }

    fn close(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-9
    }

    #[test]
    fn normalize_absorbs_spacing_case_and_marks() {
        assert_eq!(normalize_token(" Yes"), "yes");
        assert_eq!(normalize_token("▁No"), "no");
        assert_eq!(normalize_token("ĠYES"), "yes");
        assert_eq!(normalize_token("\"Yes\"."), "yes");
        assert_eq!(normalize_token("はい。"), "はい");
        assert_eq!(normalize_token("."), "");
    }

    #[test]
    fn classify_recognizes_variants_and_rejects_others() {
        for yes in ["Yes", "yes", " YES", "▁Yes", "Y", "Ye", "はい"] {
            assert_eq!(classify_yes_no(yes), Some(Polarity::Yes), "{yes:?}");
        }
        for no in ["No", "no", " NO", "N", "いいえ"] {
            assert_eq!(classify_yes_no(no), Some(Polarity::No), "{no:?}");
        }
        for other in ["Not", "Maybe", "い", "", "\n", "Yes, because"] {
            assert_eq!(classify_yes_no(other), None, "{other:?}");
        }
    }

    #[test]
    fn mass_sums_variants_and_normalizes_between_yes_and_no() {
        let top = [cand("Yes", 0.6), cand(" yes", 0.2), cand("No", 0.1), cand("Maybe", 0.05)];
        let m = yes_no_mass(&top);
        assert!(close(m.yes, 0.8));
        assert!(close(m.no, 0.1));
        assert!(close(m.other, 0.05));
        assert!(close(m.coverage(), 0.9));
        assert!(close(m.p_yes().unwrap(), 0.8 / 0.9));
    }

    #[test]
    fn p_yes_is_none_when_neither_yes_nor_no_is_in_the_candidates() {
        let m = yes_no_mass(&[cand("Maybe", 0.5), cand("Perhaps", 0.3)]);
        assert_eq!(m.p_yes(), None);
        assert!(close(m.coverage(), 0.0));
        assert_eq!(yes_no_mass(&[]).p_yes(), None);
    }

    #[test]
    fn non_finite_values_are_ignored() {
        let top = [
            TokenCandidate { token: "Yes".into(), logprob: f64::NAN },
            cand("No", 0.5),
        ];
        let m = yes_no_mass(&top);
        assert!(close(m.yes, 0.0));
        assert!(close(m.no, 0.5));
    }

    #[test]
    fn label_masses_merge_spelling_variants() {
        let top = [cand("B", 0.7), cand(" a", 0.2), cand("C", 0.05), cand("D", 0.01)];
        let m = label_masses(&top, &["A", "B", "C"]);
        assert!(close(m[0], 0.2));
        assert!(close(m[1], 0.7));
        assert!(close(m[2], 0.05));
    }

    #[test]
    fn first_decision_token_skips_whitespace_tokens() {
        let t = |s: &str| TokenLogprob { token: s.into(), logprob: -0.1, top: vec![] };
        let tokens = [t("\n"), t(" "), t("Yes")];
        let (i, found) = first_decision_token(&tokens).unwrap();
        assert_eq!(i, 2);
        assert_eq!(found.token, "Yes");
        assert!(first_decision_token(&[t("\n")]).is_none());
        assert!(first_decision_token(&[]).is_none());
    }

    #[test]
    fn p_yes_is_withheld_when_the_candidates_barely_cover_yes_and_no() {
        // 「いいえ」が「いい」+「え」に分かれると、Noの確率が見えず、Yesだけが残ってしまう
        let m = yes_no_mass(&[cand("いい", 0.9999), cand("はい", 0.0001)]);
        assert!(close(m.p_yes().unwrap(), 1.0)); // 正規化しただけでは、誤って「ほぼ確実にYes」に見える
        assert_eq!(m.p_yes_if_covered(0.9), None);

        let ok = yes_no_mass(&[cand("Yes", 0.95), cand("No", 0.04)]);
        assert!(ok.p_yes_if_covered(0.9).is_some());
    }

    #[test]
    fn true_false_mass_counts_json_booleans() {
        let m = true_false_mass(&[cand(" true", 0.97), cand("true", 0.01), cand(" false", 0.02)]);
        assert!(close(m.yes, 0.98));
        assert!(close(m.no, 0.02));
        assert!(close(m.other, 0.0));
        assert_eq!(classify_bool("True"), Some(Polarity::Yes));
        assert_eq!(classify_bool(" false"), Some(Polarity::No));
        assert_eq!(classify_bool("yes"), None);
    }

    #[test]
    fn json_value_candidates_finds_the_value_token_of_each_key() {
        let t = |s: &str| TokenLogprob { token: s.into(), logprob: -0.1, top: vec![] };
        // {"a": true,\n  "b": false}
        let tokens = [
            t("{\""),
            t("a"),
            t("\":"),
            t(" true"),
            t(",\n  \""),
            t("b"),
            t("\": "),
            t("false"),
            t("}"),
        ];
        assert_eq!(json_value_candidates(&tokens, "a").unwrap().token, " true");
        assert_eq!(json_value_candidates(&tokens, "b").unwrap().token, "false");
        assert!(json_value_candidates(&tokens, "c").is_none());
        assert!(json_value_candidates(&[], "a").is_none());
    }

    #[test]
    fn json_value_candidates_gives_up_when_colon_and_value_share_a_token() {
        let t = |s: &str| TokenLogprob { token: s.into(), logprob: -0.1, top: vec![] };
        let tokens = [t("{\""), t("a"), t("\":true"), t("}")];
        assert!(json_value_candidates(&tokens, "a").is_none());
    }
}
