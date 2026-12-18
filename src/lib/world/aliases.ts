/**
 * Entity の別名・呼称（aliases）を扱う純粋な関数。
 * 規則は Rust 側 `knowledge::entity::normalize_aliases` と揃えている（最終的な検証は Rust 側）。
 */

/** 1つのEntityに付けられる別名の最大件数（Rust側 `MAX_ALIASES` と同じ）。 */
export const MAX_ALIASES = 20;
/** 別名1件の最大文字数（Rust側 `MAX_ALIAS_CHARS` と同じ）。 */
export const MAX_ALIAS_CHARS = 50;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** 貼り付けなどで入った制御文字（改行・タブなど）を空白にして、前後の空白を除く。 */
// eslint-disable-next-line no-control-regex
const tidy = (raw: string) => raw.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim();

/**
 * 保存用に別名を整える：制御文字を空白にして前後の空白を除き、空のもの・名前と同じもの・
 * 重複（大文字小文字を区別しない）を除く。順番は入力のまま。件数・文字数の超過は入力欄側で防ぐので、ここでは切り捨てない。
 */
export function cleanAliases(name: string, aliases: readonly string[]): string[] {
  const nameTidy = tidy(name);
  const out: string[] = [];
  for (const raw of aliases) {
    const alias = tidy(raw);
    if (alias === "" || same(alias, nameTidy)) continue;
    if (out.some((kept) => same(kept, alias))) continue;
    out.push(alias);
  }
  return out;
}

/**
 * 画面に出す注意：名前と同じ別名、または同じ別名の重複（保存時に1つにまとめられる）。
 * 該当する別名を、重複を除いて返す。
 */
export function redundantAliases(name: string, aliases: readonly string[]): string[] {
  const nameTidy = tidy(name);
  const found: string[] = [];
  const seen: string[] = [];
  for (const raw of aliases) {
    const alias = tidy(raw);
    if (alias === "") continue;
    const redundant = same(alias, nameTidy) || seen.some((s) => same(s, alias));
    if (redundant && !found.some((f) => same(f, alias))) found.push(alias);
    seen.push(alias);
  }
  return found;
}
