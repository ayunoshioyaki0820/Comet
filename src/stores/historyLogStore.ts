import { create } from "zustand";
import * as api from "../lib/api/history";
import { toErrorMessage } from "../lib/api/errors";
import type { HistoryCounts, HistoryEntry, HistorySource } from "../types/history";

/** 1回に取得する件数。 */
export const PAGE_SIZE = 50;

const NO_COUNTS: HistoryCounts = { scene: 0, entity: 0, idea: 0 };

interface HistoryLogState {
  projectId: string | null;
  /** null = すべての種類 */
  source: HistorySource | null;
  /** 新しい順。ここまでに取得した分 */
  entries: HistoryEntry[];
  /** 絞り込んだ範囲の総件数 */
  total: number;
  /** 種類ごとの総件数（絞り込みに関係なく、作品全体） */
  counts: HistoryCounts;
  /** 最初のページの読み込み中 */
  loading: boolean;
  /** 続きの読み込み中 */
  loadingMore: boolean;
  error: string | null;

  /** 作品の履歴を先頭から読み込む。同じ作品なら絞り込みを保ち、別の作品なら「すべて」に戻す。null で空にする。 */
  load: (projectId: string | null) => Promise<void>;
  /** 種類での絞り込みを変えて、先頭から読み込み直す。 */
  setSource: (source: HistorySource | null) => Promise<void>;
  /** 続きを PAGE_SIZE 件取得して末尾に足す。すべて取得済みなら何もしない。 */
  loadMore: () => Promise<void>;
  /** 絞り込みを保ったまま、先頭から取得し直す（読み込み中の表示は出さない）。 */
  refresh: () => Promise<void>;
}

const initial = {
  entries: [] as HistoryEntry[],
  total: 0,
  counts: NO_COUNTS,
  loading: false,
  loadingMore: false,
  error: null as string | null,
};

export const useHistoryLogStore = create<HistoryLogState>((set, get) => {
  /** 最後に始めた取得の番号。古い取得の結果（切り替え・絞り込み後に届いたもの）は捨てる。 */
  let latest = 0;

  const fetchPage = (projectId: string, source: HistorySource | null, offset: number) =>
    api.listHistory({
      projectId,
      sources: source ? [source] : undefined,
      limit: PAGE_SIZE,
      offset,
    });

  /** 先頭から取得して置き換える。`showLoading` が false のときは、いまの一覧を表示したまま差し替える。 */
  const reload = async (projectId: string, source: HistorySource | null, showLoading: boolean) => {
    const ticket = ++latest;
    set({ loadingMore: false, error: null, ...(showLoading ? { loading: true } : {}) });
    try {
      const page = await fetchPage(projectId, source, 0);
      if (ticket !== latest) return;
      set({ entries: page.entries, total: page.total, counts: page.counts, loading: false });
    } catch (e) {
      if (ticket !== latest) return;
      set({ loading: false, error: toErrorMessage(e) });
    }
  };

  return {
    ...initial,
    projectId: null,
    source: null,

    async load(projectId) {
      const source = projectId !== null && projectId === get().projectId ? get().source : null;
      if (!projectId) {
        latest += 1;
        set({ ...initial, projectId: null, source: null });
        return;
      }
      // 同じ作品なら、前回の一覧を残したまま取り直す（切り替えのたびに空白を見せない）
      const sameProject = projectId === get().projectId;
      set(sameProject ? { projectId, source } : { ...initial, projectId, source });
      await reload(projectId, source, !sameProject);
    },

    async setSource(source) {
      const { projectId } = get();
      if (!projectId || source === get().source) return;
      set({ ...initial, projectId, source });
      await reload(projectId, source, true);
    },

    async loadMore() {
      const { projectId, source, entries, total, loading, loadingMore } = get();
      if (!projectId || loading || loadingMore || entries.length >= total) return;

      const ticket = ++latest;
      set({ loadingMore: true, error: null });
      try {
        const page = await fetchPage(projectId, source, entries.length);
        if (ticket !== latest) return;
        // 取得の合間に履歴が増えると位置がずれるので、すでにあるものは足さない
        const known = new Set(entries.map((e) => e.id));
        const added = page.entries.filter((e) => !known.has(e.id));
        set({ entries: [...entries, ...added], total: page.total, counts: page.counts, loadingMore: false });
      } catch (e) {
        if (ticket !== latest) return;
        set({ loadingMore: false, error: toErrorMessage(e) });
      }
    },

    async refresh() {
      const { projectId, source } = get();
      if (!projectId) return;
      await reload(projectId, source, false);
    },
  };
});
