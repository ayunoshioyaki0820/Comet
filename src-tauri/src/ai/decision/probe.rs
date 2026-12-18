//! 技術検証：モデルが判定（Decision Engine）に使えるかを実測する診断機能。
//! 作品データには触れず、結果を ProbeReport として返すだけ（保存もしない）。
//! 4問程度の動作確認であり、判定精度の評価ではない（精度テストは別途行う）。

use std::time::Instant;

use futures_util::future::join_all;
use serde::Serialize;
use serde_json::{json, Map, Value};

use super::tokens::{
    classify_yes_no, first_decision_token, json_value_candidates, label_masses, normalize_token,
    true_false_mass, yes_no_mass, Polarity,
};
use crate::ai::ollama::OllamaProvider;
use crate::ai::types::{ChatMessage, Completion, CompletionRequest, TokenCandidate};

/// 診断で使うコンテキスト長。短い質問だけなので小さく固定する。
pub const PROBE_NUM_CTX: u32 = 4096;
const TOP_LOGPROBS: u32 = 10;
const TOP_VIEW_LIMIT: usize = 6;
/// 推奨方式を決める暫定の目安（最終判断は結果を見て行う）。
const ACCURACY_OK: f64 = 0.75;
const COVERAGE_OK: f64 = 0.9;

const SAMPLE_TEXT: &str = "アキラは雨の中、傘もささずに駅へ走った。改札の前でミナが待っていた。";

/// 実際の用途に近い長さの文章（所要時間の計測用）。SAMPLE_TEXT と同じ質問に同じ答えが出るように書いている。
const LONG_TEXT: &str = "アキラは雨の中、傘もささずに駅へ走った。改札の前でミナが待っていた。ミナは赤いマフラーを握りしめ、時計を何度も見ていた。「遅い」と小さく言ったが、その声は発車ベルにかき消された。アキラは息を切らしながら、ポケットから折りたたまれた切符を取り出した。濡れた髪から水滴が落ち、床に小さな染みを作った。構内の売店では、店員が傘を並べ直していたが、アキラはそちらを見ようともしなかった。ミナはハンカチを差し出し、少しだけ笑った。二人は並んでホームへ向かった。屋根を叩く雨音が、階段の下まで響いていた。ホームには数人の乗客がいて、誰もが無言で電車を待っていた。遠くで踏切の音が鳴り、ヘッドライトが雨粒を白く照らした。アキラは何かを言いかけてやめ、代わりにミナの手から鞄を受け取った。電車が滑り込み、扉が開いた。ミナが先に乗り、アキラが後に続いた。窓の外では、街の灯りが雨に滲んでいた。";

struct NoulSpec {
    id: &'static str,
    question: &'static str,
    expected_yes: bool,
}

const NOUL_SPECS: [NoulSpec; 4] = [
    NoulSpec { id: "person_mina", question: "ミナはこの場面に登場しますか？", expected_yes: true },
    NoulSpec { id: "dog", question: "この場面に犬は登場しますか？", expected_yes: false },
    NoulSpec { id: "umbrella", question: "アキラは傘をさしていますか？", expected_yes: false },
    NoulSpec { id: "rain", question: "この場面の天気は雨ですか？", expected_yes: true },
];

struct ChoiceSpec {
    id: &'static str,
    question: &'static str,
    options: [(&'static str, &'static str); 3],
    expected: &'static str,
}

const CHOICE_SPECS: [ChoiceSpec; 2] = [
    ChoiceSpec {
        id: "place",
        question: "この場面の場所はどこですか？",
        options: [("A", "駅"), ("B", "学校"), ("C", "海")],
        expected: "A",
    },
    ChoiceSpec {
        id: "weather",
        question: "この場面の天気に最も近いものはどれですか？",
        options: [("A", "晴れ"), ("B", "雨"), ("C", "雪")],
        expected: "B",
    },
];

/// 答え方の指定。モデルによって Yes/No のトークン分割が違うため、英語と日本語の両方を調べる。
#[derive(Clone, Copy)]
enum Style {
    En,
    Ja,
}

impl Style {
    fn id(self) -> &'static str {
        match self {
            Style::En => "en",
            Style::Ja => "ja",
        }
    }

    fn system(self) -> &'static str {
        match self {
            Style::En => "あなたは文章を判定する分類器です。質問に対して、英語の Yes か No のどちらか1語だけで答えてください。説明は書かないでください。",
            Style::Ja => "あなたは文章を判定する分類器です。質問に対して、日本語の「はい」か「いいえ」のどちらか1語だけで答えてください。説明は書かないでください。",
        }
    }

    fn tail(self) -> &'static str {
        match self {
            Style::En => "答え（Yes または No）：",
            Style::Ja => "答え（はい または いいえ）：",
        }
    }
}

// ---- 結果の型（画面にそのまま表示・コピーできるJSONになる） -----------------

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CandidateView {
    pub token: String,
    pub prob: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoulCaseResult {
    pub style: &'static str,
    pub id: &'static str,
    pub question: &'static str,
    pub expected_yes: bool,
    pub answer_text: String,
    pub first_token: Option<String>,
    pub first_token_polarity: Option<&'static str>,
    pub skipped_leading_tokens: usize,
    /// 先頭トークンの上位候補が応答に含まれていたか。
    pub top_available: bool,
    pub logprobs_present: bool,
    pub logprobs_error: Option<String>,
    pub top: Vec<CandidateView>,
    pub yes: f64,
    pub no: f64,
    pub other: f64,
    pub coverage: f64,
    pub p_yes: Option<f64>,
    pub correct_by_prob: Option<bool>,
    pub correct_by_text: Option<bool>,
    pub thinking_chars: usize,
    pub elapsed_ms: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LabelProb {
    pub label: &'static str,
    pub prob: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChoiceCaseResult {
    pub id: &'static str,
    pub question: &'static str,
    pub expected: &'static str,
    pub answer_text: String,
    pub first_token: Option<String>,
    pub top_available: bool,
    pub logprobs_present: bool,
    pub top: Vec<CandidateView>,
    pub label_probs: Vec<LabelProb>,
    pub coverage: f64,
    pub selected_by_prob: Option<&'static str>,
    pub correct_by_prob: Option<bool>,
    pub correct_by_text: Option<bool>,
    pub elapsed_ms: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchAnswer {
    pub id: &'static str,
    pub expected: bool,
    pub answer: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchResult {
    /// 全質問に true/false の答えが得られたか。
    pub ok: bool,
    pub answers: Vec<BatchAnswer>,
    pub correct: usize,
    pub total: usize,
    pub raw_text: String,
    pub elapsed_ms: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchLogprobCase {
    pub id: &'static str,
    pub expected: bool,
    /// 値（true/false）を生成したトークン。JSONの中で位置を特定できなければ None。
    pub value_token: Option<String>,
    pub top: Vec<CandidateView>,
    pub true_mass: f64,
    pub false_mass: f64,
    pub other: f64,
    pub coverage: f64,
    pub p_true: Option<f64>,
    pub correct_by_prob: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchLogprobResult {
    /// 全質問で、値のトークンの位置を特定でき、確率が取れたか。
    pub ok: bool,
    pub logprobs_present: bool,
    pub logprobs_error: Option<String>,
    pub cases: Vec<BatchLogprobCase>,
    pub accuracy: Option<f64>,
    pub min_coverage: Option<f64>,
    pub raw_text: String,
    pub elapsed_ms: u64,
    pub error: Option<String>,
}

/// 1つの方式の所要時間と、Ollamaが報告した入力・出力の処理量の合計。
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MethodTiming {
    pub wall_ms: u64,
    /// 入力として処理したトークン数と時間。同じ文章を何度も送る方式では、ここが大きくなる。
    pub prompt_tokens: u64,
    pub prompt_eval_ms: u64,
    /// 出力したトークン数と、生成にかかった時間。
    pub output_tokens: u64,
    pub eval_ms: u64,
    pub correct: usize,
    pub total: usize,
    pub error: Option<String>,
}

/// 長文での比較。方式ごとに別の文書IDを付けて、先の呼び出しのキャッシュが効かないようにしている。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LongTimingResult {
    pub chars: usize,
    /// 1問ずつ、確率つきで判定した場合。
    pub sequential: MethodTiming,
    /// 構造化出力と確率を同時に使い、1回で判定した場合。
    pub batch_logprobs: MethodTiming,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TimingResult {
    /// 4問を1問ずつ順に処理した時間（確率つき）。
    pub sequential_ms: u64,
    /// 同じ4問を同時に送った時間。
    pub parallel_ms: u64,
    /// 4問を1回の構造化出力にまとめた時間。
    pub batch_ms: u64,
    /// 同じ一括を、確率つきで取得した時間。
    pub batch_logprobs_ms: u64,
    pub parallel_correct: usize,
    pub total: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeSummary {
    pub logprobs_supported: bool,
    /// 英語の Yes/No で、全ケースの先頭トークンが Yes/No を表したか。
    pub single_token_decision: bool,
    pub single_token_decision_ja: bool,
    pub min_coverage: Option<f64>,
    pub noul_accuracy: Option<f64>,
    pub choice_accuracy: Option<f64>,
    pub batch_ok: bool,
    pub batch_accuracy: Option<f64>,
    /// 構造化出力と確率の同時取得で、複数質問を1回の推論で確率つきに判定できたか。
    pub batch_logprobs_ok: bool,
    pub batch_logprobs_accuracy: Option<f64>,
    pub batch_logprobs_min_coverage: Option<f64>,
    pub failed_calls: usize,
    pub thinking_control: bool,
    /// "batch-logprobs" | "logprobs" | "structured-batch" | "individual-text" | "none"（暫定の目安）
    pub recommended: &'static str,
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeReport {
    pub model: String,
    pub ollama_version: Option<String>,
    pub num_ctx: u32,
    pub warmup_ms: Option<u64>,
    pub warmup_load_ms: Option<u64>,
    pub warmup_error: Option<String>,
    pub noul: Vec<NoulCaseResult>,
    pub choice: Vec<ChoiceCaseResult>,
    pub batch: Option<BatchResult>,
    pub batch_logprobs: Option<BatchLogprobResult>,
    pub timing: Option<TimingResult>,
    pub long_timing: Option<LongTimingResult>,
    pub summary: ProbeSummary,
}

// ---- 共通の小物 ----------------------------------------------------------

fn r4(x: f64) -> f64 {
    (x * 10000.0).round() / 10000.0
}

fn candidate_views(top: &[TokenCandidate]) -> Vec<CandidateView> {
    let mut views: Vec<CandidateView> = top
        .iter()
        .map(|c| CandidateView { token: c.token.clone(), prob: r4(c.logprob.exp()) })
        .collect();
    views.sort_by(|a, b| b.prob.partial_cmp(&a.prob).unwrap_or(std::cmp::Ordering::Equal));
    views.truncate(TOP_VIEW_LIMIT);
    views
}

fn polarity_label(p: Polarity) -> &'static str {
    match p {
        Polarity::Yes => "yes",
        Polarity::No => "no",
    }
}

fn request(
    model: &str,
    messages: Vec<ChatMessage>,
    max_tokens: u32,
    top_logprobs: Option<u32>,
    schema: Option<Value>,
) -> CompletionRequest {
    let mut r = CompletionRequest::new(model, messages, PROBE_NUM_CTX);
    r.max_tokens = max_tokens;
    r.top_logprobs = top_logprobs;
    r.json_schema = schema;
    r
}

struct FirstToken {
    token: Option<String>,
    top: Vec<TokenCandidate>,
    top_available: bool,
    skipped: usize,
}

/// 判定に使う最初のトークンと、その上位候補。候補が無ければ、そのトークン自身だけを候補にする。
fn first_token_info(c: &Completion) -> FirstToken {
    match first_decision_token(&c.tokens) {
        Some((i, t)) => {
            let top_available = !t.top.is_empty();
            let top = if top_available {
                t.top.clone()
            } else {
                vec![TokenCandidate { token: t.token.clone(), logprob: t.logprob }]
            };
            FirstToken { token: Some(t.token.clone()), top, top_available, skipped: i }
        }
        None => FirstToken { token: None, top: Vec::new(), top_available: false, skipped: 0 },
    }
}

// ---- Noul（Yes/No） ------------------------------------------------------

fn noul_messages(style: Style, question: &str) -> Vec<ChatMessage> {
    noul_messages_doc(SAMPLE_TEXT, style, question)
}

fn noul_messages_doc(doc: &str, style: Style, question: &str) -> Vec<ChatMessage> {
    vec![
        ChatMessage::new("system", style.system()),
        ChatMessage::new(
            "user",
            format!("【文章】\n{doc}\n\n【質問】\n{question}\n\n{}", style.tail()),
        ),
    ]
}

fn noul_ok(style: Style, spec: &NoulSpec, c: &Completion) -> NoulCaseResult {
    let info = first_token_info(c);
    let mass = yes_no_mass(&info.top);
    // Yes/No に入った確率が少ないとき（例：「いいえ」が「いい」+「え」に分かれる）は、確率を出さない
    let p_yes = mass.p_yes_if_covered(COVERAGE_OK);
    let polarity = info.token.as_deref().and_then(classify_yes_no);
    NoulCaseResult {
        style: style.id(),
        id: spec.id,
        question: spec.question,
        expected_yes: spec.expected_yes,
        answer_text: c.text.trim().to_string(),
        first_token: info.token.clone(),
        first_token_polarity: polarity.map(polarity_label),
        skipped_leading_tokens: info.skipped,
        top_available: info.top_available,
        logprobs_present: c.logprobs_present,
        logprobs_error: c.logprobs_error.clone(),
        top: candidate_views(&info.top),
        yes: r4(mass.yes),
        no: r4(mass.no),
        other: r4(mass.other),
        coverage: r4(mass.coverage()),
        p_yes: p_yes.map(r4),
        correct_by_prob: p_yes.map(|p| (p > 0.5) == spec.expected_yes),
        correct_by_text: classify_yes_no(&c.text).map(|p| (p == Polarity::Yes) == spec.expected_yes),
        thinking_chars: c.thinking_chars,
        elapsed_ms: c.elapsed_ms,
        error: None,
    }
}

fn noul_failed(style: Style, spec: &NoulSpec, error: String) -> NoulCaseResult {
    NoulCaseResult {
        style: style.id(),
        id: spec.id,
        question: spec.question,
        expected_yes: spec.expected_yes,
        answer_text: String::new(),
        first_token: None,
        first_token_polarity: None,
        skipped_leading_tokens: 0,
        top_available: false,
        logprobs_present: false,
        logprobs_error: None,
        top: Vec::new(),
        yes: 0.0,
        no: 0.0,
        other: 0.0,
        coverage: 0.0,
        p_yes: None,
        correct_by_prob: None,
        correct_by_text: None,
        thinking_chars: 0,
        elapsed_ms: 0,
        error: Some(error),
    }
}

async fn run_noul_case(
    provider: &OllamaProvider,
    model: &str,
    style: Style,
    spec: &NoulSpec,
) -> NoulCaseResult {
    let req = request(model, noul_messages(style, spec.question), 4, Some(TOP_LOGPROBS), None);
    match provider.complete(&req).await {
        Ok(c) => noul_ok(style, spec, &c),
        Err(e) => noul_failed(style, spec, e.to_string()),
    }
}

// ---- Choice（選択肢） ----------------------------------------------------

fn choice_messages(spec: &ChoiceSpec) -> Vec<ChatMessage> {
    let options = spec
        .options
        .iter()
        .map(|(label, text)| format!("{label}: {text}"))
        .collect::<Vec<_>>()
        .join("\n");
    vec![
        ChatMessage::new(
            "system",
            "あなたは文章を判定する分類器です。選択肢の記号（A・B・C）1文字だけで答えてください。説明は書かないでください。",
        ),
        ChatMessage::new(
            "user",
            format!(
                "【文章】\n{SAMPLE_TEXT}\n\n【質問】\n{}\n{options}\n\n答え（記号1文字）：",
                spec.question
            ),
        ),
    ]
}

fn choice_ok(spec: &ChoiceSpec, c: &Completion) -> ChoiceCaseResult {
    let info = first_token_info(c);
    let labels: Vec<&str> = spec.options.iter().map(|o| o.0).collect();
    let masses = label_masses(&info.top, &labels);
    let coverage: f64 = masses.iter().sum();
    let selected_by_prob = if coverage > 0.0 {
        masses
            .iter()
            .enumerate()
            .max_by(|a, b| a.1.partial_cmp(b.1).unwrap_or(std::cmp::Ordering::Equal))
            .map(|(i, _)| spec.options[i].0)
    } else {
        None
    };
    let normalized_text = normalize_token(&c.text);
    let selected_by_text = labels.iter().copied().find(|l| l.to_lowercase() == normalized_text);
    ChoiceCaseResult {
        id: spec.id,
        question: spec.question,
        expected: spec.expected,
        answer_text: c.text.trim().to_string(),
        first_token: info.token.clone(),
        top_available: info.top_available,
        logprobs_present: c.logprobs_present,
        top: candidate_views(&info.top),
        label_probs: labels
            .iter()
            .zip(masses.iter())
            .map(|(label, p)| LabelProb { label, prob: r4(*p) })
            .collect(),
        coverage: r4(coverage),
        selected_by_prob,
        correct_by_prob: selected_by_prob.map(|l| l == spec.expected),
        correct_by_text: selected_by_text.map(|l| l == spec.expected),
        elapsed_ms: c.elapsed_ms,
        error: None,
    }
}

fn choice_failed(spec: &ChoiceSpec, error: String) -> ChoiceCaseResult {
    ChoiceCaseResult {
        id: spec.id,
        question: spec.question,
        expected: spec.expected,
        answer_text: String::new(),
        first_token: None,
        top_available: false,
        logprobs_present: false,
        top: Vec::new(),
        label_probs: Vec::new(),
        coverage: 0.0,
        selected_by_prob: None,
        correct_by_prob: None,
        correct_by_text: None,
        elapsed_ms: 0,
        error: Some(error),
    }
}

async fn run_choice_case(provider: &OllamaProvider, model: &str, spec: &ChoiceSpec) -> ChoiceCaseResult {
    let req = request(model, choice_messages(spec), 3, Some(TOP_LOGPROBS), None);
    match provider.complete(&req).await {
        Ok(c) => choice_ok(spec, &c),
        Err(e) => choice_failed(spec, e.to_string()),
    }
}

// ---- 一括判定（構造化出力で複数質問を1回に） ------------------------------

fn batch_schema() -> Value {
    let mut props = Map::new();
    for s in &NOUL_SPECS {
        props.insert(s.id.to_string(), json!({ "type": "boolean" }));
    }
    let required: Vec<&str> = NOUL_SPECS.iter().map(|s| s.id).collect();
    json!({
        "type": "object",
        "properties": props,
        "required": required,
        "additionalProperties": false,
    })
}

fn batch_messages() -> Vec<ChatMessage> {
    batch_messages_doc(SAMPLE_TEXT)
}

fn batch_messages_doc(doc: &str) -> Vec<ChatMessage> {
    let list = NOUL_SPECS
        .iter()
        .map(|s| format!("- {}: {}", s.id, s.question))
        .collect::<Vec<_>>()
        .join("\n");
    vec![
        ChatMessage::new(
            "system",
            "あなたは文章を判定する分類器です。各質問に true（はい）か false（いいえ）で答え、指定されたJSONだけを出力してください。説明は書かないでください。",
        ),
        ChatMessage::new(
            "user",
            format!("【文章】\n{doc}\n\n【質問】\n{list}\n\n各質問のIDをキーにして、true か false で答えてください。"),
        ),
    ]
}

/// 出力に ``` の囲みが付いていても読めるようにする。
pub(super) fn parse_json_answer(text: &str) -> Option<Value> {
    let t = text.trim();
    let t = t.strip_prefix("```json").or_else(|| t.strip_prefix("```")).unwrap_or(t);
    let t = t.strip_suffix("```").unwrap_or(t).trim();
    serde_json::from_str(t).ok()
}

async fn run_batch(provider: &OllamaProvider, model: &str) -> BatchResult {
    let req = request(model, batch_messages(), 160, None, Some(batch_schema()));
    match provider.complete(&req).await {
        Ok(c) => {
            let parsed = parse_json_answer(&c.text);
            let answers: Vec<BatchAnswer> = NOUL_SPECS
                .iter()
                .map(|s| BatchAnswer {
                    id: s.id,
                    expected: s.expected_yes,
                    answer: parsed.as_ref().and_then(|v| v.get(s.id)).and_then(Value::as_bool),
                })
                .collect();
            BatchResult {
                ok: answers.iter().all(|a| a.answer.is_some()),
                correct: answers.iter().filter(|a| a.answer == Some(a.expected)).count(),
                total: NOUL_SPECS.len(),
                answers,
                raw_text: c.text.clone(),
                elapsed_ms: c.elapsed_ms,
                error: None,
            }
        }
        Err(e) => BatchResult {
            ok: false,
            answers: Vec::new(),
            correct: 0,
            total: NOUL_SPECS.len(),
            raw_text: String::new(),
            elapsed_ms: 0,
            error: Some(e.to_string()),
        },
    }
}

/// 一括判定の応答から、質問1件分の確率を取り出す。
fn batch_logprob_case(spec: &NoulSpec, c: &Completion) -> BatchLogprobCase {
    match json_value_candidates(&c.tokens, spec.id) {
        Some(t) => {
            let top = if t.top.is_empty() {
                vec![TokenCandidate { token: t.token.clone(), logprob: t.logprob }]
            } else {
                t.top.clone()
            };
            let mass = true_false_mass(&top);
            let p_true = mass.p_yes_if_covered(COVERAGE_OK);
            BatchLogprobCase {
                id: spec.id,
                expected: spec.expected_yes,
                value_token: Some(t.token.clone()),
                top: candidate_views(&top),
                true_mass: r4(mass.yes),
                false_mass: r4(mass.no),
                other: r4(mass.other),
                coverage: r4(mass.coverage()),
                p_true: p_true.map(r4),
                correct_by_prob: p_true.map(|p| (p > 0.5) == spec.expected_yes),
            }
        }
        None => BatchLogprobCase {
            id: spec.id,
            expected: spec.expected_yes,
            value_token: None,
            top: Vec::new(),
            true_mass: 0.0,
            false_mass: 0.0,
            other: 0.0,
            coverage: 0.0,
            p_true: None,
            correct_by_prob: None,
        },
    }
}

/// 構造化出力と確率の取得を同時に行い、複数質問を1回の推論で、確率つきで判定できるかを調べる。
async fn run_batch_logprobs(provider: &OllamaProvider, model: &str) -> BatchLogprobResult {
    let req = request(model, batch_messages(), 160, Some(TOP_LOGPROBS), Some(batch_schema()));
    match provider.complete(&req).await {
        Ok(c) => {
            let cases: Vec<BatchLogprobCase> = NOUL_SPECS.iter().map(|s| batch_logprob_case(s, &c)).collect();
            let aligned = cases.iter().all(|k| k.p_true.is_some());
            let min_coverage = cases
                .iter()
                .filter(|k| k.value_token.is_some())
                .map(|k| k.coverage)
                .fold(None, |m: Option<f64>, x| Some(m.map_or(x, |y| y.min(x))));
            BatchLogprobResult {
                ok: c.logprobs_present && aligned,
                logprobs_present: c.logprobs_present,
                logprobs_error: c.logprobs_error.clone(),
                accuracy: fraction(cases.iter().map(|k| k.correct_by_prob)),
                min_coverage,
                cases,
                raw_text: c.text.clone(),
                elapsed_ms: c.elapsed_ms,
                error: None,
            }
        }
        Err(e) => BatchLogprobResult {
            ok: false,
            logprobs_present: false,
            logprobs_error: None,
            cases: Vec::new(),
            accuracy: None,
            min_coverage: None,
            raw_text: String::new(),
            elapsed_ms: 0,
            error: Some(e.to_string()),
        },
    }
}

// ---- 集計 ----------------------------------------------------------------

impl MethodTiming {
    fn add_usage(&mut self, c: &Completion) {
        self.prompt_tokens += c.prompt_tokens.unwrap_or(0);
        self.prompt_eval_ms += c.prompt_eval_ms.unwrap_or(0);
        self.output_tokens += c.output_tokens.unwrap_or(0);
        self.eval_ms += c.eval_ms.unwrap_or(0);
    }
}

/// 実際の用途に近い長さの文章で、1問ずつ確率つきで判定する方式と、一括＋確率の方式の所要時間を比べる。
/// 方式ごとに別の文書IDを先頭に付けて、前の呼び出しのキャッシュが効かないようにする。
/// （1問ずつの方式では同じ文章を使うため、2問目以降は先頭が同じなので、本番と同じキャッシュが効く。）
async fn run_long_timing(provider: &OllamaProvider, model: &str) -> LongTimingResult {
    let body = LONG_TEXT.repeat(3);
    let doc_seq = format!("【文書ID: long-seq】\n{body}");
    let doc_batch = format!("【文書ID: long-batch】\n{body}");

    let mut sequential = MethodTiming::default();
    let started = Instant::now();
    for spec in &NOUL_SPECS {
        let req = request(
            model,
            noul_messages_doc(&doc_seq, Style::En, spec.question),
            4,
            Some(TOP_LOGPROBS),
            None,
        );
        match provider.complete(&req).await {
            Ok(c) => {
                sequential.add_usage(&c);
                if noul_ok(Style::En, spec, &c).correct_by_prob == Some(true) {
                    sequential.correct += 1;
                }
            }
            Err(e) => {
                if sequential.error.is_none() {
                    sequential.error = Some(e.to_string());
                }
            }
        }
        sequential.total += 1;
    }
    sequential.wall_ms = started.elapsed().as_millis() as u64;

    let mut batch = MethodTiming::default();
    let started = Instant::now();
    let req = request(
        model,
        batch_messages_doc(&doc_batch),
        160,
        Some(TOP_LOGPROBS),
        Some(batch_schema()),
    );
    match provider.complete(&req).await {
        Ok(c) => {
            batch.add_usage(&c);
            for spec in &NOUL_SPECS {
                if batch_logprob_case(spec, &c).correct_by_prob == Some(true) {
                    batch.correct += 1;
                }
            }
        }
        Err(e) => batch.error = Some(e.to_string()),
    }
    batch.total = NOUL_SPECS.len();
    batch.wall_ms = started.elapsed().as_millis() as u64;

    LongTimingResult { chars: body.chars().count(), sequential, batch_logprobs: batch }
}

fn fraction(items: impl Iterator<Item = Option<bool>>) -> Option<f64> {
    let known: Vec<bool> = items.flatten().collect();
    if known.is_empty() {
        None
    } else {
        Some(known.iter().filter(|b| **b).count() as f64 / known.len() as f64)
    }
}

fn summarize(
    noul: &[NoulCaseResult],
    choice: &[ChoiceCaseResult],
    batch: &BatchResult,
    batch_lp: &BatchLogprobResult,
    thinking_control: bool,
) -> ProbeSummary {
    let en: Vec<&NoulCaseResult> = noul.iter().filter(|r| r.style == "en" && r.error.is_none()).collect();
    let ja: Vec<&NoulCaseResult> = noul.iter().filter(|r| r.style == "ja" && r.error.is_none()).collect();

    let logprobs_supported = !en.is_empty() && en.iter().all(|r| r.logprobs_present);
    let single_token_decision = !en.is_empty() && en.iter().all(|r| r.first_token_polarity.is_some());
    let single_token_decision_ja = !ja.is_empty() && ja.iter().all(|r| r.first_token_polarity.is_some());
    let min_coverage = en
        .iter()
        .filter(|r| r.top_available)
        .map(|r| r.coverage)
        .fold(None, |m: Option<f64>, c| Some(m.map_or(c, |x| x.min(c))));
    let noul_accuracy = fraction(en.iter().map(|r| r.correct_by_prob));
    let text_accuracy = fraction(en.iter().map(|r| r.correct_by_text));
    let choice_accuracy = fraction(choice.iter().map(|r| r.correct_by_prob));
    let batch_accuracy = (batch.error.is_none() && batch.total > 0)
        .then(|| batch.correct as f64 / batch.total as f64);
    let batch_logprobs_ok = batch_lp.ok
        && batch_lp.min_coverage.map_or(false, |c| c >= COVERAGE_OK)
        && batch_lp.accuracy.map_or(false, |a| a >= ACCURACY_OK);
    let failed_calls = noul.iter().filter(|r| r.error.is_some()).count()
        + choice.iter().filter(|r| r.error.is_some()).count()
        + usize::from(batch.error.is_some())
        + usize::from(batch_lp.error.is_some());

    let meets = |v: Option<f64>| v.map_or(false, |x| x >= ACCURACY_OK);
    let logprob_route = logprobs_supported
        && single_token_decision
        && min_coverage.map_or(false, |c| c >= COVERAGE_OK)
        && meets(noul_accuracy);
    let recommended = if batch_logprobs_ok {
        "batch-logprobs"
    } else if logprob_route {
        "logprobs"
    } else if batch.ok && meets(batch_accuracy) {
        "structured-batch"
    } else if meets(text_accuracy) {
        "individual-text"
    } else {
        "none"
    };

    let mut notes = Vec::new();
    if !thinking_control {
        notes.push("思考の無効化（think:false）が受け付けられませんでした。思考するモデルでは判定が遅くなる可能性があります。".to_string());
    }
    if en.iter().any(|r| r.thinking_chars > 0) {
        notes.push("思考の無効化を指定しても、思考テキストが返りました。".to_string());
    }
    if !logprobs_supported {
        let reason = noul.iter().find_map(|r| r.logprobs_error.clone());
        notes.push(match reason {
            Some(r) => format!("このモデルでは logprobs を取得できませんでした：{r}"),
            None => "logprobs が応答に含まれませんでした。確率による判定は使えません。".to_string(),
        });
    } else if !single_token_decision {
        notes.push("先頭のトークンが Yes/No にならないケースがありました。確率による判定は保証できません。".to_string());
    } else if let Some(c) = min_coverage.filter(|c| *c < COVERAGE_OK) {
        notes.push(format!("上位候補に占める Yes/No の確率の合計が低いケースがあります（最小 {c}）。"));
    }
    if !ja.is_empty() && !single_token_decision_ja {
        notes.push("日本語の「はい／いいえ」は、先頭の1トークンで判定できませんでした。確率判定には英語の Yes/No を使うのが無難です。".to_string());
    }
    if !batch.ok {
        notes.push("構造化出力（JSON）で複数質問をまとめる方式は、期待どおりに動きませんでした。".to_string());
    }
    if !batch_logprobs_ok {
        notes.push(match &batch_lp.logprobs_error {
            Some(r) => format!("構造化出力と確率の同時取得はできませんでした：{r}"),
            None => "構造化出力（JSON）の各回答に確率を付ける方式は、位置の特定・確率の取得・正答のいずれかが条件を満たしませんでした。".to_string(),
        });
    }
    if batch_lp.cases.iter().any(|k| k.value_token.is_some() && k.coverage < COVERAGE_OK) {
        notes.push("一括の確率は、構造化出力の制約をかける前のモデルの確率です。true/false に入った確率の合計が低い質問は、モデルが別の出力（文字列など）を出したがっており、信頼できません。".to_string());
    }
    notes.push("※ 4問程度の動作確認です。精度の評価ではありません。判定精度は別のテストで確認します。".to_string());

    ProbeSummary {
        logprobs_supported,
        single_token_decision,
        single_token_decision_ja,
        min_coverage,
        noul_accuracy,
        choice_accuracy,
        batch_ok: batch.ok,
        batch_accuracy,
        batch_logprobs_ok,
        batch_logprobs_accuracy: batch_lp.accuracy,
        batch_logprobs_min_coverage: batch_lp.min_coverage,
        failed_calls,
        thinking_control,
        recommended,
        notes,
    }
}

fn failed_report(model: &str, ollama_version: Option<String>, error: String) -> ProbeReport {
    ProbeReport {
        model: model.to_string(),
        ollama_version,
        num_ctx: PROBE_NUM_CTX,
        warmup_ms: None,
        warmup_load_ms: None,
        warmup_error: Some(error.clone()),
        noul: Vec::new(),
        choice: Vec::new(),
        batch: None,
        batch_logprobs: None,
        timing: None,
        long_timing: None,
        summary: ProbeSummary {
            logprobs_supported: false,
            single_token_decision: false,
            single_token_decision_ja: false,
            min_coverage: None,
            noul_accuracy: None,
            choice_accuracy: None,
            batch_ok: false,
            batch_accuracy: None,
            batch_logprobs_ok: false,
            batch_logprobs_accuracy: None,
            batch_logprobs_min_coverage: None,
            failed_calls: 0,
            thinking_control: false,
            recommended: "none",
            notes: vec![format!("モデルを呼び出せませんでした：{error}")],
        },
    }
}

/// 診断を実行する。個々の呼び出しの失敗は結果に記録し、診断全体は止めない
/// （最初の呼び出しに失敗した場合だけ、モデルが使えないものとして打ち切る）。
pub async fn run_probe(
    provider: &OllamaProvider,
    model: &str,
    ollama_version: Option<String>,
) -> ProbeReport {
    // ウォームアップ：モデルの読み込み時間を、後の計測から切り離す
    let warm_req = request(model, vec![ChatMessage::new("user", "こんにちは")], 1, None, None);
    let warm_started = Instant::now();
    let warm = match provider.complete(&warm_req).await {
        Ok(c) => c,
        Err(e) => return failed_report(model, ollama_version, e.to_string()),
    };
    let warmup_ms = warm_started.elapsed().as_millis() as u64;

    // Noul：英語（Yes/No）を1問ずつ順に
    let mut noul = Vec::new();
    let seq_started = Instant::now();
    for spec in &NOUL_SPECS {
        noul.push(run_noul_case(provider, model, Style::En, spec).await);
    }
    let sequential_ms = seq_started.elapsed().as_millis() as u64;

    // Noul：日本語（はい／いいえ）
    for spec in &NOUL_SPECS {
        noul.push(run_noul_case(provider, model, Style::Ja, spec).await);
    }

    // 並列：同じ英語4問を同時に
    let par_started = Instant::now();
    let parallel = join_all(
        NOUL_SPECS
            .iter()
            .map(|spec| run_noul_case(provider, model, Style::En, spec)),
    )
    .await;
    let parallel_ms = par_started.elapsed().as_millis() as u64;
    let parallel_correct = parallel.iter().filter(|r| r.correct_by_text == Some(true)).count();

    // Choice
    let mut choice = Vec::new();
    for spec in &CHOICE_SPECS {
        choice.push(run_choice_case(provider, model, spec).await);
    }

    // 一括（構造化出力）
    let batch_started = Instant::now();
    let batch = run_batch(provider, model).await;
    let batch_ms = batch_started.elapsed().as_millis() as u64;

    // 一括（構造化出力＋確率）
    let batch_lp_started = Instant::now();
    let batch_lp = run_batch_logprobs(provider, model).await;
    let batch_logprobs_ms = batch_lp_started.elapsed().as_millis() as u64;

    // 長文での所要時間（キャッシュの影響を避けて比べる）
    let long_timing = run_long_timing(provider, model).await;

    let summary = summarize(&noul, &choice, &batch, &batch_lp, warm.thinking_control);
    ProbeReport {
        model: model.to_string(),
        ollama_version,
        num_ctx: PROBE_NUM_CTX,
        warmup_ms: Some(warmup_ms),
        warmup_load_ms: warm.load_ms,
        warmup_error: None,
        noul,
        choice,
        batch: Some(batch),
        batch_logprobs: Some(batch_lp),
        timing: Some(TimingResult {
            sequential_ms,
            parallel_ms,
            batch_ms,
            batch_logprobs_ms,
            parallel_correct,
            total: NOUL_SPECS.len(),
        }),
        long_timing: Some(long_timing),
        summary,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::ollama::test_server::{serve_with, Reply};

    fn text_reply(text: &str) -> Reply {
        Reply::ok(&json!({"message": {"role": "assistant", "content": text}, "done": true}).to_string())
    }

    fn lp_reply(text: &str, top: &[(&str, f64)]) -> Reply {
        let top_json: Vec<Value> = top
            .iter()
            .map(|(t, p)| json!({"token": t, "logprob": p.ln()}))
            .collect();
        let body = json!({
            "message": {"role": "assistant", "content": text},
            "done": true,
            "logprobs": [{"token": top[0].0, "logprob": top[0].1.ln(), "top_logprobs": top_json}],
        });
        Reply::ok(&body.to_string())
    }

    /// 質問の内容から、期待どおりの答えを返す疑似モデル。
    fn answer_for(body: &str) -> &'static str {
        if body.contains("場所はどこ") {
            "A"
        } else if body.contains("天気に最も近い") {
            "B"
        } else if body.contains("ミナはこの場面に登場") || body.contains("天気は雨ですか") {
            "yes"
        } else {
            "no"
        }
    }

    /// 構造化出力（JSON）を、1トークンずつ確率つきで返す応答。値（true/false）のトークンだけ上位候補を持つ。
    fn batch_lp_reply() -> Reply {
        let pieces: Vec<(&str, Vec<(&str, f64)>)> = vec![
            ("{\"", vec![]),
            ("person_mina", vec![]),
            ("\":", vec![]),
            (" true", vec![(" true", 0.97), (" false", 0.03)]),
            (",", vec![]),
            (" \"", vec![]),
            ("dog", vec![]),
            ("\":", vec![]),
            (" false", vec![(" false", 0.98), (" true", 0.02)]),
            (",", vec![]),
            (" \"", vec![]),
            ("umbrella", vec![]),
            ("\":", vec![]),
            (" false", vec![(" false", 0.95), (" true", 0.05)]),
            (",", vec![]),
            (" \"", vec![]),
            ("rain", vec![]),
            ("\":", vec![]),
            (" true", vec![(" true", 0.9), (" false", 0.1)]),
            ("}", vec![]),
        ];
        let text: String = pieces.iter().map(|(t, _)| *t).collect();
        let tokens: Vec<Value> = pieces
            .iter()
            .map(|(token, top)| {
                let top_json: Vec<Value> = top
                    .iter()
                    .map(|(t, p)| json!({"token": t, "logprob": p.ln()}))
                    .collect();
                let logprob = top.first().map_or(-0.01, |(_, p)| p.ln());
                json!({"token": token, "logprob": logprob, "top_logprobs": top_json})
            })
            .collect();
        Reply::ok(
            &json!({
                "message": {"role": "assistant", "content": text},
                "done": true,
                "logprobs": tokens,
            })
            .to_string(),
        )
    }

    fn fake_reply(with_logprobs: bool, batch_logprobs: bool, body: &str) -> Reply {
        if body.contains("\"format\"") {
            if batch_logprobs && body.contains("\"logprobs\"") {
                return batch_lp_reply();
            }
            return text_reply(r#"{"person_mina":true,"dog":false,"umbrella":false,"rain":true}"#);
        }
        if body.contains("こんにちは") {
            return text_reply("こんにちは");
        }
        let ja = body.contains("はい または いいえ");
        let (text, top): (&str, Vec<(&str, f64)>) = match (answer_for(body), ja) {
            ("yes", false) => ("Yes", vec![("Yes", 0.9), (" yes", 0.05), ("No", 0.03)]),
            ("no", false) => ("No", vec![("No", 0.9), (" no", 0.05), ("Yes", 0.03)]),
            ("yes", true) => ("はい", vec![("はい", 0.85), ("いいえ", 0.1)]),
            ("no", true) => ("いいえ", vec![("いいえ", 0.85), ("はい", 0.1)]),
            ("A", _) => ("A", vec![("A", 0.8), ("B", 0.1), ("C", 0.05)]),
            _ => ("B", vec![("B", 0.8), ("A", 0.1), ("C", 0.05)]),
        };
        if with_logprobs {
            lp_reply(text, &top)
        } else {
            text_reply(text)
        }
    }

    #[tokio::test]
    async fn probe_recommends_batch_logprobs_when_everything_works() {
        let url = serve_with(|_path, body| fake_reply(true, true, body)).await;
        let provider = OllamaProvider::new(&url).unwrap();
        let report = run_probe(&provider, "fake", Some("0.40.17".into())).await;

        assert_eq!(report.warmup_error, None);
        assert_eq!(report.noul.len(), 8);
        assert_eq!(report.choice.len(), 2);

        let s = &report.summary;
        assert!(s.logprobs_supported);
        assert!(s.single_token_decision);
        assert!(s.single_token_decision_ja);
        assert_eq!(s.noul_accuracy, Some(1.0));
        assert_eq!(s.choice_accuracy, Some(1.0));
        assert!(s.batch_ok);
        assert_eq!(s.batch_accuracy, Some(1.0));
        assert_eq!(s.failed_calls, 0);
        assert!(s.min_coverage.unwrap() >= 0.9);
        assert_eq!(s.recommended, "batch-logprobs");
        assert!(s.batch_logprobs_ok);
        assert_eq!(s.batch_logprobs_accuracy, Some(1.0));
        let lp = report.batch_logprobs.as_ref().unwrap();
        assert_eq!(lp.cases[0].value_token.as_deref(), Some(" true"));
        assert_eq!(lp.cases[1].value_token.as_deref(), Some(" false"));
        assert_eq!(report.timing.as_ref().unwrap().parallel_correct, 4);
        let long = report.long_timing.as_ref().unwrap();
        assert!(long.chars > 900);
        assert_eq!(long.sequential.total, 4);
        assert_eq!(long.sequential.correct, 4);
        assert_eq!(long.batch_logprobs.correct, 4);
        assert_eq!(long.sequential.error, None);

        // 画面に渡すJSONの形（camelCase）
        let v = serde_json::to_value(&report).unwrap();
        assert!(v["noul"][0].get("pYes").is_some());
        assert_eq!(v["summary"]["recommended"], json!("batch-logprobs"));
    }

    #[tokio::test]
    async fn probe_recommends_per_question_logprobs_when_batch_logprobs_is_unavailable() {
        let url = serve_with(|_path, body| fake_reply(true, false, body)).await;
        let provider = OllamaProvider::new(&url).unwrap();
        let report = run_probe(&provider, "fake", None).await;

        let s = &report.summary;
        assert!(s.logprobs_supported);
        assert!(s.batch_ok);
        assert!(!s.batch_logprobs_ok);
        assert_eq!(s.recommended, "logprobs");
    }

    #[tokio::test]
    async fn probe_falls_back_to_structured_batch_without_logprobs() {
        let url = serve_with(|_path, body| fake_reply(false, false, body)).await;
        let provider = OllamaProvider::new(&url).unwrap();
        let report = run_probe(&provider, "fake", None).await;

        let s = &report.summary;
        assert!(!s.logprobs_supported);
        assert!(report.noul[0].top.is_empty());
        assert_eq!(report.noul[0].first_token_polarity, None);
        assert!(s.batch_ok);
        assert_eq!(s.recommended, "structured-batch");
        assert!(s.notes.iter().any(|n| n.contains("logprobs")));
    }

    #[tokio::test]
    async fn probe_stops_early_when_the_model_cannot_be_called() {
        let url = serve_with(|_path, _body| Reply::error(404, r#"{"error":"model 'x' not found"}"#)).await;
        let provider = OllamaProvider::new(&url).unwrap();
        let report = run_probe(&provider, "x", None).await;

        assert!(report.warmup_error.as_deref().unwrap_or("").contains("見つかりません"));
        assert!(report.noul.is_empty());
        assert!(report.batch.is_none());
        assert_eq!(report.summary.recommended, "none");
    }

    #[test]
    fn parse_json_answer_accepts_code_fences() {
        let plain = parse_json_answer(r#"{"a":true}"#).unwrap();
        assert_eq!(plain["a"], json!(true));
        let fenced = parse_json_answer("```json\n{\"a\":false}\n```").unwrap();
        assert_eq!(fenced["a"], json!(false));
        assert!(parse_json_answer("はい").is_none());
    }

    #[test]
    fn batch_schema_requires_every_question() {
        let schema = batch_schema();
        let required = schema["required"].as_array().unwrap();
        assert_eq!(required.len(), NOUL_SPECS.len());
        assert_eq!(schema["properties"]["dog"]["type"], json!("boolean"));
        assert_eq!(schema["additionalProperties"], json!(false));
    }
}
