import type { DecisionFallback, DecisionOutput, DecisionStatus, DecisionTask } from "../../types/ai";

export type TaskKind = "noul" | "choice" | "score";

export const TASK_KIND_LABEL: Record<TaskKind, string> = {
  noul: "Yes/No（複数可）",
  choice: "選択肢から選ぶ",
  score: "5段階で評価",
};

export const MAX_QUESTIONS = 20;
export const MIN_OPTIONS = 2;
export const MAX_OPTIONS = 8;

/** 画面の入力欄の内容。 */
export interface TaskInput {
  kind: TaskKind;
  /** Yes/No：1行につき1つの質問 */
  questions: string;
  /** 選択肢・段階評価：質問1つ */
  question: string;
  /** 選択肢：1行につき1つ */
  options: string;
}

export type BuildResult = { ok: true; task: DecisionTask } | { ok: false; error: string };

/** 前後の空白を除き、空行を捨てて、行ごとに分ける。 */
export function splitLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

const fail = (error: string): BuildResult => ({ ok: false, error });

/** 入力欄から判定の依頼を作る。誤りがあれば、画面に出せるメッセージを返す（Rust側でも同じ検証をする）。 */
export function buildTask(input: TaskInput): BuildResult {
  switch (input.kind) {
    case "noul": {
      const questions = splitLines(input.questions);
      if (questions.length === 0) return fail("質問を1行以上入力してください（1行につき1つ）。");
      if (questions.length > MAX_QUESTIONS) return fail(`質問は${MAX_QUESTIONS}個までです。`);
      return { ok: true, task: { type: "noul", questions } };
    }
    case "choice": {
      const question = input.question.trim();
      if (!question) return fail("質問を入力してください。");
      const options = splitLines(input.options);
      if (options.length < MIN_OPTIONS || options.length > MAX_OPTIONS) {
        return fail(`選択肢は${MIN_OPTIONS}〜${MAX_OPTIONS}個にしてください（1行につき1つ）。`);
      }
      if (new Set(options).size !== options.length) return fail("同じ選択肢が重複しています。");
      return { ok: true, task: { type: "choice", question, options } };
    }
    case "score": {
      const question = input.question.trim();
      if (!question) return fail("質問を入力してください。");
      return { ok: true, task: { type: "score", question } };
    }
  }
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

/** 結果の確率・評価を、画面に出す短い文にする。 */
export function describeOutput(output: DecisionOutput | null, answer: boolean | null): string {
  if (output === null) {
    if (answer === null) return "判定できませんでした";
    return `${answer ? "Yes" : "No"}（モデルの自己申告・確率なし）`;
  }
  switch (output.type) {
    case "noul":
      return `Yes ${pct(output.probability)}`;
    case "choice": {
      const p = output.probabilities[output.selected];
      return p === undefined ? `${output.selected}（自己申告・確率なし）` : `${output.selected}（${pct(p)}）`;
    }
    case "score":
      return output.confidence === null
        ? `評価 ${pct(output.score)}（自己申告・確信度なし）`
        : `評価 ${pct(output.score)}／確信度 ${pct(output.confidence)}`;
  }
}

export const DECISION_STATUS_LABEL: Record<DecisionStatus, string> = {
  confident: "確率は十分（提案）",
  uncertain: "不確か",
  unavailable: "判定できません",
};

export const FALLBACK_LABEL: Record<DecisionFallback, string> = {
  none: "追加の確認は不要（提案として扱う）",
  "generative-analysis": "Generative AI での再分析を推奨",
  "human-review": "人間の確認が必要",
};
