import { describe, expect, it } from "vitest";
import type { Idea } from "../../types/knowledge";
import {
  categoryCounts,
  filterIdeas,
  matchesFilter,
  newIdeaInput,
  NO_FILTER,
  statusCounts,
  toInput,
} from "./ideas";

function idea(over: Partial<Idea> & { id: string }): Idea {
  return {
    projectId: "p1",
    title: over.id,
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
    ...over,
  };
}

const ideas: Idea[] = [
  idea({ id: "a", category: "伏線", status: "adopted" }),
  idea({ id: "b", category: "伏線", status: "rejected" }),
  idea({ id: "c", category: "", status: "new" }),
  idea({ id: "d", category: "結末", status: "adopted" }),
  idea({ id: "e", category: "あらすじ", status: "on_hold" }),
];

const ids = (list: Idea[]) => list.map((i) => i.id);

describe("matchesFilter / filterIdeas", () => {
  it("絞り込みなしなら全件", () => {
    expect(ids(filterIdeas(ideas, NO_FILTER))).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("状態で絞り込む", () => {
    expect(ids(filterIdeas(ideas, { status: "adopted", category: null }))).toEqual(["a", "d"]);
  });

  it("分類で絞り込む。空文字は未分類", () => {
    expect(ids(filterIdeas(ideas, { status: "all", category: "伏線" }))).toEqual(["a", "b"]);
    expect(ids(filterIdeas(ideas, { status: "all", category: "" }))).toEqual(["c"]);
  });

  it("状態と分類の両方を満たすものだけ", () => {
    expect(ids(filterIdeas(ideas, { status: "adopted", category: "伏線" }))).toEqual(["a"]);
    expect(matchesFilter(ideas[1], { status: "adopted", category: "伏線" })).toBe(false);
  });
});

describe("statusCounts", () => {
  it("全体の件数", () => {
    expect(statusCounts(ideas, null)).toEqual({ all: 5, new: 1, adopted: 2, on_hold: 1, rejected: 1 });
  });

  it("分類で絞り込んでいるときは、その分類の中での件数", () => {
    expect(statusCounts(ideas, "伏線")).toEqual({ all: 2, new: 0, adopted: 1, on_hold: 0, rejected: 1 });
    expect(statusCounts(ideas, "")).toEqual({ all: 1, new: 1, adopted: 0, on_hold: 0, rejected: 0 });
  });
});

describe("categoryCounts", () => {
  it("使われている分類を件数つきで返し、未分類は別に数える", () => {
    const c = categoryCounts(ideas, "all");
    expect(c.total).toBe(5);
    expect(c.uncategorized).toBe(1);
    expect(c.named).toHaveLength(3);
    expect(c.named.find((n) => n.category === "伏線")?.count).toBe(2);
  });

  it("日本語の照合順で並べる（あらすじ が 伏線・結末 より前）", () => {
    expect(categoryCounts(ideas, "all").named[0].category).toBe("あらすじ");
  });

  it("状態で絞り込んでいるときは、その状態の中での件数", () => {
    const c = categoryCounts(ideas, "adopted");
    expect(c.total).toBe(2);
    expect(c.uncategorized).toBe(0);
    expect(c.named.map((n) => n.category).sort()).toEqual(["伏線", "結末"].sort());
  });

  it("アイデアが無ければ空", () => {
    expect(categoryCounts([], "all")).toEqual({ total: 0, uncategorized: 0, named: [] });
  });
});

describe("toInput / newIdeaInput", () => {
  it("更新用の入力には関連（シーン・設定）も含める", () => {
    const i = idea({ id: "x", title: "題", body: "本文", category: "伏線", sceneId: "s1", entityId: "e1" });
    expect(toInput(i)).toEqual({ title: "題", body: "本文", category: "伏線", sceneId: "s1", entityId: "e1" });
  });

  it("新規作成の入力は、本文と関連が空", () => {
    expect(newIdeaInput("案")).toEqual({ title: "案", body: "", category: "", sceneId: null, entityId: null });
    expect(newIdeaInput("案", "伏線").category).toBe("伏線");
  });
});
