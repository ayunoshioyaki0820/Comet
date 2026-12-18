import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IdeaEvent } from "../types/history";

vi.mock("../lib/api/history", () => ({
  listIdeaEvents: vi.fn(),
}));

import * as historyApi from "../lib/api/history";
import { useIdeaHistoryStore } from "./ideaHistoryStore";

const api = vi.mocked(historyApi);

function ev(id: string, over: Partial<IdeaEvent> = {}): IdeaEvent {
  return {
    id,
    ideaId: "i1",
    kind: "edited",
    fromStatus: null,
    toStatus: null,
    fields: ["title"],
    title: "題",
    createdAt: 1000,
    updatedAt: 1000,
    ...over,
  };
}

const state = () => useIdeaHistoryStore.getState();

describe("ideaHistoryStore", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useIdeaHistoryStore.setState({ ideaId: null, events: [], loading: false, error: null });
  });

  describe("load", () => {
    it("アイデアの変遷を読み込む", async () => {
      api.listIdeaEvents.mockResolvedValue([ev("e2"), ev("e1", { kind: "created", fields: [] })]);
      const loading = state().load("i1");
      expect(state().loading).toBe(true);
      await loading;

      expect(api.listIdeaEvents).toHaveBeenCalledWith("i1");
      expect(state().ideaId).toBe("i1");
      expect(state().events.map((e) => e.id)).toEqual(["e2", "e1"]);
      expect(state().loading).toBe(false);
      expect(state().error).toBeNull();
    });

    it("null を渡すと空にする（APIは呼ばない）", async () => {
      useIdeaHistoryStore.setState({ ideaId: "i1", events: [ev("e1")], error: "古いエラー" });
      await state().load(null);

      expect(api.listIdeaEvents).not.toHaveBeenCalled();
      expect(state().ideaId).toBeNull();
      expect(state().events).toEqual([]);
      expect(state().error).toBeNull();
    });

    it("読み込み中に別のアイデアへ切り替わったら、古い結果を捨てる", async () => {
      let resolveFirst: (v: IdeaEvent[]) => void = () => {};
      api.listIdeaEvents.mockReturnValueOnce(new Promise<IdeaEvent[]>((r) => (resolveFirst = r)));
      api.listIdeaEvents.mockResolvedValueOnce([ev("b1", { ideaId: "i2" })]);

      const first = state().load("i1");
      await state().load("i2");
      resolveFirst([ev("a1")]);
      await first;

      expect(state().ideaId).toBe("i2");
      expect(state().events.map((e) => e.id)).toEqual(["b1"]);
    });

    it("失敗したら error に理由を入れ、読み込み中を終える", async () => {
      api.listIdeaEvents.mockRejectedValue("アイデアが見つかりません。");
      await state().load("i1");

      expect(state().error).toBe("アイデアが見つかりません。");
      expect(state().loading).toBe(false);
      expect(state().events).toEqual([]);
    });
  });

  describe("refresh", () => {
    it("読み込み中の表示を出さずに、一覧だけを差し替える", async () => {
      api.listIdeaEvents.mockResolvedValueOnce([ev("e1")]);
      await state().load("i1");

      api.listIdeaEvents.mockResolvedValueOnce([ev("e2"), ev("e1")]);
      const refreshing = state().refresh();
      expect(state().loading).toBe(false);
      await refreshing;

      expect(state().events.map((e) => e.id)).toEqual(["e2", "e1"]);
    });

    it("失敗しても、いまの一覧は消さない", async () => {
      api.listIdeaEvents.mockResolvedValueOnce([ev("e1")]);
      await state().load("i1");

      api.listIdeaEvents.mockRejectedValueOnce("読み込めません");
      await state().refresh();

      expect(state().events.map((e) => e.id)).toEqual(["e1"]);
      expect(state().error).toBe("読み込めません");
    });

    it("取得に成功したら、前回のエラーを消す", async () => {
      useIdeaHistoryStore.setState({ ideaId: "i1", error: "古いエラー" });
      api.listIdeaEvents.mockResolvedValueOnce([ev("e1")]);
      await state().refresh();
      expect(state().error).toBeNull();
    });

    it("アイデアが選ばれていなければ何もしない", async () => {
      await state().refresh();
      expect(api.listIdeaEvents).not.toHaveBeenCalled();
    });

    it("取得中に別のアイデアへ切り替わったら、結果を捨てる", async () => {
      useIdeaHistoryStore.setState({ ideaId: "i1" });
      let resolveFirst: (v: IdeaEvent[]) => void = () => {};
      api.listIdeaEvents.mockReturnValueOnce(new Promise<IdeaEvent[]>((r) => (resolveFirst = r)));
      api.listIdeaEvents.mockResolvedValueOnce([ev("b1", { ideaId: "i2" })]);

      const refreshing = state().refresh();
      await state().load("i2");
      resolveFirst([ev("a1")]);
      await refreshing;

      expect(state().events.map((e) => e.id)).toEqual(["b1"]);
    });
  });

  describe("sync", () => {
    it("違うアイデアなら切り替えて読み込む（読み込み中の表示あり）", async () => {
      api.listIdeaEvents.mockResolvedValue([ev("e1")]);
      const syncing = state().sync("i1");
      expect(state().loading).toBe(true);
      await syncing;
      expect(state().ideaId).toBe("i1");
      expect(state().events).toHaveLength(1);
    });

    it("同じアイデアなら、読み込み中の表示を出さずに取得し直す", async () => {
      api.listIdeaEvents.mockResolvedValueOnce([ev("e1")]);
      await state().sync("i1");

      api.listIdeaEvents.mockResolvedValueOnce([ev("e2"), ev("e1")]);
      const syncing = state().sync("i1");
      expect(state().loading).toBe(false);
      await syncing;

      expect(api.listIdeaEvents).toHaveBeenCalledTimes(2);
      expect(state().events.map((e) => e.id)).toEqual(["e2", "e1"]);
    });

    it("null なら空にする", async () => {
      api.listIdeaEvents.mockResolvedValueOnce([ev("e1")]);
      await state().sync("i1");
      await state().sync(null);

      expect(state().ideaId).toBeNull();
      expect(state().events).toEqual([]);
    });
  });
});
