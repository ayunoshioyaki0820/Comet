//! OpenAI互換API（`/chat/completions` と `/models`）との通信。
//! OpenAI・OpenRouter・Groq・LM Studio・llama.cpp のサーバーなど、多くのサービスが話せる共通の形。
//! この接続先固有の処理（URL・JSONの形・エラー文）はこのファイルに閉じ込め、
//! 呼び出し側は types.rs の中立的な型だけを扱う。
//!
//! APIキーは `Authorization: Bearer` で送る。キーをログやエラー文に出さない。

use std::time::{Duration, Instant};

use futures_util::StreamExt;
use reqwest::Method;
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

use super::ollama::LineBuffer;
use super::settings::is_local_url;
use super::types::{
    ChatRequest, ChatUsage, Completion, CompletionRequest, ModelInfo, ProviderStatus, StreamEnd,
};
use crate::error::{AppError, AppResult};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const QUICK_TIMEOUT: Duration = Duration::from_secs(10);
/// 最初の応答と、生成中に次のデータが来るまでの、それぞれ待つ最長時間。1回完結の生成では、全体を待つ最長時間。
const IDLE_TIMEOUT: Duration = Duration::from_secs(180);

pub struct OpenAiProvider {
    client: reqwest::Client,
    base_url: String,
    api_key: Option<String>,
    /// 通常は `IDLE_TIMEOUT`。テストでは短くできる。
    idle_timeout: Duration,
}

impl OpenAiProvider {
    /// `base_url` は `https://api.openai.com/v1` のような、`/chat/completions` の手前までのURL。
    /// このPC内の接続先（LM Studioなど）には、システムのプロキシを使わない。
    pub fn new(base_url: &str, api_key: Option<String>) -> AppResult<Self> {
        let mut builder = reqwest::Client::builder().connect_timeout(CONNECT_TIMEOUT);
        if is_local_url(base_url) {
            builder = builder.no_proxy();
        }
        let client = builder
            .build()
            .map_err(|e| AppError::Ai(format!("通信の準備に失敗しました: {e}")))?;
        Ok(Self {
            client,
            base_url: base_url.trim_end_matches('/').to_string(),
            api_key: api_key.filter(|k| !k.trim().is_empty()),
            idle_timeout: IDLE_TIMEOUT,
        })
    }

    #[cfg(test)]
    fn with_idle_timeout(mut self, timeout: Duration) -> Self {
        self.idle_timeout = timeout;
        self
    }

    fn request(&self, method: Method, path: &str) -> reqwest::RequestBuilder {
        let builder = self.client.request(method, format!("{}{}", self.base_url, path));
        match &self.api_key {
            Some(key) => builder.bearer_auth(key),
            None => builder,
        }
    }

    /// 接続状態を確認する（`/models` を呼べるか）。失敗しても Err にはせず、理由を返す。
    pub async fn status(&self) -> ProviderStatus {
        let result = self.request(Method::GET, "/models").timeout(QUICK_TIMEOUT).send().await;
        let (connected, error) = match result {
            Ok(resp) if resp.status().is_success() => (true, None),
            Ok(resp) => {
                let status = resp.status().as_u16();
                let text = resp.text().await.unwrap_or_default();
                (false, Some(parse_error_body(status, &text)))
            }
            Err(e) => (false, Some(map_reqwest(&e))),
        };
        ProviderStatus {
            connected,
            version: None,
            base_url: self.base_url.clone(),
            error,
        }
    }

    /// 使えるモデルの一覧（名前順）。埋め込み・音声・画像生成など、会話に使えないモデルは除く。
    pub async fn list_models(&self) -> AppResult<Vec<ModelInfo>> {
        let resp = self
            .request(Method::GET, "/models")
            .timeout(QUICK_TIMEOUT)
            .send()
            .await
            .map_err(|e| AppError::Ai(map_reqwest(&e)))?;
        if !resp.status().is_success() {
            let status = resp.status().as_u16();
            let text = resp.text().await.unwrap_or_default();
            return Err(AppError::Ai(parse_error_body(status, &text)));
        }
        let value: Value = resp
            .json()
            .await
            .map_err(|e| AppError::Ai(format!("モデル一覧を解釈できませんでした: {e}")))?;

        let mut names: Vec<String> = value
            .get("data")
            .and_then(Value::as_array)
            .map(|list| {
                list.iter()
                    .filter_map(|m| m.get("id").and_then(Value::as_str).map(String::from))
                    .collect()
            })
            .unwrap_or_default();
        // 絞り込みですべて消えてしまうときは、絞り込まずに出す（名前の付け方が特殊な接続先のため）
        let chat_only: Vec<String> = names.iter().filter(|n| is_chat_candidate(n)).cloned().collect();
        if !chat_only.is_empty() {
            names = chat_only;
        }
        names.sort();
        names.dedup();
        Ok(names
            .into_iter()
            .map(|name| ModelInfo {
                name,
                size_bytes: None,
                parameter_size: None,
                family: None,
                quantization: None,
                modified_at: None,
            })
            .collect())
    }

    /// 会話を生成し、トークンが届くたびに `on_token` を呼ぶ。
    /// `cancel` が呼ばれたら、そこで止めて `Cancelled` を返す（それまでに届いた分は `on_token` に渡し済み）。
    pub async fn chat_stream<F>(
        &self,
        req: &ChatRequest,
        cancel: &CancellationToken,
        mut on_token: F,
    ) -> AppResult<StreamEnd>
    where
        F: FnMut(&str),
    {
        let body = json!({
            "model": req.model,
            "messages": req.messages,
            "stream": true,
            "stream_options": { "include_usage": true },
        });
        let send = self.request(Method::POST, "/chat/completions").json(&body).send();
        let resp = tokio::select! {
            _ = cancel.cancelled() => return Ok(StreamEnd::Cancelled),
            r = tokio::time::timeout(self.idle_timeout, send) => match r {
                Ok(r) => r.map_err(|e| AppError::Ai(map_reqwest(&e)))?,
                Err(_) => {
                    return Err(AppError::Ai(
                        "AIが応答を始めるまでに一定時間かかりました。接続先やモデルの状態を確認してください。".into(),
                    ))
                }
            },
        };

        if !resp.status().is_success() {
            let status = resp.status().as_u16();
            let text = resp.text().await.unwrap_or_default();
            return Err(AppError::Ai(parse_error_body(status, &text)));
        }

        let mut stream = Box::pin(resp.bytes_stream());
        let mut buffer = LineBuffer::default();
        let mut state = StreamState::default();

        loop {
            let next = tokio::select! {
                _ = cancel.cancelled() => return Ok(StreamEnd::Cancelled),
                r = tokio::time::timeout(self.idle_timeout, stream.next()) => r,
            };
            let chunk = match next {
                Err(_) => {
                    return Err(AppError::Ai(
                        "AIからの応答が一定時間ありませんでした。接続先の状態を確認してください。".into(),
                    ))
                }
                Ok(None) => break,
                Ok(Some(Err(e))) => return Err(AppError::Ai(map_reqwest(&e))),
                Ok(Some(Ok(bytes))) => bytes,
            };
            for line in buffer.push(&chunk) {
                handle_line(&line, &mut on_token, &mut state)?;
            }
        }
        if let Some(line) = buffer.finish() {
            handle_line(&line, &mut on_token, &mut state)?;
        }

        if state.finished {
            Ok(StreamEnd::Completed(state.usage))
        } else {
            Err(AppError::Ai(
                "AIの応答が途中で終了しました。接続先やモデルの状態を確認してください。".into(),
            ))
        }
    }

    /// ストリームなしで、1回で完結する生成（アイデア展開などで使う）。
    ///
    /// 接続先によって対応が違う指定（JSONでの出力・温度）は、まず付けて送り、
    /// 「受け付けられない」（HTTP 400）と返されたら、外して再送する。
    /// 出力の形そのものは、依頼文（JSONで出すよう指示）と、受け取り側の検証で担保する。
    pub async fn complete(&self, req: &CompletionRequest) -> AppResult<Completion> {
        let started = Instant::now();
        let mut attempts: Vec<(bool, bool)> = Vec::new();
        for attempt in [(req.json_schema.is_some(), true), (false, true), (false, false)] {
            if !attempts.contains(&attempt) {
                attempts.push(attempt);
            }
        }

        let mut last_rejection: Option<String> = None;
        for (use_json_format, use_temperature) in attempts {
            let mut body = json!({
                "model": req.model,
                "messages": req.messages,
                "stream": false,
            });
            if use_json_format {
                body["response_format"] = json!({ "type": "json_object" });
            }
            if use_temperature {
                body["temperature"] = json!(req.temperature);
            }

            let resp = self
                .request(Method::POST, "/chat/completions")
                .json(&body)
                .timeout(self.idle_timeout)
                .send()
                .await
                .map_err(|e| AppError::Ai(map_reqwest(&e)))?;
            let status = resp.status().as_u16();
            let text = resp.text().await.map_err(|e| AppError::Ai(map_reqwest(&e)))?;

            if (200..300).contains(&status) {
                return parse_completion(&text, started.elapsed());
            }
            if status == 400 {
                last_rejection = Some(parse_error_body(status, &text));
                continue;
            }
            return Err(AppError::Ai(parse_error_body(status, &text)));
        }
        Err(AppError::Ai(last_rejection.unwrap_or_else(|| {
            "接続先が依頼を受け付けませんでした。モデル名と設定を確認してください。".into()
        })))
    }
}

/// ストリームの途中経過。
#[derive(Default)]
struct StreamState {
    usage: ChatUsage,
    /// 終了の合図（`[DONE]` または `finish_reason`）を受け取ったか。
    finished: bool,
}

/// ストリーム（Server-Sent Events）の1行を解釈する。`data:` の行だけを見る。
fn handle_line<F: FnMut(&str)>(line: &str, on_token: &mut F, state: &mut StreamState) -> AppResult<()> {
    let Some(data) = line.strip_prefix("data:") else {
        return Ok(()); // コメント行（": keep-alive"）や event: の行
    };
    let data = data.trim();
    if data.is_empty() {
        return Ok(());
    }
    if data == "[DONE]" {
        state.finished = true;
        return Ok(());
    }

    let v: Value = serde_json::from_str(data)
        .map_err(|e| AppError::Ai(format!("AIからの応答を解釈できませんでした: {e}")))?;
    if let Some(err) = v.get("error") {
        return Err(AppError::Ai(friendly_error(&error_text(err))));
    }

    if let Some(choice) = v.pointer("/choices/0") {
        if let Some(text) = choice.pointer("/delta/content").and_then(Value::as_str) {
            if !text.is_empty() {
                on_token(text);
            }
        }
        if choice.get("finish_reason").map(|f| !f.is_null()).unwrap_or(false) {
            state.finished = true;
        }
    }
    if let Some(usage) = v.get("usage").filter(|u| u.is_object()) {
        state.usage = ChatUsage {
            prompt_tokens: usage.get("prompt_tokens").and_then(Value::as_u64),
            completion_tokens: usage.get("completion_tokens").and_then(Value::as_u64),
        };
    }
    Ok(())
}

/// ストリームなしの応答を、中立的な `Completion` にする。
fn parse_completion(text: &str, elapsed: Duration) -> AppResult<Completion> {
    let v: Value = serde_json::from_str(text)
        .map_err(|e| AppError::Ai(format!("AIからの応答を解釈できませんでした: {e}")))?;
    if let Some(err) = v.get("error") {
        return Err(AppError::Ai(friendly_error(&error_text(err))));
    }
    let content = v
        .pointer("/choices/0/message/content")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    Ok(Completion {
        text: content,
        logprobs_present: false,
        logprobs_error: None,
        tokens: Vec::new(),
        thinking_control: false,
        thinking_chars: 0,
        elapsed_ms: elapsed.as_millis() as u64,
        load_ms: None,
        prompt_tokens: v.pointer("/usage/prompt_tokens").and_then(Value::as_u64),
        prompt_eval_ms: None,
        output_tokens: v.pointer("/usage/completion_tokens").and_then(Value::as_u64),
        eval_ms: None,
    })
}

/// 会話に使えそうなモデルか。埋め込み・音声・画像生成・モデレーションなどの名前を含むものは除く。
fn is_chat_candidate(id: &str) -> bool {
    const EXCLUDED: [&str; 10] = [
        "embed",
        "whisper",
        "tts",
        "dall-e",
        "moderation",
        "davinci",
        "babbage",
        "image",
        "transcribe",
        "realtime",
    ];
    let lower = id.to_lowercase();
    !EXCLUDED.iter().any(|word| lower.contains(word))
}

/// エラー部分（`{"message": "..."}` または文字列）から、表示用の文を取り出す。
fn error_text(err: &Value) -> String {
    err.get("message")
        .and_then(Value::as_str)
        .or_else(|| err.as_str())
        .unwrap_or("不明なエラー")
        .to_string()
}

/// 接続先のエラー文を、対処がわかる日本語にする（元の文も添える）。
fn friendly_error(raw: &str) -> String {
    let lower = raw.to_lowercase();
    if lower.contains("api key") || lower.contains("authentication") || lower.contains("unauthorized") {
        format!("APIキーが正しくないか、設定されていません。AIタブの設定でAPIキーを確認してください。（{raw}）")
    } else if lower.contains("quota") || lower.contains("billing") || lower.contains("insufficient") || lower.contains("credit") {
        format!("利用上限や残高の不足の可能性があります。接続先の利用状況・支払い設定を確認してください。（{raw}）")
    } else if lower.contains("rate limit") || lower.contains("too many requests") {
        format!("リクエストの回数制限に達しました。しばらく待ってから、もう一度試してください。（{raw}）")
    } else if lower.contains("context length") || lower.contains("maximum context") || lower.contains("too long") {
        format!("入力が長すぎます。AIタブの設定でコンテキスト長を小さくするか、より長い入力に対応したモデルを選んでください。（{raw}）")
    } else if lower.contains("model") && (lower.contains("not found") || lower.contains("does not exist")) {
        format!("モデルが見つかりません。モデルを選び直してください。（{raw}）")
    } else {
        raw.to_string()
    }
}

fn with_detail(base: &str, detail: Option<&str>) -> String {
    match detail {
        Some(d) => format!("{base}（{d}）"),
        None => base.to_string(),
    }
}

/// HTTPエラー時の本文（`{"error": {"message": "..."}}` が多い）から表示用の文を作る。
fn parse_error_body(status: u16, body: &str) -> String {
    let detail = serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|v| v.get("error").map(error_text))
        .filter(|s| !s.is_empty());
    let detail = detail.as_deref();
    match status {
        401 => with_detail(
            "APIキーが正しくないか、設定されていません。AIタブの設定でAPIキーを確認してください。",
            detail,
        ),
        403 => with_detail(
            "このAPIキーでは使えません。権限・利用できる地域・契約を確認してください。",
            detail,
        ),
        404 => with_detail(
            "接続先のURLまたはモデル名が見つかりません。URLの末尾（例：/v1）とモデル名を確認してください。",
            detail,
        ),
        429 => with_detail(
            "利用上限、またはリクエストの回数制限に達しました。しばらく待つか、接続先の利用状況を確認してください。",
            detail,
        ),
        500..=599 => with_detail(
            &format!("接続先のサービスがエラーを返しました（HTTP {status}）。時間をおいて、もう一度試してください。"),
            detail,
        ),
        _ => match detail {
            Some(d) => friendly_error(d),
            None => {
                let trimmed = body.trim();
                if trimmed.is_empty() {
                    format!("接続先がHTTP {status}を返しました。")
                } else {
                    let short: String = trimmed.chars().take(200).collect();
                    format!("接続先がHTTP {status}を返しました：{short}")
                }
            }
        },
    }
}

fn map_reqwest(e: &reqwest::Error) -> String {
    if e.is_connect() {
        "接続先に接続できません。接続先のURLと、ネットワーク接続を確認してください。".into()
    } else if e.is_timeout() {
        "接続先への接続がタイムアウトしました。".into()
    } else {
        format!("接続先との通信に失敗しました: {e}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::types::ChatMessage;
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};

    // ---- 行の解釈・エラー文 -----------------------------------------------

    fn run_lines(lines: &[&str]) -> (Vec<String>, AppResult<StreamState>) {
        let mut tokens: Vec<String> = Vec::new();
        let mut state = StreamState::default();
        for line in lines {
            let result = handle_line(line, &mut |t: &str| tokens.push(t.to_string()), &mut state);
            if let Err(e) = result {
                return (tokens, Err(e));
            }
        }
        (tokens, Ok(state))
    }

    #[test]
    fn handle_line_collects_tokens_usage_and_the_end() {
        let (tokens, state) = run_lines(&[
            r#"data: {"choices":[{"delta":{"role":"assistant","content":"こん"},"finish_reason":null}]}"#,
            r#"data: {"choices":[{"delta":{"content":"にちは"},"finish_reason":null}]}"#,
            r#"data: {"choices":[{"delta":{},"finish_reason":"stop"}]}"#,
            r#"data: {"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":3}}"#,
            "data: [DONE]",
        ]);
        let state = state.unwrap();
        assert_eq!(tokens.concat(), "こんにちは");
        assert!(state.finished);
        assert_eq!(state.usage, ChatUsage { prompt_tokens: Some(12), completion_tokens: Some(3) });
    }

    #[test]
    fn handle_line_ignores_comments_events_blank_data_and_unknown_fields() {
        let (tokens, state) = run_lines(&[
            ": keep-alive",
            "event: message",
            "data:",
            r#"data: {"choices":[{"delta":{"reasoning_content":"考え中"}}]}"#,
            r#"data: {"id":"x","object":"chat.completion.chunk"}"#,
        ]);
        let state = state.unwrap();
        assert!(tokens.is_empty());
        assert!(!state.finished);
    }

    #[test]
    fn handle_line_accepts_data_without_a_space_and_reports_errors() {
        let (tokens, _) = run_lines(&[r#"data:{"choices":[{"delta":{"content":"a"}}]}"#]);
        assert_eq!(tokens, ["a"]);

        let (_, result) = run_lines(&[r#"data: {"error":{"message":"Incorrect API key provided","type":"invalid_request_error"}}"#]);
        let err = result.err().expect("エラー行は Err になる");
        assert!(matches!(&err, AppError::Ai(m) if m.contains("APIキー")));

        let (_, result) = run_lines(&["data: not json"]);
        assert!(matches!(result.err(), Some(AppError::Ai(_))));
    }

    #[test]
    fn error_bodies_become_actionable_messages() {
        let body = r#"{"error":{"message":"Incorrect API key provided: sk-***"}}"#;
        let m401 = parse_error_body(401, body);
        assert!(m401.contains("APIキー") && m401.contains("sk-***"));
        assert!(parse_error_body(403, "").contains("権限"));
        assert!(parse_error_body(404, "").contains("モデル名"));
        assert!(parse_error_body(429, r#"{"error":{"message":"Rate limit reached"}}"#).contains("回数制限"));
        assert!(parse_error_body(503, "").contains("HTTP 503"));
        // その他は、本文の説明を日本語の案内にする
        assert!(parse_error_body(400, r#"{"error":{"message":"This model's maximum context length is 8192 tokens"}}"#)
            .contains("コンテキスト長"));
        assert!(parse_error_body(400, "").contains("HTTP 400"));
        assert!(parse_error_body(418, "I'm a teapot").contains("teapot"));
    }

    #[test]
    fn error_text_accepts_object_or_string() {
        assert_eq!(error_text(&json!({"message": "a"})), "a");
        assert_eq!(error_text(&json!("b")), "b");
        assert_eq!(error_text(&json!({})), "不明なエラー");
    }

    #[test]
    fn non_chat_models_are_filtered_out_of_the_candidates() {
        for ok in ["gpt-4o", "gpt-4o-mini", "claude-3-5-sonnet", "llama-3.1-70b-instruct", "gemini-2.0-flash"] {
            assert!(is_chat_candidate(ok), "{ok}");
        }
        for ng in ["text-embedding-3-small", "whisper-1", "tts-1", "dall-e-3", "omni-moderation-latest", "davinci-002", "gpt-image-1"] {
            assert!(!is_chat_candidate(ng), "{ng}");
        }
    }

    #[test]
    fn parse_completion_extracts_text_and_usage() {
        let body = r#"{"choices":[{"message":{"role":"assistant","content":"{\"ideas\":[]}"}}],"usage":{"prompt_tokens":10,"completion_tokens":4}}"#;
        let c = parse_completion(body, Duration::from_millis(1500)).unwrap();
        assert_eq!(c.text, "{\"ideas\":[]}");
        assert_eq!(c.prompt_tokens, Some(10));
        assert_eq!(c.output_tokens, Some(4));
        assert_eq!(c.elapsed_ms, 1500);
        assert!(!c.logprobs_present && c.tokens.is_empty());

        assert!(parse_completion("not json", Duration::ZERO).is_err());
        assert!(matches!(
            parse_completion(r#"{"error":{"message":"quota exceeded"}}"#, Duration::ZERO),
            Err(AppError::Ai(m)) if m.contains("利用上限")
        ));
    }

    // ---- 疑似サーバーを使った通信テスト --------------------------------

    fn http_json(status_line: &str, body: &str) -> Vec<u8> {
        format!(
            "HTTP/1.1 {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            status_line,
            body.len(),
            body
        )
        .into_bytes()
    }

    fn sse_response(body: &str) -> Vec<u8> {
        let mut v = b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n".to_vec();
        v.extend_from_slice(format!("{:x}\r\n", body.len()).as_bytes());
        v.extend_from_slice(body.as_bytes());
        v.extend_from_slice(b"\r\n0\r\n\r\n");
        v
    }

    /// リクエスト全体（見出しと本文）を読む。
    async fn read_request(sock: &mut TcpStream) -> String {
        let mut data = Vec::new();
        let mut buf = [0u8; 4096];
        loop {
            let n = sock.read(&mut buf).await.unwrap();
            if n == 0 {
                break;
            }
            data.extend_from_slice(&buf[..n]);
            if let Some(pos) = data.windows(4).position(|w| w == b"\r\n\r\n") {
                let headers = String::from_utf8_lossy(&data[..pos]).to_lowercase();
                let len = headers
                    .lines()
                    .find_map(|l| l.strip_prefix("content-length:"))
                    .and_then(|v| v.trim().parse::<usize>().ok())
                    .unwrap_or(0);
                if data.len() >= pos + 4 + len {
                    break;
                }
            }
        }
        String::from_utf8_lossy(&data).to_string()
    }

    /// 接続を順に受け、1接続につき1つずつ返事を返す。受け取ったリクエスト全体を記録する。
    async fn serve_sequence(replies: Vec<Vec<u8>>) -> (String, Arc<Mutex<Vec<String>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let recorded = Arc::clone(&seen);
        tokio::spawn(async move {
            for reply in replies {
                let Ok((mut sock, _)) = listener.accept().await else { return };
                let request = read_request(&mut sock).await;
                recorded.lock().unwrap().push(request);
                let _ = sock.write_all(&reply).await;
                let _ = sock.flush().await;
                let _ = sock.shutdown().await;
            }
        });
        (format!("http://{addr}/v1"), seen)
    }

    fn body_of(request: &str) -> Value {
        let body = request.split_once("\r\n\r\n").map(|(_, b)| b).unwrap_or("");
        serde_json::from_str(body).unwrap_or(Value::Null)
    }

    fn chat_request() -> ChatRequest {
        ChatRequest {
            model: "test-model".into(),
            messages: vec![ChatMessage::new("user", "こんにちは")],
            num_ctx: 4096,
        }
    }

    #[tokio::test]
    async fn status_is_connected_and_sends_the_api_key() {
        let (url, seen) = serve_sequence(vec![http_json("200 OK", r#"{"data":[]}"#)]).await;
        let status = OpenAiProvider::new(&url, Some("sk-test-key".into())).unwrap().status().await;
        assert!(status.connected);
        assert_eq!(status.error, None);

        let request = seen.lock().unwrap()[0].to_lowercase();
        assert!(request.starts_with("get /v1/models "), "{request}");
        assert!(request.contains("authorization: bearer sk-test-key"), "{request}");
    }

    #[tokio::test]
    async fn status_explains_a_rejected_key() {
        let (url, _) = serve_sequence(vec![http_json(
            "401 Unauthorized",
            r#"{"error":{"message":"Incorrect API key provided"}}"#,
        )])
        .await;
        let status = OpenAiProvider::new(&url, Some("bad".into())).unwrap().status().await;
        assert!(!status.connected);
        assert!(status.error.unwrap().contains("APIキー"));
    }

    #[tokio::test]
    async fn status_reports_not_connected_when_nothing_is_listening() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        drop(listener);
        let status = OpenAiProvider::new(&format!("http://{addr}/v1"), None).unwrap().status().await;
        assert!(!status.connected);
        assert!(status.error.is_some());
    }

    #[tokio::test]
    async fn no_key_means_no_authorization_header() {
        let (url, seen) = serve_sequence(vec![http_json("200 OK", r#"{"data":[]}"#)]).await;
        OpenAiProvider::new(&url, None).unwrap().status().await;
        assert!(!seen.lock().unwrap()[0].to_lowercase().contains("authorization"));
    }

    #[tokio::test]
    async fn list_models_filters_and_sorts() {
        let body = r#"{"data":[{"id":"gpt-4o"},{"id":"text-embedding-3-small"},{"id":"alpha-chat"},{"id":"whisper-1"}]}"#;
        let (url, _) = serve_sequence(vec![http_json("200 OK", body)]).await;
        let models = OpenAiProvider::new(&url, None).unwrap().list_models().await.unwrap();
        assert_eq!(models.iter().map(|m| m.name.as_str()).collect::<Vec<_>>(), ["alpha-chat", "gpt-4o"]);
    }

    #[tokio::test]
    async fn list_models_keeps_everything_when_the_filter_would_remove_all() {
        let body = r#"{"data":[{"id":"my-embed-model"}]}"#;
        let (url, _) = serve_sequence(vec![http_json("200 OK", body)]).await;
        let models = OpenAiProvider::new(&url, None).unwrap().list_models().await.unwrap();
        assert_eq!(models.len(), 1);
    }

    #[tokio::test]
    async fn chat_stream_collects_tokens_and_sends_the_expected_request() {
        let sse = concat!(
            "data: {\"choices\":[{\"delta\":{\"role\":\"assistant\",\"content\":\"こん\"},\"finish_reason\":null}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"にちは\"},\"finish_reason\":null}]}\n\n",
            "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n",
            "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":12,\"completion_tokens\":3}}\n\n",
            "data: [DONE]\n\n",
        );
        let (url, seen) = serve_sequence(vec![sse_response(sse)]).await;
        let provider = OpenAiProvider::new(&url, Some("sk-x".into())).unwrap();

        let mut tokens: Vec<String> = Vec::new();
        let end = provider
            .chat_stream(&chat_request(), &CancellationToken::new(), |t| tokens.push(t.to_string()))
            .await
            .unwrap();

        assert_eq!(tokens.concat(), "こんにちは");
        assert_eq!(
            end,
            StreamEnd::Completed(ChatUsage { prompt_tokens: Some(12), completion_tokens: Some(3) })
        );

        let request = seen.lock().unwrap()[0].clone();
        assert!(request.to_lowercase().starts_with("post /v1/chat/completions "));
        let body = body_of(&request);
        assert_eq!(body["model"], "test-model");
        assert_eq!(body["stream"], true);
        assert_eq!(body["stream_options"]["include_usage"], true);
        assert_eq!(body["messages"][0]["role"], "user");
        assert_eq!(body["messages"][0]["content"], "こんにちは");
    }

    #[tokio::test]
    async fn chat_stream_fails_when_the_stream_ends_without_a_finish_signal() {
        let sse = "data: {\"choices\":[{\"delta\":{\"content\":\"途切れた\"},\"finish_reason\":null}]}\n\n";
        let (url, _) = serve_sequence(vec![sse_response(sse)]).await;
        let mut tokens: Vec<String> = Vec::new();
        let err = OpenAiProvider::new(&url, None)
            .unwrap()
            .chat_stream(&chat_request(), &CancellationToken::new(), |t| tokens.push(t.to_string()))
            .await
            .unwrap_err();
        assert_eq!(tokens, ["途切れた"]);
        assert!(matches!(&err, AppError::Ai(m) if m.contains("途中で終了")));
    }

    #[tokio::test]
    async fn chat_stream_explains_http_errors() {
        let (url, _) = serve_sequence(vec![http_json(
            "404 Not Found",
            r#"{"error":{"message":"The model `x` does not exist"}}"#,
        )])
        .await;
        let err = OpenAiProvider::new(&url, None)
            .unwrap()
            .chat_stream(&chat_request(), &CancellationToken::new(), |_| {})
            .await
            .unwrap_err();
        assert!(matches!(&err, AppError::Ai(m) if m.contains("モデル名")));
    }

    #[tokio::test]
    async fn chat_stream_can_be_cancelled_before_any_response() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            // 接続は受けるが、何も返さない
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_request(&mut sock).await;
            tokio::time::sleep(Duration::from_secs(5)).await;
        });
        let provider = OpenAiProvider::new(&format!("http://{addr}/v1"), None).unwrap();
        let token = CancellationToken::new();
        let canceller = token.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(100)).await;
            canceller.cancel();
        });

        let started = Instant::now();
        let end = provider.chat_stream(&chat_request(), &token, |_| {}).await.unwrap();
        assert_eq!(end, StreamEnd::Cancelled);
        assert!(started.elapsed() < Duration::from_secs(3));
    }

    #[tokio::test]
    async fn chat_stream_times_out_when_the_first_response_never_comes() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_request(&mut sock).await;
            tokio::time::sleep(Duration::from_secs(5)).await;
        });
        let provider = OpenAiProvider::new(&format!("http://{addr}/v1"), None)
            .unwrap()
            .with_idle_timeout(Duration::from_millis(300));
        let started = Instant::now();
        let err = provider
            .chat_stream(&chat_request(), &CancellationToken::new(), |_| {})
            .await
            .unwrap_err();
        assert!(matches!(&err, AppError::Ai(m) if m.contains("応答を始めるまで")), "{err}");
        assert!(started.elapsed() < Duration::from_secs(3));
    }

    fn completion_request(with_schema: bool) -> CompletionRequest {
        let mut req = CompletionRequest::new("test-model", vec![ChatMessage::new("user", "JSONで答えて")], 4096);
        req.temperature = 0.8;
        if with_schema {
            req.json_schema = Some(json!({"type": "object"}));
        }
        req
    }

    #[tokio::test]
    async fn complete_asks_for_json_and_returns_the_text() {
        let body = r#"{"choices":[{"message":{"content":"{\"ideas\":[]}"}}],"usage":{"prompt_tokens":5,"completion_tokens":2}}"#;
        let (url, seen) = serve_sequence(vec![http_json("200 OK", body)]).await;
        let done = OpenAiProvider::new(&url, None).unwrap().complete(&completion_request(true)).await.unwrap();

        assert_eq!(done.text, "{\"ideas\":[]}");
        assert_eq!(done.prompt_tokens, Some(5));
        let sent = body_of(&seen.lock().unwrap()[0]);
        assert_eq!(sent["stream"], false);
        assert_eq!(sent["response_format"]["type"], "json_object");
        assert!((sent["temperature"].as_f64().unwrap() - 0.8).abs() < 1e-6);
    }

    #[tokio::test]
    async fn complete_retries_without_the_options_a_server_rejects() {
        let rejected = http_json(
            "400 Bad Request",
            r#"{"error":{"message":"'response_format' of type 'json_object' is not supported with this model"}}"#,
        );
        let rejected_again = http_json(
            "400 Bad Request",
            r#"{"error":{"message":"Unsupported value: 'temperature' does not support 0.8 with this model."}}"#,
        );
        let ok = http_json("200 OK", r#"{"choices":[{"message":{"content":"{\"ideas\":[]}"}}]}"#);
        let (url, seen) = serve_sequence(vec![rejected, rejected_again, ok]).await;

        let done = OpenAiProvider::new(&url, None).unwrap().complete(&completion_request(true)).await.unwrap();
        assert_eq!(done.text, "{\"ideas\":[]}");

        let requests = seen.lock().unwrap().clone();
        assert_eq!(requests.len(), 3);
        let bodies: Vec<Value> = requests.iter().map(|r| body_of(r)).collect();
        assert!(bodies[0].get("response_format").is_some() && bodies[0].get("temperature").is_some());
        assert!(bodies[1].get("response_format").is_none() && bodies[1].get("temperature").is_some());
        assert!(bodies[2].get("response_format").is_none() && bodies[2].get("temperature").is_none());
    }

    #[tokio::test]
    async fn complete_does_not_retry_on_other_errors() {
        let (url, seen) = serve_sequence(vec![
            http_json("401 Unauthorized", r#"{"error":{"message":"Incorrect API key provided"}}"#),
            http_json("200 OK", r#"{"choices":[{"message":{"content":"x"}}]}"#),
        ])
        .await;
        let err = OpenAiProvider::new(&url, None)
            .unwrap()
            .complete(&completion_request(true))
            .await
            .unwrap_err();
        assert!(matches!(&err, AppError::Ai(m) if m.contains("APIキー")));
        assert_eq!(seen.lock().unwrap().len(), 1, "認証エラーは再送しない");
    }

    #[tokio::test]
    async fn complete_gives_the_last_rejection_when_every_attempt_is_refused() {
        let refuse = || http_json("400 Bad Request", r#"{"error":{"message":"bad request"}}"#);
        let (url, _) = serve_sequence(vec![refuse(), refuse(), refuse()]).await;
        let err = OpenAiProvider::new(&url, None)
            .unwrap()
            .complete(&completion_request(true))
            .await
            .unwrap_err();
        assert!(matches!(&err, AppError::Ai(m) if m.contains("bad request")));
    }

    #[tokio::test]
    async fn complete_without_a_schema_does_not_ask_for_json_format() {
        let (url, seen) = serve_sequence(vec![http_json("200 OK", r#"{"choices":[{"message":{"content":"hi"}}]}"#)]).await;
        OpenAiProvider::new(&url, None).unwrap().complete(&completion_request(false)).await.unwrap();
        assert!(body_of(&seen.lock().unwrap()[0]).get("response_format").is_none());
    }

    #[tokio::test]
    async fn complete_times_out_when_the_server_never_answers() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let _ = read_request(&mut sock).await;
            tokio::time::sleep(Duration::from_secs(5)).await;
        });
        let provider = OpenAiProvider::new(&format!("http://{addr}/v1"), None)
            .unwrap()
            .with_idle_timeout(Duration::from_millis(300));
        let started = Instant::now();
        let err = provider.complete(&completion_request(false)).await.unwrap_err();
        assert!(matches!(&err, AppError::Ai(m) if m.contains("タイムアウト")), "{err}");
        assert!(started.elapsed() < Duration::from_secs(3));
    }
}
