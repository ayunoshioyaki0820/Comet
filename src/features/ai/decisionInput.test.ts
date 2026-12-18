import { describe, expect, it } from "vitest";
import { buildTask, describeOutput, DECISION_STATUS_LABEL, FALLBACK_LABEL, splitLines, type TaskInput } from "./decisionInput";

const base: TaskInput = { kind: "noul", questions: "", question: "", options: "" };

describe("splitLines", () => {
  it("前後の空白を除き、空行を捨てる（改行コードはCRLFでもよい）", () => {
    expect(splitLines("  a \r\n\r\n b\n   \nc")).toEqual(["a", "b", "c"]);
    expect(splitLines("")).toEqual([]);
  });
});

describe("buildTask", () => {
  it("Yes/No：1行につき1つの質問", () => {
    const r = buildTask({ ...base, kind: "noul", questions: "ミナは登場しますか？\n\n犬は登場しますか？" });
    expect(r).toEqual({ ok: true, task: { type: "noul", questions: ["ミナは登場しますか？", "犬は登場しますか？"] } });
  });

  it("Yes/No：質問が無い・多すぎるときはエラー", () => {
    expect(buildTask({ ...base, kind: "noul", questions: " \n " }).ok).toBe(false);
    const many = Array.from({ length: 21 }, (_, i) => `q${i}`).join("\n");
    expect(buildTask({ ...base, kind: "noul", questions: many }).ok).toBe(false);
    const max = Array.from({ length: 20 }, (_, i) => `q${i}`).join("\n");
    expect(buildTask({ ...base, kind: "noul", questions: max }).ok).toBe(true);
  });

  it("選択肢：質問と2〜8個の選択肢が必要で、重複は不可", () => {
    const ok = buildTask({ ...base, kind: "choice", question: " 天気は？ ", options: "晴れ\n雨\n雪" });
    expect(ok).toEqual({ ok: true, task: { type: "choice", question: "天気は？", options: ["晴れ", "雨", "雪"] } });

    expect(buildTask({ ...base, kind: "choice", question: "", options: "a\nb" }).ok).toBe(false);
    expect(buildTask({ ...base, kind: "choice", question: "q", options: "a" }).ok).toBe(false);
    expect(buildTask({ ...base, kind: "choice", question: "q", options: "a\na" }).ok).toBe(false);
    const nine = Array.from({ length: 9 }, (_, i) => `o${i}`).join("\n");
    expect(buildTask({ ...base, kind: "choice", question: "q", options: nine }).ok).toBe(false);
  });

  it("5段階評価：質問が必要", () => {
    expect(buildTask({ ...base, kind: "score", question: " 緊張感はありますか？ " })).toEqual({
      ok: true,
      task: { type: "score", question: "緊張感はありますか？" },
    });
    expect(buildTask({ ...base, kind: "score", question: "  " }).ok).toBe(false);
  });

  it("エラーには画面に出せるメッセージが付く", () => {
    const r = buildTask({ ...base, kind: "noul", questions: "" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.length).toBeGreaterThan(0);
  });
});

describe("describeOutput", () => {
  it("Yes/No は Yes の確率で表す", () => {
    expect(describeOutput({ type: "noul", probability: 0.9751 }, true)).toBe("Yes 98%");
  });

  it("選択肢は、選ばれた選択肢とその確率で表す", () => {
    const out = { type: "choice", selected: "雨", probabilities: { 晴れ: 0.05, 雨: 0.92, 雪: 0.03 } } as const;
    expect(describeOutput(out, null)).toBe("雨（92%）");
  });

  it("段階評価は、評価と確信度で表す", () => {
    expect(describeOutput({ type: "score", score: 0.78, confidence: 0.7 }, null)).toBe("評価 78%／確信度 70%");
  });

  it("確率が取れない選択肢・段階評価は、自己申告であることを示す", () => {
    expect(describeOutput({ type: "choice", selected: "雨", probabilities: {} }, null)).toBe("雨（自己申告・確率なし）");
    expect(describeOutput({ type: "score", score: 0.75, confidence: null }, null)).toBe("評価 75%（自己申告・確信度なし）");
  });

  it("確率が無いときは、自己申告であることを示す。答えも無ければ判定不可", () => {
    expect(describeOutput(null, true)).toContain("自己申告");
    expect(describeOutput(null, false)).toContain("No");
    expect(describeOutput(null, null)).toBe("判定できませんでした");
  });
});

describe("表示名", () => {
  it("すべての状態とフォールバックに表示名がある", () => {
    for (const s of ["confident", "uncertain", "unavailable"] as const) {
      expect(DECISION_STATUS_LABEL[s].length).toBeGreaterThan(0);
    }
    for (const f of ["none", "generative-analysis", "human-review"] as const) {
      expect(FALLBACK_LABEL[f].length).toBeGreaterThan(0);
    }
  });
});
