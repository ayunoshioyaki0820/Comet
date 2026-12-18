/**
 * AIの提案（概要・属性）を、すでにWORLDにある項目へ反映するときの「何がどう変わるか」の計画。
 * 画面に依存しない純粋な処理だけを置く（テストできるようにするため）。
 * 計画を作るだけで、作品のデータは変更しない。反映は、利用者が確認したあとに呼び出し側が行う。
 */
import type { EntityAttributes } from "../../types/knowledge";
import { stringifyValue } from "../world/attributes";

/**
 * 登録済みの項目に対する扱い。
 * - link：上書きしない（このシーンへの関連付けだけ。既定）
 * - summary：概要を、提案の内容に置き換える
 * - attributesAdd：属性のうち、登録済みの項目に無い（または空の）ものだけを足す
 * - attributesOverwrite：提案の属性を反映する。同じ項目名は提案の内容に置き換え、提案に無い項目はそのまま残す
 */
export type ExistingMode = "link" | "summary" | "attributesAdd" | "attributesOverwrite";

export const EXISTING_MODE_LABEL: Record<ExistingMode, string> = {
  link: "上書きしない（関連付けのみ）",
  summary: "概要を上書き",
  attributesAdd: "属性を追加（足りない項目だけ）",
  attributesOverwrite: "属性も上書き（同じ項目名を置き換え）",
};

/** 上書きの直前に作る手動の履歴のメモ。 */
export const BEFORE_APPLY_LABEL = "AI提案の適用前";

export interface AttributeChange {
  key: string;
  /** add=新しい項目（または空だった項目）／change=内容の置き換え */
  kind: "add" | "change";
  from: string;
  to: string;
}

export interface MergePlan {
  /** 反映後の概要 */
  summary: string;
  /** 反映後の属性（提案に無い項目と、触れていない項目の元の値は、そのまま残る） */
  attributes: EntityAttributes;
  summaryChange: { from: string; to: string } | null;
  attributeChanges: AttributeChange[];
  /** 何も変わらない（同じ内容・反映できる内容が無い・「上書きしない」） */
  unchanged: boolean;
}

/**
 * 反映後の内容と、変更点の一覧を作る。
 * 提案の概要が空のときは、概要を空にしてしまわないよう、変更なしとして扱う。
 * 属性は、項目名・内容の前後の空白を除き、どちらかが空の項目は無視する。
 */
export function planMerge(
  existing: { summary: string; attributes: EntityAttributes },
  proposal: { summary: string; attributes: Record<string, string> },
  mode: ExistingMode,
): MergePlan {
  const attributes: EntityAttributes = { ...existing.attributes };
  let summary = existing.summary;
  let summaryChange: MergePlan["summaryChange"] = null;
  const attributeChanges: AttributeChange[] = [];

  if (mode === "summary") {
    const next = proposal.summary.trim();
    if (next !== "" && next !== existing.summary.trim()) {
      summaryChange = { from: existing.summary, to: next };
      summary = next;
    }
  } else if (mode === "attributesAdd" || mode === "attributesOverwrite") {
    for (const [rawKey, rawValue] of Object.entries(proposal.attributes)) {
      const key = rawKey.trim();
      const value = rawValue.trim();
      if (key === "" || key === "__proto__" || value === "") continue;
      const has = Object.prototype.hasOwnProperty.call(existing.attributes, key);
      const current = has ? stringifyValue(existing.attributes[key]) : "";
      if (current.trim() === "") {
        attributes[key] = value;
        attributeChanges.push({ key, kind: "add", from: "", to: value });
      } else if (mode === "attributesOverwrite" && current !== value) {
        attributes[key] = value;
        attributeChanges.push({ key, kind: "change", from: current, to: value });
      }
    }
  }

  return {
    summary,
    attributes,
    summaryChange,
    attributeChanges,
    unchanged: summaryChange === null && attributeChanges.length === 0,
  };
}

/** 確認ダイアログ用の短い説明（例：「概要」「属性2件（追加1・変更1）」）。 */
export function describePlan(plan: MergePlan): string {
  const parts: string[] = [];
  if (plan.summaryChange) parts.push("概要");
  if (plan.attributeChanges.length > 0) {
    const added = plan.attributeChanges.filter((c) => c.kind === "add").length;
    const changed = plan.attributeChanges.length - added;
    const detail = [added > 0 ? `追加${added}` : "", changed > 0 ? `変更${changed}` : ""].filter((s) => s !== "");
    parts.push(`属性${plan.attributeChanges.length}件（${detail.join("・")}）`);
  }
  return parts.join("、");
}
