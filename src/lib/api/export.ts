import { invoke } from "@tauri-apps/api/core";

/** Markdownファイルを書き出す。path は保存ダイアログでユーザーが選んだパス。 */
export const exportMarkdownFile = (path: string, contents: string) =>
  invoke<void>("export_markdown_file", { path, contents });
