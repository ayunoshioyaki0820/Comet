//! 外部APIのAPIキーの保存。
//!
//! バックアップ（.cometbak）はDB全体を書き出すので、キーをDBに入れると、バックアップを誰かに渡したときに
//! キーも渡ってしまう。そのため、DBとは別のファイル（データフォルダの `ai_api_key`）に置く。
//! 画面にはキーを返さない（保存済みかどうかだけを知らせる）。

use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use crate::error::{AppError, AppResult};

const FILE_NAME: &str = "ai_api_key";
/// APIキーの最大文字数（実在のキーより十分長い値）。
pub const MAX_KEY_CHARS: usize = 512;

pub struct SecretStore {
    path: PathBuf,
    cache: Mutex<Option<String>>,
}

impl SecretStore {
    /// データフォルダのキーのファイルを読み込む。無い・空なら、キーは未設定。
    pub fn open(data_dir: &Path) -> Self {
        let path = data_dir.join(FILE_NAME);
        let cached = std::fs::read_to_string(&path)
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        Self {
            path,
            cache: Mutex::new(cached),
        }
    }

    pub fn get(&self) -> Option<String> {
        self.cache.lock().ok().and_then(|guard| guard.clone())
    }

    /// キーを検証して保存する。一時ファイルに書いてから置き換えるので、途中で失敗しても既存のキーは壊れない。
    pub fn set(&self, key: &str) -> AppResult<()> {
        let key = validate_key(key)?;
        let mut tmp = self.path.as_os_str().to_owned();
        tmp.push(".tmp");
        let tmp = PathBuf::from(tmp);

        std::fs::write(&tmp, key.as_bytes())?;
        restrict_permissions(&tmp);
        if let Err(e) = std::fs::rename(&tmp, &self.path) {
            let _ = std::fs::remove_file(&tmp);
            return Err(e.into());
        }
        if let Ok(mut guard) = self.cache.lock() {
            *guard = Some(key);
        }
        Ok(())
    }

    /// キーを削除する。未設定でもエラーにしない。
    pub fn clear(&self) -> AppResult<()> {
        match std::fs::remove_file(&self.path) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
        if let Ok(mut guard) = self.cache.lock() {
            *guard = None;
        }
        Ok(())
    }
}

/// 前後の空白を除き、使える形か検証する。通信の見出し（ヘッダー）に入れるので、空白・改行・半角以外は拒否する。
fn validate_key(key: &str) -> AppResult<String> {
    let key = key.trim();
    if key.is_empty() {
        return Err(AppError::Validation("APIキーを入力してください。".into()));
    }
    if key.chars().count() > MAX_KEY_CHARS {
        return Err(AppError::Validation(format!(
            "APIキーは{MAX_KEY_CHARS}文字以内で入力してください。"
        )));
    }
    if !key.is_ascii() || key.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err(AppError::Validation(
            "APIキーに、空白・改行・全角文字は使えません。コピーし直してください。".into(),
        ));
    }
    Ok(key.to_string())
}

#[cfg(unix)]
fn restrict_permissions(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
}

/// Windowsでは、ユーザーのデータフォルダの権限（本人だけが読める）にまかせる。
#[cfg(not(unix))]
fn restrict_permissions(_path: &Path) {}

// ---- アプリ全体で使う1つの保管庫 ------------------------------------------------

static GLOBAL: OnceLock<SecretStore> = OnceLock::new();

/// 起動時に1回呼ぶ。2回目以降は何もしない。
pub fn init(data_dir: &Path) {
    let _ = GLOBAL.set(SecretStore::open(data_dir));
}

pub fn store() -> Option<&'static SecretStore> {
    GLOBAL.get()
}

/// 保存されているAPIキー。未設定（または未初期化）なら None。
pub fn get_key() -> Option<String> {
    store().and_then(|s| s.get())
}

pub fn has_key() -> bool {
    get_key().is_some()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::knowledge::common::new_id;

    struct Tmp(PathBuf);

    impl Tmp {
        fn new() -> Tmp {
            let dir = std::env::temp_dir().join(format!("comet-secret-{}", new_id()));
            std::fs::create_dir_all(&dir).unwrap();
            Tmp(dir)
        }
    }

    impl Drop for Tmp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn starts_empty_then_saves_and_clears() {
        let tmp = Tmp::new();
        let store = SecretStore::open(&tmp.0);
        assert_eq!(store.get(), None);

        store.set("  sk-test-123  ").unwrap();
        assert_eq!(store.get().as_deref(), Some("sk-test-123"), "前後の空白は除く");
        assert!(!tmp.0.join("ai_api_key.tmp").exists(), "一時ファイルが残らない");

        store.clear().unwrap();
        assert_eq!(store.get(), None);
        assert!(!tmp.0.join("ai_api_key").exists());
        store.clear().unwrap(); // 未設定でもエラーにしない
    }

    #[test]
    fn the_saved_key_is_read_again_after_a_restart() {
        let tmp = Tmp::new();
        SecretStore::open(&tmp.0).set("sk-abc").unwrap();
        assert_eq!(SecretStore::open(&tmp.0).get().as_deref(), Some("sk-abc"));
    }

    #[test]
    fn replacing_the_key_overwrites_the_old_one() {
        let tmp = Tmp::new();
        let store = SecretStore::open(&tmp.0);
        store.set("old-key").unwrap();
        store.set("new-key").unwrap();
        assert_eq!(store.get().as_deref(), Some("new-key"));
        assert_eq!(SecretStore::open(&tmp.0).get().as_deref(), Some("new-key"));
    }

    #[test]
    fn invalid_keys_are_rejected_and_the_existing_key_is_kept() {
        let tmp = Tmp::new();
        let store = SecretStore::open(&tmp.0);
        store.set("good-key").unwrap();

        let too_long = "a".repeat(MAX_KEY_CHARS + 1);
        for bad in ["", "   ", "has space", "line\nbreak", "全角のキー", too_long.as_str()] {
            assert!(
                matches!(store.set(bad), Err(AppError::Validation(_))),
                "{bad:?} は拒否されるべき"
            );
        }
        assert_eq!(store.get().as_deref(), Some("good-key"));
    }

    #[test]
    fn an_empty_file_means_no_key() {
        let tmp = Tmp::new();
        std::fs::write(tmp.0.join("ai_api_key"), "  \n").unwrap();
        assert_eq!(SecretStore::open(&tmp.0).get(), None);
    }
}
