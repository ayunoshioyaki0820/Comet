//! データフォルダの場所。
//!
//! 通常は OS のアプリデータフォルダ。自動テスト（E2E）が本物の作品データに触れないよう、
//! デバッグビルドに限り、環境変数 `COMET_DATA_DIR` で差し替えられる（製品版では無視する）。

use std::ffi::OsString;
use std::path::PathBuf;

use tauri::{AppHandle, Manager, Runtime};

use crate::error::{AppError, AppResult};

/// `COMET_DATA_DIR` の値を、データフォルダの差し替えとして使うか決める。デバッグビルド以外では常に使わない。
fn override_dir(value: Option<OsString>, debug_build: bool) -> Option<PathBuf> {
    if !debug_build {
        return None;
    }
    value.filter(|v| !v.is_empty()).map(PathBuf::from)
}

/// Comet のデータ（comet.db、backups/ など）を置くフォルダ。
pub fn data_dir<R: Runtime>(app: &AppHandle<R>) -> AppResult<PathBuf> {
    if let Some(dir) = override_dir(std::env::var_os("COMET_DATA_DIR"), cfg!(debug_assertions)) {
        return Ok(dir);
    }
    app.path()
        .app_data_dir()
        .map_err(|e| AppError::Internal(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn override_is_used_only_in_debug_builds() {
        let value = Some(OsString::from("C:\\temp\\comet-e2e"));
        assert_eq!(
            override_dir(value.clone(), true),
            Some(PathBuf::from("C:\\temp\\comet-e2e"))
        );
        assert_eq!(override_dir(value, false), None, "製品版では環境変数を無視する");
    }

    #[test]
    fn empty_or_missing_values_are_ignored() {
        assert_eq!(override_dir(None, true), None);
        assert_eq!(override_dir(Some(OsString::new()), true), None);
    }
}
