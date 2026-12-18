import { beforeEach, describe, expect, it } from "vitest";
import type { Idea } from "../types/knowledge";
import { useCompareStore } from "./compareStore";

function idea(id: string): Idea {
  return {
    id,
    projectId: "p1",
    title: id,
    body: "",
    category: "",
    status: "new",
    origin: "manual",
    parentIdeaId: null,
    sceneId: null,
    entityId: null,
    aiRunId: null,
    createdAt: 0,
    updatedAt: 0,
  };
}

const state = () => useCompareStore.getState();

describe("compareStore", () => {
  beforeEach(() => {
    useCompareStore.setState({ ids: [], viewing: false, notice: null });
  });

  it("選んだ順に追加し、もう一度押すと外す", () => {
    state().toggle("a");
    state().toggle("b");
    expect(state().ids).toEqual(["a", "b"]);
    state().toggle("a");
    expect(state().ids).toEqual(["b"]);
  });

  it("5件目は追加せず、案内を出す。外すと案内は消える", () => {
    for (const id of ["a", "b", "c", "d"]) state().toggle(id);
    state().toggle("e");
    expect(state().ids).toEqual(["a", "b", "c", "d"]);
    expect(state().notice).toContain("4件");

    state().toggle("d");
    expect(state().notice).toBeNull();
    state().toggle("e");
    expect(state().ids).toEqual(["a", "b", "c", "e"]);
  });

  describe("open / close", () => {
    it("2件未満では開けず、理由を出す", () => {
      state().toggle("a");
      state().open();
      expect(state().viewing).toBe(false);
      expect(state().notice).toContain("2件以上");
    });

    it("2件以上で開き、案内を消す。閉じても選択は残る", () => {
      state().toggle("a");
      state().toggle("b");
      state().open();
      expect(state().viewing).toBe(true);
      expect(state().notice).toBeNull();

      state().close();
      expect(state().viewing).toBe(false);
      expect(state().ids).toEqual(["a", "b"]);
    });

    it("比較中に2件未満まで外したら、比較ビューを閉じる", () => {
      state().toggle("a");
      state().toggle("b");
      state().open();
      state().toggle("b");
      expect(state().ids).toEqual(["a"]);
      expect(state().viewing).toBe(false);
    });

    it("比較中に3件へ減らしても、閉じない", () => {
      for (const id of ["a", "b", "c"]) state().toggle(id);
      state().open();
      state().toggle("c");
      expect(state().viewing).toBe(true);
    });
  });

  describe("prune", () => {
    it("削除されたアイデアを外す（順序は保つ）", () => {
      for (const id of ["a", "b", "c"]) state().toggle(id);
      state().prune([idea("a"), idea("c")]);
      expect(state().ids).toEqual(["a", "c"]);
    });

    it("比較中に2件未満になったら閉じる", () => {
      state().toggle("a");
      state().toggle("b");
      state().open();
      state().prune([idea("a")]);
      expect(state().ids).toEqual(["a"]);
      expect(state().viewing).toBe(false);
    });

    it("変化が無ければ状態を変えない（案内も残す）", () => {
      for (const id of ["a", "b", "c", "d"]) state().toggle(id);
      state().toggle("e");
      const before = state();
      state().prune([idea("a"), idea("b"), idea("c"), idea("d")]);
      expect(state()).toBe(before);
      expect(state().notice).not.toBeNull();
    });
  });

  it("clear で選択も表示も案内も初期化する", () => {
    state().toggle("a");
    state().toggle("b");
    state().open();
    state().clear();
    expect(state().ids).toEqual([]);
    expect(state().viewing).toBe(false);
    expect(state().notice).toBeNull();
  });
});
