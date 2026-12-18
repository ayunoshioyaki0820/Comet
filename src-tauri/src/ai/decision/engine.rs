//! 判定エンジン本体（System 1）。高速な判定・分類・評価を行う。
//!
//! 方式は、モデルごとの対応状況（`capability`）から選ぶ。
//! - 一括＋確率：構造化出力と確率を同時に使い、複数質問を1回の推論で確率つきに判定する。
//!   確率が信頼できない質問だけ、1問ずつの確率判定でやり直す。
//! - 1問ずつの確率：質問ごとに、先頭のトークン（Yes/No・記号・数字）の確率で判定する。
//! - 確率が取れないモデル：自己申告の答えだけを返し、確信度は判断できないものとして扱う。
//! - 対応状況が未検証・使えないモデル：出力の形式が合えば自己申告の結果を返し、合わなければ「使えない可能性がある」と伝える。
//!
//! 結果はすべて「提案」で、確定事実ではない。作品データは変更しない。
//! 確率が高いことは正しいことを意味しないので、閾値に近い・確率が信頼できない・
//! 入力が足りない場合は、理由つきで人間の確認か Generative AI の再分析に回す。

use std::time::Instant;

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use super::capability::{DecisionMethod, ModelCapability};
use super::config::DecisionConfig;
use super::probe::parse_json_answer;
use super::prompts;
use super::tokens::{
    classify_yes_no, first_decision_token, json_value_candidates, label_masses, true_false_mass,
    yes_no_mass,
};
use crate::ai::ollama::OllamaProvider;
use crate::ai::types::{ChatMessage, Completion, CompletionRequest, TokenCandidate};
use crate::error::{AppError, AppResult};

const TOP_LOGPROBS: u32 = 10;
const MAX_QUESTIONS: usize = 20;
const MAX_OPTIONS: usize = 8;
const MAX_QUESTION_CHARS: usize = 300;
const MAX_OPTION_CHARS: usize = 100;
const OPTION_LABELS: [&str; MAX_OPTIONS] = ["A", "B", "C", "D", "E", "F", "G", "H"];
const SCORE_LABELS: [&str; 5] = ["1", "2", "3", "4", "5"];

// ---- 入出力の型 ---------------------------------------------------------

/// 判定の依頼。質問は文章（シーンの本文など）に対して行う。
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum DecisionTask {
    /// Yes/No の質問（複数可。できるだけ1回の推論にまとめる）。
    Noul { questions: Vec<String> },
    /// 選択肢から1つ選ぶ。
    Choice { question: String, options: Vec<String> },
    /// 1〜5の段階で評価する（結果は0〜1に換算する）。
    Score { question: String },
}

/// 判定の結果。形式は仕様の返却形式に対応する。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Output {
    /// probability は Yes の確率。
    Noul { probability: f64 },
    /// probabilities は選択肢ごとの確率（選択肢の文をキーとし、入力順）。
    Choice { selected: String, probabilities: Map<String, Value> },
    /// score は0〜1に換算した評価、confidence は確信度（確率が取れない方式では None）。
    Score { score: f64, confidence: Option<f64> },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Status {
    /// 確率が閾値の外側にある。ただし提案であり、確定事実ではない。
    Confident,
    /// 確率が閾値に近い。
    Uncertain,
    /// 判定できなかった（確率が信頼できない・入力不足・未検証など）。
    Unavailable,
}

/// 結果を受けて次にすべきこと。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum Fallback {
    #[serde(rename = "none")]
    NotNeeded,
    #[serde(rename = "generative-analysis")]
    GenerativeAnalysis,
    #[serde(rename = "human-review")]
    HumanReview,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Decision {
    /// 依頼内の質問の識別子（q1, q2, …。入力順）。
    pub id: String,
    pub question: String,
    pub output: Option<Output>,
    /// Yes/No の質問での答え（確率があれば確率から、なければ自己申告）。
    pub answer: Option<bool>,
    pub status: Status,
    /// 実際に使った方式。
    pub method: DecisionMethod,
    pub fallback: Fallback,
    /// フォールバックが必要な理由。
    pub reasons: Vec<String>,
    /// 判定の経緯・注意点（やり直したなど）。
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionReport {
    pub model: String,
    pub decisions: Vec<Decision>,
    pub warnings: Vec<String>,
    /// モデルを呼び出した回数。
    pub calls: usize,
    pub elapsed_ms: u64,
}

// ---- 入力の検証 ----------------------------------------------------------

struct Item {
    id: String,
    question: String,
}

struct Prepared {
    items: Vec<Item>,
    options: Vec<String>,
}

fn clean_question(q: &str) -> AppResult<String> {
    let q = q.trim();
    if q.is_empty() {
        return Err(AppError::Validation("質問が空です。".into()));
    }
    if q.chars().count() > MAX_QUESTION_CHARS {
        return Err(AppError::Validation(format!("質問は{MAX_QUESTION_CHARS}文字以内にしてください。")));
    }
    Ok(q.to_string())
}

impl DecisionTask {
    fn prepare(&self) -> AppResult<Prepared> {
        match self {
            DecisionTask::Noul { questions } => {
                if questions.is_empty() {
                    return Err(AppError::Validation("質問を1つ以上入力してください。".into()));
                }
                if questions.len() > MAX_QUESTIONS {
                    return Err(AppError::Validation(format!("質問は{MAX_QUESTIONS}個までです。")));
                }
                let items = questions
                    .iter()
                    .enumerate()
                    .map(|(i, q)| Ok(Item { id: format!("q{}", i + 1), question: clean_question(q)? }))
                    .collect::<AppResult<Vec<_>>>()?;
                Ok(Prepared { items, options: Vec::new() })
            }
            DecisionTask::Choice { question, options } => {
                if options.len() < 2 || options.len() > MAX_OPTIONS {
                    return Err(AppError::Validation(format!("選択肢は2〜{MAX_OPTIONS}個にしてください。")));
                }
                let mut cleaned: Vec<String> = Vec::new();
                for option in options {
                    let option = option.trim();
                    if option.is_empty() {
                        return Err(AppError::Validation("空の選択肢があります。".into()));
                    }
                    if option.chars().count() > MAX_OPTION_CHARS {
                        return Err(AppError::Validation(format!(
                            "選択肢は{MAX_OPTION_CHARS}文字以内にしてください。"
                        )));
                    }
                    if cleaned.iter().any(|o| o == option) {
                        return Err(AppError::Validation("同じ選択肢が重複しています。".into()));
                    }
                    cleaned.push(option.to_string());
                }
                Ok(Prepared {
                    items: vec![Item { id: "q1".into(), question: clean_question(question)? }],
                    options: cleaned,
                })
            }
            DecisionTask::Score { question } => Ok(Prepared {
                items: vec![Item { id: "q1".into(), question: clean_question(question)? }],
                options: Vec::new(),
            }),
        }
    }
}

/// 文章として渡せる最大の文字数。指示文・質問・出力の分を差し引く。
/// 1文字＝1トークンとして見積もる（保守的）。超えたら切り詰めずに、判定しない。
fn max_text_chars(num_ctx: u32, questions: usize) -> usize {
    (num_ctx as usize).saturating_sub(600 + 120 * questions)
}

// ---- 結果の組み立て ------------------------------------------------------

fn r4(x: f64) -> f64 {
    (x * 10000.0).round() / 10000.0
}

fn unavailable(item: &Item, method: DecisionMethod, fallback: Fallback, reason: impl Into<String>) -> Decision {
    Decision {
        id: item.id.clone(),
        question: item.question.clone(),
        output: None,
        answer: None,
        status: Status::Unavailable,
        method,
        fallback,
        reasons: vec![reason.into()],
        notes: Vec::new(),
    }
}

fn unavailable_all(items: &[Item], fallback: Fallback, reason: &str) -> Vec<Decision> {
    items
        .iter()
        .map(|item| unavailable(item, DecisionMethod::Unavailable, fallback, reason))
        .collect()
}

/// Yes の確率から Yes/No の結果を作る。確率が None（信頼できない）なら判定不可。
fn noul_decision(
    item: &Item,
    p_yes: Option<f64>,
    none_reason: Option<String>,
    method: DecisionMethod,
    cfg: &DecisionConfig,
    notes: Vec<String>,
) -> Decision {
    let mut decision = match p_yes {
        Some(p) => {
            let confident = p >= cfg.yes_threshold || p <= cfg.no_threshold;
            Decision {
                id: item.id.clone(),
                question: item.question.clone(),
                output: Some(Output::Noul { probability: r4(p) }),
                answer: Some(p > 0.5),
                status: if confident { Status::Confident } else { Status::Uncertain },
                method,
                fallback: if confident { Fallback::NotNeeded } else { Fallback::GenerativeAnalysis },
                reasons: if confident {
                    Vec::new()
                } else {
                    vec![format!("確率が閾値に近いため（Yes {:.0}%）、確定とは扱えません。", p * 100.0)]
                },
                notes: Vec::new(),
            }
        }
        None => unavailable(
            item,
            method,
            Fallback::HumanReview,
            none_reason.unwrap_or_else(|| "確率を取得できませんでした。".to_string()),
        ),
    };
    decision.notes = notes;
    decision
}

/// 確率が取れない方式の結果。答えは自己申告なので、確信度は判断できない。
fn self_reported(item: &Item, answer: Option<bool>, method: DecisionMethod) -> Decision {
    match answer {
        Some(b) => Decision {
            id: item.id.clone(),
            question: item.question.clone(),
            output: None,
            answer: Some(b),
            status: Status::Uncertain,
            method,
            fallback: Fallback::GenerativeAnalysis,
            reasons: vec!["確率が取れない方式のため、確信度を判断できません（モデルの自己申告です）。".to_string()],
            notes: Vec::new(),
        },
        None => unavailable(item, method, Fallback::HumanReview, "答えを読み取れませんでした。"),
    }
}

// ---- モデルの呼び出し ----------------------------------------------------

struct Runner<'a> {
    provider: &'a OllamaProvider,
    model: &'a str,
    num_ctx: u32,
    calls: usize,
}

impl Runner<'_> {
    async fn run(
        &mut self,
        messages: Vec<ChatMessage>,
        max_tokens: u32,
        top_logprobs: Option<u32>,
        schema: Option<Value>,
    ) -> AppResult<Completion> {
        self.calls += 1;
        let mut req = CompletionRequest::new(self.model, messages, self.num_ctx);
        req.max_tokens = max_tokens;
        req.top_logprobs = top_logprobs;
        req.json_schema = schema;
        self.provider.complete(&req).await
    }
}

/// 先頭のトークンの上位候補。候補が無ければ、そのトークン自身だけを候補にする。
fn first_top(c: &Completion) -> Vec<TokenCandidate> {
    match first_decision_token(&c.tokens) {
        Some((_, t)) if !t.top.is_empty() => t.top.clone(),
        Some((_, t)) => vec![TokenCandidate { token: t.token.clone(), logprob: t.logprob }],
        None => Vec::new(),
    }
}

fn batch_schema(items: &[Item]) -> Value {
    let mut props = Map::new();
    for item in items {
        props.insert(item.id.clone(), json!({ "type": "boolean" }));
    }
    let required: Vec<&str> = items.iter().map(|i| i.id.as_str()).collect();
    json!({
        "type": "object",
        "properties": props,
        "required": required,
        "additionalProperties": false,
    })
}

fn batch_max_tokens(items: usize) -> u32 {
    24 * items as u32 + 32
}

fn pairs(items: &[Item]) -> Vec<(&str, &str)> {
    items.iter().map(|i| (i.id.as_str(), i.question.as_str())).collect()
}

struct NoulProb {
    p_yes: Option<f64>,
    reason: Option<String>,
}

/// 1問を、先頭のトークン（Yes/No）の確率で判定する。
async fn noul_individual(r: &mut Runner<'_>, cfg: &DecisionConfig, doc: &str, question: &str) -> AppResult<NoulProb> {
    let c = r.run(prompts::noul(doc, question), 4, Some(TOP_LOGPROBS), None).await?;
    if !c.logprobs_present {
        return Ok(NoulProb { p_yes: None, reason: Some("このモデルから確率を取得できませんでした。".into()) });
    }
    let mass = yes_no_mass(&first_top(&c));
    Ok(match mass.p_yes_if_covered(cfg.min_coverage) {
        Some(p) => NoulProb { p_yes: Some(p), reason: None },
        None => NoulProb {
            p_yes: None,
            reason: Some(format!(
                "Yes/No の確率を信頼できません（候補に占める割合 {:.0}%）。",
                mass.coverage() * 100.0
            )),
        },
    })
}

/// 複数の質問を1回の推論で、確率つきで判定する。確率が信頼できない質問は None。
async fn noul_batch_logprobs(
    r: &mut Runner<'_>,
    cfg: &DecisionConfig,
    doc: &str,
    items: &[Item],
) -> AppResult<Vec<Option<f64>>> {
    let c = r
        .run(
            prompts::noul_batch(doc, &pairs(items)),
            batch_max_tokens(items.len()),
            Some(TOP_LOGPROBS),
            Some(batch_schema(items)),
        )
        .await?;
    if !c.logprobs_present {
        return Ok(vec![None; items.len()]);
    }
    Ok(items
        .iter()
        .map(|item| {
            let token = json_value_candidates(&c.tokens, &item.id)?;
            let top = if token.top.is_empty() {
                vec![TokenCandidate { token: token.token.clone(), logprob: token.logprob }]
            } else {
                token.top.clone()
            };
            true_false_mass(&top).p_yes_if_covered(cfg.min_coverage)
        })
        .collect())
}

/// 複数の質問を1回の推論で判定する（確率なし。自己申告の true/false）。
async fn noul_batch_text(r: &mut Runner<'_>, doc: &str, items: &[Item]) -> AppResult<Vec<Option<bool>>> {
    let c = r
        .run(
            prompts::noul_batch(doc, &pairs(items)),
            batch_max_tokens(items.len()),
            None,
            Some(batch_schema(items)),
        )
        .await?;
    let parsed = parse_json_answer(&c.text);
    Ok(items
        .iter()
        .map(|item| parsed.as_ref().and_then(|v| v.get(&item.id)).and_then(Value::as_bool))
        .collect())
}

/// 使う方式を決める。質問が1つなら、一括にする意味がないので1問ずつにする。
fn plan_noul(cap: &ModelCapability, questions: usize) -> DecisionMethod {
    match cap.recommended {
        DecisionMethod::BatchLogprobs if questions > 1 => DecisionMethod::BatchLogprobs,
        DecisionMethod::BatchLogprobs | DecisionMethod::Logprobs if cap.logprobs => DecisionMethod::Logprobs,
        DecisionMethod::BatchLogprobs | DecisionMethod::Logprobs => {
            if cap.structured_output {
                DecisionMethod::StructuredBatch
            } else {
                DecisionMethod::IndividualText
            }
        }
        other => other,
    }
}

async fn decide_noul(
    r: &mut Runner<'_>,
    cap: &ModelCapability,
    cfg: &DecisionConfig,
    doc: &str,
    items: &[Item],
) -> AppResult<Vec<Decision>> {
    let method = plan_noul(cap, items.len());
    let mut out = Vec::with_capacity(items.len());
    match method {
        DecisionMethod::BatchLogprobs => {
            let probs = noul_batch_logprobs(r, cfg, doc, items).await?;
            for (item, p) in items.iter().zip(probs) {
                if let Some(p) = p {
                    out.push(noul_decision(item, Some(p), None, DecisionMethod::BatchLogprobs, cfg, Vec::new()));
                } else if cap.logprobs {
                    // 一括では確率が信頼できない質問だけ、1問ずつやり直す
                    let again = noul_individual(r, cfg, doc, &item.question).await?;
                    out.push(noul_decision(
                        item,
                        again.p_yes,
                        again.reason,
                        DecisionMethod::Logprobs,
                        cfg,
                        vec!["一括では確率が信頼できなかったため、1問ずつ判定し直しました。".to_string()],
                    ));
                } else {
                    out.push(unavailable(
                        item,
                        DecisionMethod::BatchLogprobs,
                        Fallback::HumanReview,
                        "一括の確率が信頼できず、やり直す方式もありません。",
                    ));
                }
            }
        }
        DecisionMethod::Logprobs => {
            for item in items {
                let p = noul_individual(r, cfg, doc, &item.question).await?;
                out.push(noul_decision(item, p.p_yes, p.reason, DecisionMethod::Logprobs, cfg, Vec::new()));
            }
        }
        DecisionMethod::StructuredBatch => {
            let answers = noul_batch_text(r, doc, items).await?;
            for (item, answer) in items.iter().zip(answers) {
                out.push(self_reported(item, answer, DecisionMethod::StructuredBatch));
            }
        }
        DecisionMethod::IndividualText => {
            for item in items {
                let c = r.run(prompts::noul(doc, &item.question), 4, None, None).await?;
                let answer = classify_yes_no(&c.text).map(|p| p == super::tokens::Polarity::Yes);
                out.push(self_reported(item, answer, DecisionMethod::IndividualText));
            }
        }
        DecisionMethod::Unavailable => {
            out = unavailable_all(items, Fallback::GenerativeAnalysis, "このモデルは判定に使えないと検証されています。");
        }
    }
    Ok(out)
}

async fn decide_choice(
    r: &mut Runner<'_>,
    cap: &ModelCapability,
    cfg: &DecisionConfig,
    doc: &str,
    item: &Item,
    options: &[String],
) -> AppResult<Decision> {
    if !cap.logprobs {
        return Ok(unavailable(
            item,
            DecisionMethod::Unavailable,
            Fallback::GenerativeAnalysis,
            "このモデルは確率を取得できないため、選択肢の判定には使えません。",
        ));
    }
    let labeled: Vec<(&str, &str)> = OPTION_LABELS.iter().copied().zip(options.iter().map(String::as_str)).collect();
    let c = r.run(prompts::choice(doc, &item.question, &labeled), 3, Some(TOP_LOGPROBS), None).await?;
    let labels: Vec<&str> = labeled.iter().map(|(label, _)| *label).collect();
    let masses = label_masses(&first_top(&c), &labels);
    let coverage: f64 = masses.iter().sum();
    if !c.logprobs_present || coverage < cfg.min_coverage {
        return Ok(unavailable(
            item,
            DecisionMethod::Logprobs,
            Fallback::HumanReview,
            format!("選択肢の確率を信頼できません（候補に占める割合 {:.0}%）。", coverage * 100.0),
        ));
    }
    let probs: Vec<f64> = masses.iter().map(|m| m / coverage).collect();
    let best = probs
        .iter()
        .enumerate()
        .max_by(|a, b| a.1.partial_cmp(b.1).unwrap_or(std::cmp::Ordering::Equal))
        .map(|(i, p)| (i, *p))
        .unwrap_or((0, 0.0));
    let mut probabilities = Map::new();
    for (option, p) in options.iter().zip(&probs) {
        probabilities.insert(option.clone(), json!(r4(*p)));
    }
    let confident = best.1 >= cfg.yes_threshold;
    Ok(Decision {
        id: item.id.clone(),
        question: item.question.clone(),
        output: Some(Output::Choice { selected: options[best.0].clone(), probabilities }),
        answer: None,
        status: if confident { Status::Confident } else { Status::Uncertain },
        method: DecisionMethod::Logprobs,
        fallback: if confident { Fallback::NotNeeded } else { Fallback::GenerativeAnalysis },
        reasons: if confident {
            Vec::new()
        } else {
            vec![format!("最も高い選択肢でも確率が低いため（{:.0}%）、確定とは扱えません。", best.1 * 100.0)]
        },
        notes: Vec::new(),
    })
}

async fn decide_score(
    r: &mut Runner<'_>,
    cap: &ModelCapability,
    cfg: &DecisionConfig,
    doc: &str,
    item: &Item,
) -> AppResult<Decision> {
    if !cap.logprobs {
        return Ok(unavailable(
            item,
            DecisionMethod::Unavailable,
            Fallback::GenerativeAnalysis,
            "このモデルは確率を取得できないため、段階評価には使えません。",
        ));
    }
    let c = r.run(prompts::score(doc, &item.question), 3, Some(TOP_LOGPROBS), None).await?;
    let masses = label_masses(&first_top(&c), &SCORE_LABELS);
    let coverage: f64 = masses.iter().sum();
    if !c.logprobs_present || coverage < cfg.min_coverage {
        return Ok(unavailable(
            item,
            DecisionMethod::Logprobs,
            Fallback::HumanReview,
            format!("評価の確率を信頼できません（候補に占める割合 {:.0}%）。", coverage * 100.0),
        ));
    }
    let probs: Vec<f64> = masses.iter().map(|m| m / coverage).collect();
    // 1〜5 を 0〜1 に換算した、確率による期待値
    let score: f64 = probs.iter().enumerate().map(|(i, p)| p * i as f64).sum::<f64>() / (SCORE_LABELS.len() - 1) as f64;
    let top_prob = probs.iter().cloned().fold(0.0_f64, f64::max);
    let confidence = coverage * top_prob;
    let confident = confidence >= cfg.yes_threshold;
    Ok(Decision {
        id: item.id.clone(),
        question: item.question.clone(),
        output: Some(Output::Score { score: r4(score), confidence: Some(r4(confidence)) }),
        answer: None,
        status: if confident { Status::Confident } else { Status::Uncertain },
        method: DecisionMethod::Logprobs,
        fallback: if confident { Fallback::NotNeeded } else { Fallback::GenerativeAnalysis },
        reasons: if confident {
            Vec::new()
        } else {
            vec![format!("評価の確信度が低いため（{:.0}%）、確定とは扱えません。", confidence * 100.0)]
        },
        notes: Vec::new(),
    })
}

// ---- 未検証・判定に使えないと検証されたモデル ----------------------------

const SELF_REPORT_REASON: &str = "確率が取れない方式のため、確信度を判断できません（モデルの自己申告です）。";

/// 呼び出しの失敗、または出力の形式が合わなかったときのエラー。
fn untested_failure(detail: Option<String>) -> AppError {
    match detail {
        Some(d) => AppError::Ai(format!("呼び出しに失敗しました。このモデルは使えない可能性があります。（{d}）")),
        None => AppError::Ai(
            "呼び出しに失敗しました（出力の形式が合いませんでした）。このモデルは使えない可能性があります。診断を実行して確認してください。"
                .to_string(),
        ),
    }
}

fn untested_decision(item: &Item, output: Output, method: DecisionMethod) -> Decision {
    Decision {
        id: item.id.clone(),
        question: item.question.clone(),
        output: Some(output),
        answer: None,
        status: Status::Uncertain,
        method,
        fallback: Fallback::GenerativeAnalysis,
        reasons: vec![SELF_REPORT_REASON.to_string()],
        notes: Vec::new(),
    }
}

/// 出力の先頭が選択肢の記号（"B"、"B: 雨"、"b." など）なら、その番号。
fn parse_label(text: &str, labels: &[&str]) -> Option<usize> {
    let t = text.trim();
    let first = t.chars().next()?;
    if t.chars().nth(1).map_or(false, |c| c.is_alphanumeric()) {
        return None;
    }
    let upper = first.to_uppercase().to_string();
    labels.iter().position(|l| *l == upper)
}

/// 出力の先頭が1〜5の数字（"4"、"4点" など）なら、0〜4の番号。
fn parse_score_index(text: &str) -> Option<usize> {
    let t = text.trim();
    let digit = t.chars().next()?.to_digit(10)?;
    if t.chars().nth(1).map_or(false, |c| c.is_ascii_digit()) || !(1..=5).contains(&digit) {
        return None;
    }
    Some(digit as usize - 1)
}

/// 未検証、または判定に使えないと検証されたモデルでの、最善の試み。
/// 確率は使わず、出力の形式が合った分だけ、自己申告の結果として返す（確信度は判断できない）。
/// 1つも読み取れなければ、使えない可能性があるとしてエラーにする。
async fn decide_untested(
    r: &mut Runner<'_>,
    doc: &str,
    task: &DecisionTask,
    items: &[Item],
    options: &[String],
) -> AppResult<Vec<Decision>> {
    match task {
        DecisionTask::Noul { .. } => {
            let mut answers: Vec<Option<bool>> = vec![None; items.len()];
            let mut methods = vec![DecisionMethod::StructuredBatch; items.len()];
            let mut detail: Option<String> = None;
            // まず1回にまとめる。形式が合わない・失敗した質問は、1問ずつ普通に答えさせる
            if items.len() > 1 {
                match noul_batch_text(r, doc, items).await {
                    Ok(found) => answers = found,
                    Err(e) => detail = Some(e.to_string()),
                }
            }
            for (i, item) in items.iter().enumerate() {
                if answers[i].is_some() {
                    continue;
                }
                methods[i] = DecisionMethod::IndividualText;
                match r.run(prompts::noul(doc, &item.question), 4, None, None).await {
                    Ok(c) => answers[i] = classify_yes_no(&c.text).map(|p| p == super::tokens::Polarity::Yes),
                    Err(e) => {
                        detail = Some(e.to_string());
                        break;
                    }
                }
            }
            if answers.iter().all(Option::is_none) {
                return Err(untested_failure(detail));
            }
            Ok(items
                .iter()
                .zip(answers)
                .zip(methods)
                .map(|((item, answer), method)| self_reported(item, answer, method))
                .collect())
        }
        DecisionTask::Choice { .. } => {
            let item = &items[0];
            let labeled: Vec<(&str, &str)> =
                OPTION_LABELS.iter().copied().zip(options.iter().map(String::as_str)).collect();
            let c = r
                .run(prompts::choice(doc, &item.question, &labeled), 6, None, None)
                .await
                .map_err(|e| untested_failure(Some(e.to_string())))?;
            let labels: Vec<&str> = labeled.iter().map(|(label, _)| *label).collect();
            let index = parse_label(&c.text, &labels).ok_or_else(|| untested_failure(None))?;
            let output = Output::Choice { selected: options[index].clone(), probabilities: Map::new() };
            Ok(vec![untested_decision(item, output, DecisionMethod::IndividualText)])
        }
        DecisionTask::Score { .. } => {
            let item = &items[0];
            let c = r
                .run(prompts::score(doc, &item.question), 6, None, None)
                .await
                .map_err(|e| untested_failure(Some(e.to_string())))?;
            let index = parse_score_index(&c.text).ok_or_else(|| untested_failure(None))?;
            let score = index as f64 / (SCORE_LABELS.len() - 1) as f64;
            let output = Output::Score { score: r4(score), confidence: None };
            Ok(vec![untested_decision(item, output, DecisionMethod::IndividualText)])
        }
    }
}

/// 判定を実行する。
///
/// - 依頼の誤り（質問が空など）は Err。
/// - 入力不足・文章が長すぎる場合は、モデルを呼び出さずに判定不可を返す。
/// - 未検証（または判定に使えないと検証された）モデルは、出力の形式が合えば自己申告の結果を返す。
///   形式が合わない・呼び出しに失敗した場合は、「使えない可能性がある」というエラーにする。
/// - 通信やモデルのエラーは Err（途中までの結果は返さない）。
pub async fn decide(
    provider: &OllamaProvider,
    model: &str,
    capability: Option<&ModelCapability>,
    num_ctx: u32,
    cfg: &DecisionConfig,
    text: &str,
    task: &DecisionTask,
) -> AppResult<DecisionReport> {
    let started = Instant::now();
    let Prepared { items, options } = task.prepare()?;
    let finish = |decisions: Vec<Decision>, calls: usize| DecisionReport {
        model: model.to_string(),
        decisions,
        warnings: Vec::new(),
        calls,
        elapsed_ms: started.elapsed().as_millis() as u64,
    };

    let doc = text.trim();
    if doc.is_empty() {
        let decisions = unavailable_all(&items, Fallback::HumanReview, "判定する文章が空です（入力不足）。");
        return Ok(finish(decisions, 0));
    }
    let budget = max_text_chars(num_ctx, items.len());
    let length = doc.chars().count();
    if length > budget {
        let reason = format!(
            "文章が長すぎるため判定しません（{length}字。現在の設定で扱えるのは約{budget}字までです）。"
        );
        return Ok(finish(unavailable_all(&items, Fallback::HumanReview, &reason), 0));
    }
    let mut runner = Runner { provider, model, num_ctx, calls: 0 };

    // 未検証、または判定に使えないと検証されたモデルでも、出力の形式が合えば結果を返す
    let Some(cap) = capability.filter(|c| c.recommended != DecisionMethod::Unavailable) else {
        let decisions = decide_untested(&mut runner, doc, task, &items, &options).await?;
        let mut report = finish(decisions, runner.calls);
        report.warnings.push(if capability.is_some() {
            "診断では判定に使えないと判断されたモデルです。出力の形式が合った場合の結果を表示していますが、参考程度にしてください。"
                .to_string()
        } else {
            "このモデルは検証されていません。出力の形式が合った場合の結果を表示しています（モデルの自己申告で、確信度は判断できません）。診断で検証すると、確率つきの判定が使える場合があります。"
                .to_string()
        });
        return Ok(report);
    };
    let decisions = match task {
        DecisionTask::Noul { .. } => decide_noul(&mut runner, cap, cfg, doc, &items).await?,
        DecisionTask::Choice { .. } => vec![decide_choice(&mut runner, cap, cfg, doc, &items[0], &options).await?],
        DecisionTask::Score { .. } => vec![decide_score(&mut runner, cap, cfg, doc, &items[0]).await?],
    };
    Ok(finish(decisions, runner.calls))
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::*;
    use crate::ai::ollama::test_server::{serve_with, Reply};

    /// 接続できないURL。ここに接続しようとしたらテストが失敗する（モデルを呼ばないことの確認用）。
    const DEAD_URL: &str = "http://127.0.0.1:1";
    const DOC: &str = "テスト用の文章です。";

    fn cap(recommended: DecisionMethod, logprobs: bool, structured: bool) -> ModelCapability {
        ModelCapability {
            model: "m".into(),
            model_modified_at: None,
            ollama_version: None,
            verified_at: 0,
            logprobs,
            yes_no_single_token: true,
            min_yes_no_coverage: Some(1.0),
            batch_logprobs: recommended == DecisionMethod::BatchLogprobs,
            structured_output: structured,
            thinking_control: true,
            recommended,
        }
    }

    fn noul(questions: &[&str]) -> DecisionTask {
        DecisionTask::Noul { questions: questions.iter().map(|q| q.to_string()).collect() }
    }

    fn text_reply(text: &str) -> Reply {
        Reply::ok(&json!({"message": {"role": "assistant", "content": text}, "done": true}).to_string())
    }

    fn logprob_entry(token: &str, top: &[(&str, f64)]) -> Value {
        let top_json: Vec<Value> = top
            .iter()
            .filter(|(_, p)| *p > 0.0)
            .map(|(t, p)| json!({"token": t, "logprob": p.ln()}))
            .collect();
        let logprob = top.first().map_or(-0.01, |(_, p)| p.ln());
        json!({"token": token, "logprob": logprob, "top_logprobs": top_json})
    }

    /// 先頭のトークンとその上位候補を返す応答。
    fn lp_reply(text: &str, top: &[(&str, f64)]) -> Reply {
        let body = json!({
            "message": {"role": "assistant", "content": text},
            "done": true,
            "logprobs": [logprob_entry(text, top)],
        });
        Reply::ok(&body.to_string())
    }

    /// 構造化出力（JSON）を1トークンずつ確率つきで返す応答。
    /// `entries` は（キー, 値, true/false 以外に取られた確率）。後者が大きいと、確率が信頼できなくなる。
    fn batch_reply(entries: &[(&str, bool, f64)]) -> Reply {
        let mut pieces: Vec<(String, Vec<(String, f64)>)> = Vec::new();
        for (i, (id, value, other)) in entries.iter().enumerate() {
            let opening = if i == 0 { "{\"" } else { ", \"" };
            pieces.push((opening.to_string(), vec![]));
            pieces.push((id.to_string(), vec![]));
            pieces.push(("\":".to_string(), vec![]));
            let (chosen, opposite) = if *value { (" true", " false") } else { (" false", " true") };
            pieces.push((
                chosen.to_string(),
                vec![
                    (chosen.to_string(), 0.995 - other),
                    (opposite.to_string(), 0.005),
                    (" \"".to_string(), *other),
                ],
            ));
        }
        pieces.push(("}".to_string(), vec![]));

        let text: String = pieces.iter().map(|(t, _)| t.as_str()).collect();
        let tokens: Vec<Value> = pieces
            .iter()
            .map(|(token, top)| {
                let top_ref: Vec<(&str, f64)> = top.iter().map(|(t, p)| (t.as_str(), *p)).collect();
                logprob_entry(token, &top_ref)
            })
            .collect();
        Reply::ok(
            &json!({"message": {"role": "assistant", "content": text}, "done": true, "logprobs": tokens}).to_string(),
        )
    }

    /// 質問に「犬」を含むときだけ No と答える疑似モデル（確率つき）。
    fn individual_reply(body: &str) -> Reply {
        if body.contains("犬") {
            lp_reply("No", &[("No", 0.95), ("Yes", 0.04)])
        } else {
            lp_reply("Yes", &[("Yes", 0.96), ("No", 0.03)])
        }
    }

    async fn run(
        url: &str,
        capability: Option<&ModelCapability>,
        text: &str,
        task: &DecisionTask,
    ) -> AppResult<DecisionReport> {
        let provider = OllamaProvider::new(url).unwrap();
        decide(&provider, "m", capability, 8192, &DecisionConfig::default(), text, task).await
    }

    fn close(a: f64, b: f64) -> bool {
        (a - b).abs() < 0.01
    }

    // ---- 入力の検証 ----

    #[tokio::test]
    async fn invalid_requests_are_rejected_before_calling_the_model() {
        let c = cap(DecisionMethod::Logprobs, true, true);
        let many: Vec<&str> = vec!["q"; MAX_QUESTIONS + 1];
        for task in [
            noul(&[]),
            noul(&["  "]),
            noul(&many),
            DecisionTask::Choice { question: "q".into(), options: vec!["only".into()] },
            DecisionTask::Choice { question: "q".into(), options: vec!["a".into(), "a".into()] },
            DecisionTask::Choice { question: "q".into(), options: vec!["a".into(), " ".into()] },
            DecisionTask::Choice { question: " ".into(), options: vec!["a".into(), "b".into()] },
            DecisionTask::Score { question: "".into() },
        ] {
            let err = run(DEAD_URL, Some(&c), DOC, &task).await.unwrap_err();
            assert!(matches!(err, AppError::Validation(_)), "{task:?}");
        }
    }

    // ---- モデルを呼ばずに判定不可を返す場合 ----

    #[tokio::test]
    async fn an_unverified_model_returns_its_answers_when_the_output_format_fits() {
        let url = serve_with(|_p, _b| text_reply(r#"{"q1":true,"q2":false}"#)).await;
        let report = run(&url, None, DOC, &noul(&["a", "b"])).await.unwrap();

        assert_eq!(report.calls, 1);
        let (a, b) = (&report.decisions[0], &report.decisions[1]);
        assert_eq!((a.answer, b.answer), (Some(true), Some(false)));
        assert_eq!(a.method, DecisionMethod::StructuredBatch);
        for d in [a, b] {
            assert_eq!(d.status, Status::Uncertain);
            assert_eq!(d.fallback, Fallback::GenerativeAnalysis);
            assert!(d.output.is_none());
        }
        assert!(report.warnings.iter().any(|w| w.contains("検証されていません")));
    }

    #[tokio::test]
    async fn an_unverified_model_falls_back_to_plain_answers_when_json_does_not_fit() {
        let url = serve_with(|_p, body| {
            if body.contains("\"format\"") {
                text_reply("すみません、わかりません")
            } else {
                text_reply(if body.contains("犬") { "No" } else { "Yes" })
            }
        })
        .await;
        let report = run(&url, None, DOC, &noul(&["ミナは登場しますか？", "犬は登場しますか？"])).await.unwrap();

        assert_eq!(report.calls, 3); // 一括1回＋1問ずつ2回
        assert_eq!(report.decisions[0].answer, Some(true));
        assert_eq!(report.decisions[1].answer, Some(false));
        assert!(report.decisions.iter().all(|d| d.method == DecisionMethod::IndividualText));
    }

    #[tokio::test]
    async fn an_unverified_model_with_a_single_question_answers_in_plain_text() {
        let url = serve_with(|_p, _b| text_reply("Yes.")).await;
        let report = run(&url, None, DOC, &noul(&["a"])).await.unwrap();
        assert_eq!(report.calls, 1);
        assert_eq!(report.decisions[0].answer, Some(true));
    }

    #[tokio::test]
    async fn partially_readable_answers_are_kept_and_the_rest_are_unavailable() {
        let url = serve_with(|_p, body| {
            if body.contains("\"format\"") {
                text_reply(r#"{"q1":true}"#)
            } else {
                text_reply("さあ")
            }
        })
        .await;
        let report = run(&url, None, DOC, &noul(&["a", "b"])).await.unwrap();
        assert_eq!(report.decisions[0].answer, Some(true));
        assert_eq!(report.decisions[1].status, Status::Unavailable);
        assert_eq!(report.decisions[1].fallback, Fallback::HumanReview);
    }

    #[tokio::test]
    async fn an_unverified_model_that_cannot_follow_the_format_is_reported_as_possibly_unusable() {
        let url = serve_with(|_p, _b| text_reply("さあ、どうでしょう")).await;
        let err = run(&url, None, DOC, &noul(&["a", "b"])).await.unwrap_err();
        assert!(matches!(&err, AppError::Ai(m) if m.contains("呼び出しに失敗しました") && m.contains("使えない可能性")));
    }

    #[tokio::test]
    async fn an_unverified_model_that_errors_is_reported_as_possibly_unusable() {
        let url = serve_with(|_p, _b| Reply::error(500, r#"{"error":"boom"}"#)).await;
        let err = run(&url, None, DOC, &noul(&["a", "b"])).await.unwrap_err();
        assert!(matches!(&err, AppError::Ai(m) if m.contains("呼び出しに失敗しました") && m.contains("使えない可能性")));
    }

    #[tokio::test]
    async fn a_model_verified_as_unusable_is_still_tried_with_a_warning() {
        let url = serve_with(|_p, _b| text_reply("Yes")).await;
        let c = cap(DecisionMethod::Unavailable, false, false);
        let report = run(&url, Some(&c), DOC, &noul(&["a"])).await.unwrap();
        assert_eq!(report.decisions[0].answer, Some(true));
        assert!(report.warnings.iter().any(|w| w.contains("使えないと判断された")));
    }

    #[tokio::test]
    async fn an_unverified_model_can_pick_a_choice_without_probabilities() {
        let url = serve_with(|_p, _b| text_reply("B: 雨")).await;
        let d = &run(&url, None, DOC, &choice_task()).await.unwrap().decisions[0];
        assert_eq!(d.status, Status::Uncertain);
        assert_eq!(d.method, DecisionMethod::IndividualText);
        match &d.output {
            Some(Output::Choice { selected, probabilities }) => {
                assert_eq!(selected, "雨");
                assert!(probabilities.is_empty());
            }
            other => panic!("選択肢の結果ではありません: {other:?}"),
        }
    }

    #[tokio::test]
    async fn an_unverified_model_can_give_a_score_without_confidence() {
        let url = serve_with(|_p, _b| text_reply("4")).await;
        let d = &run(&url, None, DOC, &DecisionTask::Score { question: "q".into() })
            .await
            .unwrap()
            .decisions[0];
        assert_eq!(d.status, Status::Uncertain);
        assert!(matches!(d.output, Some(Output::Score { score, confidence: None }) if close(score, 0.75)));
    }

    #[tokio::test]
    async fn unreadable_choice_and_score_answers_are_reported_as_possibly_unusable() {
        let url = serve_with(|_p, _b| text_reply("どれも違います")).await;
        for task in [choice_task(), DecisionTask::Score { question: "q".into() }] {
            let err = run(&url, None, DOC, &task).await.unwrap_err();
            assert!(matches!(&err, AppError::Ai(m) if m.contains("使えない可能性")), "{task:?}");
        }
    }

    #[test]
    fn labels_and_digits_are_read_from_the_start_of_the_answer() {
        let labels = ["A", "B", "C"];
        assert_eq!(parse_label("B", &labels), Some(1));
        assert_eq!(parse_label(" b. 雨", &labels), Some(1));
        assert_eq!(parse_label("C: 雪", &labels), Some(2));
        assert_eq!(parse_label("Banana", &labels), None);
        assert_eq!(parse_label("D", &labels), None);
        assert_eq!(parse_label("", &labels), None);

        assert_eq!(parse_score_index("4"), Some(3));
        assert_eq!(parse_score_index("5点"), Some(4));
        assert_eq!(parse_score_index("10"), None);
        assert_eq!(parse_score_index("0"), None);
        assert_eq!(parse_score_index("6"), None);
        assert_eq!(parse_score_index("高い"), None);
    }

    #[tokio::test]
    async fn empty_text_is_insufficient_input() {
        let c = cap(DecisionMethod::Logprobs, true, true);
        let report = run(DEAD_URL, Some(&c), "  \n ", &noul(&["a"])).await.unwrap();
        assert_eq!(report.calls, 0);
        assert_eq!(report.decisions[0].fallback, Fallback::HumanReview);
        assert!(report.decisions[0].reasons[0].contains("入力不足"));
    }

    #[tokio::test]
    async fn text_longer_than_the_context_budget_is_not_truncated_but_refused() {
        let c = cap(DecisionMethod::Logprobs, true, true);
        let provider = OllamaProvider::new(DEAD_URL).unwrap();
        let long = "あ".repeat(3000);
        let report = decide(&provider, "m", Some(&c), 2048, &DecisionConfig::default(), &long, &noul(&["a"]))
            .await
            .unwrap();
        assert_eq!(report.calls, 0);
        assert_eq!(report.decisions[0].fallback, Fallback::HumanReview);
        assert!(report.decisions[0].reasons[0].contains("長すぎる"));
    }

    #[test]
    fn text_budget_shrinks_with_more_questions_and_never_underflows() {
        assert!(max_text_chars(8192, 1) > max_text_chars(8192, 10));
        assert_eq!(max_text_chars(2048, 20), 0);
    }

    // ---- 一括＋確率 ----

    #[tokio::test]
    async fn batch_logprobs_judges_many_questions_with_one_call() {
        let url = serve_with(|_p, _b| batch_reply(&[("q1", true, 0.0), ("q2", false, 0.0)])).await;
        let c = cap(DecisionMethod::BatchLogprobs, true, true);
        let report = run(&url, Some(&c), DOC, &noul(&["ミナは登場しますか？", "犬は登場しますか？"])).await.unwrap();

        assert_eq!(report.calls, 1);
        let (a, b) = (&report.decisions[0], &report.decisions[1]);
        assert_eq!((a.id.as_str(), b.id.as_str()), ("q1", "q2"));
        assert_eq!(a.method, DecisionMethod::BatchLogprobs);
        assert_eq!((a.status, b.status), (Status::Confident, Status::Confident));
        assert_eq!((a.fallback, b.fallback), (Fallback::NotNeeded, Fallback::NotNeeded));
        assert_eq!((a.answer, b.answer), (Some(true), Some(false)));
        assert!(matches!(a.output, Some(Output::Noul { probability }) if probability > 0.95));
        assert!(matches!(b.output, Some(Output::Noul { probability }) if probability < 0.05));
    }

    #[tokio::test]
    async fn batch_items_with_unreliable_probability_are_asked_again_individually() {
        // q1 は true/false 以外（文字列）を出したがっている（確率の合計 16%）→ 1問ずつやり直す
        let url = serve_with(|_p, body| {
            if body.contains("\"format\"") {
                batch_reply(&[("q1", true, 0.84), ("q2", false, 0.0)])
            } else {
                individual_reply(body)
            }
        })
        .await;
        let c = cap(DecisionMethod::BatchLogprobs, true, true);
        let report = run(&url, Some(&c), DOC, &noul(&["ミナは登場しますか？", "犬は登場しますか？"])).await.unwrap();

        assert_eq!(report.calls, 2);
        let (a, b) = (&report.decisions[0], &report.decisions[1]);
        assert_eq!(a.method, DecisionMethod::Logprobs);
        assert!(a.notes[0].contains("判定し直しました"));
        assert_eq!(a.status, Status::Confident);
        assert_eq!(a.answer, Some(true));
        assert_eq!(b.method, DecisionMethod::BatchLogprobs);
        assert!(b.notes.is_empty());
    }

    #[tokio::test]
    async fn a_single_question_is_asked_individually_even_if_batch_is_recommended() {
        let bodies = Arc::new(Mutex::new(Vec::<String>::new()));
        let seen = bodies.clone();
        let url = serve_with(move |_p, body| {
            seen.lock().unwrap().push(body.to_string());
            individual_reply(body)
        })
        .await;
        let c = cap(DecisionMethod::BatchLogprobs, true, true);
        let report = run(&url, Some(&c), DOC, &noul(&["ミナは登場しますか？"])).await.unwrap();

        assert_eq!(report.calls, 1);
        assert_eq!(report.decisions[0].method, DecisionMethod::Logprobs);
        assert!(!bodies.lock().unwrap()[0].contains("\"format\""));
    }

    // ---- 1問ずつの確率 ----

    #[tokio::test]
    async fn logprobs_method_asks_each_question_and_applies_thresholds() {
        let url = serve_with(|_p, body| individual_reply(body)).await;
        let c = cap(DecisionMethod::Logprobs, true, true);
        let report = run(&url, Some(&c), DOC, &noul(&["ミナは登場しますか？", "犬は登場しますか？", "雨ですか？"]))
            .await
            .unwrap();

        assert_eq!(report.calls, 3);
        let answers: Vec<_> = report.decisions.iter().map(|d| d.answer).collect();
        assert_eq!(answers, vec![Some(true), Some(false), Some(true)]);
        assert!(report.decisions.iter().all(|d| d.status == Status::Confident));
    }

    #[tokio::test]
    async fn probabilities_near_the_threshold_are_uncertain_and_go_to_generative_analysis() {
        let url = serve_with(|_p, _b| lp_reply("Yes", &[("Yes", 0.6), ("No", 0.39)])).await;
        let c = cap(DecisionMethod::Logprobs, true, true);
        let report = run(&url, Some(&c), DOC, &noul(&["a"])).await.unwrap();

        let d = &report.decisions[0];
        assert_eq!(d.status, Status::Uncertain);
        assert_eq!(d.fallback, Fallback::GenerativeAnalysis);
        assert!(d.reasons[0].contains("閾値に近い"));
        assert_eq!(d.answer, Some(true));
        assert!(matches!(d.output, Some(Output::Noul { probability }) if close(probability, 0.606)));
    }

    #[tokio::test]
    async fn thresholds_can_be_adjusted_through_the_config() {
        let url = serve_with(|_p, _b| lp_reply("Yes", &[("Yes", 0.8), ("No", 0.19)])).await;
        let c = cap(DecisionMethod::Logprobs, true, true);
        let provider = OllamaProvider::new(&url).unwrap();
        let strict = DecisionConfig { min_coverage: 0.9, yes_threshold: 0.95, no_threshold: 0.05 };
        let lenient = DecisionConfig { min_coverage: 0.9, yes_threshold: 0.7, no_threshold: 0.3 };

        let a = decide(&provider, "m", Some(&c), 8192, &strict, DOC, &noul(&["a"])).await.unwrap();
        let b = decide(&provider, "m", Some(&c), 8192, &lenient, DOC, &noul(&["a"])).await.unwrap();
        assert_eq!(a.decisions[0].status, Status::Uncertain);
        assert_eq!(b.decisions[0].status, Status::Confident);
    }

    #[tokio::test]
    async fn when_yes_and_no_are_not_among_the_candidates_the_probability_is_withheld() {
        // 「いいえ」が「いい」＋「え」に分かれるモデル：No の確率が見えず、Yes だけが残る
        let url = serve_with(|_p, _b| lp_reply("いい", &[("いい", 0.99), ("はい", 0.01)])).await;
        let c = cap(DecisionMethod::Logprobs, true, true);
        let report = run(&url, Some(&c), DOC, &noul(&["a"])).await.unwrap();

        let d = &report.decisions[0];
        assert_eq!(d.status, Status::Unavailable);
        assert_eq!(d.fallback, Fallback::HumanReview);
        assert!(d.output.is_none() && d.answer.is_none());
        assert!(d.reasons[0].contains("信頼できません"));
    }

    #[tokio::test]
    async fn a_response_without_logprobs_is_unavailable() {
        let url = serve_with(|_p, _b| text_reply("Yes")).await;
        let c = cap(DecisionMethod::Logprobs, true, true);
        let report = run(&url, Some(&c), DOC, &noul(&["a"])).await.unwrap();
        assert_eq!(report.decisions[0].status, Status::Unavailable);
        assert!(report.decisions[0].reasons[0].contains("確率を取得できません"));
    }

    // ---- 確率が取れない方式 ----

    #[tokio::test]
    async fn structured_batch_returns_self_reported_answers_with_no_confidence() {
        let url = serve_with(|_p, _b| text_reply(r#"{"q1":true,"q2":false}"#)).await;
        let c = cap(DecisionMethod::StructuredBatch, false, true);
        let report = run(&url, Some(&c), DOC, &noul(&["a", "b"])).await.unwrap();

        assert_eq!(report.calls, 1);
        let (a, b) = (&report.decisions[0], &report.decisions[1]);
        assert_eq!((a.answer, b.answer), (Some(true), Some(false)));
        for d in [a, b] {
            assert_eq!(d.status, Status::Uncertain);
            assert_eq!(d.fallback, Fallback::GenerativeAnalysis);
            assert!(d.output.is_none());
            assert!(d.reasons[0].contains("自己申告"));
        }
    }

    #[tokio::test]
    async fn individual_text_reads_the_printed_answer() {
        let url = serve_with(|_p, body| text_reply(if body.contains("犬") { "No" } else { "Yes" })).await;
        let c = cap(DecisionMethod::IndividualText, false, false);
        let report = run(&url, Some(&c), DOC, &noul(&["ミナは登場しますか？", "犬は登場しますか？"])).await.unwrap();

        assert_eq!(report.calls, 2);
        assert_eq!(report.decisions[0].answer, Some(true));
        assert_eq!(report.decisions[1].answer, Some(false));
        assert_eq!(report.decisions[0].status, Status::Uncertain);
    }

    #[tokio::test]
    async fn unreadable_text_answers_are_unavailable() {
        let url = serve_with(|_p, _b| text_reply("たぶんそうです")).await;
        let c = cap(DecisionMethod::IndividualText, false, false);
        let report = run(&url, Some(&c), DOC, &noul(&["a"])).await.unwrap();
        assert_eq!(report.decisions[0].status, Status::Unavailable);
        assert_eq!(report.decisions[0].fallback, Fallback::HumanReview);
    }

    // ---- 選択肢・段階評価 ----

    fn choice_task() -> DecisionTask {
        DecisionTask::Choice {
            question: "天気は？".into(),
            options: vec!["晴れ".into(), " 雨 ".into(), "雪".into()],
        }
    }

    #[tokio::test]
    async fn choice_returns_the_selected_option_and_probabilities_in_order() {
        let url = serve_with(|_p, _b| lp_reply("B", &[("B", 0.9), ("A", 0.05), ("C", 0.03)])).await;
        let c = cap(DecisionMethod::Logprobs, true, true);
        let report = run(&url, Some(&c), DOC, &choice_task()).await.unwrap();

        let d = &report.decisions[0];
        assert_eq!(d.status, Status::Confident);
        match &d.output {
            Some(Output::Choice { selected, probabilities }) => {
                assert_eq!(selected, "雨"); // 前後の空白は取り除かれる
                let keys: Vec<&str> = probabilities.keys().map(String::as_str).collect();
                assert_eq!(keys, vec!["晴れ", "雨", "雪"]);
                assert!(probabilities["雨"].as_f64().unwrap() > 0.9);
            }
            other => panic!("選択肢の結果ではありません: {other:?}"),
        }
    }

    #[tokio::test]
    async fn a_choice_without_a_clear_winner_is_uncertain() {
        let url = serve_with(|_p, _b| lp_reply("B", &[("B", 0.6), ("A", 0.3), ("C", 0.08)])).await;
        let c = cap(DecisionMethod::Logprobs, true, true);
        let d = &run(&url, Some(&c), DOC, &choice_task()).await.unwrap().decisions[0];
        assert_eq!(d.status, Status::Uncertain);
        assert_eq!(d.fallback, Fallback::GenerativeAnalysis);
    }

    #[tokio::test]
    async fn choice_and_score_need_logprobs() {
        let c = cap(DecisionMethod::StructuredBatch, false, true);
        let choice = &run(DEAD_URL, Some(&c), DOC, &choice_task()).await.unwrap().decisions[0];
        assert_eq!(choice.status, Status::Unavailable);
        let score = &run(DEAD_URL, Some(&c), DOC, &DecisionTask::Score { question: "q".into() })
            .await
            .unwrap()
            .decisions[0];
        assert_eq!(score.status, Status::Unavailable);
    }

    #[tokio::test]
    async fn score_is_the_expected_value_of_the_scale_and_confidence_is_reported() {
        let url = serve_with(|_p, _b| lp_reply("4", &[("4", 0.7), ("5", 0.2), ("3", 0.08)])).await;
        let c = cap(DecisionMethod::Logprobs, true, true);
        let d = &run(&url, Some(&c), DOC, &DecisionTask::Score { question: "緊張感はありますか？".into() })
            .await
            .unwrap()
            .decisions[0];

        match d.output {
            Some(Output::Score { score, confidence }) => {
                assert!(close(score, 0.78), "score = {score}");
                assert!(close(confidence.unwrap(), 0.70), "confidence = {confidence:?}");
            }
            ref other => panic!("段階評価の結果ではありません: {other:?}"),
        }
        assert_eq!(d.status, Status::Uncertain); // 確信度 0.70 < 0.85
    }

    #[tokio::test]
    async fn a_score_with_a_dominant_digit_is_confident() {
        let url = serve_with(|_p, _b| lp_reply("5", &[("5", 0.97), ("4", 0.02)])).await;
        let c = cap(DecisionMethod::Logprobs, true, true);
        let d = &run(&url, Some(&c), DOC, &DecisionTask::Score { question: "q".into() })
            .await
            .unwrap()
            .decisions[0];
        assert_eq!(d.status, Status::Confident);
        assert!(matches!(d.output, Some(Output::Score { score, .. }) if close(score, 1.0)));
    }

    // ---- エラー・出力の形 ----

    #[tokio::test]
    async fn model_errors_are_returned_as_errors_not_as_partial_results() {
        let url = serve_with(|_p, _b| Reply::error(404, r#"{"error":"model 'm' not found"}"#)).await;
        let c = cap(DecisionMethod::Logprobs, true, true);
        let err = run(&url, Some(&c), DOC, &noul(&["a"])).await.unwrap_err();
        assert!(matches!(&err, AppError::Ai(m) if m.contains("見つかりません")));
    }

    #[tokio::test]
    async fn the_report_serializes_in_the_documented_shape() {
        let url = serve_with(|_p, _b| lp_reply("Yes", &[("Yes", 0.97), ("No", 0.02)])).await;
        let c = cap(DecisionMethod::Logprobs, true, true);
        let report = run(&url, Some(&c), DOC, &noul(&["a"])).await.unwrap();

        let v = serde_json::to_value(&report).unwrap();
        let d = &v["decisions"][0];
        assert_eq!(d["output"]["type"], json!("noul"));
        assert!(d["output"]["probability"].as_f64().unwrap() > 0.95);
        assert_eq!(d["status"], json!("confident"));
        assert_eq!(d["fallback"], json!("none"));
        assert_eq!(d["method"], json!("logprobs"));
        assert_eq!(d["answer"], json!(true));
        assert!(v.get("elapsedMs").is_some());
        assert_eq!(v["warnings"], json!([]));
    }

    #[test]
    fn tasks_deserialize_from_the_frontend_shape() {
        let n: DecisionTask = serde_json::from_value(json!({"type": "noul", "questions": ["a", "b"]})).unwrap();
        assert!(matches!(n, DecisionTask::Noul { questions } if questions.len() == 2));
        let c: DecisionTask =
            serde_json::from_value(json!({"type": "choice", "question": "q", "options": ["x", "y"]})).unwrap();
        assert!(matches!(c, DecisionTask::Choice { options, .. } if options.len() == 2));
        let s: DecisionTask = serde_json::from_value(json!({"type": "score", "question": "q"})).unwrap();
        assert!(matches!(s, DecisionTask::Score { .. }));
    }

    #[test]
    fn plan_follows_the_capability_record() {
        let batch = cap(DecisionMethod::BatchLogprobs, true, true);
        assert_eq!(plan_noul(&batch, 3), DecisionMethod::BatchLogprobs);
        assert_eq!(plan_noul(&batch, 1), DecisionMethod::Logprobs);

        let no_logprobs = cap(DecisionMethod::Logprobs, false, true);
        assert_eq!(plan_noul(&no_logprobs, 2), DecisionMethod::StructuredBatch);
        let nothing = cap(DecisionMethod::Logprobs, false, false);
        assert_eq!(plan_noul(&nothing, 2), DecisionMethod::IndividualText);

        let text = cap(DecisionMethod::IndividualText, false, false);
        assert_eq!(plan_noul(&text, 2), DecisionMethod::IndividualText);
        let none = cap(DecisionMethod::Unavailable, false, false);
        assert_eq!(plan_noul(&none, 2), DecisionMethod::Unavailable);
    }
}
