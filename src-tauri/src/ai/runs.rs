//! AI実行履歴（ai_runs）。AIとのやり取りの記録であり、作品データではない。

use rusqlite::{params, Connection, Row};
use serde::Serialize;

use super::types::{ChatUsage, SourceRef};
use crate::error::{AppError, AppResult};
use crate::knowledge::common::{new_id, now_ms};

/// 実行の終わり方。開始時の running は `start` が記録するので、ここには含めない。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunStatus {
    Completed,
    Cancelled,
    Failed,
}

impl RunStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            RunStatus::Completed => "completed",
            RunStatus::Cancelled => "cancelled",
            RunStatus::Failed => "failed",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiRun {
    pub id: String,
    pub project_id: String,
    pub kind: String,
    pub model: String,
    pub status: String,
    pub prompt: String,
    pub response: String,
    pub context_refs: Vec<SourceRef>,
    pub context_chars: i64,
    pub error: Option<String>,
    pub prompt_tokens: Option<i64>,
    pub completion_tokens: Option<i64>,
    pub started_at: i64,
    pub finished_at: Option<i64>,
}

const COLS: &str = "id, project_id, kind, model, status, prompt, response, context_refs, context_chars, error, prompt_tokens, completion_tokens, started_at, finished_at";

fn from_row(row: &Row<'_>) -> rusqlite::Result<AiRun> {
    let refs_json: String = row.get(7)?;
    let context_refs = serde_json::from_str::<Vec<SourceRef>>(&refs_json).map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(7, rusqlite::types::Type::Text, e.to_string().into())
    })?;
    Ok(AiRun {
        id: row.get(0)?,
        project_id: row.get(1)?,
        kind: row.get(2)?,
        model: row.get(3)?,
        status: row.get(4)?,
        prompt: row.get(5)?,
        response: row.get(6)?,
        context_refs,
        context_chars: row.get(8)?,
        error: row.get(9)?,
        prompt_tokens: row.get(10)?,
        completion_tokens: row.get(11)?,
        started_at: row.get(12)?,
        finished_at: row.get(13)?,
    })
}

/// 実行の開始を記録する（状態は running）。実行IDを返す。
pub fn start(
    conn: &Connection,
    project_id: &str,
    kind: &str,
    model: &str,
    prompt: &str,
    refs: &[SourceRef],
    context_chars: usize,
) -> AppResult<String> {
    let id = new_id();
    let refs_json = serde_json::to_string(refs).map_err(|e| AppError::Internal(e.to_string()))?;
    conn.execute(
        "INSERT INTO ai_runs (id, project_id, kind, model, status, prompt, context_refs, context_chars, started_at)
         VALUES (?1, ?2, ?3, ?4, 'running', ?5, ?6, ?7, ?8)",
        params![id, project_id, kind, model, prompt, refs_json, context_chars as i64, now_ms()],
    )?;
    Ok(id)
}

/// 実行の結果を記録する。
pub fn finish(
    conn: &Connection,
    id: &str,
    status: RunStatus,
    response: &str,
    error: Option<&str>,
    usage: &ChatUsage,
) -> AppResult<()> {
    conn.execute(
        "UPDATE ai_runs
         SET status = ?1, response = ?2, error = ?3, prompt_tokens = ?4, completion_tokens = ?5, finished_at = ?6
         WHERE id = ?7",
        params![
            status.as_str(),
            response,
            error,
            usage.prompt_tokens.map(|n| n as i64),
            usage.completion_tokens.map(|n| n as i64),
            now_ms(),
            id
        ],
    )?;
    Ok(())
}

/// 新しい順に返す。
pub fn list(conn: &Connection, project_id: &str, limit: usize) -> AppResult<Vec<AiRun>> {
    let limit = limit.clamp(1, 200) as i64;
    let mut stmt = conn.prepare(&format!(
        "SELECT {COLS} FROM ai_runs WHERE project_id = ?1 ORDER BY started_at DESC, id DESC LIMIT ?2"
    ))?;
    let rows = stmt.query_map(params![project_id, limit], from_row)?;
    let runs = rows.collect::<Result<Vec<_>, _>>()?;
    Ok(runs)
}

/// アプリが生成の途中で終了した場合に running のまま残った記録を、失敗として整理する。
pub fn mark_interrupted(conn: &Connection) -> AppResult<usize> {
    let changed = conn.execute(
        "UPDATE ai_runs
         SET status = 'failed', error = 'アプリが終了したため、生成が中断されました。', finished_at = ?1
         WHERE status = 'running'",
        [now_ms()],
    )?;
    Ok(changed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;
    use crate::knowledge::project;

    fn refs() -> Vec<SourceRef> {
        vec![SourceRef {
            kind: "scene".into(),
            id: "s1".into(),
            title: "出発の朝".into(),
        }]
    }

    #[test]
    fn start_finish_and_list() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();

        let id = start(&conn, &p.id, "chat", "model-a", "主人公の目的は？", &refs(), 1234).unwrap();
        let running = list(&conn, &p.id, 10).unwrap();
        assert_eq!(running.len(), 1);
        assert_eq!(running[0].status, "running");
        assert_eq!(running[0].context_refs, refs());
        assert_eq!(running[0].context_chars, 1234);

        let usage = ChatUsage {
            prompt_tokens: Some(100),
            completion_tokens: Some(20),
        };
        finish(&conn, &id, RunStatus::Completed, "旅に出ることです。", None, &usage).unwrap();

        let done = &list(&conn, &p.id, 10).unwrap()[0];
        assert_eq!(done.status, "completed");
        assert_eq!(done.response, "旅に出ることです。");
        assert_eq!(done.prompt_tokens, Some(100));
        assert_eq!(done.completion_tokens, Some(20));
        assert!(done.finished_at.is_some());
        assert_eq!(done.error, None);
    }

    #[test]
    fn failed_and_cancelled_keep_partial_response_and_error() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();

        let a = start(&conn, &p.id, "chat", "m", "q1", &[], 0).unwrap();
        finish(&conn, &a, RunStatus::Cancelled, "途中まで", None, &ChatUsage::default()).unwrap();
        let b = start(&conn, &p.id, "chat", "m", "q2", &[], 0).unwrap();
        finish(&conn, &b, RunStatus::Failed, "", Some("接続できません"), &ChatUsage::default()).unwrap();

        let runs = list(&conn, &p.id, 10).unwrap();
        let cancelled = runs.iter().find(|r| r.id == a).unwrap();
        assert_eq!((cancelled.status.as_str(), cancelled.response.as_str()), ("cancelled", "途中まで"));
        let failed = runs.iter().find(|r| r.id == b).unwrap();
        assert_eq!(failed.error.as_deref(), Some("接続できません"));
    }

    #[test]
    fn list_is_scoped_and_limited() {
        let conn = db::open_in_memory().unwrap();
        let p1 = project::create(&conn, "作品1").unwrap();
        let p2 = project::create(&conn, "作品2").unwrap();
        for i in 0..5 {
            start(&conn, &p1.id, "chat", "m", &format!("q{i}"), &[], 0).unwrap();
        }
        start(&conn, &p2.id, "chat", "m", "other", &[], 0).unwrap();

        assert_eq!(list(&conn, &p1.id, 3).unwrap().len(), 3);
        assert_eq!(list(&conn, &p1.id, 100).unwrap().len(), 5);
        assert_eq!(list(&conn, &p2.id, 100).unwrap().len(), 1);
    }

    #[test]
    fn mark_interrupted_only_touches_running() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        let running = start(&conn, &p.id, "chat", "m", "q", &[], 0).unwrap();
        let done = start(&conn, &p.id, "chat", "m", "q", &[], 0).unwrap();
        finish(&conn, &done, RunStatus::Completed, "ok", None, &ChatUsage::default()).unwrap();

        assert_eq!(mark_interrupted(&conn).unwrap(), 1);
        let runs = list(&conn, &p.id, 10).unwrap();
        assert_eq!(runs.iter().find(|r| r.id == running).unwrap().status, "failed");
        assert_eq!(runs.iter().find(|r| r.id == done).unwrap().status, "completed");
        assert_eq!(mark_interrupted(&conn).unwrap(), 0);
    }

    #[test]
    fn deleting_project_deletes_runs() {
        let conn = db::open_in_memory().unwrap();
        let p = project::create(&conn, "作品").unwrap();
        start(&conn, &p.id, "chat", "m", "q", &[], 0).unwrap();

        project::delete(&conn, &p.id).unwrap();
        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM ai_runs", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 0);
    }
}
