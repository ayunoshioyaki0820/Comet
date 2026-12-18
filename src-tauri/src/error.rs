use serde::Serialize;

/// フロントエンドへ返すエラー。表示用メッセージの文字列としてシリアライズされる。
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("{}", db_error_message(.0))]
    Db(#[from] rusqlite::Error),

    #[error("ファイル操作エラー: {0}")]
    Io(#[from] std::io::Error),

    #[error("{0}")]
    Validation(String),

    #[error("{0}")]
    NotFound(String),

    #[error("{0}")]
    Ai(String),

    #[error("内部エラー: {0}")]
    Internal(String),
}

/// DBエラーの表示文。他の処理が使用中（ロック）のときは、英語のままではなく対処がわかる文にする。
fn db_error_message(e: &rusqlite::Error) -> String {
    let busy = matches!(
        e,
        rusqlite::Error::SqliteFailure(err, _)
            if matches!(
                err.code,
                rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked
            )
    );
    if busy {
        "他の処理がデータを使用中です。少し待ってから、もう一度お試しください。".to_string()
    } else {
        format!("データベースエラー: {e}")
    }
}

impl Serialize for AppError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;

#[cfg(test)]
mod tests {
    use super::*;

    fn sqlite_failure(code: i32) -> rusqlite::Error {
        rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(code), None)
    }

    #[test]
    fn busy_and_locked_get_a_friendly_message() {
        for code in [5, 6] {
            let message = AppError::from(sqlite_failure(code)).to_string();
            assert!(message.contains("使用中"), "{message}");
            assert!(!message.contains("database"), "{message}");
        }
    }

    #[test]
    fn other_db_errors_keep_their_detail() {
        let message = AppError::from(sqlite_failure(11)).to_string();
        assert!(message.starts_with("データベースエラー: "), "{message}");
    }

    #[test]
    fn errors_serialize_as_their_display_string() {
        let json = serde_json::to_string(&AppError::Validation("入力を確認してください。".into())).unwrap();
        assert_eq!(json, "\"入力を確認してください。\"");
    }
}
