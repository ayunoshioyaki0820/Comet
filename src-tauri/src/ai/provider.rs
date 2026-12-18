//! 接続先の種類（Ollama / OpenAI互換API）を、呼び出し側が意識せずに使えるようにする層。
//! チャットとアイデア展開は、ここを通してAIを呼ぶ。判定エンジン（診断・精度テスト）は、
//! Ollama特有の機能（確率の取得など）に依存するため、Ollama専用のまま `OllamaProvider` を直接使う。

use tokio_util::sync::CancellationToken;

use super::ollama::OllamaProvider;
use super::openai::OpenAiProvider;
use super::secrets;
use super::settings::{AiSettings, ProviderKind};
use super::types::{ChatRequest, Completion, CompletionRequest, ModelInfo, ProviderStatus, StreamEnd};
use crate::error::{AppError, AppResult};

pub enum Provider {
    Ollama(OllamaProvider),
    OpenAi(OpenAiProvider),
}

impl Provider {
    /// 設定から、使う接続先を作る。
    /// OpenAI互換APIでこのPCの外のサーバーを使うときは、作品の内容を送ることへの同意が無ければ、通信せずにエラーにする。
    pub fn from_settings(settings: &AiSettings) -> AppResult<Self> {
        match settings.provider {
            ProviderKind::Ollama => Ok(Provider::Ollama(OllamaProvider::new(&settings.base_url)?)),
            ProviderKind::OpenAi => {
                if !settings.is_local && !settings.remote_consent {
                    return Err(AppError::Validation(
                        "外部のサービスへの送信に同意していないため、AIを使えません。AIタブの設定で、送信先と内容を確認して同意してください。"
                            .into(),
                    ));
                }
                Ok(Provider::OpenAi(OpenAiProvider::new(
                    &settings.openai_base_url,
                    secrets::get_key(),
                )?))
            }
        }
    }

    pub async fn status(&self) -> ProviderStatus {
        match self {
            Provider::Ollama(p) => p.status().await,
            Provider::OpenAi(p) => p.status().await,
        }
    }

    pub async fn list_models(&self) -> AppResult<Vec<ModelInfo>> {
        match self {
            Provider::Ollama(p) => p.list_models().await,
            Provider::OpenAi(p) => p.list_models().await,
        }
    }

    pub async fn chat_stream<F>(
        &self,
        req: &ChatRequest,
        cancel: &CancellationToken,
        on_token: F,
    ) -> AppResult<StreamEnd>
    where
        F: FnMut(&str),
    {
        match self {
            Provider::Ollama(p) => p.chat_stream(req, cancel, on_token).await,
            Provider::OpenAi(p) => p.chat_stream(req, cancel, on_token).await,
        }
    }

    pub async fn complete(&self, req: &CompletionRequest) -> AppResult<Completion> {
        match self {
            Provider::Ollama(p) => p.complete(req).await,
            Provider::OpenAi(p) => p.complete(req).await,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::settings;
    use crate::db;

    #[test]
    fn defaults_to_ollama() {
        let conn = db::open_in_memory().unwrap();
        let s = settings::load(&conn).unwrap();
        assert!(matches!(Provider::from_settings(&s), Ok(Provider::Ollama(_))));
    }

    #[test]
    fn a_local_api_server_works_without_consent() {
        let conn = db::open_in_memory().unwrap();
        let s = settings::save_provider(&conn, ProviderKind::OpenAi, Some("http://localhost:1234/v1"), false).unwrap();
        assert!(matches!(Provider::from_settings(&s), Ok(Provider::OpenAi(_))));
    }

    #[test]
    fn a_remote_api_needs_consent_before_any_communication() {
        let conn = db::open_in_memory().unwrap();
        let mut s = settings::save_provider(&conn, ProviderKind::OpenAi, Some("https://api.openai.com/v1"), true).unwrap();
        assert!(matches!(Provider::from_settings(&s), Ok(Provider::OpenAi(_))));

        s.remote_consent = false;
        let err = Provider::from_settings(&s).err().expect("同意が無ければ、使えない");
        assert!(matches!(err, AppError::Validation(m) if m.contains("同意")));
    }
}
