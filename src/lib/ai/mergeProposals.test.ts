import { describe, expect, it } from "vitest";
import type { EntityProposal } from "./drafts";
import { PROPOSAL_LIMITS } from "./drafts";
import { mergeSceneProposals, type SceneProposals } from "./mergeProposals";

const p = (name: string, extra: Partial<EntityProposal> = {}): EntityProposal => ({
  name,
  kind: "character",
  summary: "",
  attributes: {},
  ...extra,
});

describe("mergeSceneProposals（複数シーンの提案を名前ごとに1件にまとめる）", () => {
  it("同じ名前は1件にまとめ、出たシーンを順に集める。出てくる順を保つ", () => {
    const results: SceneProposals[] = [
      { sceneId: "s1", sceneTitle: "出発の朝", proposals: [p("アキラ"), p("ひだまり村", { kind: "location" })] },
      { sceneId: "s2", sceneTitle: "森の入口", proposals: [p("ユウト"), p("アキラ")] },
    ];
    const merged = mergeSceneProposals(results);
    expect(merged.map((m) => m.name)).toEqual(["アキラ", "ひだまり村", "ユウト"]);
    expect(merged[0].scenes).toEqual([
      { id: "s1", title: "出発の朝" },
      { id: "s2", title: "森の入口" },
    ]);
    expect(merged[1].scenes).toEqual([{ id: "s1", title: "出発の朝" }]);
  });

  it("種類は最初の提案のもの。概要は最初の空でないもの", () => {
    const merged = mergeSceneProposals([
      { sceneId: "s1", sceneTitle: "A", proposals: [p("アキラ", { kind: "character", summary: "" })] },
      { sceneId: "s2", sceneTitle: "B", proposals: [p("アキラ", { kind: "organization", summary: "村を出る剣士" })] },
      { sceneId: "s3", sceneTitle: "C", proposals: [p("アキラ", { summary: "別の概要" })] },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].kind).toBe("character");
    expect(merged[0].summary).toBe("村を出る剣士");
  });

  it("属性は項目ごとに最初の値を使い、後から出た違う値では変えない。新しい項目は足す", () => {
    const merged = mergeSceneProposals([
      { sceneId: "s1", sceneTitle: "A", proposals: [p("アキラ", { attributes: { 年齢: "17歳" } })] },
      { sceneId: "s2", sceneTitle: "B", proposals: [p("アキラ", { attributes: { 年齢: "18歳", 性格: "穏やか" } })] },
    ]);
    expect(merged[0].attributes).toEqual({ 年齢: "17歳", 性格: "穏やか" });
  });

  it("属性の項目数は、提案の上限を超えない", () => {
    const many = (prefix: string, n: number) =>
      Object.fromEntries(Array.from({ length: n }, (_, i): [string, string] => [`${prefix}${i}`, "x"]));
    const merged = mergeSceneProposals([
      { sceneId: "s1", sceneTitle: "A", proposals: [p("アキラ", { attributes: many("a", 15) })] },
      { sceneId: "s2", sceneTitle: "B", proposals: [p("アキラ", { attributes: many("b", 15) })] },
    ]);
    expect(Object.keys(merged[0].attributes)).toHaveLength(PROPOSAL_LIMITS.attributeCount);
  });

  it("同じシーンで同じ名前が重なっても、シーンは1回だけ。元のデータは書き換えない", () => {
    const first = p("アキラ", { attributes: { 年齢: "17歳" } });
    const merged = mergeSceneProposals([
      { sceneId: "s1", sceneTitle: "A", proposals: [first, p("アキラ")] },
    ]);
    expect(merged[0].scenes).toHaveLength(1);
    merged[0].attributes["性格"] = "x";
    expect(first.attributes).toEqual({ 年齢: "17歳" });
  });

  it("空の入力・名前が空の提案は無視する。名前の前後の空白は同じ名前として扱う", () => {
    expect(mergeSceneProposals([])).toEqual([]);
    const merged = mergeSceneProposals([
      { sceneId: "s1", sceneTitle: "A", proposals: [p("  "), p(" アキラ ")] },
      { sceneId: "s2", sceneTitle: "B", proposals: [p("アキラ")] },
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0].name).toBe("アキラ");
    expect(merged[0].scenes.map((s) => s.id)).toEqual(["s1", "s2"]);
  });
});
