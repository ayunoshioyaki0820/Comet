pub mod migrations;

use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

use rusqlite::Connection;

use crate::error::{AppError, AppResult};

/// Tauriの管理状態として保持するDB接続。
pub struct Database(pub Mutex<Connection>);

impl Database {
    /// 接続のロックを取得して処理を実行する。ロックは処理が終わると解放されるので、
    /// 非同期処理の待ち（await）の間は保持しないこと。
    pub fn with<T>(&self, f: impl FnOnce(&Connection) -> AppResult<T>) -> AppResult<T> {
        let conn = self
            .0
            .lock()
            .map_err(|_| AppError::Internal("データベースのロックに失敗しました。".into()))?;
        f(&conn)
    }
}

/// ファイルDBを開き、PRAGMA設定とマイグレーションを適用する。
pub fn open(path: &Path) -> AppResult<Connection> {
    let mut conn = Connection::open(path)?;
    configure(&conn)?;
    // マイグレーションの前に、ファイルが壊れていないか確認する（壊れたDBを変更しないため）
    check_integrity(&conn)?;
    migrations::run(&mut conn)?;
    Ok(conn)
}

/// テスト用のインメモリDB。
#[cfg(test)]
pub fn open_in_memory() -> AppResult<Connection> {
    let mut conn = Connection::open_in_memory()?;
    configure(&conn)?;
    migrations::run(&mut conn)?;
    Ok(conn)
}

fn configure(conn: &Connection) -> AppResult<()> {
    // 他の処理がDBを使用中でも、すぐには失敗せず、最大5秒待つ。
    conn.busy_timeout(Duration::from_millis(BUSY_TIMEOUT_MS))?;
    // 外部キー制約は接続ごとに有効化が必要。
    conn.pragma_update(None, "foreign_keys", "ON")?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    Ok(())
}

/// DBが使用中のときに待つ最大時間（ミリ秒）。
const BUSY_TIMEOUT_MS: u64 = 5000;

/// ファイルの破損を簡易検査する（PRAGMA quick_check）。問題があれば、内容を添えて Err にする。
pub(crate) fn check_integrity(conn: &Connection) -> AppResult<()> {
    let mut stmt = conn.prepare("PRAGMA quick_check")?;
    let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
    let messages = rows.collect::<Result<Vec<_>, _>>()?;
    if messages.len() == 1 && messages[0] == "ok" {
        return Ok(());
    }
    let detail = messages.iter().take(3).cloned().collect::<Vec<_>>().join(" / ");
    Err(AppError::Validation(format!(
        "データベースファイルの破損が見つかりました（{detail}）。"
    )))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn foreign_keys_are_enabled() {
        let conn = open_in_memory().unwrap();
        let enabled: i64 = conn
            .query_row("PRAGMA foreign_keys", [], |row| row.get(0))
            .unwrap();
        assert_eq!(enabled, 1);
    }

    #[test]
    fn busy_timeout_is_set() {
        let conn = open_in_memory().unwrap();
        let ms: i64 = conn
            .query_row("PRAGMA busy_timeout", [], |row| row.get(0))
            .unwrap();
        assert_eq!(ms, BUSY_TIMEOUT_MS as i64);
    }

    #[test]
    fn quick_check_passes_on_a_healthy_db() {
        let conn = open_in_memory().unwrap();
        check_integrity(&conn).unwrap();
    }

    fn temp_db_path() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("comet-db-{}", crate::knowledge::common::new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("comet.db")
    }

    fn remove_dir_of(path: &Path) {
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn file_db_can_be_reopened() {
        let path = temp_db_path();
        drop(open(&path).unwrap());
        let conn = open(&path).unwrap();
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert!(version >= 1);
        drop(conn);
        remove_dir_of(&path);
    }

    #[test]
    fn refuses_a_db_from_a_newer_version_and_leaves_it_as_is() {
        let path = temp_db_path();
        let conn = open(&path).unwrap();
        conn.pragma_update(None, "user_version", 9999).unwrap();
        drop(conn);

        let err = open(&path).unwrap_err();
        assert!(matches!(err, AppError::Validation(_)));

        let raw = Connection::open(&path).unwrap();
        let version: i64 = raw
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, 9999, "バージョンは書き換えられない");
        drop(raw);
        remove_dir_of(&path);
    }

    #[test]
    fn refuses_a_file_that_is_not_a_database_without_modifying_it() {
        let path = temp_db_path();
        let garbage = "これはデータベースではありません。".repeat(50);
        std::fs::write(&path, garbage.as_bytes()).unwrap();

        assert!(open(&path).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), garbage.as_bytes(), "ファイルは変更されない");
        remove_dir_of(&path);
    }

    #[test]
    fn a_locked_db_fails_with_a_friendly_message_when_the_wait_runs_out() {
        let path = temp_db_path();
        let holder = open(&path).unwrap();
        let writer = open(&path).unwrap();
        writer.busy_timeout(Duration::from_millis(50)).unwrap();

        holder.execute_batch("BEGIN IMMEDIATE").unwrap(); // 書き込みロックを握ったままにする
        let err: AppError = writer.execute_batch("BEGIN IMMEDIATE").unwrap_err().into();
        let message = err.to_string();
        assert!(message.contains("使用中"), "{message}");
        assert!(!message.contains("locked"), "{message}");

        holder.execute_batch("ROLLBACK").unwrap();
        drop(holder);
        drop(writer);
        remove_dir_of(&path);
    }

    #[test]
    fn a_short_lock_is_waited_out_and_the_write_succeeds() {
        let path = temp_db_path();
        let holder = open(&path).unwrap();
        let writer = open(&path).unwrap(); // busy_timeout は5秒
        holder.execute_batch("BEGIN IMMEDIATE").unwrap();

        let releaser = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(200));
            holder.execute_batch("COMMIT").unwrap();
            holder
        });

        let started = std::time::Instant::now();
        crate::knowledge::project::create(&writer, "待ってから保存した作品").unwrap();
        assert!(started.elapsed() >= Duration::from_millis(100), "ロックが解けるまで待っている");

        drop(releaser.join().unwrap());
        let names: Vec<String> = crate::knowledge::project::list(&writer)
            .unwrap()
            .into_iter()
            .map(|p| p.name)
            .collect();
        assert_eq!(names, vec!["待ってから保存した作品".to_string()]);
        drop(writer);
        remove_dir_of(&path);
    }

    #[test]
    fn page_corruption_in_the_middle_of_the_file_is_not_opened() {
        use std::io::{Seek, SeekFrom, Write};

        let path = temp_db_path();
        drop(open(&path).unwrap()); // 閉じるときに、内容がすべてメインのファイルへ書き出される
        let len = std::fs::metadata(&path).unwrap().len();
        assert!(len >= 4096 * 5, "テストに十分な大きさのDBであること（{len}バイト）");

        // 2〜4ページ目（テーブルの根にあたる部分）を壊す。1ページ目（ヘッダー）は残す。
        let mut file = std::fs::OpenOptions::new().write(true).open(&path).unwrap();
        file.seek(SeekFrom::Start(4096)).unwrap();
        file.write_all(&vec![0xFF; 4096 * 3]).unwrap();
        drop(file);

        let err = open(&path).unwrap_err();
        assert!(matches!(err, AppError::Validation(_) | AppError::Db(_)), "{err}");
        remove_dir_of(&path);
    }
}
