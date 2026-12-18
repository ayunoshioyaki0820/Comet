import type { ModelCapability, ModelInfo, ProbeRecommendation } from "../../types/ai";

/** 判定方式の表示名。 */
export const METHOD_LABEL: Record<ProbeRecommendation, string> = {
  "batch-logprobs": "構造化出力＋確率（1回の推論で複数質問を確率つきで判定）",
  logprobs: "確率（logprobs）による高速判定（1問ずつ）",
  "structured-batch": "構造化出力（JSON）での一括判定",
  "individual-text": "個別判定（出力された文字の読み取り）",
  none: "判定には使えません",
};

/** current: 今のモデル・Ollamaで検証済み／stale: モデルかOllamaが変わった（要再検証）／unknown: 今の状態を確認できない */
export type CapabilityStatus = "current" | "stale" | "unknown";

export const STATUS_LABEL: Record<CapabilityStatus, string> = {
  current: "検証済み",
  stale: "要再検証",
  unknown: "未確認",
};

/**
 * 保存された対応状況が、今のモデルとOllamaに対して有効か。
 * モデルの更新日時か、Ollamaのバージョンが検証時と違えば stale。
 * モデルが一覧に無い・Ollamaのバージョンを取得できないときは、判断できないので unknown。
 */
export function capabilityStatus(
  capability: ModelCapability,
  model: ModelInfo | undefined,
  ollamaVersion: string | null,
): CapabilityStatus {
  if (!model || ollamaVersion === null) return "unknown";
  if ((capability.modelModifiedAt ?? null) !== (model.modifiedAt ?? null)) return "stale";
  if ((capability.ollamaVersion ?? null) !== ollamaVersion) return "stale";
  return "current";
}
