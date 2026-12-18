//! 判定精度テスト。正解つきの文章・質問（`eval_data.json`）を判定エンジンに通して、
//! 正答率と、確率の信頼性（どの閾値なら、確定扱いにした答えが十分に正しいか）を測る。
//!
//! - 正答率：答えが読み取れた質問のうち、正しかった割合。
//! - 閾値の掃引：確率が p のとき「p が t 以上、または 1−t 以下」を確定扱いにして、
//!   t を変えながら、確定扱いの質問の数と正答率を調べる。
//! - 閾値の提案：確定扱いの正答率が目標（95%）以上になる、最も低い t（確定扱いが最も多くなる t）。
//!   どの t でも目標に届かないときは、提案しない（このモデルの確率は、確信度として使えない）。
//!
//! 評価用のデータは数十問の動作確認用で、統計的に十分な量ではない。提案は目安として使う。

use std::time::Instant;

use serde::{Deserialize, Serialize};

use super::capability::{DecisionMethod, ModelCapability};
use super::config::DecisionConfig;
use super::engine::{decide, DecisionTask, Output, Status};
use crate::ai::ollama::OllamaProvider;
use crate::error::{AppError, AppResult};

const DATA: &str = include_str!("eval_data.json");

/// 確定扱いにした答えの正答率の目標。
pub const TARGET_ACCURACY: f64 = 0.95;
/// 閾値を提案するために必要な、確定扱いの質問の最小数（少なすぎる根拠では提案しない）。
const MIN_CONFIDENT: usize = 5;
/// 掃引する閾値 t。
const SWEEP: [f64; 10] = [0.55, 0.60, 0.65, 0.70, 0.75, 0.80, 0.85, 0.90, 0.95, 0.99];

#[derive(Debug, Deserialize)]
struct Case {
    id: String,
    text: String,
    questions: Vec<EvalQuestion>,
}

#[derive(Debug, Deserialize)]
struct EvalQuestion {
    question: String,
    expected: bool,
}

fn load_cases() -> AppResult<Vec<Case>> {
    serde_json::from_str(DATA)
        .map_err(|e| AppError::Internal(format!("評価用データを読み込めませんでした: {e}")))
}

// ---- 結果の型 ------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EvalItem {
    pub case_id: String,
    pub question: String,
    pub expected: bool,
    /// Yes の確率。信頼できる確率が取れなかったときは None。
    pub probability: Option<f64>,
    pub answer: Option<bool>,
    pub status: Status,
    pub method: DecisionMethod,
    pub correct: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EvalSummary {
    pub total: usize,
    /// 答えが読み取れた質問の数。
    pub answered: usize,
    pub correct: usize,
    /// 正答数 ÷ 答えが読み取れた数。
    pub accuracy: Option<f64>,
    pub unavailable: usize,
    pub with_probability: usize,
    /// 現在の閾値で、確定扱いになった質問とその正答数。
    pub confident: usize,
    pub confident_correct: usize,
    pub confident_accuracy: Option<f64>,
    pub uncertain: usize,
    /// 確率の二乗誤差の平均（小さいほど、確率が実際の正解と合っている）。
    pub brier: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SweepPoint {
    pub threshold: f64,
    pub confident: usize,
    pub correct: usize,
    pub accuracy: Option<f64>,
    /// 確率が取れた質問のうち、確定扱いになった割合。
    pub coverage: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Suggestion {
    pub yes_threshold: f64,
    pub no_threshold: f64,
    pub confident: usize,
    pub accuracy: f64,
    pub coverage: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EvalReport {
    pub model: String,
    pub cases: usize,
    pub items: Vec<EvalItem>,
    pub summary: EvalSummary,
    pub sweep: Vec<SweepPoint>,
    pub suggestion: Option<Suggestion>,
    pub target_accuracy: f64,
    /// 評価に使った（現在の）閾値。
    pub config: DecisionConfig,
    pub warnings: Vec<String>,
    pub calls: usize,
    pub elapsed_ms: u64,
}

// ---- 集計（モデルを呼ばない純粋な計算） -----------------------------------

fn round4(x: f64) -> f64 {
    (x * 10000.0).round() / 10000.0
}

fn is_correct(answer: Option<bool>, expected: bool) -> Option<bool> {
    answer.map(|a| a == expected)
}

fn ratio(numerator: usize, denominator: usize) -> Option<f64> {
    (denominator > 0).then(|| round4(numerator as f64 / denominator as f64))
}

pub fn summarize(items: &[EvalItem]) -> EvalSummary {
    let count = |f: &dyn Fn(&EvalItem) -> bool| items.iter().filter(|i| f(i)).count();
    let answered = count(&|i| i.answer.is_some());
    let correct = count(&|i| i.correct == Some(true));
    let confident = count(&|i| i.status == Status::Confident);
    let confident_correct = count(&|i| i.status == Status::Confident && i.correct == Some(true));

    let squared: Vec<f64> = items
        .iter()
        .filter_map(|i| {
            let p = i.probability?;
            let y = if i.expected { 1.0 } else { 0.0 };
            Some((p - y) * (p - y))
        })
        .collect();

    EvalSummary {
        total: items.len(),
        answered,
        correct,
        accuracy: ratio(correct, answered),
        unavailable: count(&|i| i.status == Status::Unavailable),
        with_probability: squared.len(),
        confident,
        confident_correct,
        confident_accuracy: ratio(confident_correct, confident),
        uncertain: count(&|i| i.status == Status::Uncertain),
        brier: (!squared.is_empty()).then(|| round4(squared.iter().sum::<f64>() / squared.len() as f64)),
    }
}

/// 閾値 t を変えながら、確定扱いの質問の数と正答率を調べる（確率が取れた質問だけが対象）。
pub fn sweep(items: &[EvalItem]) -> Vec<SweepPoint> {
    let probs: Vec<(f64, bool)> = items.iter().filter_map(|i| Some((i.probability?, i.expected))).collect();
    SWEEP
        .iter()
        .map(|&t| {
            let confident: Vec<&(f64, bool)> = probs.iter().filter(|(p, _)| *p >= t || *p <= 1.0 - t).collect();
            let correct = confident.iter().filter(|(p, expected)| (*p > 0.5) == *expected).count();
            SweepPoint {
                threshold: t,
                confident: confident.len(),
                correct,
                accuracy: ratio(correct, confident.len()),
                coverage: if probs.is_empty() { 0.0 } else { round4(confident.len() as f64 / probs.len() as f64) },
            }
        })
        .collect()
}

/// 確定扱いの正答率が目標以上になる、最も低い閾値（確定扱いが最も多くなる閾値）。
pub fn suggest(points: &[SweepPoint]) -> Option<Suggestion> {
    points
        .iter()
        .find(|p| p.confident >= MIN_CONFIDENT && p.accuracy.map_or(false, |a| a >= TARGET_ACCURACY))
        .map(|p| Suggestion {
            yes_threshold: p.threshold,
            no_threshold: ((1.0 - p.threshold) * 100.0).round() / 100.0,
            confident: p.confident,
            accuracy: p.accuracy.unwrap_or(0.0),
            coverage: p.coverage,
        })
}

fn warnings_for(summary: &EvalSummary, suggestion: &Option<Suggestion>, mut warnings: Vec<String>) -> Vec<String> {
    if summary.with_probability == 0 {
        warnings.push("確率が取れなかったため、閾値は提案できません（このモデルは確率つきの判定に使えない可能性があります）。".to_string());
    } else if summary.with_probability * 2 < summary.total {
        warnings.push(format!(
            "信頼できる確率が取れた質問は {}/{} 問だけです。提案は参考程度にしてください。",
            summary.with_probability, summary.total
        ));
    }
    if summary.with_probability > 0 && suggestion.is_none() {
        warnings.push(format!(
            "確定扱いの正答率が {:.0}% 以上になる閾値がありません。このモデルの確率は、確信度として使えない可能性があります。",
            TARGET_ACCURACY * 100.0
        ));
    }
    warnings
}

// ---- 実行 ----------------------------------------------------------------

/// 評価用のデータを、現在の設定のまま判定エンジンに通して、結果を集計する。
/// 通信やモデルのエラーは Err（途中までの結果は返さない）。
pub async fn run_eval(
    provider: &OllamaProvider,
    model: &str,
    capability: Option<&ModelCapability>,
    num_ctx: u32,
    cfg: &DecisionConfig,
) -> AppResult<EvalReport> {
    let started = Instant::now();
    let cases = load_cases()?;
    let mut items = Vec::new();
    let mut calls = 0;
    let mut warnings: Vec<String> = Vec::new();

    for case in &cases {
        let task = DecisionTask::Noul {
            questions: case.questions.iter().map(|q| q.question.clone()).collect(),
        };
        let report = decide(provider, model, capability, num_ctx, cfg, &case.text, &task).await?;
        calls += report.calls;
        for w in report.warnings {
            if !warnings.contains(&w) {
                warnings.push(w);
            }
        }
        for (q, d) in case.questions.iter().zip(report.decisions) {
            let probability = match d.output {
                Some(Output::Noul { probability }) => Some(probability),
                _ => None,
            };
            items.push(EvalItem {
                case_id: case.id.clone(),
                question: q.question.clone(),
                expected: q.expected,
                probability,
                answer: d.answer,
                status: d.status,
                method: d.method,
                correct: is_correct(d.answer, q.expected),
            });
        }
    }

    let summary = summarize(&items);
    let points = sweep(&items);
    let suggestion = suggest(&points);
    let warnings = warnings_for(&summary, &suggestion, warnings);
    Ok(EvalReport {
        model: model.to_string(),
        cases: cases.len(),
        items,
        summary,
        sweep: points,
        suggestion,
        target_accuracy: TARGET_ACCURACY,
        config: cfg.clone(),
        warnings,
        calls,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};

    use super::*;
    use crate::ai::ollama::test_server::{serve_with, Reply};

    fn item(probability: Option<f64>, expected: bool, answer: Option<bool>, status: Status) -> EvalItem {
        EvalItem {
            case_id: "c".into(),
            question: "q".into(),
            expected,
            probability,
            answer,
            status,
            method: DecisionMethod::Logprobs,
            correct: is_correct(answer, expected),
        }
    }

    /// 確率 p で、期待どおりの答えが出た（p は Yes の確率）ケース。
    fn right(p: f64, expected: bool) -> EvalItem {
        item(Some(p), expected, Some(p > 0.5), Status::Confident)
    }

    // ---- データ ----

    #[test]
    fn the_dataset_is_well_formed_and_balanced() {
        let cases = load_cases().unwrap();
        assert!(cases.len() >= 6);
        let mut ids: Vec<&str> = cases.iter().map(|c| c.id.as_str()).collect();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), cases.len(), "ケースIDが重複しています");

        let mut yes = 0;
        let mut no = 0;
        for case in &cases {
            assert!(!case.text.trim().is_empty() && case.text.chars().count() <= 600, "{}", case.id);
            assert!(!case.questions.is_empty() && case.questions.len() <= 20, "{}", case.id);
            for q in &case.questions {
                assert!(!q.question.trim().is_empty() && q.question.chars().count() <= 300);
                if q.expected {
                    yes += 1;
                } else {
                    no += 1;
                }
            }
        }
        assert!(yes + no >= 20);
        assert!(yes >= 5 && no >= 5, "Yes/No の両方の正解が必要です（{yes}/{no}）");
    }

    // ---- 集計 ----

    #[test]
    fn summarize_counts_answers_confidence_and_brier() {
        let items = vec![
            right(0.9, true),                                              // 正解・確定
            right(0.1, false),                                             // 正解・確定
            item(Some(0.9), false, Some(true), Status::Confident),         // 不正解・確定
            item(Some(0.6), true, Some(true), Status::Uncertain),          // 正解・不確か
            item(None, true, None, Status::Unavailable),                   // 判定不可
        ];
        let s = summarize(&items);
        assert_eq!(s.total, 5);
        assert_eq!(s.answered, 4);
        assert_eq!(s.correct, 3);
        assert_eq!(s.accuracy, Some(0.75));
        assert_eq!(s.unavailable, 1);
        assert_eq!(s.with_probability, 4);
        assert_eq!((s.confident, s.confident_correct), (3, 2));
        assert_eq!(s.confident_accuracy, Some(0.6667));
        assert_eq!(s.uncertain, 1);
        // (0.01 + 0.01 + 0.81 + 0.16) / 4
        assert_eq!(s.brier, Some(0.2475));
    }

    #[test]
    fn summarize_handles_an_empty_or_unanswered_set() {
        let s = summarize(&[]);
        assert_eq!((s.total, s.answered), (0, 0));
        assert!(s.accuracy.is_none() && s.confident_accuracy.is_none() && s.brier.is_none());

        let s = summarize(&[item(None, true, None, Status::Unavailable)]);
        assert_eq!(s.accuracy, None);
        assert_eq!(s.unavailable, 1);
    }

    #[test]
    fn sweep_counts_confident_items_per_threshold() {
        let items = vec![
            right(0.99, true),
            right(0.02, false),
            right(0.80, true),
            item(Some(0.60), false, Some(true), Status::Uncertain), // 不正解（確率は低め）
        ];
        let points = sweep(&items);
        assert_eq!(points.len(), SWEEP.len());

        let at = |t: f64| points.iter().find(|p| (p.threshold - t).abs() < 1e-9).unwrap();
        // t=0.55：0.60 も確定扱いになり、そこで不正解
        assert_eq!((at(0.55).confident, at(0.55).correct), (4, 3));
        assert_eq!(at(0.55).accuracy, Some(0.75));
        // t=0.70：0.60 は外れ、残りは全て正解
        assert_eq!((at(0.70).confident, at(0.70).correct), (3, 3));
        assert_eq!(at(0.70).accuracy, Some(1.0));
        assert_eq!(at(0.70).coverage, 0.75);
        // t=0.90：0.99 と 0.02 だけ
        assert_eq!(at(0.90).confident, 2);
    }

    #[test]
    fn sweep_ignores_items_without_probability() {
        let points = sweep(&[item(None, true, Some(true), Status::Uncertain)]);
        assert!(points.iter().all(|p| p.confident == 0 && p.accuracy.is_none() && p.coverage == 0.0));
        assert!(suggest(&points).is_none());
    }

    #[test]
    fn suggest_picks_the_lowest_threshold_that_meets_the_target() {
        // 0.55〜0.65 の間に不正解が混じり、0.70 以上なら全て正解
        let mut items: Vec<EvalItem> = (0..6).map(|_| right(0.97, true)).collect();
        items.push(item(Some(0.62), false, Some(true), Status::Uncertain));
        let s = suggest(&sweep(&items)).unwrap();
        assert_eq!(s.yes_threshold, 0.65);
        assert_eq!(s.no_threshold, 0.35);
        assert_eq!(s.confident, 6);
        assert_eq!(s.accuracy, 1.0);
    }

    #[test]
    fn suggest_refuses_when_confident_answers_are_still_wrong_or_too_few() {
        // 確率が 1.0 に張り付いたまま誤答がある：どの閾値でも目標に届かない
        let mut saturated: Vec<EvalItem> = (0..6).map(|_| right(1.0, true)).collect();
        saturated.push(item(Some(1.0), false, Some(true), Status::Confident));
        assert!(suggest(&sweep(&saturated)).is_none());

        // 確定扱いが少なすぎる
        let few: Vec<EvalItem> = (0..4).map(|_| right(0.99, true)).collect();
        assert!(suggest(&sweep(&few)).is_none());
    }

    #[test]
    fn every_suggestable_threshold_is_a_valid_config() {
        for t in SWEEP {
            let s = Suggestion {
                yes_threshold: t,
                no_threshold: ((1.0 - t) * 100.0).round() / 100.0,
                confident: 0,
                accuracy: 1.0,
                coverage: 1.0,
            };
            let cfg = DecisionConfig { min_coverage: 0.9, yes_threshold: s.yes_threshold, no_threshold: s.no_threshold };
            assert!(cfg.validate().is_ok(), "t = {t}");
        }
    }

    #[test]
    fn warnings_explain_why_no_threshold_can_be_suggested() {
        let none = summarize(&[item(None, true, Some(true), Status::Uncertain)]);
        let w = warnings_for(&none, &None, Vec::new());
        assert!(w.iter().any(|m| m.contains("確率が取れなかった")));

        let saturated: Vec<EvalItem> = (0..6).map(|i| right(1.0, i % 2 == 0)).collect();
        let s = summarize(&saturated);
        let w = warnings_for(&s, &suggest(&sweep(&saturated)), Vec::new());
        assert!(w.iter().any(|m| m.contains("閾値がありません")));
    }

    // ---- 実行（疑似Ollama） ----

    /// 本文に含まれる質問から、データセットの正解を引く（質問の文は互いに部分文字列にならない）。
    fn expected_for(body: &str) -> Option<bool> {
        let cases = load_cases().unwrap();
        cases
            .iter()
            .flat_map(|c| c.questions.iter())
            .filter(|q| body.contains(q.question.as_str()))
            .max_by_key(|q| q.question.len())
            .map(|q| q.expected)
    }

    fn lp_reply(text: &str, top: &[(&str, f64)]) -> Reply {
        let top_json: Vec<Value> = top.iter().map(|(t, p)| json!({"token": t, "logprob": p.ln()})).collect();
        let body = json!({
            "message": {"role": "assistant", "content": text},
            "done": true,
            "logprobs": [{"token": text, "logprob": top[0].1.ln(), "top_logprobs": top_json}],
        });
        Reply::ok(&body.to_string())
    }

    fn cap_logprobs() -> ModelCapability {
        ModelCapability {
            model: "m".into(),
            model_modified_at: None,
            ollama_version: None,
            verified_at: 0,
            logprobs: true,
            yes_no_single_token: true,
            min_yes_no_coverage: Some(1.0),
            batch_logprobs: false,
            structured_output: true,
            thinking_control: true,
            recommended: DecisionMethod::Logprobs,
        }
    }

    #[tokio::test]
    async fn a_model_that_answers_correctly_gets_full_marks_and_a_suggestion() {
        let url = serve_with(|_p, body| match expected_for(body) {
            Some(true) => lp_reply("Yes", &[("Yes", 0.97), ("No", 0.02)]),
            _ => lp_reply("No", &[("No", 0.97), ("Yes", 0.02)]),
        })
        .await;
        let provider = OllamaProvider::new(&url).unwrap();
        let cap = cap_logprobs();
        let report = run_eval(&provider, "m", Some(&cap), 8192, &DecisionConfig::default()).await.unwrap();

        let total = report.items.len();
        assert!(total >= 20);
        assert_eq!(report.summary.total, total);
        assert_eq!(report.summary.accuracy, Some(1.0));
        assert_eq!(report.summary.confident, total);
        assert_eq!(report.summary.confident_accuracy, Some(1.0));
        assert_eq!(report.calls, total); // 1問ずつの方式
        assert!(report.items.iter().all(|i| i.correct == Some(true)));

        // どの閾値でも全問が確定扱いで全問正解 → 最も低い閾値が提案される
        let s = report.suggestion.as_ref().unwrap();
        assert_eq!(s.yes_threshold, 0.55);
        assert_eq!(s.no_threshold, 0.45);
        assert_eq!(s.coverage, 1.0);
        assert!(report.warnings.is_empty());
        assert_eq!(report.target_accuracy, TARGET_ACCURACY);
    }

    #[tokio::test]
    async fn a_model_without_probabilities_is_scored_but_gets_no_suggestion() {
        let url = serve_with(|_p, _b| {
            Reply::ok(&json!({"message": {"role": "assistant", "content": "Yes"}, "done": true}).to_string())
        })
        .await;
        let provider = OllamaProvider::new(&url).unwrap();
        // 未検証のモデル：形式が合えば自己申告の答えを使う（確率はなし）
        let report = run_eval(&provider, "m", None, 8192, &DecisionConfig::default()).await.unwrap();

        assert!(report.summary.answered > 0);
        assert_eq!(report.summary.with_probability, 0);
        assert!(report.suggestion.is_none());
        assert!(report.sweep.iter().all(|p| p.confident == 0));
        assert!(report.warnings.iter().any(|w| w.contains("検証されていません")));
        assert!(report.warnings.iter().any(|w| w.contains("確率が取れなかった")));
        // 常に Yes と答えるので、正答率は Yes の割合と同じ
        let yes = report.items.iter().filter(|i| i.expected).count() as f64;
        let expected_accuracy = (yes / report.items.len() as f64 * 10000.0).round() / 10000.0;
        assert_eq!(report.summary.accuracy, Some(expected_accuracy));
    }

    #[tokio::test]
    async fn model_errors_abort_the_evaluation() {
        let url = serve_with(|_p, _b| Reply::error(404, r#"{"error":"model 'm' not found"}"#)).await;
        let provider = OllamaProvider::new(&url).unwrap();
        let cap = cap_logprobs();
        let err = run_eval(&provider, "m", Some(&cap), 8192, &DecisionConfig::default()).await.unwrap_err();
        assert!(matches!(&err, AppError::Ai(m) if m.contains("見つかりません")));
    }

    #[tokio::test]
    async fn the_report_serializes_in_the_shape_the_frontend_expects() {
        let url = serve_with(|_p, body| match expected_for(body) {
            Some(true) => lp_reply("Yes", &[("Yes", 0.97), ("No", 0.02)]),
            _ => lp_reply("No", &[("No", 0.97), ("Yes", 0.02)]),
        })
        .await;
        let provider = OllamaProvider::new(&url).unwrap();
        let cap = cap_logprobs();
        let report = run_eval(&provider, "m", Some(&cap), 8192, &DecisionConfig::default()).await.unwrap();

        let v = serde_json::to_value(&report).unwrap();
        assert!(v["summary"].get("confidentAccuracy").is_some());
        assert_eq!(v["sweep"][0]["threshold"], json!(0.55));
        assert_eq!(v["suggestion"]["yesThreshold"], json!(0.55));
        assert_eq!(v["items"][0]["status"], json!("confident"));
        assert!(v["config"].get("minCoverage").is_some());
        assert!(v.get("targetAccuracy").is_some());
    }
}
