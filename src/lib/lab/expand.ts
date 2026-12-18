import type { ExpandSource, IdeaCandidate } from "../../types/expand";
import type { Idea, IdeaInput, IdeaSource } from "../../types/knowledge";

export const DEFAULT_COUNT = 3;
export const MAX_COUNT = 5;
/** Rust側 `ai::expand::MAX_INSTRUCTION_CHARS` と同じ */
export const MAX_INSTRUCTION_CHARS = 1000;

/** 文字数（Rust側と同じく、サロゲートペアを1文字と数える）。 */
export function charCount(text: string): number {
  return [...text].length;
}

/** 中止用のキー。 */
export function newRequestId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 生成を始められない理由。始められるなら null。 */
export function expandBlocker(args: {
  source: ExpandSource | null;
  model: string | null;
  instruction: string;
  count: number;
}): string | null {
  if (!args.source) return "展開の起点を選んでください";
  if (!args.model) return "AIタブでモデルを選んでください";
  if (charCount(args.instruction.trim()) > MAX_INSTRUCTION_CHARS) {
    return `指示は${MAX_INSTRUCTION_CHARS}文字以内にしてください`;
  }
  if (!Number.isInteger(args.count) || args.count < 1 || args.count > MAX_COUNT) {
    return `案の数は1〜${MAX_COUNT}件にしてください`;
  }
  return null;
}

/**
 * 候補を、アイデアとして保存するための入力にする。
 * - アイデアから展開した場合：展開元（parentIdeaId）を付け、分類と対象のシーン・設定を引き継ぐ。
 *   展開元が一覧に見つからない（削除済みなど）場合は、展開元は付けない。
 * - シーン／人物・設定から展開した場合：そのシーン／設定を対象にする。
 * 出どころは常に AI で、生成した実行（runId）を紐づける。
 */
export function candidateToSave(
  candidate: IdeaCandidate,
  source: ExpandSource,
  ideas: readonly Idea[],
  runId: string,
): { input: IdeaInput; source: IdeaSource } {
  const input: IdeaInput = {
    title: candidate.title,
    body: candidate.body,
    category: "",
    sceneId: null,
    entityId: null,
  };
  let parentIdeaId: string | null = null;

  if (source.kind === "idea") {
    const parent = ideas.find((i) => i.id === source.id);
    if (parent) {
      parentIdeaId = parent.id;
      input.category = parent.category;
      input.sceneId = parent.sceneId;
      input.entityId = parent.entityId;
    }
  } else if (source.kind === "scene") {
    input.sceneId = source.id;
  } else {
    input.entityId = source.id;
  }

  return { input, source: { origin: "ai", parentIdeaId, aiRunId: runId } };
}
