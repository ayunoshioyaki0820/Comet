import type { Idea } from "../../types/knowledge";

export const MIN_COMPARE = 2;
export const MAX_COMPARE = 4;

/** 比較に入れる／外す。上限に達していて追加できないときは full=true（ids は変えない）。 */
export function toggleCompare(ids: readonly string[], id: string): { ids: string[]; full: boolean } {
  if (ids.includes(id)) return { ids: ids.filter((x) => x !== id), full: false };
  if (ids.length >= MAX_COMPARE) return { ids: [...ids], full: true };
  return { ids: [...ids, id], full: false };
}

/** 比較を始められない理由。始められるなら null。 */
export function compareBlocker(count: number): string | null {
  if (count < MIN_COMPARE) return `比較するには${MIN_COMPARE}件以上選んでください`;
  return null;
}

/** 一覧に存在するものだけを、選んだ順のまま残す（削除されたアイデアを外す）。 */
export function pruneCompare(ids: readonly string[], ideas: readonly Idea[]): string[] {
  const existing = new Set(ideas.map((i) => i.id));
  return ids.filter((id) => existing.has(id));
}

/** 選んだ順に並べたアイデア。一覧に無いIDは含めない。 */
export function comparedIdeas(ids: readonly string[], ideas: readonly Idea[]): Idea[] {
  const byId = new Map(ideas.map((i) => [i.id, i] as const));
  return ids.flatMap((id) => {
    const found = byId.get(id);
    return found ? [found] : [];
  });
}
