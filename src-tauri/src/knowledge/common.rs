//! 各リポジトリ共通のヘルパー（ID生成・時刻・入力検証）。

use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OptionalExtension};
use uuid::Uuid;

use crate::error::{AppError, AppResult};

pub const MAX_TITLE_CHARS: usize = 200;
pub const MAX_SUMMARY_CHARS: usize = 10_000;
pub const MAX_CONTENT_BYTES: usize = 5_000_000;
pub const MAX_ATTRIBUTES_BYTES: usize = 100_000;
/// 1つのEntityに付けられる別名の最大件数。
pub const MAX_ALIASES: usize = 20;
/// 別名1件の最大文字数。
pub const MAX_ALIAS_CHARS: usize = 50;

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// UUID v7（時刻順に並ぶ一意なID）。
pub fn new_id() -> String {
    Uuid::now_v7().to_string()
}

/// 必須の短い文字列（名前・タイトル）。前後の空白を除去して返す。
pub fn validate_name(label: &str, value: &str, max_chars: usize) -> AppResult<String> {
    let v = value.trim();
    if v.is_empty() {
        return Err(AppError::Validation(format!("{label}を入力してください。")));
    }
    if v.chars().count() > max_chars {
        return Err(AppError::Validation(format!(
            "{label}は{max_chars}文字以内で入力してください。"
        )));
    }
    Ok(v.to_string())
}

/// 空でもよい文章（概要・説明）。文字数だけ検証し、内容はそのまま返す。
pub fn validate_text(label: &str, value: &str, max_chars: usize) -> AppResult<String> {
    if value.chars().count() > max_chars {
        return Err(AppError::Validation(format!(
            "{label}は{max_chars}文字以内で入力してください。"
        )));
    }
    Ok(value.to_string())
}

pub fn require_project(conn: &Connection, project_id: &str) -> AppResult<()> {
    let found: Option<i64> = conn
        .query_row("SELECT 1 FROM projects WHERE id = ?1", [project_id], |r| {
            r.get(0)
        })
        .optional()?;
    found
        .map(|_| ())
        .ok_or_else(|| AppError::NotFound("作品が見つかりません。".into()))
}

/// 並べ替え用のIDリストが、現在の要素と重複・過不足なく一致しているか検証する。
pub fn ensure_same_set<'a>(
    existing: impl Iterator<Item = &'a str>,
    ordered: &[String],
) -> AppResult<()> {
    use std::collections::HashSet;

    let existing: HashSet<&str> = existing.collect();
    let given: HashSet<&str> = ordered.iter().map(String::as_str).collect();
    if given.len() != ordered.len() || given != existing {
        return Err(AppError::Validation(
            "並べ替えの対象が現在の一覧と一致しません。画面を更新してもう一度お試しください。".into(),
        ));
    }
    Ok(())
}
