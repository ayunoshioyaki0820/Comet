import { create } from "zustand";
import { toErrorMessage } from "../lib/api/errors";
import * as api from "../lib/api/knowledge";
import type { Entity, EntityKind, Relation } from "../types/knowledge";

export type KindFilter = EntityKind | "all";

/** 編集フォームの外（AIタブなど）からの「概要を書き換えて」という依頼。 */
export interface PendingSummary {
  entityId: string;
  text: string;
  /** replace=置き換え／append=末尾に追記 */
  mode: "replace" | "append";
}

interface WorldState {
  projectId: string | null;
  entities: Entity[];
  /** 作品内のすべての関係 */
  relations: Relation[];
  selectedEntityId: string | null;
  kindFilter: KindFilter;
  error: string | null;
  /**
   * 概要を外から書き換えてほしいという依頼。編集フォームだけが受け取って反映・保存する
   * （フォームの自動保存と別々に保存して、内容が食い違うのを防ぐ）。
   */
  pendingSummary: PendingSummary | null;

  load: (projectId: string | null) => Promise<void>;
  select: (id: string | null) => void;
  setKindFilter: (filter: KindFilter) => void;
  clearError: () => void;
  requestSummary: (entityId: string, text: string, mode: PendingSummary["mode"]) => void;
  clearPendingSummary: () => void;

  /** 作成に成功したらそのEntityを選択して返す。失敗時は null。 */
  createEntity: (kind: EntityKind, name: string) => Promise<Entity | null>;
  /** 保存済みのEntityで一覧を置き換える（エディタの自動保存後に呼ぶ）。 */
  applyEntity: (entity: Entity) => void;
  removeEntity: (id: string) => Promise<void>;

  addRelation: (
    sourceEntityId: string,
    targetEntityId: string,
    relationType: string,
    description: string,
  ) => Promise<boolean>;
  removeRelation: (id: string) => Promise<void>;
}

const initial = {
  projectId: null,
  entities: [] as Entity[],
  relations: [] as Relation[],
  selectedEntityId: null,
  kindFilter: "all" as KindFilter,
  error: null,
  pendingSummary: null as PendingSummary | null,
};

export const useWorldStore = create<WorldState>((set, get) => {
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
        const [entities, relations] = await Promise.all([
          api.listEntities(projectId),
          api.listRelations(projectId),
        ]);
        // 読み込み中に別の作品へ切り替えられていたら捨てる
        if (get().projectId !== projectId) return;
        set({ entities, relations });
      });
    },

    select(id) {
      set({ selectedEntityId: id });
    },

    setKindFilter(filter) {
      set({ kindFilter: filter });
    },

    clearError() {
      set({ error: null });
    },

    requestSummary(entityId, text, mode) {
      set({ pendingSummary: { entityId, text, mode } });
    },

    clearPendingSummary() {
      set({ pendingSummary: null });
    },

    async createEntity(kind, name) {
      const { projectId } = get();
      if (!projectId) return null;
      let created: Entity | null = null;
      await run(async () => {
        created = await api.createEntity(projectId, kind, name);
        const entity = created;
        set((s) => ({
          entities: [...s.entities, entity],
          selectedEntityId: entity.id,
          error: null,
        }));
      });
      return created;
    },

    applyEntity(entity) {
      set((s) => ({ entities: s.entities.map((e) => (e.id === entity.id ? entity : e)) }));
    },

    async removeEntity(id) {
      await run(async () => {
        await api.deleteEntity(id);
        set((s) => ({
          entities: s.entities.filter((e) => e.id !== id),
          // 関係はDB側で連鎖削除されるので、画面側も合わせる
          relations: s.relations.filter((r) => r.sourceEntityId !== id && r.targetEntityId !== id),
          selectedEntityId: s.selectedEntityId === id ? null : s.selectedEntityId,
          error: null,
        }));
      });
    },

    async addRelation(sourceEntityId, targetEntityId, relationType, description) {
      const { projectId } = get();
      if (!projectId) return false;
      let ok = false;
      await run(async () => {
        const relation = await api.createRelation(
          projectId,
          sourceEntityId,
          targetEntityId,
          relationType,
          description,
        );
        set((s) => ({ relations: [...s.relations, relation], error: null }));
        ok = true;
      });
      return ok;
    },

    async removeRelation(id) {
      await run(async () => {
        await api.deleteRelation(id);
        set((s) => ({ relations: s.relations.filter((r) => r.id !== id), error: null }));
      });
    },
  };
});
