import { create } from "zustand";
import { toErrorMessage } from "../lib/api/errors";
import * as api from "../lib/api/knowledge";
import { matchesFilter, newIdeaInput, type StatusFilter } from "../lib/lab/ideas";
import type { Idea, IdeaInput, IdeaSource, IdeaStatus } from "../types/knowledge";

interface IdeaState {
  projectId: string | null;
  /** 作品内のすべてのアイデア（新しい順）。絞り込みは画面側で行う。 */
  ideas: Idea[];
  selectedIdeaId: string | null;
  statusFilter: StatusFilter;
  /** null=すべて、空文字=未分類 */
  categoryFilter: string | null;
  error: string | null;

  /** 作品を切り替えて読み込み直す（選択・絞り込みも初期化）。 */
  load: (projectId: string | null) => Promise<void>;
  /** 選択と絞り込みを保ったまま、一覧だけ取得し直す（シーン・設定の削除による関連の解除を反映するため）。 */
  refresh: () => Promise<void>;
  select: (id: string | null) => void;
  setStatusFilter: (filter: StatusFilter) => void;
  setCategoryFilter: (category: string | null) => void;
  clearError: () => void;

  /**
   * 作成に成功したら返す。失敗時は null。`source` で出どころ（AI・展開元）を指定できる。
   * 既定では作成したアイデアを選択する。`select: false` なら、選択も絞り込みも変えない（候補を続けて保存するとき用）。
   */
  createIdea: (
    input: IdeaInput,
    source?: IdeaSource,
    options?: { select?: boolean },
  ) => Promise<Idea | null>;
  /** 保存済みのアイデアで一覧を置き換える（エディタの自動保存後に呼ぶ）。 */
  applyIdea: (idea: Idea) => void;
  changeStatus: (id: string, status: IdeaStatus) => Promise<void>;
  removeIdea: (id: string) => Promise<void>;
}

const initial = {
  projectId: null,
  ideas: [] as Idea[],
  selectedIdeaId: null,
  statusFilter: "all" as StatusFilter,
  categoryFilter: null as string | null,
  error: null,
};

export const useIdeaStore = create<IdeaState>((set, get) => {
  const run = async (action: () => Promise<void>) => {
    try {
      await action();
    } catch (e) {
      set({ error: toErrorMessage(e) });
    }
  };

  return {
    ...initial,

    async load(projectId) {
      set({ ...initial, projectId });
      if (!projectId) return;
      await run(async () => {
        const ideas = await api.listIdeas(projectId);
        // 読み込み中に別の作品へ切り替えられていたら捨てる
        if (get().projectId !== projectId) return;
        set({ ideas });
      });
    },

    async refresh() {
      const { projectId } = get();
      if (!projectId) return;
      await run(async () => {
        const ideas = await api.listIdeas(projectId);
        if (get().projectId !== projectId) return;
        set((s) => ({
          ideas,
          selectedIdeaId: ideas.some((i) => i.id === s.selectedIdeaId) ? s.selectedIdeaId : null,
        }));
      });
    },

    select(id) {
      set({ selectedIdeaId: id });
    },

    setStatusFilter(filter) {
      set({ statusFilter: filter });
    },

    setCategoryFilter(category) {
      set({ categoryFilter: category });
    },

    clearError() {
      set({ error: null });
    },

    async createIdea(input, source, options) {
      const { projectId } = get();
      if (!projectId) return null;
      const select = options?.select ?? true;
      let created: Idea | null = null;
      await run(async () => {
        // source を渡さないときは、引数を増やさない（手入力の作成）
        created = source
          ? await api.createIdea(projectId, input, source)
          : await api.createIdea(projectId, input);
        const idea = created;
        set((s) => {
          if (!select) return { ideas: [idea, ...s.ideas], error: null };
          // 新しいアイデアが今の絞り込みに合わなければ、見えなくならないよう絞り込みを解除する
          const visible = matchesFilter(idea, { status: s.statusFilter, category: s.categoryFilter });
          return {
            ideas: [idea, ...s.ideas],
            selectedIdeaId: idea.id,
            statusFilter: visible ? s.statusFilter : "all",
            categoryFilter: visible ? s.categoryFilter : null,
            error: null,
          };
        });
      });
      return created;
    },

    applyIdea(idea) {
      set((s) => ({ ideas: s.ideas.map((i) => (i.id === idea.id ? idea : i)) }));
    },

    async changeStatus(id, status) {
      await run(async () => {
        const updated = await api.setIdeaStatus(id, status);
        set((s) => ({ ideas: s.ideas.map((i) => (i.id === updated.id ? updated : i)), error: null }));
      });
    },

    async removeIdea(id) {
      await run(async () => {
        await api.deleteIdea(id);
        set((s) => ({
          // 展開元が削除されたアイデアは、DB側と同様に展開元の参照を外す
          ideas: s.ideas
            .filter((i) => i.id !== id)
            .map((i) => (i.parentIdeaId === id ? { ...i, parentIdeaId: null } : i)),
          selectedIdeaId: s.selectedIdeaId === id ? null : s.selectedIdeaId,
          error: null,
        }));
      });
    },
  };
});

/** 一覧のフォームから使う、タイトルだけの新規作成。分類は現在の絞り込み（未分類・すべて以外）に合わせる。 */
export function createIdeaFromTitle(title: string): Promise<Idea | null> {
  const { categoryFilter, createIdea } = useIdeaStore.getState();
  return createIdea(newIdeaInput(title, categoryFilter ?? ""));
}
