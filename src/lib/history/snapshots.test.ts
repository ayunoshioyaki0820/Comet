import { describe, expect, it } from "vitest";
import { formatSnapshotTime, KIND_LABEL, labelProblem, MAX_LABEL_CHARS } from "./snapshots";

describe("snapshots", () => {
  it("種類の表示名がすべてある", () => {
    expect(KIND_LABEL).toEqual({ auto: "自動", manual: "手動", before_restore: "復元前" });
  });

  describe("labelProblem", () => {
    it("空・通常のメモは問題なし", () => {
      expect(labelProblem("")).toBeNull();
      expect(labelProblem("初稿")).toBeNull();
      expect(labelProblem("  前後に空白  ")).toBeNull();
    });

    it("上限ちょうどは問題なし、超えると理由を返す", () => {
      expect(labelProblem("あ".repeat(MAX_LABEL_CHARS))).toBeNull();
      expect(labelProblem("あ".repeat(MAX_LABEL_CHARS + 1))).toContain(String(MAX_LABEL_CHARS));
    });

    it("前後の空白は数えない", () => {
      expect(labelProblem(` ${"あ".repeat(MAX_LABEL_CHARS)} `)).toBeNull();
    });

    it("サロゲートペアは1文字として数える", () => {
      expect(labelProblem("😀".repeat(MAX_LABEL_CHARS))).toBeNull();
      expect(labelProblem("😀".repeat(MAX_LABEL_CHARS + 1))).not.toBeNull();
    });

    it("改行は使えない", () => {
      expect(labelProblem("1行目\n2行目")).toContain("改行");
      expect(labelProblem("a\rb")).toContain("改行");
    });
  });

  it("日時は年・時刻を含む文字列にする", () => {
    const text = formatSnapshotTime(Date.UTC(2026, 5, 15, 12, 0, 0));
    expect(text).toContain("2026");
    expect(text).toMatch(/\d{1,2}:\d{2}/);
  });
});
