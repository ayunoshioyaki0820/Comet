import { create } from "zustand";
import { compareBlocker, MAX_COMPARE, MIN_COMPARE, pruneCompare, toggleCompare } from "../lib/lab/compare";
import type { Idea } from "../types/knowledge";

interface CompareState {
  /** 比較に選んだアイデアのID（選んだ順） */
  ids: string[];
  /** 比較ビューを開いているか */
  viewing: boolean;
  /** 上限に達した、始められない、などの案内 */
  notice: string | null;

  toggle: (id: string) => void;
  open: () => void;
  close: () => void;
  /** 一覧に無くなったアイデアを外す。2件未満になったら比較ビューを閉じる。 */
  prune: (ideas: readonly Idea[]) => void;
  /** 選択をすべて解除して閉じる（作品切り替え時にも使う）。 */
  clear: () => void;
}

const initial = { ids: [] as string[], viewing: false, notice: null as string | null };

export const useCompareStore = create<CompareState>((set, get) => ({
  ...initial,

  toggle(id) {
    const result = toggleCompare(get().ids, id);
    if (result.full) {
      set({ notice: `比較できるのは${MAX_COMPARE}件までです。ほかのアイデアを外してから選んでください。` });
      return;
    }
    set((s) => ({ ids: result.ids, notice: null, viewing: s.viewing && result.ids.length >= MIN_COMPARE }));
  },

  open() {
    const reason = compareBlocker(get().ids.length);
    if (reason) {
      set({ notice: reason });
      return;
    }
    set({ viewing: true, notice: null });
  },

  close() {
    set({ viewing: false });
  },

  prune(ideas) {
    const { ids, viewing } = get();
    const next = pruneCompare(ids, ideas);
    if (next.length === ids.length) return;
    set({ ids: next, viewing: viewing && next.length >= MIN_COMPARE, notice: null });
  },

  clear() {
    set({ ...initial });
  },
}));
