import { describe, expect, it } from "vitest";
import { planExtraction, planFor, scopeLabel } from "./extractPlan";

const CHAPTERS = [
  { id: "c1", title: "第一章" },
  { id: "c2", title: "第二章" },
  { id: "c3", title: "第三章" },
];
const SCENES = {
  c1: [
    { id: "s1", title: "出発の朝", charCount: 1200 },
    { id: "s2", title: "空のシーン", charCount: 0 },
    { id: "s3", title: "森の入口", charCount: 800 },
  ],
  c2: [{ id: "s4", title: "未執筆", charCount: 0 }],
  c3: [{ id: "s5", title: "終幕", charCount: 500 }],
};

describe("planExtraction", () => {
  it("作品全体：章の順に、本文のあるシーンだけを並べる。本文が空のシーンは数だけ数える", () => {
    const plan = planExtraction(CHAPTERS, SCENES, { kind: "all" });
    expect(plan.chapters.map((c) => [c.id, c.scenes.map((s) => s.id)])).toEqual([
      ["c1", ["s1", "s3"]],
      ["c3", ["s5"]],
    ]);
    expect(plan.sceneCount).toBe(3);
    expect(plan.totalChars).toBe(2500);
    expect(plan.emptySceneCount).toBe(2);
  });

  it("章を指定：その章だけ。本文のあるシーンが無い章は、空の計画になる", () => {
    const one = planExtraction(CHAPTERS, SCENES, { kind: "chapter", chapterId: "c3" });
    expect(one.chapters.map((c) => c.id)).toEqual(["c3"]);
    expect(one.sceneCount).toBe(1);

    const empty = planExtraction(CHAPTERS, SCENES, { kind: "chapter", chapterId: "c2" });
    expect(empty).toEqual({ chapters: [], sceneCount: 0, totalChars: 0, emptySceneCount: 1 });
  });

  it("存在しない章・シーンの一覧が無い章は、空の計画になる", () => {
    expect(planExtraction(CHAPTERS, SCENES, { kind: "chapter", chapterId: "nope" }).sceneCount).toBe(0);
    expect(planExtraction(CHAPTERS, {}, { kind: "all" })).toEqual({
      chapters: [],
      sceneCount: 0,
      totalChars: 0,
      emptySceneCount: 0,
    });
  });

  it("元のデータを書き換えない（シーンは複製される）", () => {
    const plan = planExtraction(CHAPTERS, SCENES, { kind: "all" });
    plan.chapters[0].scenes[0].title = "変更";
    expect(SCENES.c1[0].title).toBe("出発の朝");
  });
});

describe("planFor（失敗したシーンの再試行）", () => {
  it("指定したシーンだけを、元の章・シーンの順で残す", () => {
    const plan = planExtraction(CHAPTERS, SCENES, { kind: "all" });
    const retry = planFor(plan, new Set(["s5", "s3"]));
    expect(retry.chapters.map((c) => [c.id, c.scenes.map((s) => s.id)])).toEqual([
      ["c1", ["s3"]],
      ["c3", ["s5"]],
    ]);
    expect(retry.sceneCount).toBe(2);
    expect(retry.totalChars).toBe(1300);
    expect(planFor(plan, new Set()).sceneCount).toBe(0);
  });
});

describe("scopeLabel", () => {
  it("作品全体／章名／見つからない章", () => {
    expect(scopeLabel({ kind: "all" }, CHAPTERS)).toBe("作品全体");
    expect(scopeLabel({ kind: "chapter", chapterId: "c2" }, CHAPTERS)).toBe("章「第二章」");
    expect(scopeLabel({ kind: "chapter", chapterId: "x" }, CHAPTERS)).toBe("選んだ章");
  });
});
