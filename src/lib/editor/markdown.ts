/**
 * Tiptap JSON → Markdown 変換。
 *
 * 本文の正本は Tiptap JSON で、Markdown は書き出し専用の形式。
 * 対応: 段落・見出し・引用・箇条書き・番号付き・コードブロック・区切り線・改行、
 *       太字・斜体・取り消し線・インラインコード・リンク（下線は Markdown に無いので無視）。
 */

export interface TiptapMark {
  type: string;
  attrs?: Record<string, unknown>;
}

export interface TiptapNode {
  type?: string;
  attrs?: Record<string, unknown>;
  content?: TiptapNode[];
  marks?: TiptapMark[];
  text?: string;
}

export interface MarkdownOptions {
  /** 見出しレベルに足す値。作品全体を書き出すとき、章・シーンの見出しの下に収めるために使う。 */
  headingOffset?: number;
}

function parseContent(content: string | TiptapNode | null | undefined): TiptapNode | null {
  if (content == null) return null;
  if (typeof content !== "string") return content;
  if (content.trim() === "") return null;
  try {
    const parsed: unknown = JSON.parse(content);
    return typeof parsed === "object" && parsed !== null ? (parsed as TiptapNode) : null;
  } catch {
    return null;
  }
}

/** 本文（Tiptap JSON の文字列またはオブジェクト）を Markdown にする。空・不正な入力は空文字。 */
export function contentToMarkdown(
  content: string | TiptapNode | null | undefined,
  options: MarkdownOptions = {},
): string {
  const doc = parseContent(content);
  if (!doc) return "";
  return renderBlocks(doc.content ?? [], options.headingOffset ?? 0).join("\n\n");
}

function renderBlocks(nodes: TiptapNode[], offset: number): string[] {
  return nodes.map((n) => renderBlock(n, offset)).filter((s) => s !== "");
}

function renderBlock(node: TiptapNode, offset: number): string {
  switch (node.type) {
    case "paragraph":
      return escapeLineStart(renderInline(node.content ?? []));

    case "heading": {
      const level = Number(node.attrs?.level ?? 1);
      const depth = Math.min(6, Math.max(1, level + offset));
      const text = renderInline(node.content ?? []).replace(/\n/g, " ");
      return text === "" ? "" : `${"#".repeat(depth)} ${text}`;
    }

    case "blockquote": {
      const inner = renderBlocks(node.content ?? [], offset).join("\n\n");
      if (inner === "") return "";
      return inner
        .split("\n")
        .map((line) => (line === "" ? ">" : `> ${line}`))
        .join("\n");
    }

    case "bulletList":
      return (node.content ?? [])
        .map((item) => renderListItem(item, "- ", offset))
        .filter((s) => s !== "")
        .join("\n");

    case "orderedList": {
      const start = Number(node.attrs?.start ?? 1);
      return (node.content ?? [])
        .map((item, i) => renderListItem(item, `${start + i}. `, offset))
        .filter((s) => s !== "")
        .join("\n");
    }

    case "codeBlock": {
      const code = (node.content ?? []).map((c) => c.text ?? "").join("");
      const language = typeof node.attrs?.language === "string" ? node.attrs.language : "";
      const longestRun = Math.max(0, ...(code.match(/`+/g) ?? []).map((r) => r.length));
      const fence = "`".repeat(Math.max(3, longestRun + 1));
      return `${fence}${language}\n${code}\n${fence}`;
    }

    case "horizontalRule":
      return "---";

    default:
      // 未知のブロックは、中身があればそのまま展開する
      return node.content ? renderBlocks(node.content, offset).join("\n\n") : "";
  }
}

function renderListItem(item: TiptapNode, marker: string, offset: number): string {
  const body = renderBlocks(item.content ?? [], offset).join("\n");
  if (body === "") return "";
  const indent = " ".repeat(marker.length);
  return body
    .split("\n")
    .map((line, i) => (i === 0 ? `${marker}${line}` : line === "" ? "" : `${indent}${line}`))
    .join("\n");
}

function renderInline(nodes: TiptapNode[]): string {
  return nodes
    .map((n) => {
      if (n.type === "hardBreak") return "  \n";
      if (n.type === "text") return renderText(n);
      return n.content ? renderInline(n.content) : "";
    })
    .join("");
}

function renderText(node: TiptapNode): string {
  const raw = node.text ?? "";
  if (raw === "") return "";
  const marks = node.marks ?? [];

  // 前後の空白は記号の外に出す（"**太字 **" は Markdown として成立しないため）
  const lead = raw.match(/^\s*/)?.[0] ?? "";
  const trail = raw.slice(lead.length).match(/\s*$/)?.[0] ?? "";
  const core = raw.slice(lead.length, raw.length - trail.length);
  if (core === "") return raw;

  const isCode = marks.some((m) => m.type === "code");
  let out = isCode ? wrapInlineCode(core) : escapeInline(core);

  for (const mark of marks) {
    switch (mark.type) {
      case "bold":
        out = `**${out}**`;
        break;
      case "italic":
        out = `*${out}*`;
        break;
      case "strike":
        out = `~~${out}~~`;
        break;
      case "link": {
        const href = typeof mark.attrs?.href === "string" ? mark.attrs.href : "";
        if (href) out = `[${out}](${href.replace(/\)/g, "%29")})`;
        break;
      }
      default:
        break; // underline など Markdown に無いものは無視
    }
  }
  return `${lead}${out}${trail}`;
}

function wrapInlineCode(text: string): string {
  const longestRun = Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length));
  const fence = "`".repeat(longestRun + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

/** 文中で Markdown として解釈されてしまう記号をエスケープする。 */
function escapeInline(text: string): string {
  return text.replace(/([\\`*_[\]])/g, "\\$1");
}

/** 行頭が見出し・引用・箇条書きなどに誤解釈されないようにする。 */
function escapeLineStart(line: string): string {
  return line
    .split("\n")
    .map((l) =>
      /^(\s*)(#{1,6}\s|>|[-+]\s|\d+[.)]\s)/.test(l) ? l.replace(/^(\s*)/, "$1\\") : l,
    )
    .join("\n");
}

// ---------------------------------------------------------------------------
// 書き出し用の組み立て
// ---------------------------------------------------------------------------

/** 単一シーンの書き出し。シーン名を # 見出しにする。 */
export function sceneToMarkdown(title: string, content: string | null | undefined): string {
  return joinSections([`# ${title}`, contentToMarkdown(content, { headingOffset: 1 })]);
}

export interface ManuscriptScene {
  title: string;
  content: string | null | undefined;
}

export interface ManuscriptChapter {
  title: string;
  scenes: ManuscriptScene[];
}

export interface Manuscript {
  title: string;
  chapters: ManuscriptChapter[];
}

/** 作品全体の書き出し。作品名 # / 章 ## / シーン ### / 本文中の見出しはその下（#### 以降）。 */
export function buildManuscript(manuscript: Manuscript): string {
  const sections: string[] = [`# ${manuscript.title}`];
  for (const chapter of manuscript.chapters) {
    sections.push(`## ${chapter.title}`);
    for (const scene of chapter.scenes) {
      sections.push(`### ${scene.title}`);
      sections.push(contentToMarkdown(scene.content, { headingOffset: 3 }));
    }
  }
  return joinSections(sections);
}

function joinSections(sections: string[]): string {
  return `${sections.filter((s) => s !== "").join("\n\n")}\n`;
}
