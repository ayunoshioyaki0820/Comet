//! テスト専用の疑似Ollamaサーバー。何回でも接続を受け、リクエスト本文に応じた応答を返す。
//! 判定エンジンのテスト（logprobsの有無・エラー・複数質問の並列実行など）で使う。

use std::sync::Arc;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

pub(crate) struct Reply {
    pub status: u16,
    pub body: String,
}

impl Reply {
    pub fn ok(body: &str) -> Self {
        Self { status: 200, body: body.to_string() }
    }

    pub fn error(status: u16, body: &str) -> Self {
        Self { status, body: body.to_string() }
    }
}

/// 1件のリクエスト（ヘッダー部・本文）を読む。途中で切れたら None。
async fn read_request(sock: &mut TcpStream) -> Option<(String, String)> {
    let mut data = Vec::new();
    let mut buf = [0u8; 4096];
    loop {
        let n = sock.read(&mut buf).await.ok()?;
        if n == 0 {
            return None;
        }
        data.extend_from_slice(&buf[..n]);
        if let Some(pos) = data.windows(4).position(|w| w == b"\r\n\r\n") {
            let head = String::from_utf8_lossy(&data[..pos]).to_string();
            let content_length = head
                .to_lowercase()
                .lines()
                .find_map(|l| l.strip_prefix("content-length:").and_then(|v| v.trim().parse::<usize>().ok()))
                .unwrap_or(0);
            if data.len() >= pos + 4 + content_length {
                let body = String::from_utf8_lossy(&data[pos + 4..pos + 4 + content_length]).to_string();
                return Some((head, body));
            }
        }
    }
}

fn to_http(reply: &Reply) -> Vec<u8> {
    let status_text = match reply.status {
        200 => "200 OK",
        400 => "400 Bad Request",
        404 => "404 Not Found",
        _ => "500 Internal Server Error",
    };
    format!(
        "HTTP/1.1 {status_text}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        reply.body.len(),
        reply.body
    )
    .into_bytes()
}

/// 疑似サーバーを起動し、接続先URL（http://127.0.0.1:ポート）を返す。
/// `handler` にはリクエストのパス（例：/api/chat）と本文が渡される。
pub(crate) async fn serve_with<F>(handler: F) -> String
where
    F: Fn(&str, &str) -> Reply + Send + Sync + 'static,
{
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let handler = Arc::new(handler);
    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else {
                break;
            };
            let handler = handler.clone();
            tokio::spawn(async move {
                if let Some((head, body)) = read_request(&mut sock).await {
                    let path = head.split_whitespace().nth(1).unwrap_or("").to_string();
                    let reply = handler(&path, &body);
                    let _ = sock.write_all(&to_http(&reply)).await;
                    let _ = sock.shutdown().await;
                }
            });
        }
    });
    format!("http://{addr}")
}
