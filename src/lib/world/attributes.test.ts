import { describe, expect, it } from "vitest";
import { duplicateKeys, fromRows, newRow, stringifyValue, toRows } from "./attributes";

describe("attributes", () => {
  it("toRows は登録順のまま行にし、文字列以外の値も表示用に文字列化する", () => {
    const rows = toRows({ 性格: "穏やか", 年齢: 17, 既婚: false, 装備: ["剣", "盾"], 備考: null });
    expect(rows.map((r) => [r.key, r.value])).toEqual([
      ["性格", "穏やか"],
      ["年齢", "17"],
      ["既婚", "false"],
      ["装備", '["剣","盾"]'],
      ["備考", ""],
    ]);
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
  });

  it("fromRows は項目名の前後の空白を除き、項目名が空の行を捨てる", () => {
    const result = fromRows([newRow(" 年齢 ", "17"), newRow("", "捨てられる"), newRow("   ", "これも"), newRow("性格", "")]);
    expect(result).toEqual({ 年齢: "17", 性格: "" });
    expect(Object.keys(result)).toEqual(["年齢", "性格"]);
  });

  it("fromRows と toRows は往復しても同じ内容になる", () => {
    const original = { 年齢: "17", 性格: "穏やか", 口調: "丁寧" };
    expect(fromRows(toRows(original))).toEqual(original);
    expect(Object.keys(fromRows(toRows(original)))).toEqual(Object.keys(original));
  });

  it("同じ項目名があれば後の行の値が使われ、duplicateKeys で検出できる", () => {
    const rows = [newRow("年齢", "17"), newRow("性格", "穏やか"), newRow("年齢", "18")];
    expect(fromRows(rows)).toEqual({ 年齢: "18", 性格: "穏やか" });
    expect(duplicateKeys(rows)).toEqual(["年齢"]);
    expect(duplicateKeys([newRow("a"), newRow("b"), newRow("")])).toEqual([]);
  });

  it("stringifyValue", () => {
    expect(stringifyValue("文字")).toBe("文字");
    expect(stringifyValue(3)).toBe("3");
    expect(stringifyValue(undefined)).toBe("");
    expect(stringifyValue({ a: 1 })).toBe('{"a":1}');
  });
});
