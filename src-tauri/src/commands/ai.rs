use tauri::ipc::Channel;
use tauri::State;

use super::with_conn;
use crate::ai::chat::{self, ActiveRuns, ChatEvent, ChatOutcome, ChatParams};
use crate::ai::decision::capability::{self, ModelCapability};
use crate::ai::decision::config::{self as decision_config, DecisionConfig};
use crate::ai::decision::engine::{self, DecisionReport, DecisionTask};
use crate::ai::decision::eval::{self, EvalReport};
use crate::ai::decision::probe::{self, ProbeReport};
use crate::ai::expand::{self, ExpandOutcome, ExpandParams, ExpandSource};
use crate::ai::ollama::OllamaProvider;
use crate::ai::provider::Provider;
use crate::ai::runs::{self, AiRun};
use crate::ai::secrets;
use crate::ai::settings::{self, AiSettings, ProviderKind};
use crate::ai::types::{ChatMessage, ModelInfo, ProviderStatus};
use crate::db::Database;
use crate::error::{AppError, AppResult};
use crate::knowledge::common::now_ms;

/// 判定エンジン（診断・精度テスト）は、Ollama特有の機能（確率の取得など）に依存する。
/// 接続先がOpenAI互換APIのときは使えないので、理由を伝えて断る。
fn ollama_for_decision(settings: &AiSettings) -> AppResult<OllamaProvider> {
    if settings.provider != ProviderKind::Ollama {
        return Err(AppError::Validation(
            "判定エンジンの診断・精度テストは、Ollama専用です。AIタブの設定で、接続先をOllamaにしてから実行してください。".into(),
        ));
    }
    OllamaProvider::new(&settings.base_url)
}

/// 使っているAIの接続状態（OllamaまたはOpenAI互換API）。接続できなくても Err にはせず、理由を返す。
#[tauri::command]
pub async fn ai_status(db: State<'_, Database>) -> AppResult<ProviderStatus> {
    let settings = with_conn(&db, settings::load)?;
    match Provider::from_settings(&settings) {
        Ok(provider) => Ok(provider.status().await),
        // 外部送信に同意していないといった、通信を始める前の理由。接続できない状態として理由を返す
        Err(e) => Ok(ProviderStatus {
            connected: false,
            version: None,
            base_url: settings.active_base_url().to_string(),
            error: Some(e.to_string()),
        }),
    }
}

#[tauri::command]
pub async fn ai_list_models(db: State<'_, Database>) -> AppResult<Vec<ModelInfo>> {
    let settings = with_conn(&db, settings::load)?;
    Provider::from_settings(&settings)?.list_models().await
}

#[tauri::command]
pub fn ai_get_settings(db: State<'_, Database>) -> AppResult<AiSettings> {
    with_conn(&db, settings::load)
}

/// `model` が null のときは選択中のモデルを変えず、空文字なら選択を解除する。（Ollamaの接続先・コンテキスト長と、選択中のモデル）
#[tauri::command]
pub fn ai_save_settings(
    db: State<'_, Database>,
    base_url: String,
    model: Option<String>,
    num_ctx: u32,
) -> AppResult<AiSettings> {
    with_conn(&db, |c| settings::save(c, &base_url, model.as_deref(), num_ctx))
}

/// 接続先の種類（Ollama / OpenAI互換API）と、OpenAI互換APIの接続先・外部送信の同意を保存する。
/// このPCの外のサーバーを使うには、作品の内容を送ることへの同意が必要。接続先の種類を変えると、選択中のモデルは解除される。
#[tauri::command]
pub fn ai_save_provider(
    db: State<'_, Database>,
    provider: ProviderKind,
    openai_base_url: Option<String>,
    remote_consent: bool,
) -> AppResult<AiSettings> {
    with_conn(&db, |c| {
        settings::save_provider(c, provider, openai_base_url.as_deref(), remote_consent)
    })
}

/// APIキーを保存する（DBとは別ファイル。バックアップには含まれない）。キーは画面に返さない。
#[tauri::command]
pub fn ai_set_api_key(key: String) -> AppResult<()> {
    secrets::store()
        .ok_or_else(|| AppError::Internal("APIキーの保存先を準備できていません。".into()))?
        .set(&key)
}

/// 保存済みのAPIキーを削除する。未設定でもエラーにしない。
#[tauri::command]
pub fn ai_clear_api_key() -> AppResult<()> {
    match secrets::store() {
        Some(store) => store.clear(),
        None => Ok(()),
    }
}

/// 質問に答える。進捗は `on_event` に流れ、完了後に結果が返る。
#[tauri::command]
pub async fn ai_chat(
    db: State<'_, Database>,
    active: State<'_, ActiveRuns>,
    project_id: String,
    scene_id: Option<String>,
    entity_id: Option<String>,
    question: String,
    history: Vec<ChatMessage>,
    model: String,
    on_event: Channel<ChatEvent>,
) -> AppResult<ChatOutcome> {
    let params = ChatParams {
        project_id,
        scene_id,
        entity_id,
        question,
        history,
        model,
    };
    chat::run_chat(&db, &active, params, |event| {
        let _ = on_event.send(event);
    })
    .await
}

/// 実行中の生成を中止する。中止できたら true。
#[tauri::command]
pub fn ai_cancel(active: State<'_, ActiveRuns>, run_id: String) -> bool {
    active.cancel(&run_id)
}

/// LABのアイデア展開。起点（アイデア／シーン／人物・設定）と指示から、候補を生成して返す。
/// 候補は保存しない（保存は、利用者が選んだ案を create_idea で行う）。
/// `request_id` は画面が決める中止用のキーで、`ai_cancel` に渡すと生成を中止できる。
#[tauri::command]
pub async fn ai_expand_ideas(
    db: State<'_, Database>,
    active: State<'_, ActiveRuns>,
    project_id: String,
    source: ExpandSource,
    instruction: String,
    count: usize,
    model: String,
    request_id: Option<String>,
) -> AppResult<ExpandOutcome> {
    let params = ExpandParams {
        project_id,
        source,
        instruction,
        count,
        model,
        request_id,
    };
    expand::run_expand(&db, &active, params).await
}

#[tauri::command]
pub fn ai_list_runs(
    db: State<'_, Database>,
    project_id: String,
    limit: Option<usize>,
) -> AppResult<Vec<AiRun>> {
    with_conn(&db, |c| runs::list(c, &project_id, limit.unwrap_or(50)))
}

/// 判定エンジン（Decision Engine）の技術検証。作品データには触れない。
/// モデルを呼び出せた場合は、結果から作った「対応状況」を設定テーブルに保存する。
/// モデルの読み込みを含め、数十秒〜数分かかることがある。
#[tauri::command]
pub async fn ai_probe_decision(db: State<'_, Database>, model: String) -> AppResult<ProbeReport> {
    let model = model.trim().to_string();
    if model.is_empty() {
        return Err(AppError::Validation("検証するモデルを選んでください。".into()));
    }
    let settings = with_conn(&db, settings::load)?;
    let provider = ollama_for_decision(&settings)?;
    let status = provider.status().await;
    if !status.connected {
        return Err(AppError::Ai(
            status.error.unwrap_or_else(|| "Ollamaに接続できません。".into()),
        ));
    }
    let report = probe::run_probe(&provider, &model, status.version).await;

    // モデルを呼び出せなかった場合（未取得・名前違いなど）は保存しない
    if report.warmup_error.is_none() {
        // 更新日時は、モデルが入れ替えられたかの判定に使う（取得できなくても保存は続ける）
        let modified_at = provider
            .list_models()
            .await
            .ok()
            .and_then(|models| models.into_iter().find(|m| m.name == model))
            .and_then(|m| m.modified_at);
        let found = ModelCapability::from_summary(
            &model,
            modified_at,
            report.ollama_version.clone(),
            now_ms(),
            &report.summary,
        );
        with_conn(&db, |c| capability::save(c, &found)).map_err(|e| {
            AppError::Internal(format!("検証は完了しましたが、結果を保存できませんでした: {e}"))
        })?;
    }
    Ok(report)
}

/// 保存されている、モデルごとの判定への対応状況（モデル名順）。
#[tauri::command]
pub fn ai_list_capabilities(db: State<'_, Database>) -> AppResult<Vec<ModelCapability>> {
    with_conn(&db, capability::list)
}

/// 判定エンジン（Decision Engine）で、文章に対する質問を判定する。
/// 方式は、モデルごとの対応状況（診断の結果）から選ぶ。結果は提案であり、作品データは変更しない。
#[tauri::command]
pub async fn ai_decide(
    db: State<'_, Database>,
    model: String,
    text: String,
    task: DecisionTask,
) -> AppResult<DecisionReport> {
    let model = model.trim().to_string();
    if model.is_empty() {
        return Err(AppError::Validation("判定に使うモデルを選んでください。".into()));
    }
    let (settings, cfg, found) = with_conn(&db, |c| {
        let settings = settings::load(c)?;
        let cfg = decision_config::load_for_model(c, &model)?;
        let found = capability::list(c)?.into_iter().find(|x| x.model == model);
        Ok((settings, cfg, found))
    })?;
    let provider = ollama_for_decision(&settings)?;
    let mut report =
        engine::decide(&provider, &model, found.as_ref(), settings.num_ctx, &cfg, &text, &task).await?;

    // 検証後にモデルやOllamaが変わっていれば、結果は返すが再検証を促す
    if let Some(cap) = &found {
        let status = provider.status().await;
        let modified_at = provider
            .list_models()
            .await
            .ok()
            .and_then(|models| models.into_iter().find(|m| m.name == model))
            .and_then(|m| m.modified_at);
        if !cap.is_current(&modified_at, &status.version) {
            report.warnings.push(
                "このモデルの検証後に、モデルまたは Ollama が変わっています。診断を再実行してください。".to_string(),
            );
        }
    }
    Ok(report)
}

/// そのモデルの判定の閾値（モデルごとの保存がなければ、共通の既定値）。
#[tauri::command]
pub fn ai_get_decision_config(db: State<'_, Database>, model: String) -> AppResult<DecisionConfig> {
    with_conn(&db, |c| decision_config::load_for_model(c, &model))
}

/// そのモデルの判定の閾値を検証して保存する。範囲外の値はエラー。保存後の値を返す。
#[tauri::command]
pub fn ai_save_decision_config(
    db: State<'_, Database>,
    model: String,
    config: DecisionConfig,
) -> AppResult<DecisionConfig> {
    with_conn(&db, |c| decision_config::save_for_model(c, &model, &config))
}

/// 判定精度テスト。正解つきの文章・質問を判定エンジンに通して、正答率と、適切な閾値の目安を測る。
/// 作品データには触れず、何も保存しない（閾値の適用は、画面から保存コマンドを呼ぶ）。数分かかることがある。
#[tauri::command]
pub async fn ai_evaluate_decision(db: State<'_, Database>, model: String) -> AppResult<EvalReport> {
    let model = model.trim().to_string();
    if model.is_empty() {
        return Err(AppError::Validation("評価するモデルを選んでください。".into()));
    }
    let (settings, cfg, found) = with_conn(&db, |c| {
        let settings = settings::load(c)?;
        let cfg = decision_config::load_for_model(c, &model)?;
        let found = capability::list(c)?.into_iter().find(|x| x.model == model);
        Ok((settings, cfg, found))
    })?;
    let provider = ollama_for_decision(&settings)?;
    eval::run_eval(&provider, &model, found.as_ref(), settings.num_ctx, &cfg).await
}
