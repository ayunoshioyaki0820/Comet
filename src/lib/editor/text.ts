/**
 * 文字数カウント。改行を除いた文字数（サロゲートペアは1文字）。
 * Rust側の `char_count`（改行を除く content_text の文字数）と同じ定義にしている。
 */
export function countChars(text: string): number {
  return Array.from(text.replace(/[\r\n]/g, "")).length;
}
