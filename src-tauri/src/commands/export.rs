use crate::error::AppResult;
use crate::export;

/// Markdownの書き出し。`path` は保存ダイアログでユーザーが選んだパス。
#[tauri::command]
pub fn export_markdown_file(path: String, contents: String) -> AppResult<()> {
    export::write_markdown(&path, &contents)
}
