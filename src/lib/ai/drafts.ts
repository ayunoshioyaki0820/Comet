/**
 * 「概要」などの下書きをAIに作らせるための、指示文の組み立てと出力の整形。
 * 画面に依存しない純粋な処理だけを置く（テストできるようにするため）。
 * AIの出力は提案であり、作品のデータは、利用者が「適用」するまで変更されない。
 */

import type { EntityKind } from "../../types/knowledge";
import { ATTRIBUTE_PRESETS, ENTITY_KINDS, KIND_LABEL } from "../world/kinds";

/**
 * シーン概要 / シーンの登場人物のまとめ / シーンの設定（人物・場所・組織・世界設定）の抽出 / 人物・場所・組織・設定の概要。
 * 作品情報（本文・関連する人物・登場シーン・関係）は、AIチャット側が自動で集めて渡す。
 */
export type DraftKind = "sceneSummary" | "sceneCharacters" | "sceneEntities" | "entitySummary";

/** 画面に出す名前 */
export const DRAFT_LABEL: Record<DraftKind, string> = {
  sceneSummary: "シーン概要",
  sceneCharacters: "登場人物のまとめ",
  sceneEntities: "設定の抽出",
  entitySummary: "概要",
};

/** 登場人物のまとめの見出し。概要の末尾に追記するとき、この見出しから後ろを置き換える。 */
export const CHARACTERS_HEADING = "【登場人物】";

export interface DraftPromptOptions {
  /** 設定の名前（entitySummary のとき） */
  name?: string;
  /** 設定の種類の表示名（人物・場所など。entitySummary のとき） */
  kindLabel?: string;
}

/** AIへの指示文。出力は、そのまま欄に入れられる文章だけにするよう頼む。 */
export function buildDraftPrompt(kind: DraftKind, options: DraftPromptOptions = {}): string {
  switch (kind) {
    case "sceneSummary":
      return [
        "現在のシーンの「概要」を作成してください。",
        "- 本文に書かれている出来事だけを根拠にし、書かれていないことは足さない",
        "- 常体（〜する。）で、120〜200字の1段落にまとめる",
        "- 前置き・見出し・箇条書き・引用符は付けず、概要の文章だけを出力する",
        "- 本文がまだ無いときは「本文がまだありません。」とだけ出力する",
      ].join("\n");
    case "sceneCharacters":
      return [
        "現在のシーンに登場する人物を、次のJSON形式で出力してください。",
        '{"entities":[{"name":"名前","kind":"character","summary":"このシーンでの行動や立場（40字程度）","attributes":{"年齢":"17歳","性格":"穏やか"}}]}',
        "- 出力はJSONだけにする。前置き・説明・コードフェンス（```）は付けない",
        '- "kind" は常に "character" とする',
        `- "attributes" には、本文や作品情報に書かれている項目だけを入れる。項目名は ${ATTRIBUTE_PRESETS.character.join("・")} を優先し、値は短い文字列にする。分からない項目は入れない（推測で埋めない）`,
        "- 本文に登場する人物だけを挙げる。作品情報に人物設定があれば、その内容も踏まえる",
        '- 書かれていないことは足さない。登場人物がいないときは {"entities":[]} とだけ出力する',
      ].join("\n");
    case "sceneEntities":
      return [
        "現在のシーンの本文に登場する、人物・場所・組織・世界設定を、次のJSON形式で出力してください。",
        '{"entities":[{"name":"名前","kind":"character","summary":"本文から分かる内容（40字程度）","attributes":{"年齢":"17歳"}}]}',
        "- 出力はJSONだけにする。前置き・説明・コードフェンス（```）は付けない",
        `- "kind" は次のどれか：${ENTITY_KINDS.map((k) => `${k.kind}（${k.label}）`).join("・")}。world_setting は、この世界のルール・魔法・技術・用語・歴史など`,
        `- "attributes" には、本文や作品情報に書かれている項目だけを入れる。項目名は、種類ごとに次を優先する：${ENTITY_KINDS.map((k) => `${k.label}は ${ATTRIBUTE_PRESETS[k.kind].join("・")}`).join("／")}。値は短い文字列にする。分からない項目は入れない（推測で埋めない）`,
        "- 本文に名前や説明が出てくるものだけを挙げる。一般名詞（「道」「家」など）や、一度だけ触れられる些細なものは挙げない",
        "- 作品情報にすでに登録されている項目も、本文に登場するなら挙げてよい（名前は登録どおりに書く）",
        '- 書かれていないことは足さない。該当するものがないときは {"entities":[]} とだけ出力する',
      ].join("\n");
    case "entitySummary": {
      const target = options.name ? `「${options.name}」${options.kindLabel ? `（${options.kindLabel}）` : ""}` : "この項目";
      return [
        `${target}の「概要」を作成してください。`,
        "- 作品情報に書かれている設定・属性・登場シーン・関係だけを根拠にし、書かれていないことは足さない",
        "- 常体で、80〜150字の1段落にまとめ、物語での立場や役割、ほかの人物・場所との関係を含める",
        "- 前置き・見出し・箇条書き・引用符は付けず、概要の文章だけを出力する",
        "- 情報がほとんど無いときは、分かる範囲だけを短く書く",
      ].join("\n");
    }
  }
}

const THINK_BLOCK = /<think>[\s\S]*?<\/think>/g;
const OUTER_QUOTES: ReadonlyArray<readonly [string, string]> = [
  ["「", "」"],
  ["“", "”"],
  ['"', '"'],
];

/**
 * AIの回答を、概要の欄に入れられる形に整える。
 * 思考の出力（<think>）・全体を囲むコードフェンス・「概要：」のような見出し・全体を囲む引用符を取り除く。
 * ストリーム途中の未完成の文字列にも使える（思考の途中は空文字を返す）。
 */
export function cleanDraft(raw: string): string {
  let t = raw.replace(/\r\n?/g, "\n").replace(THINK_BLOCK, "");
  const open = t.indexOf("<think>");
  if (open >= 0) t = t.slice(0, open); // 閉じていない思考は、途中なので捨てる

  t = t.replace(/^\s*```[^\n]*\n?/, "").replace(/\n?```\s*$/, "").trim();
  t = t.replace(/^(?:シーン)?(?:概要|あらすじ|要約)\s*[:：]\s*/, "");

  for (const [a, b] of OUTER_QUOTES) {
    const inner = t.slice(1, -1);
    if (t.length >= 2 && t.startsWith(a) && t.endsWith(b) && !inner.includes(a) && !inner.includes(b)) {
      t = inner.trim();
      break;
    }
  }
  return t.replace(/\n{3,}/g, "\n\n");
}

/** 登場人物のまとめの先頭に、見出しが無ければ付ける。 */
export function withCharactersHeading(text: string): string {
  const t = text.trim();
  return t.startsWith(CHARACTERS_HEADING) ? t : `${CHARACTERS_HEADING}\n${t}`;
}

/**
 * 既存の概要の末尾に文章を追記する（空行で区切る）。
 * 追記する文章が登場人物のまとめ（見出し「【登場人物】」で始まる）のときは、
 * 既存の概要にある同じ見出し以降を置き換える（作り直したときに重複しないように）。
 */
export function appendToSummary(existing: string, addition: string): string {
  const add = addition.trim();
  if (add === "") return existing;
  let base = existing.trimEnd();
  if (add.startsWith(CHARACTERS_HEADING)) {
    const index = base.indexOf(CHARACTERS_HEADING);
    if (index >= 0) base = base.slice(0, index).trimEnd();
  }
  return base === "" ? add : `${base}\n\n${add}`;
}

/** AIがまとめた登場人物の1行ぶん（名前と、そのシーンでの行動・立場）。 */
export interface CharacterLine {
  name: string;
  summary: string;
}

/** 人物名として受け付ける最大文字数。これより長い行は、名前ではなく文章とみなして除く。 */
const MAX_CHARACTER_NAME = 60;

/**
 * 「登場人物のまとめ」の回答を、人物ごとの行に分ける。
 * 「名前：内容」（全角・半角のコロン）の形を読み取る。見出し「【登場人物】」、行頭の箇条書き記号・番号、
 * 太字の記号（**）、「記載なし」の行は取り除く。同じ名前は最初の1件だけ残す。
 * 名前の末尾の括弧書き（「アキラ（主人公）」）は、名前から外して内容の先頭に回す。
 */
export function parseCharacterLines(text: string): CharacterLine[] {
  const result: CharacterLine[] = [];
  const seen = new Set<string>();
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    let line = raw.trim();
    if (line.startsWith(CHARACTERS_HEADING)) line = line.slice(CHARACTERS_HEADING.length).trim();
    line = line
      .replace(/\*\*/g, "")
      .replace(/^(?:[-*・●•]|\d+[.)．）])\s*/, "")
      .trim();
    if (line === "" || /^(?:記載なし|該当なし|なし)$/.test(line)) continue;

    const split = /^([^：:]+)[：:]\s*(.*)$/.exec(line);
    let name = (split ? split[1] : line).trim();
    let summary = (split ? split[2] : "").trim();

    const paren = /^(.+?)[（(]([^）)]*)[）)]$/.exec(name);
    if (paren) {
      name = paren[1].trim();
      summary = [paren[2].trim(), summary].filter((s) => s !== "").join("。");
    }

    if (name === "" || [...name].length > MAX_CHARACTER_NAME || seen.has(name)) continue;
    seen.add(name);
    result.push({ name, summary });
  }
  return result;
}

// ---- WORLDに追加する提案（名前・種類・概要・属性）の読み取り ----

/** AIが提案した、WORLDに追加する1件ぶん。属性は「項目名→内容」（どちらも文字列）。 */
export interface EntityProposal {
  name: string;
  kind: EntityKind;
  summary: string;
  attributes: Record<string, string>;
}

export interface ParsedProposals {
  /** json=JSONとして読めた／lines=「名前：内容」の行として読んだ／none=読み取れる提案がない（壊れたJSONを含む） */
  format: "json" | "lines" | "none";
  proposals: EntityProposal[];
}

/**
 * 提案を受け取るときの上限。Rust側の検証（名前200文字・概要10,000文字・属性の合計100,000バイト）の範囲内に収まる値にしてある。
 * 超えた分は、名前・項目名の過長は項目ごと除き、概要と属性の値は切り詰める。
 */
export const PROPOSAL_LIMITS = {
  proposals: 50,
  name: MAX_CHARACTER_NAME,
  summary: 2000,
  attributeCount: 20,
  attributeKey: 30,
  attributeValue: 500,
} as const;

const KIND_ALIASES = new Map<string, EntityKind>();
for (const { kind, label } of ENTITY_KINDS) {
  KIND_ALIASES.set(kind, kind);
  KIND_ALIASES.set(label, kind);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 文字数（コードポイント）で切り詰める。 */
function clip(text: string, max: number): string {
  const chars = [...text];
  return chars.length <= max ? text : chars.slice(0, max).join("");
}

/** JSONとして読む。前後に文章があるときは、最初の { または [ から、対応する最後の } または ] までを読む。読めなければ undefined。 */
function parseJsonLoose(text: string): unknown {
  const t = text.trim();
  try {
    return JSON.parse(t);
  } catch {
    // 前後に文章がある場合へ
  }
  const start = t.search(/[{[]/);
  if (start < 0) return undefined;
  const end = t.lastIndexOf(t[start] === "{" ? "}" : "]");
  if (end <= start) return undefined;
  try {
    return JSON.parse(t.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

/** 提案の配列を取り出す。{"entities":[…]}・{"characters":[…]}・配列そのもの、のいずれか。 */
function proposalList(json: unknown): unknown[] | null {
  if (Array.isArray(json)) return json.length === 0 || json.some(isRecord) ? json : null;
  if (isRecord(json)) {
    for (const key of ["entities", "characters"]) {
      const value = json[key];
      if (Array.isArray(value)) return value;
    }
  }
  return null;
}

function attributeText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    return value
      .filter((v) => typeof v === "string" || typeof v === "number")
      .map((v) => String(v).trim())
      .filter((s) => s !== "")
      .join("、");
  }
  return "";
}

/** 属性を「項目名→内容」の文字列に整える。空の項目・同じ項目名・上限を超える分は除く。 */
function normalizeAttributes(raw: unknown): Record<string, string> {
  const result: Record<string, string> = {};
  if (!isRecord(raw)) return result;
  let count = 0;
  for (const [rawKey, rawValue] of Object.entries(raw)) {
    if (count >= PROPOSAL_LIMITS.attributeCount) break;
    const key = clip(rawKey.trim(), PROPOSAL_LIMITS.attributeKey);
    const value = clip(attributeText(rawValue), PROPOSAL_LIMITS.attributeValue);
    if (key === "" || key === "__proto__" || value === "") continue;
    if (Object.prototype.hasOwnProperty.call(result, key)) continue;
    result[key] = value;
    count += 1;
  }
  return result;
}

function normalizeProposal(raw: unknown, kinds: readonly EntityKind[]): EntityProposal | null {
  if (!isRecord(raw) || typeof raw.name !== "string") return null;
  const name = raw.name.trim();
  if (name === "" || [...name].length > PROPOSAL_LIMITS.name) return null;
  const fallbackKind: EntityKind = kinds.includes("character") ? "character" : (kinds[0] as EntityKind);
  const kind = (typeof raw.kind === "string" ? KIND_ALIASES.get(raw.kind.trim().toLowerCase()) : undefined) ?? fallbackKind;
  if (!kinds.includes(kind)) return null;
  const summary = clip(typeof raw.summary === "string" ? raw.summary.trim() : "", PROPOSAL_LIMITS.summary);
  return { name, kind, summary, attributes: normalizeAttributes(raw.attributes) };
}

/**
 * AIの回答を、WORLDに追加する提案（名前・種類・概要・属性）に読み取る。
 * JSON形式を第一に、受け取り側で厳密に検証する：名前が無い・長すぎる項目は除き、同じ名前は最初の1件だけ残し、
 * 種類は英語名・日本語の表示名のどちらも受け付ける（不明な種類は人物とみなす）。`kinds` を指定すると、その種類以外は除く。
 * JSONでなく「名前：内容」の行（従来の形式）で書かれていたときは、行として読む（人物のみ。属性は空）。
 * 壊れたJSON（途中で切れた・形式が違う）は、行として読むと意味のない行になるので、読み取れなかったもの（none）として扱う。
 */
export function parseEntityProposals(text: string, options: { kinds?: readonly EntityKind[] } = {}): ParsedProposals {
  const kinds = options.kinds ?? ENTITY_KINDS.map((k) => k.kind);
  const none: ParsedProposals = { format: "none", proposals: [] };
  if (kinds.length === 0) return none;

  const cleaned = cleanDraft(text);
  const list = proposalList(parseJsonLoose(cleaned));
  if (list) {
    const seen = new Set<string>();
    const proposals: EntityProposal[] = [];
    for (const raw of list) {
      if (proposals.length >= PROPOSAL_LIMITS.proposals) break;
      const proposal = normalizeProposal(raw, kinds);
      if (!proposal || seen.has(proposal.name)) continue;
      seen.add(proposal.name);
      proposals.push(proposal);
    }
    return { format: "json", proposals };
  }

  if (!kinds.includes("character") || /^[{[]/.test(cleaned)) return none;
  // 見出し「【登場人物】」が無いときは、「名前：内容」の形の行だけを人物として読む（前置きの一文を人物にしないため）
  const hasHeading = cleaned.startsWith(CHARACTERS_HEADING);
  const proposals = parseCharacterLines(cleaned)
    .filter((c) => !/[{}[\]"]/.test(c.name)) // JSONの断片が行として読まれたものは除く
    .filter((c) => hasHeading || c.summary !== "")
    .slice(0, PROPOSAL_LIMITS.proposals)
    .map((c): EntityProposal => ({
      name: c.name,
      kind: "character",
      summary: clip(c.summary, PROPOSAL_LIMITS.summary),
      attributes: {},
    }));
  return proposals.length > 0 ? { format: "lines", proposals } : none;
}

/** 提案を読みやすい文章にする（1件ごとに「名前：概要」、続けて属性を「　項目名：内容」と並べる。人物以外は名前の後ろに種類を付ける）。 */
export function formatProposals(proposals: readonly EntityProposal[]): string {
  return proposals
    .map((p) => {
      const kind = p.kind === "character" ? "" : `（${KIND_LABEL[p.kind]}）`;
      const head = `${p.name}${kind}${p.summary !== "" ? `：${p.summary}` : ""}`;
      const attributes = Object.entries(p.attributes).map(([key, value]) => `　${key}：${value}`);
      return [head, ...attributes].join("\n");
    })
    .join("\n");
}

/**
 * AIの回答を画面に出すときの表示用の文章。提案のJSONとして読めたときだけ、読みやすい文章にする。
 * それ以外（普通の文章・壊れたJSON・行形式）は、そのまま返す。コピーや保存には元の回答を使うこと。
 */
export function displayProposals(text: string): string {
  const parsed = parseEntityProposals(text);
  if (parsed.format !== "json") return text;
  return parsed.proposals.length > 0 ? formatProposals(parsed.proposals) : "追加できる項目は見つかりませんでした。";
}
