//! モデルごとの「判定への対応状況」の記録。診断（probe）の結果から作り、設定テーブルに保存する。
//! 判定エンジンは、この記録を見て方式（一括＋確率／1問ずつの確率／…）を選ぶ。
//! モデルが入れ替わったか、Ollamaが更新されたら、記録は古い（要再検証）ものとして扱う。

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use super::probe::ProbeSummary;
use crate::ai::settings::{get_value, set_value};
use crate::error::{AppError, AppResult};

const KEY_CAPABILITIES: &str = "ai.decision_capabilities";

/// 判定の方式。上にあるほど、少ない推論回数で確率つきの判定ができる。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum DecisionMethod {
    /// 構造化出力と確率を同時に使い、複数質問を1回の推論で確率つきに判定する。
    #[serde(rename = "batch-logprobs")]
    BatchLogprobs,
    /// 質問ごとに、先頭のトークン（Yes/No）の確率で判定する。
    #[serde(rename = "logprobs")]
    Logprobs,
    /// 構造化出力で複数質問をまとめる。確率はなく、自己申告の true/false のみ。
    #[serde(rename = "structured-batch")]
    StructuredBatch,
    /// 質問ごとに、出力された文字（Yes/No）だけを読む。確率はない。
    #[serde(rename = "individual-text")]
    IndividualText,
    /// このモデルは判定に使えない。
    #[serde(rename = "none")]
    Unavailable,
}

impl DecisionMethod {
    /// 診断の推奨方式の文字列から変換する。知らない値は「使えない」として扱う。
    pub fn from_label(label: &str) -> Self {
        match label {
            "batch-logprobs" => Self::BatchLogprobs,
            "logprobs" => Self::Logprobs,
            "structured-batch" => Self::StructuredBatch,
            "individual-text" => Self::IndividualText,
            _ => Self::Unavailable,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelCapability {
    pub model: String,
    /// 検証したときの、モデルの更新日時（Ollamaの値）。入れ替えられたかの判定に使う。
    pub model_modified_at: Option<String>,
    /// 検証したときのOllamaのバージョン。
    pub ollama_version: Option<String>,
    /// 検証した日時（UNIXミリ秒）。
    pub verified_at: i64,
    pub logprobs: bool,
    /// 英語の Yes/No が、先頭の1トークンで判定できるか。
    pub yes_no_single_token: bool,
    /// 先頭の候補に占める Yes/No の確率の合計の最小値。
    pub min_yes_no_coverage: Option<f64>,
    /// 構造化出力＋確率で、複数質問を1回で確率つきに判定できるか。
    pub batch_logprobs: bool,
    pub structured_output: bool,
    pub thinking_control: bool,
    pub recommended: DecisionMethod,
}

impl ModelCapability {
    pub fn from_summary(
        model: &str,
        model_modified_at: Option<String>,
        ollama_version: Option<String>,
        verified_at: i64,
        summary: &ProbeSummary,
    ) -> Self {
        Self {
            model: model.to_string(),
            model_modified_at,
            ollama_version,
            verified_at,
            logprobs: summary.logprobs_supported,
            yes_no_single_token: summary.single_token_decision,
            min_yes_no_coverage: summary.min_coverage,
            batch_logprobs: summary.batch_logprobs_ok,
            structured_output: summary.batch_ok,
            thinking_control: summary.thinking_control,
            recommended: DecisionMethod::from_label(summary.recommended),
        }
    }

    /// 検証したときと、モデルの更新日時・Ollamaのバージョンが同じか。違うときは「要再検証」。
    pub fn is_current(&self, model_modified_at: &Option<String>, ollama_version: &Option<String>) -> bool {
        &self.model_modified_at == model_modified_at && &self.ollama_version == ollama_version
    }
}

/// 保存されている対応状況の一覧（モデル名順）。
/// 記録が壊れていても失敗にはしない（無いものとして扱い、再検証で上書きされる）。
pub fn list(conn: &Connection) -> AppResult<Vec<ModelCapability>> {
    let Some(raw) = get_value(conn, KEY_CAPABILITIES)? else {
        return Ok(Vec::new());
    };
    let mut items: Vec<ModelCapability> = serde_json::from_str(&raw).unwrap_or_default();
    items.sort_by(|a, b| a.model.cmp(&b.model));
    Ok(items)
}

/// 対応状況を保存する。同じモデルの記録があれば置き換える。
pub fn save(conn: &Connection, capability: &ModelCapability) -> AppResult<()> {
    let mut items = list(conn)?;
    items.retain(|c| c.model != capability.model);
    items.push(capability.clone());
    items.sort_by(|a, b| a.model.cmp(&b.model));
    let json = serde_json::to_string(&items)
        .map_err(|e| AppError::Internal(format!("対応状況を保存用に変換できませんでした: {e}")))?;
    set_value(conn, KEY_CAPABILITIES, &json)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    fn summary(recommended: &'static str) -> ProbeSummary {
        ProbeSummary {
            logprobs_supported: true,
            single_token_decision: true,
            single_token_decision_ja: false,
            min_coverage: Some(0.9993),
            noul_accuracy: Some(1.0),
            choice_accuracy: Some(1.0),
            batch_ok: true,
            batch_accuracy: Some(1.0),
            batch_logprobs_ok: recommended == "batch-logprobs",
            batch_logprobs_accuracy: Some(1.0),
            batch_logprobs_min_coverage: Some(0.9964),
            failed_calls: 0,
            thinking_control: true,
            recommended,
            notes: Vec::new(),
        }
    }

    fn capability(model: &str, recommended: &'static str) -> ModelCapability {
        ModelCapability::from_summary(
            model,
            Some("2026-01-01T00:00:00Z".into()),
            Some("0.40.18".into()),
            1_000,
            &summary(recommended),
        )
    }

    #[test]
    fn from_label_maps_every_known_method_and_rejects_unknown() {
        assert_eq!(DecisionMethod::from_label("batch-logprobs"), DecisionMethod::BatchLogprobs);
        assert_eq!(DecisionMethod::from_label("logprobs"), DecisionMethod::Logprobs);
        assert_eq!(DecisionMethod::from_label("structured-batch"), DecisionMethod::StructuredBatch);
        assert_eq!(DecisionMethod::from_label("individual-text"), DecisionMethod::IndividualText);
        assert_eq!(DecisionMethod::from_label("none"), DecisionMethod::Unavailable);
        assert_eq!(DecisionMethod::from_label("something-new"), DecisionMethod::Unavailable);
    }

    #[test]
    fn from_summary_copies_the_measured_facts() {
        let c = capability("qwen3.5:latest", "batch-logprobs");
        assert_eq!(c.model, "qwen3.5:latest");
        assert_eq!(c.model_modified_at.as_deref(), Some("2026-01-01T00:00:00Z"));
        assert_eq!(c.ollama_version.as_deref(), Some("0.40.18"));
        assert_eq!(c.verified_at, 1_000);
        assert!(c.logprobs && c.yes_no_single_token && c.batch_logprobs);
        assert!(c.structured_output && c.thinking_control);
        assert_eq!(c.min_yes_no_coverage, Some(0.9993));
        assert_eq!(c.recommended, DecisionMethod::BatchLogprobs);

        let g = capability("gemma3:4b", "logprobs");
        assert!(!g.batch_logprobs);
        assert_eq!(g.recommended, DecisionMethod::Logprobs);
    }

    #[test]
    fn serializes_in_the_shape_the_frontend_expects() {
        let v = serde_json::to_value(capability("m", "batch-logprobs")).unwrap();
        assert_eq!(v["recommended"], serde_json::json!("batch-logprobs"));
        assert_eq!(serde_json::to_value(DecisionMethod::Unavailable).unwrap(), serde_json::json!("none"));
        assert!(v.get("modelModifiedAt").is_some());
        assert!(v.get("minYesNoCoverage").is_some());
        assert!(v.get("verifiedAt").is_some());
    }

    #[test]
    fn is_current_compares_model_update_time_and_ollama_version() {
        let c = capability("m", "logprobs");
        let modified = Some("2026-01-01T00:00:00Z".to_string());
        let version = Some("0.40.18".to_string());
        assert!(c.is_current(&modified, &version));
        assert!(!c.is_current(&Some("2026-02-01T00:00:00Z".to_string()), &version));
        assert!(!c.is_current(&modified, &Some("0.41.0".to_string())));
        assert!(!c.is_current(&None, &version));
        assert!(!c.is_current(&modified, &None));
    }

    #[test]
    fn empty_when_nothing_saved() {
        let conn = db::open_in_memory().unwrap();
        assert!(list(&conn).unwrap().is_empty());
    }

    #[test]
    fn save_and_list_round_trip_sorted_by_model() {
        let conn = db::open_in_memory().unwrap();
        save(&conn, &capability("qwen3.5:latest", "batch-logprobs")).unwrap();
        save(&conn, &capability("gemma3:4b", "logprobs")).unwrap();

        let items = list(&conn).unwrap();
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].model, "gemma3:4b");
        assert_eq!(items[1].model, "qwen3.5:latest");
        assert_eq!(items[1].recommended, DecisionMethod::BatchLogprobs);
    }

    #[test]
    fn saving_the_same_model_replaces_the_old_record() {
        let conn = db::open_in_memory().unwrap();
        save(&conn, &capability("gemma3:4b", "logprobs")).unwrap();

        let mut newer = capability("gemma3:4b", "batch-logprobs");
        newer.verified_at = 2_000;
        newer.ollama_version = Some("0.41.0".into());
        save(&conn, &newer).unwrap();

        let items = list(&conn).unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].verified_at, 2_000);
        assert_eq!(items[0].ollama_version.as_deref(), Some("0.41.0"));
        assert_eq!(items[0].recommended, DecisionMethod::BatchLogprobs);
    }

    #[test]
    fn a_corrupt_record_is_treated_as_empty_and_overwritten_by_the_next_save() {
        let conn = db::open_in_memory().unwrap();
        set_value(&conn, KEY_CAPABILITIES, "{これはJSONではない").unwrap();
        assert!(list(&conn).unwrap().is_empty());

        save(&conn, &capability("gemma3:4b", "logprobs")).unwrap();
        assert_eq!(list(&conn).unwrap().len(), 1);
    }
}
