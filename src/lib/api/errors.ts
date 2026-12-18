/** invoke() の失敗値（Rust側のAppErrorは文字列）を表示用メッセージにする。 */
export function toErrorMessage(error: unknown): string {
  if (typeof error === "string" && error.length > 0) return error;
  if (error instanceof Error && error.message) return error.message;
  return "不明なエラーが発生しました。";
}
