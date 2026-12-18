import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HistoryCounts, HistoryEntry, HistoryPage } from "../types/history";

vi.mock("../lib/api/history", () => ({
  listHistory: vi.fn(),
}));

import * as historyApi from "../lib/api/history";
import { PAGE_SIZE, useHistoryLogStore } from "./historyLogStore";

const api = vi.mocked(historyApi);

const COUNTS: HistoryCounts = { scene: 3, entity: 2, idea: 5 };

function entry(id: string, over: Partial<HistoryEntry> = {}): HistoryEntry {
  return {
    id,
    source: "scene",
    refId: "s1",
    kind: "manual",
    label: "",
    title: "出発",
    charCount: 10,
    fromStatus: null,
    toStatus: null,
    fields: [],
    startedAt: 1000,
    at: 1000,
    ...over,
  };
}

function page(ids: string[], total = ids.length, counts = COUNTS): HistoryPage {
  return { entries: ids.map((id) => entry(id)), total, counts };
}

/** 結果を後から返せる取得を仕込む。 */
function deferred() {
  let resolve: (p: HistoryPage) => void = () => {};
  let reject: (e: unknown) => void = () => {};
  const promise = new Promise<HistoryPage>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const state = () => useHistoryLogStore.getState();

describe("historyLogStore", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useHistoryLogStore.setState({
      projectId: null,
      source: null,
      entries: [],
      total: 0,
      counts: { scene: 0, entity: 0, idea: 0 },
      loading: false,
      loadingMore: false,
      error: null,
    });
  });

  describe("load", () => {
    it("作品の履歴を先頭から読み込む", async () => {
      api.listHistory.mockResolvedValue(page(["h2", "h1"], 2));
      const loading = state().load("p1");
      expect(state().loading).toBe(true);
      await loading;

      expect(api.listHistory).toHaveBeenCalledWith({
        projectId: "p1",
        sources: undefined,
        limit: PAGE_SIZE,
        offset: 0,
      });
      expect(state().projectId).toBe("p1");
      expect(state().entries.map((e) => e.id)).toEqual(["h2", "h1"]);
      expect(state().total).toBe(2);
      expect(state().counts).toEqual(COUNTS);
      expect(state().loading).toBe(false);
      expect(state().error).toBeNull();
    });

    it("null を渡すと空にする（APIは呼ばない）", async () => {
      useHistoryLogStore.setState({ projectId: "p1", entries: [entry("h1")], total: 1, source: "idea" });
      await state().load(null);

      expect(api.listHistory).not.toHaveBeenCalled();
      expect(state().projectId).toBeNull();
      expect(state().entries).toEqual([]);
      expect(state().source).toBeNull();
    });

    it("別の作品に切り替えると、絞り込みを「すべて」に戻し、前の一覧を消す", async () => {
      useHistoryLogStore.setState({ projectId: "p1", source: "idea", entries: [entry("old")], total: 1 });
      const pending = deferred();
      api.listHistory.mockReturnValueOnce(pending.promise);

      const loading = state().load("p2");
      expect(state().source).toBeNull();
      expect(state().entries).toEqual([]);
      expect(state().loading).toBe(true);

      pending.resolve(page(["n1"]));
      await loading;
      expect(state().entries.map((e) => e.id)).toEqual(["n1"]);
    });

    it("同じ作品を取り直すときは、絞り込みと前の一覧を保つ（読み込み中の表示を出さない）", async () => {
      useHistoryLogStore.setState({ projectId: "p1", source: "idea", entries: [entry("old")], total: 1 });
      const pending = deferred();
      api.listHistory.mockReturnValueOnce(pending.promise);

      const loading = state().load("p1");
      expect(state().source).toBe("idea");
      expect(state().entries.map((e) => e.id)).toEqual(["old"]);
      expect(state().loading).toBe(false);
      expect(api.listHistory).toHaveBeenCalledWith(expect.objectContaining({ sources: ["idea"] }));

      pending.resolve(page(["new1", "old"], 2));
      await loading;
      expect(state().entries.map((e) => e.id)).toEqual(["new1", "old"]);
    });

    it("失敗したら error に理由を入れ、読み込み中を終える", async () => {
      api.listHistory.mockRejectedValue("作品が見つかりません。");
      await state().load("p1");

      expect(state().error).toBe("作品が見つかりません。");
      expect(state().loading).toBe(false);
      expect(state().entries).toEqual([]);
    });

    it("読み込み中に別の作品へ切り替わったら、古い結果を捨てる", async () => {
      const first = deferred();
      api.listHistory.mockReturnValueOnce(first.promise);
      api.listHistory.mockResolvedValueOnce(page(["b1"]));

      const loadingFirst = state().load("p1");
      await state().load("p2");
      first.resolve(page(["a1"]));
      await loadingFirst;

      expect(state().projectId).toBe("p2");
      expect(state().entries.map((e) => e.id)).toEqual(["b1"]);
    });
  });

  describe("setSource", () => {
    beforeEach(async () => {
      api.listHistory.mockResolvedValueOnce(page(["h1"], 1));
      await state().load("p1");
      api.listHistory.mockClear();
    });

    it("種類で絞り込み、先頭から読み込み直す（前の一覧は消す）", async () => {
      const pending = deferred();
      api.listHistory.mockReturnValueOnce(pending.promise);

      const switching = state().setSource("idea");
      expect(state().source).toBe("idea");
      expect(state().entries).toEqual([]);
      expect(state().loading).toBe(true);

      pending.resolve(page(["i2", "i1"], 2));
      await switching;
      expect(api.listHistory).toHaveBeenCalledWith({
        projectId: "p1",
        sources: ["idea"],
        limit: PAGE_SIZE,
        offset: 0,
      });
      expect(state().entries.map((e) => e.id)).toEqual(["i2", "i1"]);
    });

    it("「すべて」に戻すと sources を渡さない", async () => {
      api.listHistory.mockResolvedValue(page(["h1"], 1));
      await state().setSource("scene");
      api.listHistory.mockClear();
      await state().setSource(null);

      expect(api.listHistory).toHaveBeenCalledWith(expect.objectContaining({ sources: undefined }));
      expect(state().source).toBeNull();
    });

    it("同じ絞り込みなら何もしない", async () => {
      await state().setSource(null);
      expect(api.listHistory).not.toHaveBeenCalled();
    });

    it("作品が選ばれていなければ何もしない", async () => {
      await state().load(null);
      await state().setSource("scene");
      expect(api.listHistory).not.toHaveBeenCalled();
    });

    it("絞り込みを素早く切り替えたら、古い結果を捨てる", async () => {
      const first = deferred();
      api.listHistory.mockReturnValueOnce(first.promise);
      api.listHistory.mockResolvedValueOnce(page(["e1"], 1));

      const switchingFirst = state().setSource("scene");
      await state().setSource("entity");
      first.resolve(page(["s1"], 1));
      await switchingFirst;

      expect(state().source).toBe("entity");
      expect(state().entries.map((e) => e.id)).toEqual(["e1"]);
      expect(state().loading).toBe(false);
    });
  });

  describe("loadMore", () => {
    it("続きを取得して末尾に足す（開始位置は取得済みの件数）", async () => {
      const ids1 = Array.from({ length: PAGE_SIZE }, (_, i) => `a${i}`);
      api.listHistory.mockResolvedValueOnce(page(ids1, PAGE_SIZE + 2));
      await state().load("p1");

      api.listHistory.mockResolvedValueOnce(page(["b0", "b1"], PAGE_SIZE + 2));
      await state().loadMore();

      expect(api.listHistory).toHaveBeenLastCalledWith({
        projectId: "p1",
        sources: undefined,
        limit: PAGE_SIZE,
        offset: PAGE_SIZE,
      });
      expect(state().entries).toHaveLength(PAGE_SIZE + 2);
      expect(state().entries.slice(-2).map((e) => e.id)).toEqual(["b0", "b1"]);
      expect(state().loadingMore).toBe(false);
    });

    it("絞り込み中は、その絞り込みのまま続きを取得する", async () => {
      api.listHistory.mockResolvedValueOnce(page(["h1"], 1));
      await state().load("p1");
      api.listHistory.mockResolvedValueOnce(page(["i1"], 3));
      await state().setSource("idea");

      api.listHistory.mockResolvedValueOnce(page(["i2", "i3"], 3));
      await state().loadMore();

      expect(api.listHistory).toHaveBeenLastCalledWith(
        expect.objectContaining({ sources: ["idea"], offset: 1 }),
      );
      expect(state().entries.map((e) => e.id)).toEqual(["i1", "i2", "i3"]);
    });

    it("すべて取得済みなら何もしない", async () => {
      api.listHistory.mockResolvedValueOnce(page(["h1", "h2"], 2));
      await state().load("p1");
      api.listHistory.mockClear();

      await state().loadMore();
      expect(api.listHistory).not.toHaveBeenCalled();
    });

    it("読み込み中は二重に取得しない", async () => {
      api.listHistory.mockResolvedValueOnce(page(["h1"], 5));
      await state().load("p1");

      const more = deferred();
      api.listHistory.mockReturnValueOnce(more.promise);
      const first = state().loadMore();
      expect(state().loadingMore).toBe(true);
      await state().loadMore();
      expect(api.listHistory).toHaveBeenCalledTimes(2); // load + 最初の loadMore だけ

      more.resolve(page(["h2"], 5));
      await first;
      expect(state().entries.map((e) => e.id)).toEqual(["h1", "h2"]);
    });

    it("取得の合間にずれて重なった履歴は、二重に足さない", async () => {
      api.listHistory.mockResolvedValueOnce(page(["h1", "h2"], 4));
      await state().load("p1");

      api.listHistory.mockResolvedValueOnce(page(["h2", "h3"], 4));
      await state().loadMore();

      expect(state().entries.map((e) => e.id)).toEqual(["h1", "h2", "h3"]);
    });

    it("失敗したら error に入れ、いまの一覧は残す", async () => {
      api.listHistory.mockResolvedValueOnce(page(["h1"], 5));
      await state().load("p1");

      api.listHistory.mockRejectedValueOnce("読み込めません");
      await state().loadMore();

      expect(state().error).toBe("読み込めません");
      expect(state().entries.map((e) => e.id)).toEqual(["h1"]);
      expect(state().loadingMore).toBe(false);
    });

    it("続きの取得中に作品が切り替わったら、その結果を捨てる", async () => {
      api.listHistory.mockResolvedValueOnce(page(["h1"], 5));
      await state().load("p1");

      const more = deferred();
      api.listHistory.mockReturnValueOnce(more.promise);
      const loadingMore = state().loadMore();
      api.listHistory.mockResolvedValueOnce(page(["n1"], 1));
      await state().load("p2");
      more.resolve(page(["h2"], 5));
      await loadingMore;

      expect(state().projectId).toBe("p2");
      expect(state().entries.map((e) => e.id)).toEqual(["n1"]);
      expect(state().loadingMore).toBe(false);
    });
  });

  describe("refresh", () => {
    it("絞り込みを保ち、読み込み中の表示を出さずに先頭から取り直す", async () => {
      api.listHistory.mockResolvedValueOnce(page(["h1"], 1));
      await state().load("p1");
      api.listHistory.mockResolvedValueOnce(page(["i1"], 1));
      await state().setSource("idea");

      const pending = deferred();
      api.listHistory.mockReturnValueOnce(pending.promise);
      const refreshing = state().refresh();
      expect(state().loading).toBe(false);
      expect(state().entries.map((e) => e.id)).toEqual(["i1"]);

      pending.resolve(page(["i2", "i1"], 2));
      await refreshing;

      expect(api.listHistory).toHaveBeenLastCalledWith(expect.objectContaining({ sources: ["idea"], offset: 0 }));
      expect(state().entries.map((e) => e.id)).toEqual(["i2", "i1"]);
    });

    it("作品が選ばれていなければ何もしない", async () => {
      await state().refresh();
      expect(api.listHistory).not.toHaveBeenCalled();
    });
  });
});
