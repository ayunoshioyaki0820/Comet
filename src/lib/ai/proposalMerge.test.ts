import { describe, expect, it } from "vitest";
import { describePlan, planMerge } from "./proposalMerge";

const EXISTING = {
  summary: "旅立つ前の剣士",
  attributes: { 年齢: "16歳", 性格: "", 口調: "丁寧", 身長: 170 } as Record<string, unknown>,
};
const PROPOSAL = {
  summary: "村を出る剣士",
  attributes: { 年齢: "17歳", 性格: "穏やか", 目的: "強くなる", 口調: "丁寧" },
};

describe("planMerge（登録済みの項目への反映の計画）", () => {
  it("link：何も変えない", () => {
    const plan = planMerge(EXISTING, PROPOSAL, "link");
    expect(plan.unchanged).toBe(true);
    expect(plan.summary).toBe(EXISTING.summary);
    expect(plan.attributes).toEqual(EXISTING.attributes);
  });

  it("summary：概要だけを置き換え、属性は変えない", () => {
    const plan = planMerge(EXISTING, PROPOSAL, "summary");
    expect(plan.summary).toBe("村を出る剣士");
    expect(plan.summaryChange).toEqual({ from: "旅立つ前の剣士", to: "村を出る剣士" });
    expect(plan.attributeChanges).toEqual([]);
    expect(plan.attributes).toEqual(EXISTING.attributes);
    expect(plan.unchanged).toBe(false);
  });

  it("summary：提案の概要が空・同じ内容のときは、変更なし（概要を空にしない）", () => {
    expect(planMerge(EXISTING, { ...PROPOSAL, summary: "  " }, "summary").unchanged).toBe(true);
    expect(planMerge(EXISTING, { ...PROPOSAL, summary: " 旅立つ前の剣士 " }, "summary").unchanged).toBe(true);
    expect(planMerge(EXISTING, { ...PROPOSAL, summary: "" }, "summary").summary).toBe(EXISTING.summary);
  });

  it("attributesAdd：無い項目と空の項目だけを足し、ある項目は変えない", () => {
    const plan = planMerge(EXISTING, PROPOSAL, "attributesAdd");
    expect(plan.attributeChanges).toEqual([
      { key: "性格", kind: "add", from: "", to: "穏やか" },
      { key: "目的", kind: "add", from: "", to: "強くなる" },
    ]);
    expect(plan.attributes).toEqual({ 年齢: "16歳", 性格: "穏やか", 口調: "丁寧", 身長: 170, 目的: "強くなる" });
    expect(plan.summary).toBe(EXISTING.summary);
    expect(plan.summaryChange).toBeNull();
  });

  it("attributesOverwrite：同じ項目名は置き換え、提案に無い項目と、触れない項目の元の値（数値など）は残す", () => {
    const plan = planMerge(EXISTING, PROPOSAL, "attributesOverwrite");
    expect(plan.attributeChanges).toEqual([
      { key: "年齢", kind: "change", from: "16歳", to: "17歳" },
      { key: "性格", kind: "add", from: "", to: "穏やか" },
      { key: "目的", kind: "add", from: "", to: "強くなる" },
    ]);
    expect(plan.attributes).toEqual({ 年齢: "17歳", 性格: "穏やか", 口調: "丁寧", 身長: 170, 目的: "強くなる" });
    expect(plan.summary).toBe(EXISTING.summary);
  });

  it("属性：空の項目名・空の内容・ __proto__ は無視する。前後の空白は除く。元のデータは書き換えない", () => {
    const before = JSON.stringify(EXISTING.attributes);
    const plan = planMerge(
      EXISTING,
      { summary: "", attributes: { "  ": "x", 弱点: "  ", " 目的 ": " 強くなる ", ["__proto__"]: "x" } },
      "attributesAdd",
    );
    expect(plan.attributeChanges).toEqual([{ key: "目的", kind: "add", from: "", to: "強くなる" }]);
    expect(Object.getPrototypeOf(plan.attributes)).toBe(Object.prototype);
    expect(JSON.stringify(EXISTING.attributes)).toBe(before);
  });

  it("属性：反映できる内容が無い（すべて同じ・提案が空）ときは、変更なし", () => {
    expect(planMerge(EXISTING, { summary: "", attributes: { 口調: "丁寧" } }, "attributesOverwrite").unchanged).toBe(true);
    expect(planMerge(EXISTING, { summary: "", attributes: {} }, "attributesAdd").unchanged).toBe(true);
  });

  it("登録済みの値が数値のとき、同じ内容（文字列にして同じ）なら置き換えない", () => {
    const plan = planMerge(EXISTING, { summary: "", attributes: { 身長: "170" } }, "attributesOverwrite");
    expect(plan.unchanged).toBe(true);
  });
});

describe("describePlan（確認ダイアログ用の説明）", () => {
  it("概要と属性の変更点を短くまとめる", () => {
    expect(describePlan(planMerge(EXISTING, PROPOSAL, "summary"))).toBe("概要");
    expect(describePlan(planMerge(EXISTING, PROPOSAL, "attributesAdd"))).toBe("属性2件（追加2）");
    expect(describePlan(planMerge(EXISTING, PROPOSAL, "attributesOverwrite"))).toBe("属性3件（追加2・変更1）");
    expect(describePlan(planMerge(EXISTING, PROPOSAL, "link"))).toBe("");
  });
});
