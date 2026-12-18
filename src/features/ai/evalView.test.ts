import { describe, expect, it } from "vitest";
import type { DecisionConfig, EvalItem, Suggestion } from "../../types/ai";
import { applySuggestion, describeSuggestion, formatPercent, formatProbability, mistakes } from "./evalView";

const item = (overrides: Partial<EvalItem>): EvalItem => ({
  caseId: "c",
  question: "q",
  expected: true,
  probability: 0.9,
  answer: true,
  status: "confident",
  method: "logprobs",
  correct: true,
  ...overrides,
});

const suggestion: Suggestion = { yesThreshold: 0.75, noThreshold: 0.25, confident: 24, accuracy: 0.9583, coverage: 0.8 };

describe("formatPercent / formatProbability", () => {
  it("0〜1 をパーセントにする。値が無ければ「-」", () => {
    expect(formatPercent(0.9751)).toBe("98%");
    expect(formatPercent(0)).toBe("0%");
    expect(formatPercent(1)).toBe("100%");
    expect(formatPercent(null)).toBe("-");
  });

  it("確率が無いときは「確率なし」", () => {
    expect(formatProbability(0.6)).toBe("Yes 60%");
    expect(formatProbability(null)).toBe("確率なし");
  });
});

describe("applySuggestion", () => {
  it("YesとNoの閾値だけを置き換え、確率を信頼する下限は変えない", () => {
    const config: DecisionConfig = { minCoverage: 0.8, yesThreshold: 0.85, noThreshold: 0.15 };
    expect(applySuggestion(config, suggestion)).toEqual({ minCoverage: 0.8, yesThreshold: 0.75, noThreshold: 0.25 });
    expect(config.yesThreshold).toBe(0.85); // 元の設定は変えない
  });
});

describe("mistakes", () => {
  it("答えが読み取れて、正解と違ったものだけを返す（判定不可・正解は含めない）", () => {
    const wrong = item({ question: "wrong", answer: false, correct: false });
    const items = [item({}), wrong, item({ question: "none", answer: null, correct: null, status: "unavailable" })];
    expect(mistakes(items)).toEqual([wrong]);
    expect(mistakes([])).toEqual([]);
  });
});

describe("describeSuggestion", () => {
  it("提案があれば、閾値・確定扱いの数・正答率・割合を伝える", () => {
    const text = describeSuggestion(suggestion, 0.95);
    expect(text).toContain("75%");
    expect(text).toContain("25%");
    expect(text).toContain("24 問");
    expect(text).toContain("96%");
    expect(text).toContain("80%");
  });

  it("提案が無ければ、目標の正答率とともにその旨を伝える", () => {
    expect(describeSuggestion(null, 0.95)).toBe("確定扱いの正答率が95%以上になる閾値は見つかりませんでした。");
  });
});
