//! AI層で使う、特定のAI実行環境（Ollamaなど）に依存しない型。

use serde::{Deserialize, Serialize};

/// 会話の1メッセージ。role は "system" | "user" | "assistant"。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

impl ChatMessage {
    pub fn new(role: &str, content: impl Into<String>) -> Self {
        Self {
            role: role.to_string(),
            content: content.into(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct ChatRequest {
    pub model: String,
    pub messages: Vec<ChatMessage>,
    /// 1回の処理で扱えるコンテキスト長（トークン）。
    pub num_ctx: u32,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct ChatUsage {
    pub prompt_tokens: Option<u64>,
    pub completion_tokens: Option<u64>,
}

/// ストリーミング応答から取り出した1要素。
#[derive(Debug, Clone, PartialEq)]
pub enum StreamItem {
    Token(String),
    Done(ChatUsage),
}

/// ストリーミングの終わり方。
#[derive(Debug, PartialEq)]
pub enum StreamEnd {
    Completed(ChatUsage),
    Cancelled,
}

/// 実行環境への接続状態。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderStatus {
    pub connected: bool,
    pub version: Option<String>,
    pub base_url: String,
    pub error: Option<String>,
}

/// 利用できるモデル。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub name: String,
    pub size_bytes: Option<u64>,
    pub parameter_size: Option<String>,
    pub family: Option<String>,
    pub quantization: Option<String>,
    pub modified_at: Option<String>,
}

/// AIに渡した（または画面に出した）情報の参照元。元データのIDを必ず持つ。
/// kind: "scene" | "entity" | "relation" | "project"
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceRef {
    pub kind: String,
    pub id: String,
    pub title: String,
}

// ---- 1回で完結する生成（判定エンジン・診断用） ------------------------------

/// ストリームなしで、1回で完結する生成の依頼。
#[derive(Debug, Clone)]
pub struct CompletionRequest {
    pub model: String,
    pub messages: Vec<ChatMessage>,
    pub num_ctx: u32,
    /// 生成する最大トークン数。
    pub max_tokens: u32,
    pub temperature: f32,
    pub seed: Option<i64>,
    /// 出力の形を制約するJSON Schema（構造化出力）。
    pub json_schema: Option<serde_json::Value>,
    /// Some(n) のとき、生成した各トークンの確率と上位n候補を取得する。
    pub top_logprobs: Option<u32>,
}

impl CompletionRequest {
    /// 判定向けの既定値（温度0・シード固定・最大64トークン）。
    pub fn new(model: &str, messages: Vec<ChatMessage>, num_ctx: u32) -> Self {
        Self {
            model: model.to_string(),
            messages,
            num_ctx,
            max_tokens: 64,
            temperature: 0.0,
            seed: Some(0),
            json_schema: None,
            top_logprobs: None,
        }
    }
}

/// トークンの候補1件。logprob は自然対数の確率（0に近いほど確からしい）。
#[derive(Debug, Clone, PartialEq)]
pub struct TokenCandidate {
    pub token: String,
    pub logprob: f64,
}

/// 生成された1トークンと、そのときの上位候補。
#[derive(Debug, Clone, PartialEq)]
pub struct TokenLogprob {
    pub token: String,
    pub logprob: f64,
    pub top: Vec<TokenCandidate>,
}

/// 1回完結の生成の結果。
#[derive(Debug, Clone, PartialEq)]
pub struct Completion {
    pub text: String,
    /// logprobs を依頼し、実際に応答に含まれていたか。
    pub logprobs_present: bool,
    /// logprobs を依頼して拒否された場合の、Ollamaのエラー文。
    pub logprobs_error: Option<String>,
    pub tokens: Vec<TokenLogprob>,
    /// 思考の無効化（think:false）が受け付けられたか。
    pub thinking_control: bool,
    /// 応答に含まれていた思考テキストの文字数（無効化したのに出る場合の検出用）。
    pub thinking_chars: usize,
    pub elapsed_ms: u64,
    /// モデルの読み込みにかかった時間（初回のみ大きい）。
    pub load_ms: Option<u64>,
    /// Ollamaが報告する、入力（プロンプト）の処理トークン数と時間。
    /// 前の呼び出しと先頭が同じだとキャッシュが効き、トークン数も時間も少なくなる。
    pub prompt_tokens: Option<u64>,
    pub prompt_eval_ms: Option<u64>,
    /// 出力のトークン数と、生成にかかった時間。
    pub output_tokens: Option<u64>,
    pub eval_ms: Option<u64>,
}
