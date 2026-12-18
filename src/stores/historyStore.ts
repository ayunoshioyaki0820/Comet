import { create } from "zustand";
import * as api from "../lib/api/history";
import { toErrorMessage } from "../lib/api/errors";
import { getScene } from "../lib/api/knowledge";
import { flushAllAutosavers } from "../lib/editor/autosave";
import { countChars } from "../lib/editor/text";
import type { SceneSnapshot, SceneSnapshotItem } from "../types/history";
import { useStoryStore } from "./storyStore";

/** 確認ダイアログに出す内容：選んだ履歴と、そのときの現在の本文。 */
export interface ViewingSnapshot {
  snapshot: SceneSnapshot;
  currentText: string;
}

const UNSAVED_MESSAGE =
  "編集中の内容を保存できなかったため、操作を中止しました。保存できてから、もう一度お試しください。";

interface HistoryState {
  sceneId: string | null;
  /** 新しい順 */
  items: SceneSnapshotItem[];
  loading: boolean;
  /** 作成・確認・復元の実行中（二重実行を防ぐ） */
  busy: boolean;
  error: string | null;
  viewing: ViewingSnapshot | null;
  /** 復元に成功するたびに増える。エディタはこれが変わったら本文を読み込み直す。 */
  reloadToken: number;

  /** 履歴パネルを開いたシーンを切り替えて、一覧を読み込む（null で空にする）。 */
  load: (sceneId: string | null) => Promise<void>;
  /** 一覧だけを取得し直す（確認ダイアログなどはそのまま）。 */
  refresh: () => Promise<void>;
  createManual: (label: string) => Promise<boolean>;
  open: (id: string) => Promise<void>;
  closeViewer: () => void;
  restore: (id: string) => Promise<boolean>;
  clearError: () => void;
}

const initial = {
  sceneId: null as string | null,
  items: [] as SceneSnapshotItem[],
  loading: false,
  busy: false,
  error: null as string | null,
  viewing: null as ViewingSnapshot | null,
};

export const useHistoryStore = create<HistoryState>((set, get) => {
  /**
   * 作成・確認・復元に共通の流れ：二重実行を防ぎ、先に編集中の内容を保存し、失敗したら error に入れる。
   * 実行中にシーンが切り替わった場合は、画面の状態に触らない（load がすでに初期化している）。
   */
  const guarded = async (action: (sceneId: string) => Promise<boolean>): Promise<boolean> => {
    const { sceneId, busy } = get();
    if (!sceneId || busy) return false;
    set({ busy: true, error: null });
    try {
      // 履歴の内容と「現在の本文」が、画面で見えている最新の編集と食い違わないようにする
      if (!(await flushAllAutosavers())) {
        if (get().sceneId === sceneId) set({ error: UNSAVED_MESSAGE });
        return false;
      }
      return await action(sceneId);
    } catch (e) {
      if (get().sceneId === sceneId) set({ error: toErrorMessage(e) });
      return false;
    } finally {
      if (get().sceneId === sceneId) set({ busy: false });
    }
  };

  return {
    ...initial,
    reloadToken: 0,

    async load(sceneId) {
      set({ ...initial, sceneId, loading: sceneId !== null });
      if (!sceneId) return;
      try {
        const items = await api.listSceneSnapshots(sceneId);
        if (get().sceneId !== sceneId) return;
        set({ items, loading: false });
      } catch (e) {
        if (get().sceneId !== sceneId) return;
        set({ loading: false, error: toErrorMessage(e) });
      }
    },

    async refresh() {
      const { sceneId } = get();
      if (!sceneId) return;
      try {
        const items = await api.listSceneSnapshots(sceneId);
        if (get().sceneId === sceneId) set({ items });
      } catch (e) {
        if (get().sceneId === sceneId) set({ error: toErrorMessage(e) });
      }
    },

    async createManual(label) {
      return guarded(async (sceneId) => {
        await api.createSceneSnapshot(sceneId, label);
        // 保存の直後に自動の履歴ができていることもあるので、追加ではなく取得し直す
        await get().refresh();
        return true;
      });
    },

    async open(id) {
      await guarded(async (sceneId) => {
        const [snapshot, scene] = await Promise.all([api.getSceneSnapshot(id), getScene(sceneId)]);
        if (get().sceneId !== sceneId) return false;
        set({ viewing: { snapshot, currentText: scene.contentText } });
        return true;
      });
    },

    closeViewer() {
      // 作成・復元の実行中に閉じても結果は反映されるが、復元の途中は閉じさせない
      if (get().busy) return;
      set({ viewing: null });
    },

    async restore(id) {
      return guarded(async (sceneId) => {
        const outcome = await api.restoreSceneSnapshot(id);
        // 一覧の文字数を更新する（シーンを切り替えた後でも、DBは戻っているので反映しておく）
        useStoryStore.getState().setCharCount(outcome.scene.id, countChars(outcome.scene.contentText));
        if (get().sceneId !== sceneId) return false;
        set((s) => ({ viewing: null, reloadToken: s.reloadToken + 1 }));
        await get().refresh();
        return true;
      });
    },

    clearError() {
      set({ error: null });
    },
  };
});
