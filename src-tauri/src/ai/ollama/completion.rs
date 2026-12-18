//! Ollama への「1回で完結する生成」（ストリームなし）。判定エンジンと診断で使う。
//! logprobs・思考の無効化・構造化出力は、モデルやOllamaのバージョンによって対応が違う。
//! 受け付けられなかった場合は、その機能を外してやり直し、わかった事実を結果に残す。

use std::time::Instant;

use serde_json::{json, Value};

use super::{friendly_error, map_reqwest, parse_error_body, OllamaProvider};
use crate::ai::types::{Completion, CompletionRequest, TokenCandidate, TokenLogprob};
use crate::error::{AppError, AppResult};

impl OllamaProvider {
    /// 1回で完結する生成。`think:false` や `logprobs` を拒否された場合は、その指定を外して再試行する
    /// （結果の `thinking_control` / `logprobs_error` に記録される）。それ以外のエラーはそのまま返す。
    pub async fn complete(&self, req: &CompletionRequest) -> AppResult<Completion> {
        let mut think_off = true;
        let mut want_logprobs = req.top_logprobs.is_some();
        let mut logprobs_error: Option<String> = None;

        // 機能を1つずつ外してやり直す（思考→logprobs の順。最大3回の試行）
        for _ in 0..3 {
            let body = build_body(req, think_off, want_logprobs);
            let started = Instant::now();
            match self.post_chat(&body).await {
                Ok(value) => {
                    let mut completion = parse_completion(&value, want_logprobs)?;
                    completion.thinking_control = think_off;
                    completion.logprobs_error = logprobs_error.clone();
                    completion.elapsed_ms = started.elapsed().as_millis() as u64;
                    return Ok(completion);
                }
                Err(AppError::Ai(message)) => {
                    let lower = message.to_lowercase();
                    if think_off && lower.contains("think") {
                        think_off = false;
                    } else if want_logprobs && lower.contains("logprob") {
                        want_logprobs = false;
                        logprobs_error = Some(message);
                    } else {
                        return Err(AppError::Ai(message));
                    }
                }
                Err(other) => return Err(other),
            }
        }
        Err(AppError::Ai("AIが要求を受け付けませんでした。".into()))
    }

    async fn post_chat(&self, body: &Value) -> AppResult<Value> {
        let resp = self
            .client
            .post(self.url("/api/chat"))
            .timeout(self.idle_timeout)
            .json(body)
            .send()
            .await
            .map_err(|e| AppError::Ai(map_reqwest(&e)))?;
        if !resp.status().is_success() {
            let status = resp.status().as_u16();
            let text = resp.text().await.unwrap_or_default();
            return Err(AppError::Ai(parse_error_body(status, &text)));
        }
        resp.json::<Value>()
            .await
            .map_err(|e| AppError::Ai(format!("AIからの応答を解釈できませんでした: {e}")))
    }
}

fn build_body(req: &CompletionRequest, think_off: bool, logprobs: bool) -> Value {
    let mut options = json!({
        "num_ctx": req.num_ctx,
        "num_predict": req.max_tokens,
        "temperature": req.temperature,
    });
    if let Some(seed) = req.seed {
        options["seed"] = json!(seed);
    }
    let mut body = json!({
        "model": req.model,
        "messages": req.messages,
        "stream": false,
        "options": options,
    });
    if think_off {
        body["think"] = json!(false);
    }
    if let Some(schema) = &req.json_schema {
        body["format"] = schema.clone();
    }
    if logprobs {
        if let Some(n) = req.top_logprobs {
            body["logprobs"] = json!(true);
            body["top_logprobs"] = json!(n);
        }
    }
    body
}

/// 応答JSONを Completion にする。logprobs は応答の直下、または message の中のどちらにあっても読む。
fn parse_completion(v: &Value, asked_logprobs: bool) -> AppResult<Completion> {
    if let Some(err) = v.get("error").and_then(Value::as_str) {
        return Err(AppError::Ai(friendly_error(err)));
    }
    let text = v
        .pointer("/message/content")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let thinking_chars = v
        .pointer("/message/thinking")
        .and_then(Value::as_str)
        .map(|s| s.chars().count())
        .unwrap_or(0);
    let raw = v.get("logprobs").or_else(|| v.pointer("/message/logprobs"));
    let tokens = raw.and_then(parse_logprobs).unwrap_or_default();
    let present = asked_logprobs && !tokens.is_empty();
    Ok(Completion {
        text,
        logprobs_present: present,
        logprobs_error: None,
        tokens,
        thinking_control: true,
        thinking_chars,
        elapsed_ms: 0,
        load_ms: ns_to_ms(v.get("load_duration")),
        prompt_tokens: v.get("prompt_eval_count").and_then(Value::as_u64),
        prompt_eval_ms: ns_to_ms(v.get("prompt_eval_duration")),
        output_tokens: v.get("eval_count").and_then(Value::as_u64),
        eval_ms: ns_to_ms(v.get("eval_duration")),
    })
}

fn ns_to_ms(v: Option<&Value>) -> Option<u64> {
    v.and_then(Value::as_u64).map(|ns| ns / 1_000_000)
}

fn parse_logprobs(v: &Value) -> Option<Vec<TokenLogprob>> {
    let list = v.as_array()?;
    Some(
        list.iter()
            .filter_map(|t| {
                let token = t.get("token")?.as_str()?.to_string();
                let logprob = t.get("logprob")?.as_f64()?;
                let top = t
                    .get("top_logprobs")
                    .and_then(Value::as_array)
                    .map(|c| c.iter().filter_map(parse_candidate).collect())
                    .unwrap_or_default();
                Some(TokenLogprob { token, logprob, top })
            })
            .collect(),
    )
}

fn parse_candidate(c: &Value) -> Option<TokenCandidate> {
    Some(TokenCandidate {
        token: c.get("token")?.as_str()?.to_string(),
        logprob: c.get("logprob")?.as_f64()?,
    })
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::*;
    use crate::ai::ollama::test_server::{serve_with, Reply};
    use crate::ai::types::ChatMessage;

    const LOGPROBS_REPLY: &str = r#"{"message":{"role":"assistant","content":"Yes"},"done":true,"load_duration":5000000,"logprobs":[{"token":"Yes","logprob":-0.1,"top_logprobs":[{"token":"Yes","logprob":-0.1},{"token":"No","logprob":-2.5}]}]}"#;
    const PLAIN_REPLY: &str = r#"{"message":{"role":"assistant","content":"Yes"},"done":true}"#;

    fn request() -> CompletionRequest {
        let mut r = CompletionRequest::new("m", vec![ChatMessage::new("user", "q")], 4096);
        r.top_logprobs = Some(5);
        r
    }

    #[test]
    fn build_body_includes_the_requested_features() {
        let mut req = request();
        req.json_schema = Some(json!({"type": "object"}));
        let body = build_body(&req, true, true);
        assert_eq!(body["stream"], json!(false));
        assert_eq!(body["think"], json!(false));
        assert_eq!(body["logprobs"], json!(true));
        assert_eq!(body["top_logprobs"], json!(5));
        assert_eq!(body["format"], json!({"type": "object"}));
        assert_eq!(body["options"]["num_predict"], json!(64));
        assert_eq!(body["options"]["seed"], json!(0));

        let plain = build_body(&req, false, false);
        assert!(plain.get("think").is_none());
        assert!(plain.get("logprobs").is_none());
        assert!(plain.get("top_logprobs").is_none());
    }

    #[test]
    fn parse_completion_reads_text_tokens_and_load_time() {
        let v: Value = serde_json::from_str(LOGPROBS_REPLY).unwrap();
        let c = parse_completion(&v, true).unwrap();
        assert_eq!(c.text, "Yes");
        assert!(c.logprobs_present);
        assert_eq!(c.tokens.len(), 1);
        assert_eq!(c.tokens[0].top[1].token, "No");
        assert_eq!(c.load_ms, Some(5));
    }

    #[test]
    fn parse_completion_reads_prompt_and_generation_usage() {
        let v: Value = serde_json::from_str(
            r#"{"message":{"content":"Yes"},"done":true,"prompt_eval_count":120,"prompt_eval_duration":800000000,"eval_count":2,"eval_duration":50000000}"#,
        )
        .unwrap();
        let c = parse_completion(&v, false).unwrap();
        assert_eq!(c.prompt_tokens, Some(120));
        assert_eq!(c.prompt_eval_ms, Some(800));
        assert_eq!(c.output_tokens, Some(2));
        assert_eq!(c.eval_ms, Some(50));

        let none: Value = serde_json::from_str(PLAIN_REPLY).unwrap();
        assert_eq!(parse_completion(&none, false).unwrap().prompt_tokens, None);
    }

    #[test]
    fn parse_completion_accepts_logprobs_inside_message() {
        let v: Value = serde_json::from_str(
            r#"{"message":{"content":"No","logprobs":[{"token":"No","logprob":-0.2}]},"done":true}"#,
        )
        .unwrap();
        let c = parse_completion(&v, true).unwrap();
        assert!(c.logprobs_present);
        assert!(c.tokens[0].top.is_empty()); // 候補が無くても読める
    }

    #[test]
    fn parse_completion_without_logprobs_reports_absence() {
        let v: Value = serde_json::from_str(PLAIN_REPLY).unwrap();
        let c = parse_completion(&v, true).unwrap();
        assert!(!c.logprobs_present);
        assert!(c.tokens.is_empty());
    }

    #[test]
    fn parse_completion_counts_thinking_text_and_rejects_error_field() {
        let v: Value = serde_json::from_str(
            r#"{"message":{"content":"Yes","thinking":"考え中"},"done":true}"#,
        )
        .unwrap();
        assert_eq!(parse_completion(&v, false).unwrap().thinking_chars, 3);

        let e: Value = serde_json::from_str(r#"{"error":"model 'x' not found"}"#).unwrap();
        assert!(matches!(parse_completion(&e, false), Err(AppError::Ai(m)) if m.contains("見つかりません")));
    }

    #[tokio::test]
    async fn complete_sends_features_and_parses_logprobs() {
        let bodies = Arc::new(Mutex::new(Vec::<String>::new()));
        let seen = bodies.clone();
        let url = serve_with(move |_path, body| {
            seen.lock().unwrap().push(body.to_string());
            Reply::ok(LOGPROBS_REPLY)
        })
        .await;

        let c = OllamaProvider::new(&url).unwrap().complete(&request()).await.unwrap();
        assert_eq!(c.text, "Yes");
        assert!(c.logprobs_present);
        assert!(c.thinking_control);
        assert_eq!(c.logprobs_error, None);

        let sent = bodies.lock().unwrap();
        assert_eq!(sent.len(), 1);
        assert!(sent[0].contains("\"think\":false"));
        assert!(sent[0].contains("\"logprobs\":true"));
    }

    #[tokio::test]
    async fn complete_retries_without_think_when_the_model_rejects_it() {
        let count = Arc::new(Mutex::new(0usize));
        let counter = count.clone();
        let url = serve_with(move |_path, body| {
            *counter.lock().unwrap() += 1;
            if body.contains("\"think\"") {
                Reply::error(400, r#"{"error":"\"m\" does not support thinking"}"#)
            } else {
                Reply::ok(PLAIN_REPLY)
            }
        })
        .await;

        let c = OllamaProvider::new(&url).unwrap().complete(&request()).await.unwrap();
        assert!(!c.thinking_control);
        assert_eq!(c.text, "Yes");
        assert_eq!(*count.lock().unwrap(), 2);
    }

    #[tokio::test]
    async fn complete_retries_without_logprobs_and_records_the_reason() {
        let count = Arc::new(Mutex::new(0usize));
        let counter = count.clone();
        let url = serve_with(move |_path, body| {
            *counter.lock().unwrap() += 1;
            if body.contains("\"logprobs\"") {
                Reply::error(400, r#"{"error":"this model does not support logprobs"}"#)
            } else {
                Reply::ok(PLAIN_REPLY)
            }
        })
        .await;

        let c = OllamaProvider::new(&url).unwrap().complete(&request()).await.unwrap();
        assert!(!c.logprobs_present);
        assert!(c.thinking_control);
        assert!(c.logprobs_error.as_deref().unwrap_or("").contains("logprobs"));
        assert_eq!(*count.lock().unwrap(), 2);
    }

    #[tokio::test]
    async fn complete_does_not_retry_unrelated_errors() {
        let count = Arc::new(Mutex::new(0usize));
        let counter = count.clone();
        let url = serve_with(move |_path, _body| {
            *counter.lock().unwrap() += 1;
            Reply::error(404, r#"{"error":"model 'm' not found"}"#)
        })
        .await;

        let err = OllamaProvider::new(&url).unwrap().complete(&request()).await.unwrap_err();
        assert!(matches!(&err, AppError::Ai(m) if m.contains("見つかりません")));
        assert_eq!(*count.lock().unwrap(), 1);
    }

    #[tokio::test]
    async fn complete_reports_a_response_body_that_is_not_json() {
        for body in ["これはJSONではありません", ""] {
            let url = serve_with(move |_path, _body| Reply::ok(body)).await;
            let err = OllamaProvider::new(&url).unwrap().complete(&request()).await.unwrap_err();
            assert!(
                matches!(&err, AppError::Ai(m) if m.contains("解釈できませんでした")),
                "{body:?}: {err}"
            );
        }
    }

    #[tokio::test]
    async fn complete_reports_an_html_error_page_without_retrying() {
        let count = Arc::new(Mutex::new(0usize));
        let counter = count.clone();
        let url = serve_with(move |_path, _body| {
            *counter.lock().unwrap() += 1;
            Reply::error(500, "<html><body>Internal Server Error</body></html>")
        })
        .await;

        let err = OllamaProvider::new(&url).unwrap().complete(&request()).await.unwrap_err();
        assert!(matches!(&err, AppError::Ai(m) if m.contains("HTTP 500") && m.contains("Internal Server Error")), "{err}");
        assert_eq!(*count.lock().unwrap(), 1);
    }

    #[tokio::test]
    async fn complete_returns_empty_text_for_a_json_object_without_a_message() {
        // 応答の形が想定と違う場合は空のテキストとして返る（呼び出し側で無効な結果として扱う）
        let url = serve_with(|_path, _body| Reply::ok("{}")).await;

        let c = OllamaProvider::new(&url).unwrap().complete(&request()).await.unwrap();
        assert_eq!(c.text, "");
        assert!(!c.logprobs_present);
        assert!(c.tokens.is_empty());
    }
}
