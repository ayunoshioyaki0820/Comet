import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/api/knowledge", () => ({
  listChapters: vi.fn(),
  listScenes: vi.fn(),
  createChapter: vi.fn(),
  updateChapter: vi.fn(),
  deleteChapter: vi.fn(),
  reorderChapters: vi.fn(),
  createScene: vi.fn(),
  updateSceneMeta: vi.fn(),
  deleteScene: vi.fn(),
  reorderScenes: vi.fn(),
  moveScene: vi.fn(),
}));

import * as api from "../lib/api/knowledge";
import type { Chapter, SceneListItem } from "../types/knowledge";
import { shifted, useStoryStore } from "./storyStore";

const m = vi.mocked(api);

const chapter = (id: string, title = id): Chapter => ({
  id,
  projectId: "p1",
  title,
  summary: "概要",
  position: 0,
  createdAt: 1,
  updatedAt: 1,
});

const item = (id: string, chapterId: string, title = id): SceneListItem => ({
  id,
  projectId: "p1",
  chapterId,
  title,
  summary: "",
  position: 0,
  charCount: 0,
});

function seed() {
  useStoryStore.setState({
    projectId: "p1",
    chapters: [chapter("c1"), chapter("c2")],
    scenes: { c1: [item("s1", "c1"), item("s2", "c1")], c2: [] },
    selectedSceneId: null,
    error: null,
  });
}

describe("shifted", () => {
  it("隣と入れ替えた新しい配列を返し、端では null", () => {
    expect(shifted(["a", "b", "c"], 1, "up")).toEqual(["b", "a", "c"]);
    expect(shifted(["a", "b", "c"], 1, "down")).toEqual(["a", "c", "b"]);
    expect(shifted(["a", "b", "c"], 0, "up")).toBeNull();
    expect(shifted(["a", "b", "c"], 2, "down")).toBeNull();
    expect(shifted(["a"], -1, "down")).toBeNull();
  });
});

describe("storyStore", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    seed();
  });

  it("openProject: 章とシーンを読み込み、最初のシーンを選択する", async () => {
    m.listChapters.mockResolvedValue([chapter("c1"), chapter("c2")]);
    m.listScenes.mockImplementation(async (id) => (id === "c2" ? [item("s9", "c2")] : []));

    await useStoryStore.getState().openProject("p2");

    const s = useStoryStore.getState();
    expect(s.projectId).toBe("p2");
    expect(s.chapters.map((c) => c.id)).toEqual(["c1", "c2"]);
    expect(s.scenes.c2.map((x) => x.id)).toEqual(["s9"]);
    expect(s.selectedSceneId).toBe("s9");
    expect(s.error).toBeNull();
  });

  it("openProject: 読み込み失敗時は error が入り、前の作品のデータは残らない", async () => {
    m.listChapters.mockRejectedValue("データベースエラー");
    await useStoryStore.getState().openProject("p2");

    const s = useStoryStore.getState();
    expect(s.error).toBe("データベースエラー");
    expect(s.chapters).toEqual([]);
    expect(s.selectedSceneId).toBeNull();
  });

  it("addChapter: 末尾に追加し、シーン一覧は空で始まる", async () => {
    m.createChapter.mockResolvedValue(chapter("c3", "第三章"));
    await useStoryStore.getState().addChapter("第三章");

    const s = useStoryStore.getState();
    expect(s.chapters.map((c) => c.id)).toEqual(["c1", "c2", "c3"]);
    expect(s.scenes.c3).toEqual([]);
  });

  it("addScene: 章の末尾に追加して選択する", async () => {
    m.createScene.mockResolvedValue({
      ...item("s3", "c1", "新シーン"),
      content: "",
      contentText: "",
      createdAt: 1,
      updatedAt: 1,
    });
    await useStoryStore.getState().addScene("c1", "新シーン");

    const s = useStoryStore.getState();
    expect(s.scenes.c1.map((x) => x.id)).toEqual(["s1", "s2", "s3"]);
    expect(s.selectedSceneId).toBe("s3");
  });

  it("moveScene: 入れ替えた順序でAPIを呼び、結果を反映する。端では何もしない", async () => {
    m.reorderScenes.mockResolvedValue([item("s2", "c1"), item("s1", "c1")]);

    await useStoryStore.getState().moveScene("s2", "up");
    expect(m.reorderScenes).toHaveBeenCalledWith("c1", ["s2", "s1"]);
    expect(useStoryStore.getState().scenes.c1.map((x) => x.id)).toEqual(["s2", "s1"]);

    m.reorderScenes.mockClear();
    await useStoryStore.getState().moveScene("s2", "up"); // すでに先頭
    expect(m.reorderScenes).not.toHaveBeenCalled();
  });

  it("moveChapter: 入れ替えた順序でAPIを呼ぶ", async () => {
    m.reorderChapters.mockResolvedValue([chapter("c2"), chapter("c1")]);
    await useStoryStore.getState().moveChapter("c1", "down");

    expect(m.reorderChapters).toHaveBeenCalledWith("p1", ["c2", "c1"]);
    expect(useStoryStore.getState().chapters.map((c) => c.id)).toEqual(["c2", "c1"]);
  });

  it("moveSceneToChapter: 移動元と移動先の一覧を取り直す", async () => {
    m.moveScene.mockResolvedValue(item("s1", "c2"));
    m.listScenes.mockImplementation(async (id) =>
      id === "c1" ? [item("s2", "c1")] : [item("s1", "c2")],
    );
    await useStoryStore.getState().moveSceneToChapter("s1", "c2");

    const s = useStoryStore.getState();
    expect(m.moveScene).toHaveBeenCalledWith("s1", "c2");
    expect(s.scenes.c1.map((x) => x.id)).toEqual(["s2"]);
    expect(s.scenes.c2.map((x) => x.id)).toEqual(["s1"]);
  });

  it("removeScene / removeChapter: 選択中のシーンが消えたら選択を解除する", async () => {
    m.deleteScene.mockResolvedValue(undefined);
    useStoryStore.setState({ selectedSceneId: "s1" });
    await useStoryStore.getState().removeScene("s1");
    expect(useStoryStore.getState().selectedSceneId).toBeNull();
    expect(useStoryStore.getState().scenes.c1.map((x) => x.id)).toEqual(["s2"]);

    m.deleteChapter.mockResolvedValue(undefined);
    useStoryStore.setState({ selectedSceneId: "s2" });
    await useStoryStore.getState().removeChapter("c1");
    const s = useStoryStore.getState();
    expect(s.selectedSceneId).toBeNull();
    expect(s.chapters.map((c) => c.id)).toEqual(["c2"]);
    expect(s.scenes.c1).toBeUndefined();
  });

  it("別の章のシーンを削除しても選択は変わらない", async () => {
    m.deleteChapter.mockResolvedValue(undefined);
    useStoryStore.setState({ selectedSceneId: "s1" });
    await useStoryStore.getState().removeChapter("c2");
    expect(useStoryStore.getState().selectedSceneId).toBe("s1");
  });

  it("API失敗時は error が入り、状態は変わらない", async () => {
    m.createChapter.mockRejectedValue("章タイトルを入力してください。");
    await useStoryStore.getState().addChapter("");

    const s = useStoryStore.getState();
    expect(s.error).toBe("章タイトルを入力してください。");
    expect(s.chapters.map((c) => c.id)).toEqual(["c1", "c2"]);
  });

  it("renameChapter: タイトルが同じならAPIを呼ばない", async () => {
    await useStoryStore.getState().renameChapter("c1", "c1");
    expect(m.updateChapter).not.toHaveBeenCalled();
  });

  it("setCharCount: 一覧の文字数だけを更新する", () => {
    useStoryStore.getState().setCharCount("s2", 1234);
    const s = useStoryStore.getState();
    expect(s.scenes.c1.find((x) => x.id === "s2")?.charCount).toBe(1234);
    expect(s.scenes.c1.find((x) => x.id === "s1")?.charCount).toBe(0);
  });
});
