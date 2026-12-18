//! AIチャット1回分の処理の流れ。画面（Tauriのイベント）には依存せず、
//! 進捗は `emit` コールバックで知らせる。
//!
//!   質問の検証 → 文脈の組み立て → 実行履歴に記録（running）→ AIへ送信してストリーミング
//!   → 結果を実行履歴に記録（completed / cancelled / failed）
//!
//! 作品データは読むだけで、AIの出力で書き換えることはない。

use std::collections::HashMap;
use std::sync::Mutex;

use serde::Serialize;
use tokio_util::sync::CancellationToken;

use super::context::{self, ContextRequest};
use super::prompt;
use super::provider::Provider;
use super::runs::{self, RunStatus};
use super::settings;
use super::types::{ChatMessage, ChatRequest, ChatUsage, SourceRef, StreamEnd};
use crate::db::Database;
use crate::error::{AppError, AppResult};

pub const MAX_QUESTION_CHARS: usize = 8000;
pub const MAX_HISTORY_MESSAGES: usize = 40;

/// 実行中のAI処理。キャンセルのために、実行IDと取り消しトークンを対応づけて持つ。
#[derive(Default)]
pub struct ActiveRuns(pub Mutex<HashMap<String, CancellationToken>>);

impl ActiveRuns {
    pub(crate) fn insert(&self, id: &str, token: CancellationToken) {
        if let Ok(mut map) = self.0.lock() {
            map.insert(id.to_string(), token);
        }
    }

    pub(crate) fn remove(&self, id: &str) {
        if let Ok(mut map) = self.0.lock() {
            map.remove(id);
        }
    }

    /// 実行中の処理を中止させる。該当する処理があれば true。
    pub fn cancel(&self, id: &str) -> bool {
        match self.0.lock() {
            Ok(map) => match map.get(id) {
                Some(token) => {
                    token.cancel();
                    true
                }
                None => false,
            },
            Err(_) => false,
        }
    }
}

/// 画面へ流す進捗。JSONの形は画面側の型（ChatEvent）と対応する。
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ChatEvent {
    Started {
        run_id: String,
        sources: Vec<SourceRef>,
        truncated: bool,
    },
    Token {
        text: String,
    },
    Done {
        prompt_tokens: Option<u64>,
        completion_tokens: Option<u64>,
    },
    Cancelled,
    Failed {
        message: String,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatOutcome {
    pub run_id: String,
    /// "completed" | "cancelled" | "failed"
    pub status: String,
    pub error: Option<String>,
}

pub struct ChatParams {
    pub project_id: String,
    /// 現在開いているシーン
    pub scene_id: Option<String>,
    /// 画面で選択中の人物・設定
    pub entity_id: Option<String>,
    pub question: String,
    pub history: Vec<ChatMessage>,
    pub model: String,
}

/// 質問に答える。開始前の失敗（入力の誤り・DBエラーなど）は Err。
/// 開始後の失敗（接続できない・モデルが無いなど）は、失敗を記録した上で `ChatOutcome` の status で伝える。
pub async fn run_chat<F>(
    db: &Database,
    active: &ActiveRuns,
    params: ChatParams,
    mut emit: F,
) -> AppResult<ChatOutcome>
where
    F: FnMut(ChatEvent) + Send,
{
    let question = params.question.trim().to_string();
    if question.is_empty() {
        return Err(AppError::Validation("質問を入力してください。".into()));
    }
    if question.chars().count() > MAX_QUESTION_CHARS {
        return Err(AppError::Validation(format!(
            "質問は{MAX_QUESTION_CHARS}文字以内で入力してください。"
        )));
    }
    let model = params.model.trim().to_string();
    if model.is_empty() {
        return Err(AppError::Validation("使用するモデルを選択してください。".into()));
    }
    let history_start = params.history.len().saturating_sub(MAX_HISTORY_MESSAGES);
    let history = &params.history[history_start..];

    let settings = db.with(settings::load)?;
    let provider = Provider::from_settings(&settings)?;

    // 文脈を組み立て、実行を記録する。DBのロックはここで解放し、通信中は持たない。
    let (messages, sources, truncated, run_id) = db.with(|conn| {
        let built = context::build(
            conn,
            &ContextRequest {
                project_id: &params.project_id,
                scene_id: params.scene_id.as_deref(),
                entity_id: params.entity_id.as_deref(),
                question: &question,
                budget_chars: prompt::context_budget_chars(settings.num_ctx),
            },
        )?;
        let messages = prompt::build_messages(&built.text, history, &question, settings.num_ctx);
        let run_id = runs::start(conn, &params.project_id, "chat", &model, &question, &built.sources, built.chars)?;
        Ok((messages, built.sources, built.truncated, run_id))
    })?;

    let token = CancellationToken::new();
    active.insert(&run_id, token.clone());
    emit(ChatEvent::Started {
        run_id: run_id.clone(),
        sources,
        truncated,
    });

    let request = ChatRequest {
        model,
        messages,
        num_ctx: settings.num_ctx,
    };
    let mut response = String::new();
    let result = provider
        .chat_stream(&request, &token, |text| {
            response.push_str(text);
            emit(ChatEvent::Token { text: text.to_string() });
        })
        .await;

    let (status, error, usage) = match result {
        Ok(StreamEnd::Completed(usage)) => (RunStatus::Completed, None, usage),
        Ok(StreamEnd::Cancelled) => (RunStatus::Cancelled, None, ChatUsage::default()),
        Err(e) => (RunStatus::Failed, Some(e.to_string()), ChatUsage::default()),
    };

    // 中断・失敗でも、そこまでに届いた回答は記録に残す
    if let Err(e) = db.with(|conn| runs::finish(conn, &run_id, status, &response, error.as_deref(), &usage)) {
        eprintln!("AI実行履歴の更新に失敗しました: {e}");
    }
    active.remove(&run_id);

    emit(match status {
        RunStatus::Completed => ChatEvent::Done {
            prompt_tokens: usage.prompt_tokens,
            completion_tokens: usage.completion_tokens,
        },
        RunStatus::Cancelled => ChatEvent::Cancelled,
        _ => ChatEvent::Failed {
            message: error.clone().unwrap_or_default(),
        },
    });

    Ok(ChatOutcome {
        run_id,
        status: status.as_str().to_string(),
        error,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use crate::knowledge::entity::{self, EntityKind};
    use crate::knowledge::{chapter, project, scene, scene_entity};
    use serde_json::{json, Value};
    use std::time::Duration;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};
    use tokio::sync::oneshot;

    // ---- 疑似Ollamaサーバー（リクエスト本文を取り出せる） --------------------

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
                    let body = &data[pos + 4..pos + 4 + len];
                    return String::from_utf8_lossy(body).to_string();
                }
            }
        }
        String::new()
    }

    async fn serve(pieces: Vec<(Vec<u8>, u64)>) -> (String, oneshot::Receiver<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let (tx, rx) = oneshot::channel();
        tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let body = read_request(&mut sock).await;
            let _ = tx.send(body);
            for (bytes, wait_ms) in pieces {
                if sock.write_all(&bytes).await.is_err() {
                    return;
                }
                let _ = sock.flush().await;
                tokio::time::sleep(Duration::from_millis(wait_ms)).await;
            }
            let _ = sock.shutdown().await;
        });
        (format!("http://{addr}"), rx)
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

    fn http_error(status_line: &str, body: &str) -> Vec<u8> {
        format!(
            "HTTP/1.1 {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            status_line,
            body.len(),
            body
        )
        .into_bytes()
    }

    // ---- 準備 ------------------------------------------------------------

    struct Fx {
        db: Database,
        project_id: String,
        scene_id: String,
        hero_id: String,
    }

    fn fixture(base_url: &str) -> Fx {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "星の旅").unwrap();
        let ch = chapter::create(&conn, &p.id, "第一章", "").unwrap();
        let sc = scene::create(&conn, &ch.id, "出発の朝", "主人公が村を出る").unwrap();
        scene::save_content(&conn, &sc.id, r#"{"type":"doc"}"#, "アキラは村を出た。").unwrap();
        let hero = entity::create(&conn, &p.id, EntityKind::Character, "アキラ", "17歳の剣士", &json!({})).unwrap();
        scene_entity::link(&conn, &sc.id, &hero.id).unwrap();
        settings::save(&conn, base_url, Some("test-model"), 4096).unwrap();
        Fx {
            db: Database(Mutex::new(conn)),
            project_id: p.id,
            scene_id: sc.id,
            hero_id: hero.id,
        }
    }

    fn params(fx: &Fx, question: &str) -> ChatParams {
        ChatParams {
            project_id: fx.project_id.clone(),
            scene_id: Some(fx.scene_id.clone()),
            entity_id: None,
            question: question.to_string(),
            history: vec![],
            model: "test-model".into(),
        }
    }

    fn list_runs(fx: &Fx) -> Vec<runs::AiRun> {
        fx.db.with(|c| runs::list(c, &fx.project_id, 10)).unwrap()
    }

    // ---- テスト ------------------------------------------------------------

    #[test]
    fn chat_event_json_matches_the_frontend_contract() {
        let src = SourceRef { kind: "scene".into(), id: "s1".into(), title: "朝".into() };
        assert_eq!(
            serde_json::to_value(ChatEvent::Started { run_id: "r1".into(), sources: vec![src], truncated: false }).unwrap(),
            json!({"type":"started","runId":"r1","sources":[{"kind":"scene","id":"s1","title":"朝"}],"truncated":false})
        );
        assert_eq!(
            serde_json::to_value(ChatEvent::Token { text: "あ".into() }).unwrap(),
            json!({"type":"token","text":"あ"})
        );
        assert_eq!(
            serde_json::to_value(ChatEvent::Done { prompt_tokens: Some(1), completion_tokens: None }).unwrap(),
            json!({"type":"done","promptTokens":1,"completionTokens":null})
        );
        assert_eq!(serde_json::to_value(ChatEvent::Cancelled).unwrap(), json!({"type":"cancelled"}));
        assert_eq!(
            serde_json::to_value(ChatEvent::Failed { message: "m".into() }).unwrap(),
            json!({"type":"failed","message":"m"})
        );
    }

    #[tokio::test]
    async fn completed_chat_streams_events_sends_context_and_records_the_run() {
        let ndjson = concat!(
            "{\"message\":{\"role\":\"assistant\",\"content\":\"旅に\"},\"done\":false}\n",
            "{\"message\":{\"role\":\"assistant\",\"content\":\"出ます\"},\"done\":false}\n",
            "{\"message\":{\"role\":\"assistant\",\"content\":\"\"},\"done\":true,\"prompt_eval_count\":20,\"eval_count\":5}\n",
        );
        let mut body = chunked_head();
        body.extend(chunk(ndjson.as_bytes()));
        body.extend(b"0\r\n\r\n".to_vec());
        let (url, request_rx) = serve(vec![(body, 0)]).await;
        let fx = fixture(&url);
        let active = ActiveRuns::default();

        let mut events = Vec::new();
        let outcome = run_chat(&fx.db, &active, params(&fx, "アキラはこの後どうする？"), |e| events.push(e))
            .await
            .unwrap();

        // 進捗イベント：開始 → トークン → 完了
        assert_eq!(outcome.status, "completed");
        let ChatEvent::Started { run_id, sources, truncated } = &events[0] else {
            panic!("最初のイベントは Started のはず: {events:?}");
        };
        assert_eq!(run_id, &outcome.run_id);
        assert!(!truncated);
        assert!(sources.iter().any(|s| s.kind == "scene" && s.id == fx.scene_id));
        assert!(sources.iter().any(|s| s.kind == "entity" && s.id == fx.hero_id));
        let text: String = events
            .iter()
            .filter_map(|e| match e {
                ChatEvent::Token { text } => Some(text.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(text, "旅に出ます");
        assert_eq!(
            events.last().unwrap(),
            &ChatEvent::Done { prompt_tokens: Some(20), completion_tokens: Some(5) }
        );

        // AIに送った内容：指示文＋作品情報（IDつき）＋質問、モデル名、コンテキスト長
        let request: Value = serde_json::from_str(&request_rx.await.unwrap()).unwrap();
        assert_eq!(request["model"], "test-model");
        assert_eq!(request["stream"], true);
        assert_eq!(request["options"]["num_ctx"], 4096);
        let messages = request["messages"].as_array().unwrap();
        assert_eq!(messages[0]["role"], "system");
        let system = messages[0]["content"].as_str().unwrap();
        assert!(system.contains(&format!("[scene:{}]", fx.scene_id)));
        assert!(system.contains(&format!("[entity:{}]", fx.hero_id)));
        assert!(system.contains("アキラは村を出た。"));
        assert_eq!(messages.last().unwrap()["role"], "user");
        assert_eq!(messages.last().unwrap()["content"], "アキラはこの後どうする？");

        // 実行履歴
        let runs = list_runs(&fx);
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].id, outcome.run_id);
        assert_eq!(runs[0].status, "completed");
        assert_eq!(runs[0].response, "旅に出ます");
        assert_eq!(runs[0].prompt, "アキラはこの後どうする？");
        assert_eq!(runs[0].model, "test-model");
        assert_eq!(runs[0].prompt_tokens, Some(20));
        assert_eq!(&runs[0].context_refs, sources);
        assert!(active.0.lock().unwrap().is_empty(), "実行中の一覧から外れている");
    }

    #[tokio::test]
    async fn model_not_found_is_reported_and_recorded_as_failed() {
        let (url, _rx) = serve(vec![(http_error("404 Not Found", r#"{"error":"model 'test-model' not found"}"#), 0)]).await;
        let fx = fixture(&url);
        let active = ActiveRuns::default();

        let mut events = Vec::new();
        let outcome = run_chat(&fx.db, &active, params(&fx, "質問"), |e| events.push(e)).await.unwrap();

        assert_eq!(outcome.status, "failed");
        assert!(outcome.error.as_deref().unwrap().contains("見つかりません"));
        assert!(matches!(events.last().unwrap(), ChatEvent::Failed { message } if message.contains("見つかりません")));

        let runs = list_runs(&fx);
        assert_eq!(runs[0].status, "failed");
        assert!(runs[0].error.as_deref().unwrap().contains("見つかりません"));
    }

    #[tokio::test]
    async fn connection_failure_is_reported_and_recorded_as_failed() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        drop(listener); // 何も待ち受けていないポート
        let fx = fixture(&format!("http://{addr}"));
        let active = ActiveRuns::default();

        let mut events = Vec::new();
        let outcome = run_chat(&fx.db, &active, params(&fx, "質問"), |e| events.push(e)).await.unwrap();

        assert_eq!(outcome.status, "failed");
        assert!(matches!(events.last().unwrap(), ChatEvent::Failed { .. }));
        assert_eq!(list_runs(&fx)[0].status, "failed");
        // 作品データには影響しない
        assert!(fx.db.with(|c| scene::get(c, &fx.scene_id)).is_ok());
    }

    #[tokio::test]
    async fn cancelling_keeps_the_partial_response() {
        let mut body = chunked_head();
        body.extend(chunk("{\"message\":{\"content\":\"最初\"},\"done\":false}\n".as_bytes()));
        let (url, _rx) = serve(vec![(body, 5000)]).await; // 最初のトークンのあと5秒止まる
        let fx = fixture(&url);
        let active = ActiveRuns::default();

        let mut events = Vec::new();
        let mut run_id: Option<String> = None;
        let started = std::time::Instant::now();
        let outcome = run_chat(&fx.db, &active, params(&fx, "質問"), |e| {
            if let ChatEvent::Started { run_id: id, .. } = &e {
                run_id = Some(id.clone());
            }
            if matches!(e, ChatEvent::Token { .. }) {
                assert!(active.cancel(run_id.as_deref().unwrap()), "実行中の処理を中止できる");
            }
            events.push(e);
        })
        .await
        .unwrap();

        assert!(started.elapsed() < Duration::from_secs(3));
        assert_eq!(outcome.status, "cancelled");
        assert_eq!(events.last().unwrap(), &ChatEvent::Cancelled);
        let runs = list_runs(&fx);
        assert_eq!((runs[0].status.as_str(), runs[0].response.as_str()), ("cancelled", "最初"));
        assert!(!active.cancel(&outcome.run_id), "終わった処理は中止の対象外");
    }

    #[tokio::test]
    async fn invalid_input_is_rejected_before_anything_is_recorded() {
        let fx = fixture("http://127.0.0.1:1");
        let active = ActiveRuns::default();

        for bad in [
            params(&fx, "   "),
            params(&fx, &"あ".repeat(MAX_QUESTION_CHARS + 1)),
            ChatParams { model: "  ".into(), ..params(&fx, "質問") },
        ] {
            let err = run_chat(&fx.db, &active, bad, |_| {}).await.unwrap_err();
            assert!(matches!(err, AppError::Validation(_)));
        }

        let unknown_project = ChatParams { project_id: "nope".into(), ..params(&fx, "質問") };
        let err = run_chat(&fx.db, &active, unknown_project, |_| {}).await.unwrap_err();
        assert!(matches!(err, AppError::NotFound(_)));

        assert!(list_runs(&fx).is_empty(), "開始前の失敗は実行履歴に残らない");
    }
}
