import { describe, expect, it } from "vitest";
import type { ExpandSource } from "../../types/expand";
import type { Idea } from "../../types/knowledge";
import { candidateToSave, charCount, expandBlocker, MAX_INSTRUCTION_CHARS, newRequestId } from "./expand";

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

const candidate = { title: "案A", body: "案Aの内容" };
const scene: ExpandSource = { kind: "scene", id: "s1" };

describe("expandBlocker", () => {
  const ok = { source: scene, model: "m1", instruction: "", count: 3 };

  it("条件が揃っていれば null（指示は空でもよい）", () => {
    expect(expandBlocker(ok)).toBeNull();
  });

  it("起点・モデルが無ければ、理由を返す", () => {
    expect(expandBlocker({ ...ok, source: null })).toContain("起点");
    expect(expandBlocker({ ...ok, model: null })).toContain("モデル");
    expect(expandBlocker({ ...ok, model: "" })).toContain("モデル");
  });

  it("指示は上限ちょうどまで。前後の空白は数えない", () => {
    expect(expandBlocker({ ...ok, instruction: "あ".repeat(MAX_INSTRUCTION_CHARS) })).toBeNull();
    expect(expandBlocker({ ...ok, instruction: `  ${"あ".repeat(MAX_INSTRUCTION_CHARS)}  ` })).toBeNull();
    expect(expandBlocker({ ...ok, instruction: "あ".repeat(MAX_INSTRUCTION_CHARS + 1) })).toContain("以内");
  });

  it("案の数は1〜5の整数", () => {
    for (const count of [1, 2, 5]) expect(expandBlocker({ ...ok, count })).toBeNull();
    for (const count of [0, 6, -1, 2.5, Number.NaN]) expect(expandBlocker({ ...ok, count })).toContain("1〜5");
  });
});

describe("charCount", () => {
  it("サロゲートペアの文字も1文字と数える", () => {
    expect(charCount("あいう")).toBe(3);
    expect(charCount("𠮷野家")).toBe(3);
  });
});

describe("candidateToSave", () => {
  it("アイデアから展開した案は、展開元を付け、分類と対象を引き継ぐ", () => {
    const parent = idea({ id: "i1", category: "伏線", sceneId: "s9", entityId: "e9" });
    const { input, source } = candidateToSave(candidate, { kind: "idea", id: "i1" }, [parent], "run1");
    expect(input).toEqual({ title: "案A", body: "案Aの内容", category: "伏線", sceneId: "s9", entityId: "e9" });
    expect(source).toEqual({ origin: "ai", parentIdeaId: "i1", aiRunId: "run1" });
  });

  it("展開元が一覧に無ければ、展開元は付けない（保存を失敗させない）", () => {
    const { input, source } = candidateToSave(candidate, { kind: "idea", id: "gone" }, [], "run1");
    expect(source.parentIdeaId).toBeNull();
    expect(input.category).toBe("");
    expect(input.sceneId).toBeNull();
  });

  it("シーンから展開した案は、そのシーンを対象にする", () => {
    const { input, source } = candidateToSave(candidate, scene, [], "run1");
    expect(input.sceneId).toBe("s1");
    expect(input.entityId).toBeNull();
    expect(source).toEqual({ origin: "ai", parentIdeaId: null, aiRunId: "run1" });
  });

  it("人物・設定から展開した案は、その設定を対象にする", () => {
    const { input } = candidateToSave(candidate, { kind: "entity", id: "e1" }, [], "run1");
    expect(input.entityId).toBe("e1");
    expect(input.sceneId).toBeNull();
  });
});

describe("newRequestId", () => {
  it("呼ぶたびに異なる、空でない文字列", () => {
    const a = newRequestId();
    const b = newRequestId();
    expect(a).not.toBe("");
    expect(a).not.toBe(b);
  });
});
