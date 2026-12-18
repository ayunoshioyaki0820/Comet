//! Ollama の HTTP API との通信。Ollama固有の処理（URL・JSONの形・エラー文）はこのファイルに閉じ込める。
//! 呼び出し側（commands）は、types.rs の中立的な型だけを扱う。

use std::time::Duration;

use futures_util::StreamExt;
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

use super::types::{ChatRequest, ChatUsage, ModelInfo, ProviderStatus, StreamEnd, StreamItem};
use crate::error::{AppError, AppResult};

mod completion;
#[cfg(test)]
pub(crate) mod test_server;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const QUICK_TIMEOUT: Duration = Duration::from_secs(5);
const STATUS_TIMEOUT: Duration = Duration::from_secs(3);
/// 最初の応答と、生成中に次のデータが来るまでの、それぞれ待つ最長時間。モデルの読み込みに時間がかかる場合を考慮して長めにしている。
const IDLE_TIMEOUT: Duration = Duration::from_secs(180);

pub struct OllamaProvider {
    client: reqwest::Client,
    base_url: String,
    /// 最初の応答と、生成中に次のデータが来るまでの、それぞれ待つ最長時間（通常は `IDLE_TIMEOUT`。テストでは短くできる）。
    idle_timeout: Duration,
}

impl OllamaProvider {
    pub fn new(base_url: &str) -> AppResult<Self> {
        let client = reqwest::Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .no_proxy()
            .build()
            .map_err(|e| AppError::Ai(format!("通信の準備に失敗しました: {e}")))?;
        Ok(Self {
            client,
            base_url: base_url.trim_end_matches('/').to_string(),
            idle_timeout: IDLE_TIMEOUT,
        })
    }

    #[cfg(test)]
    fn with_idle_timeout(mut self, timeout: Duration) -> Self {
        self.idle_timeout = timeout;
        self
    }

    fn url(&self, path: &str) -> String {
        format!("{}{}", self.base_url, path)
    }

    /// 接続状態（起動しているか、バージョン）を確認する。失敗しても Err にはせず、理由を返す。
    pub async fn status(&self) -> ProviderStatus {
        let result = self
            .client
            .get(self.url("/api/version"))
            .timeout(STATUS_TIMEOUT)
            .send()
            .await;
        match result {
            Ok(resp) if resp.status().is_success() => {
                let version = resp
                    .json::<Value>()
                    .await
                    .ok()
                    .and_then(|v| v.get("version").and_then(Value::as_str).map(String::from));
                ProviderStatus {
                    connected: true,
                    version,
                    base_url: self.base_url.clone(),
                    error: None,
                }
            }
            Ok(resp) => ProviderStatus {
                connected: false,
                version: None,
                base_url: self.base_url.clone(),
                error: Some(format!(
                    "接続先がOllamaではない可能性があります（HTTP {}）。",
                    resp.status().as_u16()
                )),
            },
            Err(e) => ProviderStatus {
                connected: false,
                version: None,
                base_url: self.base_url.clone(),
                error: Some(map_reqwest(&e)),
            },
        }
    }

    /// インストール済みのモデル一覧（名前順）。
    pub async fn list_models(&self) -> AppResult<Vec<ModelInfo>> {
        let resp = self
            .client
            .get(self.url("/api/tags"))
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

        let mut models: Vec<ModelInfo> = value
            .get("models")
            .and_then(Value::as_array)
            .map(|list| list.iter().filter_map(parse_model).collect())
            .unwrap_or_default();
        models.sort_by(|a, b| a.name.cmp(&b.name));
        Ok(models)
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
            "options": { "num_ctx": req.num_ctx },
        });
        let send = self.client.post(self.url("/api/chat")).json(&body).send();
        let resp = tokio::select! {
            _ = cancel.cancelled() => return Ok(StreamEnd::Cancelled),
            r = tokio::time::timeout(self.idle_timeout, send) => match r {
                Ok(r) => r.map_err(|e| AppError::Ai(map_reqwest(&e)))?,
                Err(_) => {
                    return Err(AppError::Ai(
                        "AIが応答を始めるまでに一定時間かかりました。Ollamaやモデルの状態を確認してください。".into(),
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
        let mut usage: Option<ChatUsage> = None;

        loop {
            let next = tokio::select! {
                _ = cancel.cancelled() => return Ok(StreamEnd::Cancelled),
                r = tokio::time::timeout(self.idle_timeout, stream.next()) => r,
            };
            let chunk = match next {
                Err(_) => {
                    return Err(AppError::Ai(
                        "AIからの応答が一定時間ありませんでした。モデルの読み込みに失敗した可能性があります。".into(),
                    ))
                }
                Ok(None) => break,
                Ok(Some(Err(e))) => return Err(AppError::Ai(map_reqwest(&e))),
                Ok(Some(Ok(bytes))) => bytes,
            };
            for line in buffer.push(&chunk) {
                dispatch(&line, &mut on_token, &mut usage)?;
            }
        }
        if let Some(line) = buffer.finish() {
            dispatch(&line, &mut on_token, &mut usage)?;
        }

        match usage {
            Some(u) => Ok(StreamEnd::Completed(u)),
            None => Err(AppError::Ai(
                "AIの応答が途中で終了しました。Ollamaやモデルの状態を確認してください。".into(),
            )),
        }
    }
}

fn dispatch<F: FnMut(&str)>(
    line: &str,
    on_token: &mut F,
    usage: &mut Option<ChatUsage>,
) -> AppResult<()> {
    for item in parse_line(line)? {
        match item {
            StreamItem::Token(t) => on_token(&t),
            StreamItem::Done(u) => *usage = Some(u),
        }
    }
    Ok(())
}

fn parse_model(m: &Value) -> Option<ModelInfo> {
    let name = m.get("name").or_else(|| m.get("model"))?.as_str()?.to_string();
    let text = |pointer: &str| m.pointer(pointer).and_then(Value::as_str).map(String::from);
    Some(ModelInfo {
        name,
        size_bytes: m.get("size").and_then(Value::as_u64),
        parameter_size: text("/details/parameter_size"),
        family: text("/details/family"),
        quantization: text("/details/quantization_level"),
        modified_at: text("/modified_at"),
    })
}

/// 受信したバイト列を、改行区切りの行に分ける。
/// 1行が複数のチャンクにまたがっても、UTF-8の文字が途中で切れても、行が完成してから文字列にする。
#[derive(Default)]
pub(crate) struct LineBuffer {
    buf: Vec<u8>,
}

impl LineBuffer {
    pub(crate) fn push(&mut self, bytes: &[u8]) -> Vec<String> {
        self.buf.extend_from_slice(bytes);
        let mut lines = Vec::new();
        while let Some(pos) = self.buf.iter().position(|&b| b == b'\n') {
            let line: Vec<u8> = self.buf.drain(..=pos).collect();
            let text = String::from_utf8_lossy(&line[..line.len() - 1]).trim().to_string();
            if !text.is_empty() {
                lines.push(text);
            }
        }
        lines
    }

    /// 改行で終わっていない最後の行を取り出す。
    pub(crate) fn finish(&mut self) -> Option<String> {
        let rest = std::mem::take(&mut self.buf);
        let text = String::from_utf8_lossy(&rest).trim().to_string();
        (!text.is_empty()).then_some(text)
    }
}

/// ストリームの1行（JSON）を解釈する。エラー行は Err にする。
fn parse_line(line: &str) -> AppResult<Vec<StreamItem>> {
    let v: Value = serde_json::from_str(line)
        .map_err(|e| AppError::Ai(format!("AIからの応答を解釈できませんでした: {e}")))?;

    if let Some(err) = v.get("error").and_then(Value::as_str) {
        return Err(AppError::Ai(friendly_error(err)));
    }

    let mut items = Vec::new();
    if let Some(content) = v.pointer("/message/content").and_then(Value::as_str) {
        if !content.is_empty() {
            items.push(StreamItem::Token(content.to_string()));
        }
    }
    if v.get("done").and_then(Value::as_bool).unwrap_or(false) {
        items.push(StreamItem::Done(ChatUsage {
            prompt_tokens: v.get("prompt_eval_count").and_then(Value::as_u64),
            completion_tokens: v.get("eval_count").and_then(Value::as_u64),
        }));
    }
    Ok(items)
}

/// Ollamaのエラー文を、対処がわかる日本語にする（元の文も添える）。
fn friendly_error(raw: &str) -> String {
    let lower = raw.to_lowercase();
    if lower.contains("not found") {
        format!("モデルが見つかりません。Ollamaでモデルを取得してから、選び直してください。（{raw}）")
    } else if lower.contains("does not support") {
        format!("このモデルは会話に対応していません。別のモデルを選んでください。（{raw}）")
    } else if lower.contains("memory") {
        format!("メモリが足りない可能性があります。より小さいモデルや、小さいコンテキスト長を試してください。（{raw}）")
    } else {
        raw.to_string()
    }
}

/// HTTPエラー時の本文（`{"error": "..."}` が多い）から表示用の文を作る。
fn parse_error_body(status: u16, body: &str) -> String {
    if let Ok(v) = serde_json::from_str::<Value>(body) {
        if let Some(err) = v.get("error").and_then(Value::as_str) {
            return friendly_error(err);
        }
    }
    let trimmed = body.trim();
    if trimmed.is_empty() {
        format!("OllamaがHTTP {status}を返しました。")
    } else {
        let short: String = trimmed.chars().take(200).collect();
        format!("OllamaがHTTP {status}を返しました：{short}")
    }
}

fn map_reqwest(e: &reqwest::Error) -> String {
    if e.is_connect() {
        "Ollamaに接続できません。Ollamaが起動しているか、接続先のURLが正しいか確認してください。".into()
    } else if e.is_timeout() {
        "Ollamaへの接続がタイムアウトしました。".into()
    } else {
        format!("Ollamaとの通信に失敗しました: {e}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::types::ChatMessage;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};

    // ---- 行の分割・解釈 -------------------------------------------------

    #[test]
    fn line_buffer_joins_lines_split_across_chunks() {
        let mut buf = LineBuffer::default();
        assert!(buf.push(b"{\"a\":1}\n{\"b\"").len() == 1);
        let lines = buf.push(b":2}\r\n\n{\"c\":3}");
        assert_eq!(lines, ["{\"b\":2}"]);
        assert_eq!(buf.finish().as_deref(), Some("{\"c\":3}"));
        assert_eq!(buf.finish(), None);
    }

    #[test]
    fn line_buffer_handles_multibyte_characters_split_across_chunks() {
        let line = "{\"t\":\"あいう\"}\n".as_bytes();
        let cut = line.iter().position(|&b| b == 0xE3).unwrap() + 1; // 「あ」の途中
        let mut buf = LineBuffer::default();
        assert!(buf.push(&line[..cut]).is_empty());
        assert_eq!(buf.push(&line[cut..]), ["{\"t\":\"あいう\"}"]);
    }

    #[test]
    fn parse_line_extracts_tokens_and_usage() {
        let items = parse_line(r#"{"message":{"role":"assistant","content":"こん"},"done":false}"#).unwrap();
        assert_eq!(items, [StreamItem::Token("こん".into())]);

        let done = parse_line(r#"{"message":{"role":"assistant","content":""},"done":true,"prompt_eval_count":12,"eval_count":3}"#).unwrap();
        assert_eq!(
            done,
            [StreamItem::Done(ChatUsage { prompt_tokens: Some(12), completion_tokens: Some(3) })]
        );

        // 最後の行に本文が含まれていても取りこぼさない
        let both = parse_line(r#"{"message":{"content":"終"},"done":true}"#).unwrap();
        assert_eq!(both.len(), 2);
        assert_eq!(both[0], StreamItem::Token("終".into()));

        // thinking など未知の項目だけの行は無視する
        assert!(parse_line(r#"{"message":{"thinking":"考え中"},"done":false}"#).unwrap().is_empty());
    }

    #[test]
    fn parse_line_turns_errors_into_friendly_messages() {
        let err = parse_line(r#"{"error":"model 'x' not found"}"#).unwrap_err();
        assert!(matches!(&err, AppError::Ai(m) if m.contains("見つかりません") && m.contains("model 'x'")));

        let err = parse_line(r#"{"error":"registry.ollama.ai/library/x does not support chat"}"#).unwrap_err();
        assert!(matches!(&err, AppError::Ai(m) if m.contains("会話に対応していません")));

        assert!(matches!(parse_line("not json").unwrap_err(), AppError::Ai(_)));
    }

    #[test]
    fn parse_error_body_variants() {
        assert!(parse_error_body(404, r#"{"error":"model 'x' not found"}"#).contains("見つかりません"));
        assert!(parse_error_body(500, "").contains("HTTP 500"));
        assert!(parse_error_body(502, "Bad Gateway").contains("Bad Gateway"));
    }

    // ---- 疑似サーバーを使った通信テスト --------------------------------

    fn http_ok_json(body: &str) -> Vec<u8> {
        format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        )
        .into_bytes()
    }

    fn http_error(status_line: &str, body: &str) -> Vec<u8> {
        format!(
            "HTTP/1.1 {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            status_line,
            body.len(),
            body
        )
        .into_bytes()
    }

    fn chunked_head() -> Vec<u8> {
        b"HTTP/1.1 200 OK\r\nContent-Type: application/x-ndjson\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n".to_vec()
    }

    fn chunk(data: &[u8]) -> Vec<u8> {
        let mut v = format!("{:x}\r\n", data.len()).into_bytes();
        v.extend_from_slice(data);
        v.extend_from_slice(b"\r\n");
        v
    }

    fn chunk_end() -> Vec<u8> {
        b"0\r\n\r\n".to_vec()
    }

    async fn read_request(sock: &mut TcpStream) {
        let mut data = Vec::new();
        let mut buf = [0u8; 2048];
        loop {
            let n = sock.read(&mut buf).await.unwrap();
            if n == 0 {
                break;
            }
            data.extend_from_slice(&buf[..n]);
            if let Some(pos) = data.windows(4).position(|w| w == b"\r\n\r\n") {
                let headers = String::from_utf8_lossy(&data[..pos]).to_lowercase();
                let content_length = headers
                    .lines()
                    .find_map(|l| l.strip_prefix("content-length:"))
                    .and_then(|v| v.trim().parse::<usize>().ok())
                    .unwrap_or(0);
                if data.len() >= pos + 4 + content_length {
                    break;
                }
            }
        }
    }

    /// 1回だけ接続を受け、リクエストを読んでから、各パーツを（待ち時間つきで）順に返す。
    async fn serve(pieces: Vec<(Vec<u8>, u64)>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            read_request(&mut sock).await;
            for (bytes, wait_ms) in pieces {
                if sock.write_all(&bytes).await.is_err() {
                    return;
                }
                let _ = sock.flush().await;
                tokio::time::sleep(Duration::from_millis(wait_ms)).await;
            }
            let _ = sock.shutdown().await;
        });
        format!("http://{addr}")
    }

    fn request() -> ChatRequest {
        ChatRequest {
            model: "test-model".into(),
            messages: vec![ChatMessage::new("user", "こんにちは")],
            num_ctx: 4096,
        }
    }

    #[tokio::test]
    async fn status_reports_version_when_connected() {
        let url = serve(vec![(http_ok_json(r#"{"version":"0.40.17"}"#), 0)]).await;
        let status = OllamaProvider::new(&url).unwrap().status().await;
        assert!(status.connected);
        assert_eq!(status.version.as_deref(), Some("0.40.17"));
        assert_eq!(status.error, None);
    }

    #[tokio::test]
    async fn status_reports_not_connected_when_nothing_is_listening() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        drop(listener); // ポートを閉じる

        let status = OllamaProvider::new(&format!("http://{addr}")).unwrap().status().await;
        assert!(!status.connected);
        assert!(status.error.is_some());
    }

    #[tokio::test]
    async fn list_models_parses_and_sorts_by_name() {
        let body = r#"{"models":[
            {"name":"zeta:7b","size":4000000000,"modified_at":"2026-01-01T00:00:00Z","details":{"family":"f","parameter_size":"7B","quantization_level":"Q4_K_M"}},
            {"name":"alpha:latest","size":100}
        ]}"#;
        let url = serve(vec![(http_ok_json(body), 0)]).await;
        let models = OllamaProvider::new(&url).unwrap().list_models().await.unwrap();

        assert_eq!(models.iter().map(|m| m.name.as_str()).collect::<Vec<_>>(), ["alpha:latest", "zeta:7b"]);
        assert_eq!(models[1].parameter_size.as_deref(), Some("7B"));
        assert_eq!(models[1].quantization.as_deref(), Some("Q4_K_M"));
        assert_eq!(models[0].size_bytes, Some(100));
        assert_eq!(models[0].family, None);
    }

    #[tokio::test]
    async fn chat_stream_collects_tokens_across_split_chunks() {
        let ndjson = concat!(
            "{\"message\":{\"role\":\"assistant\",\"content\":\"こん\"},\"done\":false}\n",
            "{\"message\":{\"role\":\"assistant\",\"content\":\"にちは\"},\"done\":false}\n",
            "{\"message\":{\"role\":\"assistant\",\"content\":\"\"},\"done\":true,\"prompt_eval_count\":12,\"eval_count\":3}\n",
        )
        .as_bytes()
        .to_vec();
        let cut1 = ndjson.iter().position(|&b| b == 0xE3).unwrap() + 1; // 「こ」の途中
        let cut2 = ndjson.len() - 20; // 最後の行の途中

        let mut first = chunked_head();
        first.extend(chunk(&ndjson[..cut1]));
        let mut last = chunk(&ndjson[cut2..]);
        last.extend(chunk_end());
        let url = serve(vec![
            (first, 40),
            (chunk(&ndjson[cut1..cut2]), 40),
            (last, 0),
        ])
        .await;

        let provider = OllamaProvider::new(&url).unwrap();
        let mut tokens: Vec<String> = Vec::new();
        let end = provider
            .chat_stream(&request(), &CancellationToken::new(), |t| tokens.push(t.to_string()))
            .await
            .unwrap();

        assert_eq!(tokens.concat(), "こんにちは");
        assert_eq!(
            end,
            StreamEnd::Completed(ChatUsage { prompt_tokens: Some(12), completion_tokens: Some(3) })
        );
    }

    #[tokio::test]
    async fn chat_stream_turns_http_errors_into_friendly_messages() {
        let url = serve(vec![(http_error("404 Not Found", r#"{"error":"model 'x' not found"}"#), 0)]).await;
        let err = OllamaProvider::new(&url)
            .unwrap()
            .chat_stream(&request(), &CancellationToken::new(), |_| {})
            .await
            .unwrap_err();
        assert!(matches!(&err, AppError::Ai(m) if m.contains("見つかりません")));
    }

    #[tokio::test]
    async fn chat_stream_reports_errors_that_arrive_mid_stream() {
        let mut first = chunked_head();
        first.extend(chunk("{\"message\":{\"content\":\"途中\"},\"done\":false}\n{\"error\":\"something broke\"}\n".as_bytes()));
        first.extend(chunk_end());
        let url = serve(vec![(first, 0)]).await;

        let mut tokens: Vec<String> = Vec::new();
        let err = OllamaProvider::new(&url)
            .unwrap()
            .chat_stream(&request(), &CancellationToken::new(), |t| tokens.push(t.to_string()))
            .await
            .unwrap_err();

        assert_eq!(tokens, ["途中"]);
        assert!(matches!(&err, AppError::Ai(m) if m.contains("something broke")));
    }

    #[tokio::test]
    async fn chat_stream_fails_when_the_stream_ends_without_done() {
        let mut first = chunked_head();
        first.extend(chunk("{\"message\":{\"content\":\"途切れた\"},\"done\":false}\n".as_bytes()));
        first.extend(chunk_end());
        let url = serve(vec![(first, 0)]).await;

        let err = OllamaProvider::new(&url)
            .unwrap()
            .chat_stream(&request(), &CancellationToken::new(), |_| {})
            .await
            .unwrap_err();
        assert!(matches!(&err, AppError::Ai(m) if m.contains("途中で終了")));
    }

    #[tokio::test]
    async fn chat_stream_can_be_cancelled_mid_stream() {
        let mut first = chunked_head();
        first.extend(chunk("{\"message\":{\"content\":\"最初\"},\"done\":false}\n".as_bytes()));
        // 最初のトークンのあと、サーバーは5秒間何も送らない。キャンセルが効けばこの待ちを待たずに終わる。
        let url = serve(vec![(first, 5000)]).await;

        let provider = OllamaProvider::new(&url).unwrap();
        let token = CancellationToken::new();
        let mut tokens: Vec<String> = Vec::new();
        let started = std::time::Instant::now();
        let end = provider
            .chat_stream(&request(), &token, |t| {
                tokens.push(t.to_string());
                token.cancel();
            })
            .await
            .unwrap();

        assert_eq!(end, StreamEnd::Cancelled);
        assert_eq!(tokens, ["最初"]);
        assert!(started.elapsed() < Duration::from_secs(3), "キャンセル後すぐに戻る");
    }

    #[tokio::test]
    async fn chat_stream_cancelled_before_any_response() {
        // 接続は受けるが、リクエストを読んだまま何も返さないサーバー
        let url = serve(vec![(Vec::new(), 5000)]).await;
        let provider = OllamaProvider::new(&url).unwrap();
        let token = CancellationToken::new();
        let canceller = token.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(100)).await;
            canceller.cancel();
        });

        let end = provider.chat_stream(&request(), &token, |_| {}).await.unwrap();
        assert_eq!(end, StreamEnd::Cancelled);
    }

    #[tokio::test]
    async fn chat_stream_fails_with_a_clear_message_when_the_stream_stalls() {
        let mut first = chunked_head();
        first.extend(chunk("{\"message\":{\"content\":\"途中まで\"},\"done\":false}\n".as_bytes()));
        // 最初のトークンのあと、サーバーは5秒間何も送らない
        let url = serve(vec![(first, 5000)]).await;

        let provider = OllamaProvider::new(&url)
            .unwrap()
            .with_idle_timeout(Duration::from_millis(300));
        let mut tokens: Vec<String> = Vec::new();
        let started = std::time::Instant::now();
        let err = provider
            .chat_stream(&request(), &CancellationToken::new(), |t| tokens.push(t.to_string()))
            .await
            .unwrap_err();

        assert_eq!(tokens, ["途中まで"], "届いた分は渡されている");
        assert!(matches!(&err, AppError::Ai(m) if m.contains("一定時間")));
        assert!(started.elapsed() < Duration::from_secs(3));
    }

    #[tokio::test]
    async fn chat_stream_times_out_when_the_first_response_never_comes() {
        // 接続は受けるが、リクエストを読んだまま何も返さないサーバー
        let url = serve(vec![(Vec::new(), 5000)]).await;
        let provider = OllamaProvider::new(&url)
            .unwrap()
            .with_idle_timeout(Duration::from_millis(300));

        let started = std::time::Instant::now();
        let err = provider
            .chat_stream(&request(), &CancellationToken::new(), |_| {})
            .await
            .unwrap_err();

        assert!(matches!(&err, AppError::Ai(m) if m.contains("応答を始めるまで")), "{err}");
        assert!(started.elapsed() < Duration::from_secs(3));
    }

    #[tokio::test]
    async fn complete_times_out_when_the_server_never_answers() {
        use crate::ai::types::CompletionRequest;

        // 接続は受けるが、リクエストを読んだまま何も返さないサーバー
        let url = serve(vec![(Vec::new(), 5000)]).await;
        let provider = OllamaProvider::new(&url)
            .unwrap()
            .with_idle_timeout(Duration::from_millis(300));
        let req = CompletionRequest::new("m", vec![ChatMessage::new("user", "q")], 4096);

        let started = std::time::Instant::now();
        let err = provider.complete(&req).await.unwrap_err();

        assert!(matches!(&err, AppError::Ai(m) if m.contains("タイムアウト")), "{err}");
        assert!(started.elapsed() < Duration::from_secs(3));
    }
}
