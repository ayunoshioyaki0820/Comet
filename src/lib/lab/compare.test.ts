import { describe, expect, it } from "vitest";
import type { Idea } from "../../types/knowledge";
import { comparedIdeas, compareBlocker, MAX_COMPARE, MIN_COMPARE, pruneCompare, toggleCompare } from "./compare";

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

describe("compare", () => {
  it("上限は2〜4件", () => {
    expect(MIN_COMPARE).toBe(2);
    expect(MAX_COMPARE).toBe(4);
  });

  describe("toggleCompare", () => {
    it("選んだ順に追加する", () => {
      const a = toggleCompare([], "a");
      const b = toggleCompare(a.ids, "b");
      expect(b).toEqual({ ids: ["a", "b"], full: false });
    });

    it("選択済みなら外す（順序は保つ）", () => {
      expect(toggleCompare(["a", "b", "c"], "b")).toEqual({ ids: ["a", "c"], full: false });
    });

    it("上限に達していたら追加せず full を返す", () => {
      const ids = ["a", "b", "c", "d"];
      const result = toggleCompare(ids, "e");
      expect(result).toEqual({ ids: ["a", "b", "c", "d"], full: true });
      expect(result.ids).not.toBe(ids);
    });

    it("上限でも、選択済みのものは外せる", () => {
      expect(toggleCompare(["a", "b", "c", "d"], "d")).toEqual({ ids: ["a", "b", "c"], full: false });
    });

    it("元の配列を変更しない", () => {
      const ids = ["a"];
      toggleCompare(ids, "b");
      expect(ids).toEqual(["a"]);
    });
  });

  describe("compareBlocker", () => {
    it("2件未満は始められない", () => {
      expect(compareBlocker(0)).toContain("2件以上");
      expect(compareBlocker(1)).toContain("2件以上");
    });

    it("2件以上なら始められる", () => {
      expect(compareBlocker(2)).toBeNull();
      expect(compareBlocker(4)).toBeNull();
    });
  });

  describe("pruneCompare / comparedIdeas", () => {
    const ideas = [idea("a"), idea("b"), idea("c")];

    it("一覧に無いIDを外し、順序は保つ", () => {
      expect(pruneCompare(["c", "x", "a"], ideas)).toEqual(["c", "a"]);
    });

    it("すべて存在すれば内容は変わらない", () => {
      expect(pruneCompare(["b", "a"], ideas)).toEqual(["b", "a"]);
    });

    it("選んだ順にアイデアを返し、無いIDは含めない", () => {
      expect(comparedIdeas(["c", "x", "a"], ideas).map((i) => i.id)).toEqual(["c", "a"]);
    });
  });
});
