import { create } from "zustand";
import * as api from "../lib/api/history";
import { toErrorMessage } from "../lib/api/errors";
import { flushAllAutosavers } from "../lib/editor/autosave";
import type { EntityAttributes } from "../types/knowledge";
import type { EntitySnapshot, EntitySnapshotItem } from "../types/history";
import { useWorldStore } from "./worldStore";

/** 履歴と比べる「現在の内容」。 */
export interface EntityContent {
  name: string;
  summary: string;
  attributes: EntityAttributes;
}

/** 確認ダイアログに出す内容：選んだ履歴と、そのときの現在の内容。 */
export interface ViewingEntitySnapshot {
  snapshot: EntitySnapshot;
  current: EntityContent;
}

const UNSAVED_MESSAGE =
  "編集中の内容を保存できなかったため、操作を中止しました。保存できてから、もう一度お試しください。";

interface EntityHistoryState {
  entityId: string | null;
  /** 新しい順 */
  items: EntitySnapshotItem[];
  loading: boolean;
  /** 作成・確認・復元の実行中（二重実行を防ぐ） */
  busy: boolean;
  error: string | null;
  viewing: ViewingEntitySnapshot | null;
  /** 復元に成功するたびに増える。編集フォームはこれが変わったら作り直す。 */
  reloadToken: number;

  /** 履歴パネルを開いた設定を切り替えて、一覧を読み込む（null で空にする）。 */
  load: (entityId: string | null) => Promise<void>;
  /** 一覧だけを取得し直す（確認ダイアログなどはそのまま）。 */
  refresh: () => Promise<void>;
  createManual: (label: string) => Promise<boolean>;
  open: (id: string) => Promise<void>;
  closeViewer: () => void;
  restore: (id: string) => Promise<boolean>;
  clearError: () => void;
  /** 編集フォームの作り直しを依頼する（履歴の復元以外で、設定の内容が外から書き換わったとき）。 */
  requestReload: () => void;
}

const initial = {
  entityId: null as string | null,
  items: [] as EntitySnapshotItem[],
  loading: false,
  busy: false,
  error: null as string | null,
  viewing: null as ViewingEntitySnapshot | null,
};

export const useEntityHistoryStore = create<EntityHistoryState>((set, get) => {
  /**
   * 作成・確認・復元に共通の流れ：二重実行を防ぎ、先に編集中の内容を保存し、失敗したら error に入れる。
   * 実行中に設定が切り替わった場合は、画面の状態に触らない（load がすでに初期化している）。
   */
  const guarded = async (action: (entityId: string) => Promise<boolean>): Promise<boolean> => {
    const { entityId, busy } = get();
    if (!entityId || busy) return false;
    set({ busy: true, error: null });
    try {
      // 履歴の内容と「現在の内容」が、画面で見えている最新の編集と食い違わないようにする
      if (!(await flushAllAutosavers())) {
        if (get().entityId === entityId) set({ error: UNSAVED_MESSAGE });
        return false;
      }
      return await action(entityId);
    } catch (e) {
      if (get().entityId === entityId) set({ error: toErrorMessage(e) });
      return false;
    } finally {
      if (get().entityId === entityId) set({ busy: false });
    }
  };

  return {
    ...initial,
    reloadToken: 0,

    async load(entityId) {
      set({ ...initial, entityId, loading: entityId !== null });
      if (!entityId) return;
      try {
        const items = await api.listEntitySnapshots(entityId);
        if (get().entityId !== entityId) return;
        set({ items, loading: false });
      } catch (e) {
        if (get().entityId !== entityId) return;
        set({ loading: false, error: toErrorMessage(e) });
      }
    },

    async refresh() {
      const { entityId } = get();
      if (!entityId) return;
      try {
        const items = await api.listEntitySnapshots(entityId);
        if (get().entityId === entityId) set({ items });
      } catch (e) {
        if (get().entityId === entityId) set({ error: toErrorMessage(e) });
      }
    },

    async createManual(label) {
      return guarded(async (entityId) => {
        await api.createEntitySnapshot(entityId, label);
        // 保存の直後に自動の履歴ができていることもあるので、追加ではなく取得し直す
        await get().refresh();
        return true;
      });
    },

    async open(id) {
      await guarded(async (entityId) => {
        const snapshot = await api.getEntitySnapshot(id);
        // 保存し終えた直後の画面側の状態が「現在の内容」
        const entity = useWorldStore.getState().entities.find((e) => e.id === entityId);
        if (!entity) {
          if (get().entityId === entityId) set({ error: "人物・設定が見つかりません。" });
          return false;
        }
        if (get().entityId !== entityId) return false;
        set({
          viewing: {
            snapshot,
            current: { name: entity.name, summary: entity.summary, attributes: entity.attributes },
          },
        });
        return true;
      });
    },

    closeViewer() {
      // 復元の途中は閉じさせない
      if (get().busy) return;
      set({ viewing: null });
    },

    async restore(id) {
      return guarded(async (entityId) => {
        const outcome = await api.restoreEntitySnapshot(id);
        // 一覧・情報パネルに反映する（設定を切り替えた後でも、DBは戻っているので反映しておく）
        useWorldStore.getState().applyEntity(outcome.entity);
        if (get().entityId !== entityId) return false;
        set((s) => ({ viewing: null, reloadToken: s.reloadToken + 1 }));
        await get().refresh();
        return true;
      });
    },

    clearError() {
      set({ error: null });
    },

    requestReload() {
      set((s) => ({ reloadToken: s.reloadToken + 1 }));
    },
  };
});
