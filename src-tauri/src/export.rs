//! ファイル書き出し。保存先のパスはユーザーが保存ダイアログで選んだものを受け取る。

use std::path::Path;

use crate::error::{AppError, AppResult};

/// Markdownファイル（.md）を書き出す。
/// 一時ファイルに書いてから置き換えるので、書き込み途中で失敗しても既存ファイルは壊れない。
pub fn write_markdown(path: &str, contents: &str) -> AppResult<()> {
    let target = Path::new(path);

    let is_markdown = target
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.eq_ignore_ascii_case("md"))
        .unwrap_or(false);
    if !is_markdown {
        return Err(AppError::Validation(
            "書き出せるのは .md ファイルのみです。".into(),
        ));
    }
    match target.parent() {
        Some(parent) if !parent.as_os_str().is_empty() && !parent.is_dir() => {
            return Err(AppError::Validation(
                "保存先のフォルダが見つかりません。".into(),
            ));
        }
        _ => {}
    }

    let mut tmp = target.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = std::path::PathBuf::from(tmp);

    std::fs::write(&tmp, contents)?;
    if let Err(e) = std::fs::rename(&tmp, target) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir() -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("comet-export-{}", crate::knowledge::common::new_id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn writes_and_overwrites_markdown() {
        let dir = temp_dir();
        let path = dir.join("本文.md");
        let path_str = path.to_str().unwrap();

        write_markdown(path_str, "# 一回目\n").unwrap();
        write_markdown(path_str, "# 二回目\n").unwrap();

        assert_eq!(std::fs::read_to_string(&path).unwrap(), "# 二回目\n");
        assert!(!dir.join("本文.md.tmp").exists(), "一時ファイルが残っていない");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn rejects_non_markdown_extension_and_missing_folder() {
        let dir = temp_dir();

        let txt = dir.join("a.txt");
        assert!(matches!(
            write_markdown(txt.to_str().unwrap(), "x").unwrap_err(),
            AppError::Validation(_)
        ));
        assert!(!txt.exists());

        let missing = dir.join("no-such-dir").join("a.md");
        assert!(matches!(
            write_markdown(missing.to_str().unwrap(), "x").unwrap_err(),
            AppError::Validation(_)
        ));
        let _ = std::fs::remove_dir_all(dir);
    }
}
