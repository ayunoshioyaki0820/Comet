//! AI設定（接続先・選択中のモデル・コンテキスト長）の保存と検証。
//!
//! 接続先は2種類：Ollama（このPCや自宅サーバーなど）と、OpenAI互換API（OpenAI・OpenRouter・LM Studioなど）。
//! APIキーはDBに入れず、`secrets` が別ファイルに保存する。

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::secrets;
use crate::error::{AppError, AppResult};
use crate::knowledge::common::now_ms;

pub const DEFAULT_BASE_URL: &str = "http://127.0.0.1:11434";
pub const DEFAULT_OPENAI_BASE_URL: &str = "https://api.openai.com/v1";
pub const DEFAULT_NUM_CTX: u32 = 8192;
pub const MIN_NUM_CTX: u32 = 2048;
pub const MAX_NUM_CTX: u32 = 131_072;

const KEY_BASE_URL: &str = "ai.base_url";
const KEY_MODEL: &str = "ai.model";
const KEY_NUM_CTX: &str = "ai.num_ctx";
const KEY_PROVIDER: &str = "ai.provider";
const KEY_OPENAI_BASE_URL: &str = "ai.openai_base_url";
/// 外部サービスへの送信に同意した送信先のURL。URLが変わったら、同意は無効になる。
const KEY_REMOTE_CONSENT: &str = "ai.remote_consent_url";

/// AIの接続先の種類。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProviderKind {
    Ollama,
    OpenAi,
}

impl ProviderKind {
    pub fn as_str(self) -> &'static str {
        match self {
            ProviderKind::Ollama => "ollama",
            ProviderKind::OpenAi => "openai",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSettings {
    /// 使っている接続先の種類
    pub provider: ProviderKind,
    /// Ollamaの接続先
    pub base_url: String,
    /// OpenAI互換APIの接続先（例：https://api.openai.com/v1）
    pub openai_base_url: String,
    pub model: Option<String>,
    pub num_ctx: u32,
    /// 使っている接続先がこのPC内か。false のときは作品データが外部に送られる可能性がある。
    pub is_local: bool,
    /// OpenAI互換APIの接続先（このPCの外）へ作品の内容を送ることに同意しているか。
    pub remote_consent: bool,
    /// APIキーが保存されているか（キー自体は返さない）。
    pub has_api_key: bool,
}

impl AiSettings {
    /// いま使っている接続先のURL。
    pub fn active_base_url(&self) -> &str {
        match self.provider {
            ProviderKind::Ollama => &self.base_url,
            ProviderKind::OpenAi => &self.openai_base_url,
        }
    }
}

/// Ollamaの接続先URLを検証して整える。http のみ対応。
pub fn normalize_base_url(input: &str) -> AppResult<String> {
    let s = input.trim().trim_end_matches('/');
    if s.is_empty() {
        return Err(AppError::Validation("接続先URLを入力してください。".into()));
    }
    let rest = s.strip_prefix("http://").ok_or_else(|| {
        AppError::Validation("Ollamaの接続先URLは http:// で始めてください（https には未対応です）。".into())
    })?;
    if rest.is_empty() || rest.contains(char::is_whitespace) || rest.contains('?') || rest.contains('#') {
        return Err(AppError::Validation("接続先URLの形式が正しくありません。".into()));
    }
    Ok(s.to_string())
}

/// OpenAI互換APIの接続先URLを検証して整える。
/// このPCの外のサーバーには https のみ許可する（http だとAPIキーや作品の内容が暗号化されないため）。
/// このPC内（LM Studioなど）は http も使える。URLにユーザー名・パスワードは含められない。
pub fn normalize_api_base_url(input: &str) -> AppResult<String> {
    let s = input.trim().trim_end_matches('/');
    if s.is_empty() {
        return Err(AppError::Validation("接続先URLを入力してください。".into()));
    }
    let (secure, rest) = if let Some(rest) = s.strip_prefix("https://") {
        (true, rest)
    } else if let Some(rest) = s.strip_prefix("http://") {
        (false, rest)
    } else {
        return Err(AppError::Validation(
            "接続先URLは https:// で始めてください（このPC内のサーバーなら http:// も使えます）。".into(),
        ));
    };
    if rest.is_empty() || rest.contains(char::is_whitespace) || rest.contains('?') || rest.contains('#') {
        return Err(AppError::Validation("接続先URLの形式が正しくありません。".into()));
    }
    if rest.split('/').next().unwrap_or("").contains('@') {
        return Err(AppError::Validation(
            "接続先URLに、ユーザー名やパスワードは含められません。APIキーは別の欄に入力してください。".into(),
        ));
    }
    if !secure && !is_local_url(s) {
        return Err(AppError::Validation(
            "このPCの外のサーバーには、https:// で接続してください（http ではAPIキーや作品の内容が暗号化されません）。"
                .into(),
        ));
    }
    Ok(s.to_string())
}

/// 接続先がこのPC内（ループバック）かどうか。
pub fn is_local_url(url: &str) -> bool {
    let rest = url
        .strip_prefix("http://")
        .or_else(|| url.strip_prefix("https://"))
        .unwrap_or(url);
    let authority = rest.split('/').next().unwrap_or("");
    let authority = authority.rsplit('@').next().unwrap_or(authority);
    let host = match authority.strip_prefix('[') {
        Some(inner) => inner.split(']').next().unwrap_or(""),
        None => authority.split(':').next().unwrap_or(""),
    };
    let host = host.to_lowercase();
    host == "localhost"
        || host
            .parse::<std::net::IpAddr>()
            .map(|ip| ip.is_loopback())
            .unwrap_or(false)
}

pub(crate) fn get_value(conn: &Connection, key: &str) -> AppResult<Option<String>> {
    Ok(conn
        .query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| r.get(0))
        .optional()?)
}

pub(crate) fn set_value(conn: &Connection, key: &str, value: &str) -> AppResult<()> {
    conn.execute(
        "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![key, value, now_ms()],
    )?;
    Ok(())
}

fn delete_value(conn: &Connection, key: &str) -> AppResult<()> {
    conn.execute("DELETE FROM settings WHERE key = ?1", [key])?;
    Ok(())
}

pub fn load(conn: &Connection) -> AppResult<AiSettings> {
    let provider = match get_value(conn, KEY_PROVIDER)?.as_deref() {
        Some("openai") => ProviderKind::OpenAi,
        _ => ProviderKind::Ollama,
    };
    let base_url = get_value(conn, KEY_BASE_URL)?
        .and_then(|v| normalize_base_url(&v).ok())
        .unwrap_or_else(|| DEFAULT_BASE_URL.to_string());
    let openai_base_url = get_value(conn, KEY_OPENAI_BASE_URL)?
        .and_then(|v| normalize_api_base_url(&v).ok())
        .unwrap_or_else(|| DEFAULT_OPENAI_BASE_URL.to_string());
    let model = get_value(conn, KEY_MODEL)?.filter(|m| !m.trim().is_empty());
    let num_ctx = get_value(conn, KEY_NUM_CTX)?
        .and_then(|v| v.parse::<u32>().ok())
        .filter(|n| (MIN_NUM_CTX..=MAX_NUM_CTX).contains(n))
        .unwrap_or(DEFAULT_NUM_CTX);
    // 同意は、同意した送信先のURLと、いまの接続先が一致するときだけ有効
    let remote_consent = get_value(conn, KEY_REMOTE_CONSENT)?.as_deref() == Some(openai_base_url.as_str());
    let is_local = match provider {
        ProviderKind::Ollama => is_local_url(&base_url),
        ProviderKind::OpenAi => is_local_url(&openai_base_url),
    };
    Ok(AiSettings {
        provider,
        base_url,
        openai_base_url,
        model,
        num_ctx,
        is_local,
        remote_consent,
        has_api_key: secrets::has_key(),
    })
}

/// Ollamaの設定を保存する。`model` が None のときは選択中のモデルを変えず、空文字なら選択を解除する。
pub fn save(
    conn: &Connection,
    base_url: &str,
    model: Option<&str>,
    num_ctx: u32,
) -> AppResult<AiSettings> {
    let base_url = normalize_base_url(base_url)?;
    if !(MIN_NUM_CTX..=MAX_NUM_CTX).contains(&num_ctx) {
        return Err(AppError::Validation(format!(
            "コンテキスト長は{MIN_NUM_CTX}〜{MAX_NUM_CTX}の範囲で指定してください。"
        )));
    }

    set_value(conn, KEY_BASE_URL, &base_url)?;
    set_value(conn, KEY_NUM_CTX, &num_ctx.to_string())?;
    if let Some(model) = model {
        let model = model.trim();
        if model.is_empty() {
            delete_value(conn, KEY_MODEL)?;
        } else {
            set_value(conn, KEY_MODEL, model)?;
        }
    }
    load(conn)
}

/// 接続先の種類と、OpenAI互換APIの接続先・同意を保存する。
///
/// - OpenAI互換APIでこのPCの外のサーバーを使うには、`remote_consent` が true（作品の内容を送ることへの同意）が必要。
///   同意は、そのときの接続先URLに対して記録し、URLを変えると無効になる。
/// - 接続先の種類を変えたときは、選択中のモデルを解除する（モデル名は接続先ごとに違うため）。
/// - 検証に失敗したときは、何も保存しない。
pub fn save_provider(
    conn: &Connection,
    provider: ProviderKind,
    openai_base_url: Option<&str>,
    remote_consent: bool,
) -> AppResult<AiSettings> {
    let current = load(conn)?;
    let url = match openai_base_url {
        Some(u) => normalize_api_base_url(u)?,
        None => current.openai_base_url.clone(),
    };
    let remote = !is_local_url(&url);
    if provider == ProviderKind::OpenAi && remote && !remote_consent {
        return Err(AppError::Validation(
            "作品の内容（本文・設定など）が外部のサービスに送信されます。送信先を確認して、同意にチェックを入れてください。".into(),
        ));
    }

    set_value(conn, KEY_OPENAI_BASE_URL, &url)?;
    if remote && remote_consent {
        set_value(conn, KEY_REMOTE_CONSENT, &url)?;
    } else {
        delete_value(conn, KEY_REMOTE_CONSENT)?;
    }
    if current.provider != provider {
        set_value(conn, KEY_PROVIDER, provider.as_str())?;
        delete_value(conn, KEY_MODEL)?;
    }
    load(conn)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    #[test]
    fn normalize_accepts_http_and_trims() {
        assert_eq!(
            normalize_base_url("  http://127.0.0.1:11434/  ").unwrap(),
            "http://127.0.0.1:11434"
        );
        assert_eq!(normalize_base_url("http://localhost:11434").unwrap(), "http://localhost:11434");
    }

    #[test]
    fn normalize_rejects_bad_urls() {
        for bad in ["", "   ", "127.0.0.1:11434", "https://example.com", "http://", "http://a b", "http://a?x=1", "ftp://a"] {
            assert!(
                matches!(normalize_base_url(bad), Err(AppError::Validation(_))),
                "{bad:?} は拒否されるべき"
            );
        }
    }

    #[test]
    fn api_url_accepts_https_anywhere_and_http_only_locally() {
        assert_eq!(
            normalize_api_base_url("  https://api.openai.com/v1/  ").unwrap(),
            "https://api.openai.com/v1"
        );
        assert_eq!(
            normalize_api_base_url("https://openrouter.ai/api/v1").unwrap(),
            "https://openrouter.ai/api/v1"
        );
        assert_eq!(
            normalize_api_base_url("http://localhost:1234/v1").unwrap(),
            "http://localhost:1234/v1"
        );
        assert_eq!(
            normalize_api_base_url("http://127.0.0.1:8080/v1").unwrap(),
            "http://127.0.0.1:8080/v1"
        );
    }

    #[test]
    fn api_url_rejects_unsafe_or_malformed_urls() {
        for bad in [
            "",
            "   ",
            "api.openai.com/v1",
            "ftp://example.com",
            "https://",
            "https://a b/v1",
            "https://example.com/v1?key=1",
            "https://example.com/v1#x",
            "https://user:pass@example.com/v1",
            "http://example.com/v1",
            "http://192.168.1.10:1234/v1",
        ] {
            assert!(
                matches!(normalize_api_base_url(bad), Err(AppError::Validation(_))),
                "{bad:?} は拒否されるべき"
            );
        }
    }

    #[test]
    fn local_url_detection() {
        for local in [
            "http://127.0.0.1:11434",
            "http://localhost:11434",
            "http://LOCALHOST",
            "http://127.0.0.2:8080",
            "http://[::1]:11434",
            "http://user@localhost:11434",
            "https://localhost:8443/v1",
        ] {
            assert!(is_local_url(local), "{local} はローカル");
        }
        for remote in [
            "http://192.168.1.10:11434",
            "http://example.com:11434",
            "http://localhost.example.com",
            "http://10.0.0.5",
            "https://api.openai.com/v1",
        ] {
            assert!(!is_local_url(remote), "{remote} はローカルではない");
        }
    }

    #[test]
    fn defaults_when_nothing_saved() {
        let conn = db::open_in_memory().unwrap();
        let s = load(&conn).unwrap();
        assert_eq!(s.provider, ProviderKind::Ollama);
        assert_eq!(s.base_url, DEFAULT_BASE_URL);
        assert_eq!(s.openai_base_url, DEFAULT_OPENAI_BASE_URL);
        assert_eq!(s.model, None);
        assert_eq!(s.num_ctx, DEFAULT_NUM_CTX);
        assert!(s.is_local);
        assert!(!s.remote_consent);
        assert_eq!(s.active_base_url(), DEFAULT_BASE_URL);
    }

    #[test]
    fn save_and_load_round_trip() {
        let conn = db::open_in_memory().unwrap();
        let saved = save(&conn, "http://192.168.1.10:11434/", Some(" my-model "), 16384).unwrap();
        assert_eq!(saved.base_url, "http://192.168.1.10:11434");
        assert_eq!(saved.model.as_deref(), Some("my-model"));
        assert_eq!(saved.num_ctx, 16384);
        assert!(!saved.is_local);
        assert_eq!(load(&conn).unwrap(), saved);
    }

    #[test]
    fn model_none_keeps_and_empty_clears() {
        let conn = db::open_in_memory().unwrap();
        save(&conn, DEFAULT_BASE_URL, Some("m1"), DEFAULT_NUM_CTX).unwrap();

        let kept = save(&conn, DEFAULT_BASE_URL, None, 4096).unwrap();
        assert_eq!(kept.model.as_deref(), Some("m1"));
        assert_eq!(kept.num_ctx, 4096);

        let cleared = save(&conn, DEFAULT_BASE_URL, Some(""), 4096).unwrap();
        assert_eq!(cleared.model, None);
    }

    #[test]
    fn save_rejects_invalid_values_without_changing_anything() {
        let conn = db::open_in_memory().unwrap();
        save(&conn, DEFAULT_BASE_URL, Some("m1"), 8192).unwrap();

        assert!(matches!(
            save(&conn, "https://x", None, 8192).unwrap_err(),
            AppError::Validation(_)
        ));
        assert!(matches!(
            save(&conn, DEFAULT_BASE_URL, None, 100).unwrap_err(),
            AppError::Validation(_)
        ));
        assert!(matches!(
            save(&conn, DEFAULT_BASE_URL, None, MAX_NUM_CTX + 1).unwrap_err(),
            AppError::Validation(_)
        ));
        assert_eq!(load(&conn).unwrap().num_ctx, 8192);
    }

    // ---- 接続先の種類（OpenAI互換API） ----

    #[test]
    fn switching_to_a_remote_api_requires_consent() {
        let conn = db::open_in_memory().unwrap();
        let err = save_provider(&conn, ProviderKind::OpenAi, Some("https://api.openai.com/v1"), false).unwrap_err();
        assert!(matches!(err, AppError::Validation(m) if m.contains("同意")));
        let s = load(&conn).unwrap();
        assert_eq!(s.provider, ProviderKind::Ollama, "同意が無ければ何も変わらない");
        assert_eq!(s.openai_base_url, DEFAULT_OPENAI_BASE_URL);

        let s = save_provider(&conn, ProviderKind::OpenAi, Some("https://api.openai.com/v1"), true).unwrap();
        assert_eq!(s.provider, ProviderKind::OpenAi);
        assert!(!s.is_local);
        assert!(s.remote_consent);
        assert_eq!(s.active_base_url(), "https://api.openai.com/v1");
        assert_eq!(load(&conn).unwrap(), s);
    }

    #[test]
    fn a_local_api_server_needs_no_consent() {
        let conn = db::open_in_memory().unwrap();
        let s = save_provider(&conn, ProviderKind::OpenAi, Some("http://localhost:1234/v1"), false).unwrap();
        assert_eq!(s.provider, ProviderKind::OpenAi);
        assert!(s.is_local);
        assert!(!s.remote_consent);
    }

    #[test]
    fn consent_is_tied_to_the_destination_and_lapses_when_it_changes() {
        let conn = db::open_in_memory().unwrap();
        save_provider(&conn, ProviderKind::OpenAi, Some("https://api.openai.com/v1"), true).unwrap();

        // 送信先を変えて、同意を付けずに保存しようとすると、拒否される（以前の同意は新しい送信先に引き継がれない）
        let err = save_provider(&conn, ProviderKind::OpenAi, Some("https://openrouter.ai/api/v1"), false).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));
        assert!(load(&conn).unwrap().remote_consent, "失敗したときは、元の設定のまま");

        // Ollamaに戻して送信先だけ変えると、同意は外れる
        let s = save_provider(&conn, ProviderKind::Ollama, Some("https://openrouter.ai/api/v1"), false).unwrap();
        assert_eq!(s.provider, ProviderKind::Ollama);
        assert!(!s.remote_consent);
    }

    #[test]
    fn changing_the_provider_clears_the_selected_model_but_saving_the_same_one_keeps_it() {
        let conn = db::open_in_memory().unwrap();
        save(&conn, DEFAULT_BASE_URL, Some("llama3"), DEFAULT_NUM_CTX).unwrap();

        let same = save_provider(&conn, ProviderKind::Ollama, None, false).unwrap();
        assert_eq!(same.model.as_deref(), Some("llama3"), "種類が変わらなければ、モデルは残る");

        let changed = save_provider(&conn, ProviderKind::OpenAi, Some("http://localhost:1234/v1"), false).unwrap();
        assert_eq!(changed.model, None, "種類を変えたら、モデルの選択は解除される");
    }

    #[test]
    fn save_provider_rejects_bad_urls_without_changing_anything() {
        let conn = db::open_in_memory().unwrap();
        for bad in ["", "http://example.com/v1", "https://user:pw@example.com/v1"] {
            assert!(matches!(
                save_provider(&conn, ProviderKind::OpenAi, Some(bad), true).unwrap_err(),
                AppError::Validation(_)
            ));
        }
        let s = load(&conn).unwrap();
        assert_eq!(s.provider, ProviderKind::Ollama);
        assert_eq!(s.openai_base_url, DEFAULT_OPENAI_BASE_URL);
    }

    #[test]
    fn provider_kind_json_matches_the_frontend_contract() {
        assert_eq!(serde_json::to_value(ProviderKind::Ollama).unwrap(), serde_json::json!("ollama"));
        assert_eq!(serde_json::to_value(ProviderKind::OpenAi).unwrap(), serde_json::json!("openai"));
        assert_eq!(serde_json::from_str::<ProviderKind>("\"openai\"").unwrap(), ProviderKind::OpenAi);
    }
}
