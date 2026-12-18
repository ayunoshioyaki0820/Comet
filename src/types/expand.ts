import type { SourceRef } from "./ai";

/** Rust側 `ai::expand` の型（camelCase）と対応する。 */

/** 展開の起点。アイデア、またはシーン・人物/設定（場所・組織・世界設定を含む）。 */
export type ExpandSource =
  | { kind: "idea"; id: string }
  | { kind: "scene"; id: string }
  | { kind: "entity"; id: string };

export type ExpandStartKind = ExpandSource["kind"];

/** 検証済みの案。保存するまでアイデア一覧には入らない。 */
export interface IdeaCandidate {
  title: string;
  body: string;
}

export interface ExpandOutcome {
  runId: string;
  status: "completed" | "cancelled" | "failed";
  error: string | null;
  candidates: IdeaCandidate[];
  /** 候補は返せたが、注意が必要な点（除外した案、件数の違いなど） */
  warnings: string[];
  /** AIに渡した作品情報の参照元（元データのID付き） */
  sources: SourceRef[];
  /** 予算に収まらず、省略して渡した部分があるか */
  truncated: boolean;
}
