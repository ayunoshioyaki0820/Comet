/**
 * AIの接続先（OpenAI互換API）に関する、画面用の補助。画面に依存しない純粋な処理だけを置く。
 * 「このPC内か」の判定は、Rust側（ai::settings::is_local_url）と同じ考え方。最終的な検証はRust側が行う。
 */

/** よく使う接続先。URLは、`/chat/completions` の手前までのもの。 */
export interface ApiPreset {
  label: string;
  url: string;
}

export const API_PRESETS: readonly ApiPreset[] = [
  { label: "OpenAI", url: "https://api.openai.com/v1" },
  { label: "OpenRouter", url: "https://openrouter.ai/api/v1" },
  { label: "Groq", url: "https://api.groq.com/openai/v1" },
  { label: "Gemini（互換）", url: "https://generativelanguage.googleapis.com/v1beta/openai" },
  { label: "LM Studio（このPC）", url: "http://localhost:1234/v1" },
];

function parse(url: string): URL | null {
  try {
    return new URL(url.trim());
  } catch {
    return null;
  }
}

/** 接続先のホスト名（表示用）。URLとして読めないときは、入力をそのまま返す。 */
export function hostOf(url: string): string {
  return parse(url)?.hostname || url.trim();
}

/** 接続先がこのPC内（localhost・ループバック）か。URLとして読めないときは false（外部として扱う）。 */
export function isLocalApiUrl(url: string): boolean {
  const parsed = parse(url);
  if (!parsed) return false;
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return host === "localhost" || host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host);
}
