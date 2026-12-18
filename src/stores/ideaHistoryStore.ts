import { create } from "zustand";
import * as api from "../lib/api/history";
import { toErrorMessage } from "../lib/api/errors";
import type { IdeaEvent } from "../types/history";

interface IdeaHistoryState {
  ideaId: string | null;
  /** 新しい順 */
  events: IdeaEvent[];
  loading: boolean;
  error: string | null;

  /** 開いたアイデアを切り替えて、変遷を読み込む（null で空にする）。 */
  load: (ideaId: string | null) => Promise<void>;
  /** 一覧だけを取得し直す（読み込み中の表示は出さない。アイデアの保存のたびに呼ばれる）。 */
  refresh: () => Promise<void>;
  /** アイデアが同じなら取得し直し、違うなら切り替えて読み込む。 */
  sync: (ideaId: string | null) => Promise<void>;
}

const initial = {
  ideaId: null as string | null,
  events: [] as IdeaEvent[],
  loading: false,
  error: null as string | null,
};

/** アイデアの変遷（読み取り専用）。記録はRust側がアイデアの変更と同時に行うので、ここには書き込みが無い。 */
export const useIdeaHistoryStore = create<IdeaHistoryState>((set, get) => ({
  ...initial,

  async load(ideaId) {
    set({ ...initial, ideaId, loading: ideaId !== null });
    if (!ideaId) return;
    try {
      const events = await api.listIdeaEvents(ideaId);
      if (get().ideaId !== ideaId) return;
      set({ events, loading: false });
    } catch (e) {
      if (get().ideaId !== ideaId) return;
      set({ loading: false, error: toErrorMessage(e) });
    }
  },

  async refresh() {
    const { ideaId } = get();
    if (!ideaId) return;
    try {
      const events = await api.listIdeaEvents(ideaId);
      if (get().ideaId === ideaId) set({ events, error: null });
    } catch (e) {
      if (get().ideaId === ideaId) set({ error: toErrorMessage(e) });
    }
  },

  async sync(ideaId) {
    if (ideaId !== null && ideaId === get().ideaId) return get().refresh();
    return get().load(ideaId);
  },
}));
