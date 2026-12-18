import type { Idea, IdeaInput, IdeaStatus } from "../../types/knowledge";

/** 状態の表示順とラベル。 */
export const IDEA_STATUSES: ReadonlyArray<{ status: IdeaStatus; label: string }> = [
  { status: "new", label: "未判断" },
  { status: "adopted", label: "採用" },
  { status: "on_hold", label: "保留" },
  { status: "rejected", label: "却下" },
];

export const STATUS_LABEL: Record<IdeaStatus, string> = {
  new: "未判断",
  adopted: "採用",
  on_hold: "保留",
  rejected: "却下",
};

export const ORIGIN_LABEL = { manual: "手入力", ai: "AI" } as const;

export type StatusFilter = IdeaStatus | "all";

/** category: null=すべて、空文字=未分類、それ以外=その分類。 */
export interface IdeaFilterState {
  status: StatusFilter;
  category: string | null;
}

export const NO_FILTER: IdeaFilterState = { status: "all", category: null };

export function matchesFilter(idea: Idea, filter: IdeaFilterState): boolean {
  if (filter.status !== "all" && idea.status !== filter.status) return false;
  if (filter.category !== null && idea.category !== filter.category) return false;
  return true;
}

export function filterIdeas(ideas: readonly Idea[], filter: IdeaFilterState): Idea[] {
  return ideas.filter((i) => matchesFilter(i, filter));
}

/** 状態ごとの件数。分類で絞り込んでいる場合は、その分類の中での件数。 */
export function statusCounts(
  ideas: readonly Idea[],
  category: string | null,
): Record<StatusFilter, number> {
  const counts: Record<StatusFilter, number> = { all: 0, new: 0, adopted: 0, on_hold: 0, rejected: 0 };
  for (const idea of ideas) {
    if (category !== null && idea.category !== category) continue;
    counts.all += 1;
    counts[idea.status] += 1;
  }
  return counts;
}

export interface CategoryCounts {
  /** 状態で絞り込んだ範囲の総数 */
  total: number;
  uncategorized: number;
  /** 使われている分類（日本語の照合順） */
  named: Array<{ category: string; count: number }>;
}

/** 分類ごとの件数。状態で絞り込んでいる場合は、その状態の中での件数。 */
export function categoryCounts(ideas: readonly Idea[], status: StatusFilter): CategoryCounts {
  const byName = new Map<string, number>();
  let total = 0;
  let uncategorized = 0;
  for (const idea of ideas) {
    if (status !== "all" && idea.status !== status) continue;
    total += 1;
    if (idea.category === "") uncategorized += 1;
    else byName.set(idea.category, (byName.get(idea.category) ?? 0) + 1);
  }
  const named = [...byName.entries()]
    .map(([category, count]) => ({ category, count }))
    .sort((a, b) => a.category.localeCompare(b.category, "ja"));
  return { total, uncategorized, named };
}

/** 保存済みのアイデアから、更新用の入力を作る（関連も含める。更新は置き換えのため）。 */
export function toInput(idea: Idea): IdeaInput {
  return {
    title: idea.title,
    body: idea.body,
    category: idea.category,
    sceneId: idea.sceneId,
    entityId: idea.entityId,
  };
}

export function newIdeaInput(title: string, category = ""): IdeaInput {
  return { title, body: "", category, sceneId: null, entityId: null };
}
