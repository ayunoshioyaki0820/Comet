import { create } from "zustand";
import { toErrorMessage } from "../lib/api/errors";
import * as api from "../lib/api/knowledge";
import type { Entity } from "../types/knowledge";

interface SceneLinkState {
  sceneId: string | null;
  /** 選択中のシーンに関連付けられたEntity */
  entities: Entity[];
  error: string | null;

  load: (sceneId: string | null) => Promise<void>;
  link: (entityId: string) => Promise<void>;
  unlink: (entityId: string) => Promise<void>;
}

export const useSceneLinkStore = create<SceneLinkState>((set, get) => {
  /** 最新の関連付けを取り直す。取得中にシーンが切り替わっていたら捨てる。 */
  const reload = async (sceneId: string) => {
    const entities = await api.listSceneEntities(sceneId);
    if (get().sceneId === sceneId) set({ entities, error: null });
  };

  return {
    sceneId: null,
    entities: [],
    error: null,

    async load(sceneId) {
      set({ sceneId, entities: [], error: null });
      if (!sceneId) return;
      try {
        await reload(sceneId);
      } catch (e) {
        if (get().sceneId === sceneId) set({ error: toErrorMessage(e) });
      }
    },

    async link(entityId) {
      const { sceneId } = get();
      if (!sceneId) return;
      try {
        await api.linkSceneEntity(sceneId, entityId);
        await reload(sceneId);
      } catch (e) {
        set({ error: toErrorMessage(e) });
      }
    },

    async unlink(entityId) {
      const { sceneId } = get();
      if (!sceneId) return;
      try {
        await api.unlinkSceneEntity(sceneId, entityId);
        await reload(sceneId);
      } catch (e) {
        set({ error: toErrorMessage(e) });
      }
    },
  };
});
