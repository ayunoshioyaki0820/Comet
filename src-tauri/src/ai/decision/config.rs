//! 判定エンジンの閾値設定。固定にせず、設定として保存して調整できるようにする。
//! 確率の出方はモデルごとに違う（0か1に張り付くモデルもあれば、段階的に出るモデルもある）ので、
//! 閾値はモデルごとに保存する。保存されていないモデルは、共通の既定値（以前に保存された値、なければ組み込みの既定）を使う。
//! 適切な値は、判定精度テスト（`eval`）の結果から決める。

use std::collections::BTreeMap;

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use crate::ai::settings::{get_value, set_value};
use crate::error::{AppError, AppResult};

/// 全モデル共通の既定値（以前の版で保存された値）。
const KEY_CONFIG: &str = "ai.decision_config";
/// モデルごとの閾値（モデル名 → 閾値）。
const KEY_MODEL_CONFIGS: &str = "ai.decision_config_models";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DecisionConfig {
    /// 先頭の候補のうち、Yes/No（または選択肢）に入った確率の合計がこれ未満なら、確率を信頼しない。
    pub min_coverage: f64,
    /// Yes の確率がこれ以上なら「Yesと判定」。選択肢・段階評価では、最も高い確率がこれ以上なら確信ありとする。
    pub yes_threshold: f64,
    /// Yes の確率がこれ以下なら「Noと判定」。yes_threshold との間は「不確か」として扱う。
    pub no_threshold: f64,
}

impl Default for DecisionConfig {
    fn default() -> Self {
        Self { min_coverage: 0.9, yes_threshold: 0.85, no_threshold: 0.15 }
    }
}

impl DecisionConfig {
    pub fn validate(&self) -> AppResult<()> {
        let finite = [self.min_coverage, self.yes_threshold, self.no_threshold]
            .iter()
            .all(|v| v.is_finite());
        if !finite {
            return Err(AppError::Validation("閾値には数値を指定してください。".into()));
        }
        if !(0.5..=1.0).contains(&self.min_coverage) {
            return Err(AppError::Validation(
                "「確率を信頼する下限」は0.5〜1.0の範囲で指定してください。".into(),
            ));
        }
        if !(self.yes_threshold > 0.5 && self.yes_threshold <= 1.0) {
            return Err(AppError::Validation(
                "「Yesと判定する確率」は0.5より大きく1.0以下で指定してください。".into(),
            ));
        }
        if !(self.no_threshold >= 0.0 && self.no_threshold < 0.5) {
            return Err(AppError::Validation(
                "「Noと判定する確率」は0以上0.5未満で指定してください。".into(),
            ));
        }
        Ok(())
    }
}

/// 共通の既定値。未保存・壊れている・範囲外のときは組み込みの既定値。
fn load_shared(conn: &Connection) -> AppResult<DecisionConfig> {
    let Some(raw) = get_value(conn, KEY_CONFIG)? else {
        return Ok(DecisionConfig::default());
    };
    Ok(serde_json::from_str::<DecisionConfig>(&raw)
        .ok()
        .filter(|c| c.validate().is_ok())
        .unwrap_or_default())
}

/// モデルごとの閾値。記録が壊れていても失敗にはしない（無いものとして扱う）。範囲外の項目は捨てる。
fn load_overrides(conn: &Connection) -> AppResult<BTreeMap<String, DecisionConfig>> {
    let Some(raw) = get_value(conn, KEY_MODEL_CONFIGS)? else {
        return Ok(BTreeMap::new());
    };
    let mut map: BTreeMap<String, DecisionConfig> = serde_json::from_str(&raw).unwrap_or_default();
    map.retain(|_, c| c.validate().is_ok());
    Ok(map)
}

/// そのモデルで使う閾値。モデルごとの保存があればそれ、なければ共通の既定値。
pub fn load_for_model(conn: &Connection, model: &str) -> AppResult<DecisionConfig> {
    if let Some(found) = load_overrides(conn)?.get(model.trim()) {
        return Ok(found.clone());
    }
    load_shared(conn)
}

/// そのモデルの閾値を検証して保存する。範囲外の値は保存せずエラーにする。保存後の値を返す。
pub fn save_for_model(conn: &Connection, model: &str, config: &DecisionConfig) -> AppResult<DecisionConfig> {
    let model = model.trim();
    if model.is_empty() {
        return Err(AppError::Validation("閾値を保存するモデルを選んでください。".into()));
    }
    config.validate()?;
    let mut overrides = load_overrides(conn)?;
    overrides.insert(model.to_string(), config.clone());
    let json = serde_json::to_string(&overrides)
        .map_err(|e| AppError::Internal(format!("閾値を保存用に変換できませんでした: {e}")))?;
    set_value(conn, KEY_MODEL_CONFIGS, &json)?;
    load_for_model(conn, model)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    fn config(min_coverage: f64, yes: f64, no: f64) -> DecisionConfig {
        DecisionConfig { min_coverage, yes_threshold: yes, no_threshold: no }
    }

    #[test]
    fn default_is_valid() {
        assert!(DecisionConfig::default().validate().is_ok());
    }

    #[test]
    fn validate_rejects_out_of_range_values() {
        for bad in [
            config(0.4, 0.85, 0.15),
            config(1.1, 0.85, 0.15),
            config(0.9, 0.5, 0.15),
            config(0.9, 1.1, 0.15),
            config(0.9, 0.85, 0.5),
            config(0.9, 0.85, -0.1),
            config(f64::NAN, 0.85, 0.15),
            config(0.9, f64::INFINITY, 0.15),
        ] {
            assert!(matches!(bad.validate(), Err(AppError::Validation(_))), "{bad:?}");
        }
        assert!(config(0.5, 1.0, 0.0).validate().is_ok());
    }

    #[test]
    fn defaults_when_nothing_saved() {
        let conn = db::open_in_memory().unwrap();
        assert_eq!(load_for_model(&conn, "m").unwrap(), DecisionConfig::default());
    }

    #[test]
    fn a_saved_value_applies_only_to_that_model() {
        let conn = db::open_in_memory().unwrap();
        let saved = save_for_model(&conn, "qwen3.5:latest", &config(0.8, 0.7, 0.3)).unwrap();
        assert_eq!(saved, config(0.8, 0.7, 0.3));
        assert_eq!(load_for_model(&conn, "qwen3.5:latest").unwrap(), saved);
        assert_eq!(load_for_model(&conn, "gemma3:4b").unwrap(), DecisionConfig::default());
    }

    #[test]
    fn saving_again_replaces_only_that_models_value() {
        let conn = db::open_in_memory().unwrap();
        save_for_model(&conn, "a", &config(0.9, 0.9, 0.1)).unwrap();
        save_for_model(&conn, "b", &config(0.9, 0.6, 0.4)).unwrap();
        save_for_model(&conn, "a", &config(0.9, 0.8, 0.2)).unwrap();
        assert_eq!(load_for_model(&conn, "a").unwrap(), config(0.9, 0.8, 0.2));
        assert_eq!(load_for_model(&conn, "b").unwrap(), config(0.9, 0.6, 0.4));
    }

    #[test]
    fn models_without_their_own_value_use_the_shared_default_saved_by_earlier_versions() {
        let conn = db::open_in_memory().unwrap();
        set_value(&conn, KEY_CONFIG, r#"{"minCoverage":0.8,"yesThreshold":0.75,"noThreshold":0.25}"#).unwrap();
        assert_eq!(load_for_model(&conn, "any").unwrap(), config(0.8, 0.75, 0.25));

        save_for_model(&conn, "own", &config(0.9, 0.95, 0.05)).unwrap();
        assert_eq!(load_for_model(&conn, "own").unwrap(), config(0.9, 0.95, 0.05));
        assert_eq!(load_for_model(&conn, "other").unwrap(), config(0.8, 0.75, 0.25));
    }

    #[test]
    fn invalid_values_and_empty_model_names_are_not_saved() {
        let conn = db::open_in_memory().unwrap();
        save_for_model(&conn, "m", &config(0.8, 0.9, 0.1)).unwrap();
        assert!(matches!(save_for_model(&conn, "m", &config(0.2, 0.9, 0.1)), Err(AppError::Validation(_))));
        assert_eq!(load_for_model(&conn, "m").unwrap(), config(0.8, 0.9, 0.1));
        assert!(matches!(save_for_model(&conn, "  ", &DecisionConfig::default()), Err(AppError::Validation(_))));
    }

    #[test]
    fn corrupt_records_fall_back_to_defaults_and_bad_entries_are_dropped() {
        let conn = db::open_in_memory().unwrap();
        set_value(&conn, KEY_CONFIG, "{壊れた").unwrap();
        set_value(&conn, KEY_MODEL_CONFIGS, "これもJSONではない").unwrap();
        assert_eq!(load_for_model(&conn, "m").unwrap(), DecisionConfig::default());

        // 範囲外の項目だけが捨てられる
        set_value(
            &conn,
            KEY_MODEL_CONFIGS,
            r#"{"bad":{"minCoverage":0.1,"yesThreshold":0.9,"noThreshold":0.1},"good":{"minCoverage":0.9,"yesThreshold":0.8,"noThreshold":0.2}}"#,
        )
        .unwrap();
        assert_eq!(load_for_model(&conn, "bad").unwrap(), DecisionConfig::default());
        assert_eq!(load_for_model(&conn, "good").unwrap(), config(0.9, 0.8, 0.2));

        // 壊れた記録の上にも保存できる
        save_for_model(&conn, "m", &config(0.9, 0.7, 0.3)).unwrap();
        assert_eq!(load_for_model(&conn, "m").unwrap(), config(0.9, 0.7, 0.3));
    }
}
