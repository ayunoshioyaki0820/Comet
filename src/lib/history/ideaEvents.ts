import type { IdeaEvent, IdeaEventField } from "../../types/history";
import { STATUS_LABEL } from "../lab/ideas";

/** 編集で変わった項目の表示名。 */
export const FIELD_LABEL: Record<IdeaEventField, string> = {
  title: "タイトル",
  body: "本文",
  category: "分類",
  scene: "対象のシーン",
  entity: "対象の人物・設定",
};

/** この長さ以上の幅がある「編集」は、期間（開始〜終了）として表示する。 */
export const PERIOD_MIN_MS = 60 * 1000;

function statusText(status: IdeaEvent["fromStatus"]): string {
  return status === null ? "不明" : STATUS_LABEL[status];
}

/** 変遷の1行の説明。 */
export function describeEvent(event: IdeaEvent): string {
  switch (event.kind) {
    case "created":
      return "作成";
    case "status_changed":
      return `状態を変更：${statusText(event.fromStatus)} → ${statusText(event.toStatus)}`;
    case "edited":
      return event.fields.length === 0
        ? "編集"
        : `編集：${event.fields.map((f) => FIELD_LABEL[f]).join("・")}`;
  }
}

/**
 * イベントの時刻。統合された編集のうち、期間が1分以上あるものだけ end を返す（開始〜終了と表示するため）。
 * それ以外は end が null（開始の時刻だけを表示する）。
 */
export function eventPeriod(event: IdeaEvent): { start: number; end: number | null } {
  const spanned = event.updatedAt - event.createdAt >= PERIOD_MIN_MS;
  return { start: event.createdAt, end: spanned ? event.updatedAt : null };
}
