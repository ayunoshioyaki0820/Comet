import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Scene, SceneListItem } from "../types/knowledge";
import type { RestoreOutcome, SceneSnapshot, SceneSnapshotItem } from "../types/history";

vi.mock("../lib/api/history", () => ({
  createSceneSnapshot: vi.fn(),
  listSceneSnapshots: vi.fn(),
  getSceneSnapshot: vi.fn(),
  restoreSceneSnapshot: vi.fn(),
}));
vi.mock("../lib/api/knowledge", () => ({
  getScene: vi.fn(),
}));
vi.mock("../lib/editor/autosave", () => ({
  flushAllAutosavers: vi.fn(),
}));

import * as historyApi from "../lib/api/history";
import * as knowledgeApi from "../lib/api/knowledge";
import { flushAllAutosavers } from "../lib/editor/autosave";
import { useHistoryStore } from "./historyStore";
import { useStoryStore } from "./storyStore";

const api = vi.mocked(historyApi);
const knowledge = vi.mocked(knowledgeApi);
const flush = vi.mocked(flushAllAutosavers);

function item(id: string, over: Partial<SceneSnapshotItem> = {}): SceneSnapshotItem {
  return { id, sceneId: "s1", kind: "manual", label: "", title: "出発", charCount: 3, createdAt: 1000, ...over };
}

function full(id: string, over: Partial<SceneSnapshot> = {}): SceneSnapshot {
  return { ...item(id), content: "{}", contentText: "履歴の本文", ...over };
}

function scene(over: Partial<Scene> = {}): Scene {
  return {
    id: "s1",
    projectId: "p1",
    chapterId: "c1",
    title: "出発",
    summary: "",
    content: "{}",
    contentText: "現在の本文",
    position: 0,
    createdAt: 0,
    updatedAt: 0,
    ...over,
  };
}

function sceneListItem(id: string, charCount: number): SceneListItem {
  return { id, projectId: "p1", chapterId: "c1", title: "出発", summary: "", position: 0, charCount };
}

const state = () => useHistoryStore.getState();

describe("historyStore", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    flush.mockResolvedValue(true);
    useHistoryStore.setState({
      sceneId: null,
      items: [],
      loading: false,
      busy: false,
      error: null,
      viewing: null,
      reloadToken: 0,
    });
    useStoryStore.setState({ scenes: { c1: [sceneListItem("s1", 0)] } });
  });

  describe("load", () => {
    it("シーンの履歴一覧を読み込む", async () => {
      api.listSceneSnapshots.mockResolvedValue([item("h2"), item("h1")]);
      const loading = state().load("s1");
      expect(state().loading).toBe(true);
      await loading;

      expect(api.listSceneSnapshots).toHaveBeenCalledWith("s1");
      expect(state().sceneId).toBe("s1");
      expect(state().items.map((i) => i.id)).toEqual(["h2", "h1"]);
      expect(state().loading).toBe(false);
    });

    it("null を渡すと空にする（APIは呼ばない）", async () => {
      useHistoryStore.setState({ sceneId: "s1", items: [item("h1")], viewing: { snapshot: full("h1"), currentText: "x" } });
      await state().load(null);

      expect(api.listSceneSnapshots).not.toHaveBeenCalled();
      expect(state().sceneId).toBeNull();
      expect(state().items).toEqual([]);
      expect(state().viewing).toBeNull();
    });

    it("読み込み中に別のシーンへ切り替わったら、古い結果を捨てる", async () => {
      let resolveFirst: (v: SceneSnapshotItem[]) => void = () => {};
      api.listSceneSnapshots.mockReturnValueOnce(new Promise<SceneSnapshotItem[]>((r) => (resolveFirst = r)));
      api.listSceneSnapshots.mockResolvedValueOnce([item("b1", { sceneId: "s2" })]);

      const first = state().load("s1");
      await state().load("s2");
      resolveFirst([item("a1")]);
      await first;

      expect(state().sceneId).toBe("s2");
      expect(state().items.map((i) => i.id)).toEqual(["b1"]);
    });

    it("失敗したら error に理由を入れる", async () => {
      api.listSceneSnapshots.mockRejectedValue("読み込めません");
      await state().load("s1");

      expect(state().error).toBe("読み込めません");
      expect(state().loading).toBe(false);
      expect(state().items).toEqual([]);
    });

    it("シーンを切り替えると、確認中の履歴・エラーも初期化する", async () => {
      useHistoryStore.setState({ sceneId: "s1", error: "古いエラー", viewing: { snapshot: full("h1"), currentText: "x" } });
      api.listSceneSnapshots.mockResolvedValue([]);
      await state().load("s2");

      expect(state().error).toBeNull();
      expect(state().viewing).toBeNull();
    });
  });

  describe("createManual", () => {
    beforeEach(() => {
      api.listSceneSnapshots.mockResolvedValue([]);
    });

    it("編集中の内容を保存してから作成し、一覧を取得し直す", async () => {
      await state().load("s1");
      api.createSceneSnapshot.mockResolvedValue(item("h1", { label: "初稿" }));
      api.listSceneSnapshots.mockResolvedValue([item("h1", { label: "初稿" })]);

      const ok = await state().createManual("初稿");

      expect(ok).toBe(true);
      expect(flush.mock.invocationCallOrder[0]).toBeLessThan(api.createSceneSnapshot.mock.invocationCallOrder[0]);
      expect(api.createSceneSnapshot).toHaveBeenCalledWith("s1", "初稿");
      expect(state().items.map((i) => i.id)).toEqual(["h1"]);
      expect(state().busy).toBe(false);
      expect(state().error).toBeNull();
    });

    it("未保存の内容を保存できなかったら、作成せず error を出す", async () => {
      await state().load("s1");
      flush.mockResolvedValue(false);

      const ok = await state().createManual("");

      expect(ok).toBe(false);
      expect(api.createSceneSnapshot).not.toHaveBeenCalled();
      expect(state().error).toContain("保存できなかった");
      expect(state().busy).toBe(false);
    });

    it("作成に失敗したら error に入れ、やり直せる状態に戻す", async () => {
      await state().load("s1");
      api.createSceneSnapshot.mockRejectedValue("メモが長すぎます");

      expect(await state().createManual("x")).toBe(false);
      expect(state().error).toBe("メモが長すぎます");
      expect(state().busy).toBe(false);
    });

    it("シーンが選ばれていなければ何もしない", async () => {
      expect(await state().createManual("")).toBe(false);
      expect(flush).not.toHaveBeenCalled();
      expect(api.createSceneSnapshot).not.toHaveBeenCalled();
    });

    it("実行中の二重実行を防ぐ", async () => {
      await state().load("s1");
      let resolveCreate: (i: SceneSnapshotItem) => void = () => {};
      api.createSceneSnapshot.mockReturnValue(new Promise<SceneSnapshotItem>((r) => (resolveCreate = r)));

      const first = state().createManual("a");
      await vi.waitFor(() => expect(api.createSceneSnapshot).toHaveBeenCalledTimes(1));
      expect(await state().createManual("b")).toBe(false);

      resolveCreate(item("h1"));
      await first;
      expect(api.createSceneSnapshot).toHaveBeenCalledTimes(1);
    });
  });

  describe("open / closeViewer", () => {
    beforeEach(async () => {
      api.listSceneSnapshots.mockResolvedValue([item("h1")]);
      await state().load("s1");
    });

    it("履歴と現在の本文を取得して、確認用に保持する（保存してから取得する）", async () => {
      api.getSceneSnapshot.mockResolvedValue(full("h1"));
      knowledge.getScene.mockResolvedValue(scene({ contentText: "いまの本文" }));

      await state().open("h1");

      expect(flush.mock.invocationCallOrder[0]).toBeLessThan(knowledge.getScene.mock.invocationCallOrder[0]);
      expect(api.getSceneSnapshot).toHaveBeenCalledWith("h1");
      expect(knowledge.getScene).toHaveBeenCalledWith("s1");
      expect(state().viewing?.snapshot.id).toBe("h1");
      expect(state().viewing?.snapshot.contentText).toBe("履歴の本文");
      expect(state().viewing?.currentText).toBe("いまの本文");
      expect(state().busy).toBe(false);
    });

    it("未保存の内容を保存できなかったら、開かずに error を出す", async () => {
      flush.mockResolvedValue(false);
      await state().open("h1");

      expect(state().viewing).toBeNull();
      expect(state().error).toContain("保存できなかった");
      expect(api.getSceneSnapshot).not.toHaveBeenCalled();
    });

    it("取得に失敗したら error に入れる", async () => {
      api.getSceneSnapshot.mockRejectedValue("履歴が見つかりません。");
      knowledge.getScene.mockResolvedValue(scene());
      await state().open("h1");

      expect(state().viewing).toBeNull();
      expect(state().error).toBe("履歴が見つかりません。");
    });

    it("閉じると確認中の履歴を捨てる", async () => {
      api.getSceneSnapshot.mockResolvedValue(full("h1"));
      knowledge.getScene.mockResolvedValue(scene());
      await state().open("h1");

      state().closeViewer();
      expect(state().viewing).toBeNull();
    });

    it("実行中は閉じられない", () => {
      useHistoryStore.setState({ viewing: { snapshot: full("h1"), currentText: "x" }, busy: true });
      state().closeViewer();
      expect(state().viewing).not.toBeNull();
    });
  });

  describe("restore", () => {
    const outcome = (over: Partial<RestoreOutcome> = {}): RestoreOutcome => ({
      scene: scene({ contentText: "戻した本文です" }),
      backup: item("h9", { kind: "before_restore" }),
      ...over,
    });

    beforeEach(async () => {
      api.listSceneSnapshots.mockResolvedValue([item("h1")]);
      await state().load("s1");
      useHistoryStore.setState({ viewing: { snapshot: full("h1"), currentText: "x" } });
    });

    it("編集中の内容を保存してから復元し、エディタの再読み込みを知らせる", async () => {
      api.restoreSceneSnapshot.mockResolvedValue(outcome());
      api.listSceneSnapshots.mockResolvedValue([item("h9", { kind: "before_restore" }), item("h1")]);

      const ok = await state().restore("h1");

      expect(ok).toBe(true);
      expect(flush.mock.invocationCallOrder[0]).toBeLessThan(api.restoreSceneSnapshot.mock.invocationCallOrder[0]);
      expect(api.restoreSceneSnapshot).toHaveBeenCalledWith("h1");
      expect(state().reloadToken).toBe(1);
      expect(state().viewing).toBeNull();
      expect(state().items.map((i) => i.id)).toEqual(["h9", "h1"]);
      expect(state().busy).toBe(false);
      expect(state().error).toBeNull();
    });

    it("シーン一覧の文字数を、戻した本文に合わせて更新する", async () => {
      api.restoreSceneSnapshot.mockResolvedValue(outcome({ scene: scene({ contentText: "朝\nが来た" }) }));
      await state().restore("h1");

      expect(useStoryStore.getState().scenes.c1[0].charCount).toBe(4);
    });

    it("復元のたびに reloadToken が増える", async () => {
      api.restoreSceneSnapshot.mockResolvedValue(outcome());
      await state().restore("h1");
      await state().restore("h1");
      expect(state().reloadToken).toBe(2);
    });

    it("未保存の内容を保存できなかったら、復元しない", async () => {
      flush.mockResolvedValue(false);
      const ok = await state().restore("h1");

      expect(ok).toBe(false);
      expect(api.restoreSceneSnapshot).not.toHaveBeenCalled();
      expect(state().reloadToken).toBe(0);
      expect(state().error).toContain("保存できなかった");
      expect(state().viewing).not.toBeNull();
    });

    it("復元に失敗したら、確認画面は開いたまま error に入れ、再読み込みも通知しない", async () => {
      api.restoreSceneSnapshot.mockRejectedValue("復元できませんでした");
      const ok = await state().restore("h1");

      expect(ok).toBe(false);
      expect(state().error).toBe("復元できませんでした");
      expect(state().viewing).not.toBeNull();
      expect(state().reloadToken).toBe(0);
      expect(state().busy).toBe(false);
    });

    it("実行中の二重実行を防ぐ（復元は1回だけ）", async () => {
      let resolveRestore: (o: RestoreOutcome) => void = () => {};
      api.restoreSceneSnapshot.mockReturnValue(new Promise<RestoreOutcome>((r) => (resolveRestore = r)));

      const first = state().restore("h1");
      await vi.waitFor(() => expect(api.restoreSceneSnapshot).toHaveBeenCalledTimes(1));
      expect(await state().restore("h1")).toBe(false);

      resolveRestore(outcome());
      await first;
      expect(api.restoreSceneSnapshot).toHaveBeenCalledTimes(1);
      expect(state().reloadToken).toBe(1);
    });

    it("復元の最中にシーンが切り替わったら、画面の状態は触らない", async () => {
      let resolveRestore: (o: RestoreOutcome) => void = () => {};
      api.restoreSceneSnapshot.mockReturnValue(new Promise<RestoreOutcome>((r) => (resolveRestore = r)));

      const pending = state().restore("h1");
      await vi.waitFor(() => expect(api.restoreSceneSnapshot).toHaveBeenCalledTimes(1));
      api.listSceneSnapshots.mockResolvedValue([]);
      await state().load("s2");
      resolveRestore(outcome());
      await pending;

      expect(state().sceneId).toBe("s2");
      expect(state().reloadToken).toBe(0);
      expect(state().viewing).toBeNull();
    });
  });

  it("clearError でエラーを消す", () => {
    useHistoryStore.setState({ error: "x" });
    state().clearError();
    expect(state().error).toBeNull();
  });
});
