import type { HistorySource } from "../types/history";
import { useCompareStore } from "./compareStore";
import { useIdeaStore } from "./ideaStore";
import { useStoryStore } from "./storyStore";
import { useUiStore } from "./uiStore";
import { useWorldStore } from "./worldStore";

/** シーンをSTORYで開く。 */
export function openScene(sceneId: string): void {
  useStoryStore.getState().selectScene(sceneId);
  useUiStore.getState().setWorkspace("story");
}

/** 人物・場所・組織・設定をWORLDで開く（絞り込みは解除する）。 */
export function openEntity(entityId: string): void {
  const world = useWorldStore.getState();
  world.setKindFilter("all");
  world.select(entityId);
  useUiStore.getState().setWorkspace("world");
}

/** アイデアをLABで開く（絞り込みは解除し、比較ビューを開いていれば閉じてエディタを見せる）。 */
export function openIdea(ideaId: string): void {
  const ideas = useIdeaStore.getState();
  ideas.setStatusFilter("all");
  ideas.setCategoryFilter(null);
  ideas.select(ideaId);
  useCompareStore.getState().close();
  useUiStore.getState().setWorkspace("lab");
}

/** HISTORYの1件から、履歴の対象（シーン・設定・アイデア）を該当の画面で開き、右カラムの「履歴」タブまで表示する。 */
export function openHistoryTarget(source: HistorySource, refId: string): void {
  switch (source) {
    case "scene":
      openScene(refId);
      break;
    case "entity":
      openEntity(refId);
      break;
    case "idea":
      openIdea(refId);
      break;
  }
  useUiStore.getState().showRightTab("history");
}
