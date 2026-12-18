import { describe, expect, it } from "vitest";
import { attributeLines, changedFields, type EntityContent } from "./entityDiff";

const base: EntityContent = { name: "アキラ", summary: "主人公", attributes: { 年齢: "17", 性格: "穏やか" } };

describe("entityDiff", () => {
  describe("changedFields", () => {
    it("同じ内容なら、どれも違わない", () => {
      expect(changedFields(base, { ...base })).toEqual({ name: false, summary: false, attributes: false });
    });

    it("名前・概要・属性を、それぞれ別々に判定する", () => {
      expect(changedFields(base, { ...base, name: "アキラ2" })).toEqual({ name: true, summary: false, attributes: false });
      expect(changedFields(base, { ...base, summary: "" })).toEqual({ name: false, summary: true, attributes: false });
      expect(changedFields(base, { ...base, attributes: { 年齢: "18", 性格: "穏やか" } })).toEqual({
        name: false,
        summary: false,
        attributes: true,
      });
    });

    it("属性の項目の並びが違うだけなら、違わない", () => {
      const reordered = { ...base, attributes: { 性格: "穏やか", 年齢: "17" } };
      expect(changedFields(base, reordered).attributes).toBe(false);
    });

    it("項目の追加・削除は違いになる", () => {
      expect(changedFields(base, { ...base, attributes: { 年齢: "17" } }).attributes).toBe(true);
      expect(changedFields(base, { ...base, attributes: { ...base.attributes, 口調: "丁寧" } }).attributes).toBe(true);
    });

    it("文字列以外の値は、表示と同じ文字列で比べる", () => {
      const a = { ...base, attributes: { 年齢: 17 } };
      const b = { ...base, attributes: { 年齢: "17" } };
      expect(changedFields(a, b).attributes).toBe(false);
    });
  });

  describe("attributeLines", () => {
    it("登録した順のまま、値を文字列にして返す", () => {
      expect(attributeLines({ 年齢: 17, 性格: "穏やか", 備考: null, 配列: ["a"] })).toEqual([
        { key: "年齢", value: "17" },
        { key: "性格", value: "穏やか" },
        { key: "備考", value: "" },
        { key: "配列", value: '["a"]' },
      ]);
    });

    it("空なら空配列", () => {
      expect(attributeLines({})).toEqual([]);
    });
  });
});
