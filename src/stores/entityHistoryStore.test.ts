import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EntityRestoreOutcome, EntitySnapshot, EntitySnapshotItem } from "../types/history";
import type { Entity } from "../types/knowledge";

vi.mock("../lib/api/history", () => ({
  createEntitySnapshot: vi.fn(),
  listEntitySnapshots: vi.fn(),
  getEntitySnapshot: vi.fn(),
  restoreEntitySnapshot: vi.fn(),
}));
vi.mock("../lib/api/knowledge", () => ({}));
vi.mock("../lib/editor/autosave", () => ({
  flushAllAutosavers: vi.fn(),
}));

import * as historyApi from "../lib/api/history";
import { flushAllAutosavers } from "../lib/editor/autosave";
import { useEntityHistoryStore } from "./entityHistoryStore";
import { useWorldStore } from "./worldStore";

const api = vi.mocked(historyApi);
const flush = vi.mocked(flushAllAutosavers);

function item(id: string, over: Partial<EntitySnapshotItem> = {}): EntitySnapshotItem {
  return { id, entityId: "e1", kind: "manual", label: "", name: "アキラ", createdAt: 1000, ...over };
}

function full(id: string, over: Partial<EntitySnapshot> = {}): EntitySnapshot {
  return { ...item(id), summary: "履歴の概要", attributes: { 年齢: "17" }, ...over };
}

function entity(over: Partial<Entity> = {}): Entity {
  return {
    id: "e1",
    projectId: "p1",
    kind: "character",
    name: "アキラ",
    aliases: [],
    summary: "現在の概要",
    attributes: { 年齢: "18" },
    createdAt: 0,
    updatedAt: 0,
    ...over,
  };
}

const state = () => useEntityHistoryStore.getState();

describe("entityHistoryStore", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    flush.mockResolvedValue(true);
    useEntityHistoryStore.setState({
      entityId: null,
      items: [],
      loading: false,
      busy: false,
      error: null,
      viewing: null,
      reloadToken: 0,
    });
    useWorldStore.setState({ entities: [entity()] });
  });

  describe("load", () => {
    it("設定の履歴一覧を読み込む", async () => {
      api.listEntitySnapshots.mockResolvedValue([item("h2"), item("h1")]);
      const loading = state().load("e1");
      expect(state().loading).toBe(true);
      await loading;

      expect(api.listEntitySnapshots).toHaveBeenCalledWith("e1");
      expect(state().entityId).toBe("e1");
      expect(state().items.map((i) => i.id)).toEqual(["h2", "h1"]);
      expect(state().loading).toBe(false);
    });

    it("null を渡すと空にする（APIは呼ばない）", async () => {
      useEntityHistoryStore.setState({
        entityId: "e1",
        items: [item("h1")],
        viewing: { snapshot: full("h1"), current: { name: "x", summary: "", attributes: {} } },
      });
      await state().load(null);

      expect(api.listEntitySnapshots).not.toHaveBeenCalled();
      expect(state().entityId).toBeNull();
      expect(state().items).toEqual([]);
      expect(state().viewing).toBeNull();
    });

    it("読み込み中に別の設定へ切り替わったら、古い結果を捨てる", async () => {
      let resolveFirst: (v: EntitySnapshotItem[]) => void = () => {};
      api.listEntitySnapshots.mockReturnValueOnce(new Promise<EntitySnapshotItem[]>((r) => (resolveFirst = r)));
      api.listEntitySnapshots.mockResolvedValueOnce([item("b1", { entityId: "e2" })]);

      const first = state().load("e1");
      await state().load("e2");
      resolveFirst([item("a1")]);
      await first;

      expect(state().entityId).toBe("e2");
      expect(state().items.map((i) => i.id)).toEqual(["b1"]);
    });

    it("失敗したら error に理由を入れる", async () => {
      api.listEntitySnapshots.mockRejectedValue("読み込めません");
      await state().load("e1");

      expect(state().error).toBe("読み込めません");
      expect(state().loading).toBe(false);
    });
  });

  describe("createManual", () => {
    beforeEach(() => {
      api.listEntitySnapshots.mockResolvedValue([]);
    });

    it("編集中の内容を保存してから作成し、一覧を取得し直す", async () => {
      await state().load("e1");
      api.createEntitySnapshot.mockResolvedValue(item("h1", { label: "初期設定" }));
      api.listEntitySnapshots.mockResolvedValue([item("h1", { label: "初期設定" })]);

      const ok = await state().createManual("初期設定");

      expect(ok).toBe(true);
      expect(flush.mock.invocationCallOrder[0]).toBeLessThan(api.createEntitySnapshot.mock.invocationCallOrder[0]);
      expect(api.createEntitySnapshot).toHaveBeenCalledWith("e1", "初期設定");
      expect(state().items.map((i) => i.id)).toEqual(["h1"]);
      expect(state().busy).toBe(false);
    });

    it("未保存の内容を保存できなかったら、作成せず error を出す", async () => {
      await state().load("e1");
      flush.mockResolvedValue(false);

      expect(await state().createManual("")).toBe(false);
      expect(api.createEntitySnapshot).not.toHaveBeenCalled();
      expect(state().error).toContain("保存できなかった");
      expect(state().busy).toBe(false);
    });

    it("作成に失敗したら error に入れ、やり直せる状態に戻す", async () => {
      await state().load("e1");
      api.createEntitySnapshot.mockRejectedValue("メモが長すぎます");

      expect(await state().createManual("x")).toBe(false);
      expect(state().error).toBe("メモが長すぎます");
      expect(state().busy).toBe(false);
    });

    it("設定が選ばれていなければ何もしない", async () => {
      expect(await state().createManual("")).toBe(false);
      expect(flush).not.toHaveBeenCalled();
      expect(api.createEntitySnapshot).not.toHaveBeenCalled();
    });

    it("実行中の二重実行を防ぐ", async () => {
      await state().load("e1");
      let resolveCreate: (i: EntitySnapshotItem) => void = () => {};
      api.createEntitySnapshot.mockReturnValue(new Promise<EntitySnapshotItem>((r) => (resolveCreate = r)));

      const first = state().createManual("a");
      await vi.waitFor(() => expect(api.createEntitySnapshot).toHaveBeenCalledTimes(1));
      expect(await state().createManual("b")).toBe(false);

      resolveCreate(item("h1"));
      await first;
      expect(api.createEntitySnapshot).toHaveBeenCalledTimes(1);
    });
  });

  describe("open / closeViewer", () => {
    beforeEach(async () => {
      api.listEntitySnapshots.mockResolvedValue([item("h1")]);
      await state().load("e1");
    });

    it("履歴と現在の内容を保持する（保存してから取得する）", async () => {
      api.getEntitySnapshot.mockResolvedValue(full("h1"));

      await state().open("h1");

      expect(flush.mock.invocationCallOrder[0]).toBeLessThan(api.getEntitySnapshot.mock.invocationCallOrder[0]);
      expect(api.getEntitySnapshot).toHaveBeenCalledWith("h1");
      expect(state().viewing?.snapshot.summary).toBe("履歴の概要");
      expect(state().viewing?.current).toEqual({
        name: "アキラ",
        summary: "現在の概要",
        attributes: { 年齢: "18" },
      });
      expect(state().busy).toBe(false);
    });

    it("未保存の内容を保存できなかったら、開かずに error を出す", async () => {
      flush.mockResolvedValue(false);
      await state().open("h1");

      expect(state().viewing).toBeNull();
      expect(state().error).toContain("保存できなかった");
      expect(api.getEntitySnapshot).not.toHaveBeenCalled();
    });

    it("取得に失敗したら error に入れる", async () => {
      api.getEntitySnapshot.mockRejectedValue("履歴が見つかりません。");
      await state().open("h1");

      expect(state().viewing).toBeNull();
      expect(state().error).toBe("履歴が見つかりません。");
    });

    it("設定が一覧に無ければ、開かずに error を出す", async () => {
      api.getEntitySnapshot.mockResolvedValue(full("h1"));
      useWorldStore.setState({ entities: [] });
      await state().open("h1");

      expect(state().viewing).toBeNull();
      expect(state().error).toContain("見つかりません");
      expect(state().busy).toBe(false);
    });

    it("閉じると確認中の履歴を捨てる。実行中は閉じられない", async () => {
      api.getEntitySnapshot.mockResolvedValue(full("h1"));
      await state().open("h1");

      useEntityHistoryStore.setState({ busy: true });
      state().closeViewer();
      expect(state().viewing).not.toBeNull();

      useEntityHistoryStore.setState({ busy: false });
      state().closeViewer();
      expect(state().viewing).toBeNull();
    });
  });

  describe("restore", () => {
    const outcome = (over: Partial<EntityRestoreOutcome> = {}): EntityRestoreOutcome => ({
      entity: entity({ summary: "戻した概要", attributes: { 年齢: "17" } }),
      backup: item("h9", { kind: "before_restore" }),
      ...over,
    });

    beforeEach(async () => {
      api.listEntitySnapshots.mockResolvedValue([item("h1")]);
      await state().load("e1");
      useEntityHistoryStore.setState({
        viewing: { snapshot: full("h1"), current: { name: "x", summary: "", attributes: {} } },
      });
    });

    it("編集中の内容を保存してから復元し、画面とフォームの再読み込みを知らせる", async () => {
      api.restoreEntitySnapshot.mockResolvedValue(outcome());
      api.listEntitySnapshots.mockResolvedValue([item("h9", { kind: "before_restore" }), item("h1")]);

      const ok = await state().restore("h1");

      expect(ok).toBe(true);
      expect(flush.mock.invocationCallOrder[0]).toBeLessThan(api.restoreEntitySnapshot.mock.invocationCallOrder[0]);
      expect(api.restoreEntitySnapshot).toHaveBeenCalledWith("h1");
      expect(state().reloadToken).toBe(1);
      expect(state().viewing).toBeNull();
      expect(state().items.map((i) => i.id)).toEqual(["h9", "h1"]);
      expect(state().busy).toBe(false);
      expect(state().error).toBeNull();
    });

    it("世界の一覧（worldStore）を、戻した内容に置き換える", async () => {
      api.restoreEntitySnapshot.mockResolvedValue(outcome());
      await state().restore("h1");

      const stored = useWorldStore.getState().entities.find((e) => e.id === "e1");
      expect(stored?.summary).toBe("戻した概要");
      expect(stored?.attributes).toEqual({ 年齢: "17" });
    });

    it("未保存の内容を保存できなかったら、復元しない", async () => {
      flush.mockResolvedValue(false);

      expect(await state().restore("h1")).toBe(false);
      expect(api.restoreEntitySnapshot).not.toHaveBeenCalled();
      expect(state().reloadToken).toBe(0);
      expect(state().error).toContain("保存できなかった");
      expect(state().viewing).not.toBeNull();
    });

    it("復元に失敗したら、確認画面は開いたまま error に入れ、再読み込みも通知しない", async () => {
      api.restoreEntitySnapshot.mockRejectedValue("復元できませんでした");

      expect(await state().restore("h1")).toBe(false);
      expect(state().error).toBe("復元できませんでした");
      expect(state().viewing).not.toBeNull();
      expect(state().reloadToken).toBe(0);
      expect(state().busy).toBe(false);
      expect(useWorldStore.getState().entities[0].summary).toBe("現在の概要");
    });

    it("実行中の二重実行を防ぐ（復元は1回だけ）", async () => {
      let resolveRestore: (o: EntityRestoreOutcome) => void = () => {};
      api.restoreEntitySnapshot.mockReturnValue(new Promise<EntityRestoreOutcome>((r) => (resolveRestore = r)));

      const first = state().restore("h1");
      await vi.waitFor(() => expect(api.restoreEntitySnapshot).toHaveBeenCalledTimes(1));
      expect(await state().restore("h1")).toBe(false);

      resolveRestore(outcome());
      await first;
      expect(api.restoreEntitySnapshot).toHaveBeenCalledTimes(1);
      expect(state().reloadToken).toBe(1);
    });

    it("復元の最中に設定が切り替わったら、画面の状態は触らない", async () => {
      let resolveRestore: (o: EntityRestoreOutcome) => void = () => {};
      api.restoreEntitySnapshot.mockReturnValue(new Promise<EntityRestoreOutcome>((r) => (resolveRestore = r)));

      const pending = state().restore("h1");
      await vi.waitFor(() => expect(api.restoreEntitySnapshot).toHaveBeenCalledTimes(1));
      api.listEntitySnapshots.mockResolvedValue([]);
      await state().load("e2");
      resolveRestore(outcome());
      await pending;

      expect(state().entityId).toBe("e2");
      expect(state().reloadToken).toBe(0);
      expect(state().viewing).toBeNull();
    });
  });

  it("clearError でエラーを消す", () => {
    useEntityHistoryStore.setState({ error: "x" });
    state().clearError();
    expect(state().error).toBeNull();
  });
});
