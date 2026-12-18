import { create } from "zustand";
import { toErrorMessage } from "../lib/api/errors";
import * as api from "../lib/api/knowledge";
import type { Chapter, SceneListItem } from "../types/knowledge";

export type Direction = "up" | "down";

interface StoryState {
  projectId: string | null;
  chapters: Chapter[];
  /** 章ID → その章のシーン一覧 */
  scenes: Record<string, SceneListItem[]>;
  selectedSceneId: string | null;
  error: string | null;

  openProject: (projectId: string) => Promise<void>;
  closeProject: () => void;
  selectScene: (id: string | null) => void;
  clearError: () => void;

  addChapter: (title: string) => Promise<void>;
  renameChapter: (id: string, title: string) => Promise<void>;
  removeChapter: (id: string) => Promise<void>;
  moveChapter: (id: string, direction: Direction) => Promise<void>;

  addScene: (chapterId: string, title: string) => Promise<void>;
  renameScene: (id: string, title: string) => Promise<void>;
  updateSceneSummary: (id: string, summary: string) => Promise<void>;
  removeScene: (id: string) => Promise<void>;
  moveScene: (id: string, direction: Direction) => Promise<void>;
  moveSceneToChapter: (id: string, chapterId: string) => Promise<void>;

  /** 本文の保存後に、一覧の文字数だけを更新する（再取得しない）。 */
  setCharCount: (sceneId: string, charCount: number) => void;
}

/** ids の index 番目を direction に1つ動かした新しい配列。動かせなければ null。 */
export function shifted(ids: string[], index: number, direction: Direction): string[] | null {
  const target = direction === "up" ? index - 1 : index + 1;
  if (index < 0 || target < 0 || target >= ids.length) return null;
  const next = [...ids];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

function locateScene(scenes: Record<string, SceneListItem[]>, id: string) {
  for (const [chapterId, list] of Object.entries(scenes)) {
    const index = list.findIndex((s) => s.id === id);
    if (index >= 0) return { chapterId, index, item: list[index] };
  }
  return null;
}

const initial = {
  projectId: null,
  chapters: [] as Chapter[],
  scenes: {} as Record<string, SceneListItem[]>,
  selectedSceneId: null,
  error: null,
};

export const useStoryStore = create<StoryState>((set, get) => {
  /** 失敗しても例外を投げず、error に理由を入れる。 */
  const run = async (action: () => Promise<void>) => {
    try {
      await action();
    } catch (e) {
      set({ error: toErrorMessage(e) });
    }
  };

  return {
    ...initial,

    async openProject(projectId) {
      set({ ...initial, projectId });
      await run(async () => {
        const chapters = await api.listChapters(projectId);
        const lists = await Promise.all(chapters.map((c) => api.listScenes(c.id)));
        // 読み込み中に別の作品へ切り替えられていたら捨てる
        if (get().projectId !== projectId) return;
        const scenes = Object.fromEntries(chapters.map((c, i) => [c.id, lists[i]] as const));
        const firstScene = lists.find((l) => l.length > 0)?.[0];
        set({ chapters, scenes, selectedSceneId: firstScene?.id ?? null });
      });
    },

    closeProject() {
      set({ ...initial });
    },

    selectScene(id) {
      set({ selectedSceneId: id });
    },

    clearError() {
      set({ error: null });
    },

    // ---- chapters ----
    async addChapter(title) {
      const { projectId } = get();
      if (!projectId) return;
      await run(async () => {
        const chapter = await api.createChapter(projectId, title);
        set((s) => ({
          chapters: [...s.chapters, chapter],
          scenes: { ...s.scenes, [chapter.id]: [] },
          error: null,
        }));
      });
    },

    async renameChapter(id, title) {
      const current = get().chapters.find((c) => c.id === id);
      if (!current || current.title === title.trim()) return;
      await run(async () => {
        const updated = await api.updateChapter(id, title, current.summary);
        set((s) => ({
          chapters: s.chapters.map((c) => (c.id === id ? updated : c)),
          error: null,
        }));
      });
    },

    async removeChapter(id) {
      await run(async () => {
        await api.deleteChapter(id);
        set((s) => {
          const { [id]: removed, ...rest } = s.scenes;
          const selectedWasInside = removed?.some((sc) => sc.id === s.selectedSceneId) ?? false;
          return {
            chapters: s.chapters.filter((c) => c.id !== id),
            scenes: rest,
            selectedSceneId: selectedWasInside ? null : s.selectedSceneId,
            error: null,
          };
        });
      });
    },

    async moveChapter(id, direction) {
      const { projectId, chapters } = get();
      if (!projectId) return;
      const next = shifted(
        chapters.map((c) => c.id),
        chapters.findIndex((c) => c.id === id),
        direction,
      );
      if (!next) return;
      await run(async () => {
        const reordered = await api.reorderChapters(projectId, next);
        set({ chapters: reordered, error: null });
      });
    },

    // ---- scenes ----
    async addScene(chapterId, title) {
      await run(async () => {
        const scene = await api.createScene(chapterId, title);
        const item: SceneListItem = {
          id: scene.id,
          projectId: scene.projectId,
          chapterId: scene.chapterId,
          title: scene.title,
          summary: scene.summary,
          position: scene.position,
          charCount: 0,
        };
        set((s) => ({
          scenes: { ...s.scenes, [chapterId]: [...(s.scenes[chapterId] ?? []), item] },
          selectedSceneId: item.id,
          error: null,
        }));
      });
    },

    async renameScene(id, title) {
      const found = locateScene(get().scenes, id);
      if (!found || found.item.title === title.trim()) return;
      await run(async () => {
        const updated = await api.updateSceneMeta(id, title, found.item.summary);
        set((s) => ({
          scenes: {
            ...s.scenes,
            [found.chapterId]: (s.scenes[found.chapterId] ?? []).map((sc) =>
              sc.id === id ? updated : sc,
            ),
          },
          error: null,
        }));
      });
    },

    async updateSceneSummary(id, summary) {
      const found = locateScene(get().scenes, id);
      if (!found || found.item.summary === summary) return;
      await run(async () => {
        const updated = await api.updateSceneMeta(id, found.item.title, summary);
        set((s) => ({
          scenes: {
            ...s.scenes,
            [found.chapterId]: (s.scenes[found.chapterId] ?? []).map((sc) =>
              sc.id === id ? updated : sc,
            ),
          },
          error: null,
        }));
      });
    },

    async removeScene(id) {
      const found = locateScene(get().scenes, id);
      if (!found) return;
      await run(async () => {
        await api.deleteScene(id);
        set((s) => ({
          scenes: {
            ...s.scenes,
            [found.chapterId]: (s.scenes[found.chapterId] ?? []).filter((sc) => sc.id !== id),
          },
          selectedSceneId: s.selectedSceneId === id ? null : s.selectedSceneId,
          error: null,
        }));
      });
    },

    async moveScene(id, direction) {
      const found = locateScene(get().scenes, id);
      if (!found) return;
      const list = get().scenes[found.chapterId] ?? [];
      const next = shifted(
        list.map((sc) => sc.id),
        found.index,
        direction,
      );
      if (!next) return;
      await run(async () => {
        const reordered = await api.reorderScenes(found.chapterId, next);
        set((s) => ({ scenes: { ...s.scenes, [found.chapterId]: reordered }, error: null }));
      });
    },

    async moveSceneToChapter(id, chapterId) {
      const found = locateScene(get().scenes, id);
      if (!found || found.chapterId === chapterId) return;
      await run(async () => {
        await api.moveScene(id, chapterId);
        const [from, to] = await Promise.all([
          api.listScenes(found.chapterId),
          api.listScenes(chapterId),
        ]);
        set((s) => ({
          scenes: { ...s.scenes, [found.chapterId]: from, [chapterId]: to },
          error: null,
        }));
      });
    },

    setCharCount(sceneId, charCount) {
      set((s) => {
        const found = locateScene(s.scenes, sceneId);
        if (!found) return s;
        return {
          scenes: {
            ...s.scenes,
            [found.chapterId]: (s.scenes[found.chapterId] ?? []).map((sc) =>
              sc.id === sceneId ? { ...sc, charCount } : sc,
            ),
          },
        };
      });
    },
  };
});
