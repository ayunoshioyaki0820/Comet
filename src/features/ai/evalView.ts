import type { DecisionConfig, EvalItem, Suggestion } from "../../types/ai";

/** 0〜1 を「85%」の形にする。値が無ければ「-」。 */
export function formatPercent(v: number | null): string {
  return v === null ? "-" : `${Math.round(v * 100)}%`;
}

export function formatProbability(p: number | null): string {
  return p === null ? "確率なし" : `Yes ${formatPercent(p)}`;
}

/** 提案の閾値を、評価に使った設定に反映した設定を作る（確率を信頼する下限はそのまま）。 */
export function applySuggestion(config: DecisionConfig, suggestion: Suggestion): DecisionConfig {
  return { ...config, yesThreshold: suggestion.yesThreshold, noThreshold: suggestion.noThreshold };
}

/** 答えが読み取れて、正解と違った質問。 */
export function mistakes(items: EvalItem[]): EvalItem[] {
  return items.filter((i) => i.correct === false);
}

/** 閾値の提案を、画面に出す文にする。提案が無いときは、その旨を伝える。 */
export function describeSuggestion(suggestion: Suggestion | null, targetAccuracy: number): string {
  if (suggestion === null) {
    return `確定扱いの正答率が${formatPercent(targetAccuracy)}以上になる閾値は見つかりませんでした。`;
  }
  return (
    `Yes の確率が ${formatPercent(suggestion.yesThreshold)} 以上、または ${formatPercent(suggestion.noThreshold)} 以下のものを確定扱いにすると、` +
    `確定扱いの ${suggestion.confident} 問の正答率は ${formatPercent(suggestion.accuracy)}、` +
    `確率が取れた質問の ${formatPercent(suggestion.coverage)} を確定扱いにできます。`
  );
}
