import { invoke } from "@tauri-apps/api/core";
import type {
  EntityRestoreOutcome,
  EntitySnapshot,
  EntitySnapshotItem,
  HistoryPage,
  HistorySource,
  IdeaEvent,
  RestoreOutcome,
  SceneSnapshot,
  SceneSnapshotItem,
} from "../../types/history";

/** Rustコマンド呼び出しの薄いラッパー（HISTORY）。 */

// ---- シーン本文 ----

/** 現在の本文を手動の履歴として残す。label（メモ）は省略できる。 */
export const createSceneSnapshot = (sceneId: string, label?: string) =>
  invoke<SceneSnapshotItem>("create_scene_snapshot", { sceneId, label: label ?? null });

/** 新しい順。本文は含まない。 */
export const listSceneSnapshots = (sceneId: string) =>
  invoke<SceneSnapshotItem[]>("list_scene_snapshots", { sceneId });

export const getSceneSnapshot = (id: string) => invoke<SceneSnapshot>("get_scene_snapshot", { id });

/** 履歴の本文をシーンに戻す。戻す前の本文は履歴に残る。利用者が明示的に実行したときだけ呼ぶこと。 */
export const restoreSceneSnapshot = (id: string) =>
  invoke<RestoreOutcome>("restore_scene_snapshot", { id });

// ---- 設定（人物・場所・組織・世界設定） ----

/** 現在の内容を手動の履歴として残す。label（メモ）は省略できる。 */
export const createEntitySnapshot = (entityId: string, label?: string) =>
  invoke<EntitySnapshotItem>("create_entity_snapshot", { entityId, label: label ?? null });

/** 新しい順。概要・属性は含まない。 */
export const listEntitySnapshots = (entityId: string) =>
  invoke<EntitySnapshotItem[]>("list_entity_snapshots", { entityId });

export const getEntitySnapshot = (id: string) =>
  invoke<EntitySnapshot>("get_entity_snapshot", { id });

/** 履歴の名前・概要・属性を設定に戻す（種類は変わらない）。戻す前の内容は履歴に残る。利用者が明示的に実行したときだけ呼ぶこと。 */
export const restoreEntitySnapshot = (id: string) =>
  invoke<EntityRestoreOutcome>("restore_entity_snapshot", { id });

// ---- アイデアの変遷 ----

/** 作成・状態変更・編集の記録（新しい順）。記録はアイデアの作成・更新・状態変更と同時にRust側で自動的に行う。 */
export const listIdeaEvents = (ideaId: string) =>
  invoke<IdeaEvent[]>("list_idea_events", { ideaId });

// ---- 作品全体の履歴 ----

/**
 * シーン本文・設定・アイデアの履歴を、新しい順の1本の時系列で取得する。
 * sources を省略する（または空）とすべての種類。limit は既定50（最大200）、offset は既定0。
 */
export const listHistory = (args: {
  projectId: string;
  sources?: HistorySource[];
  limit?: number;
  offset?: number;
}) =>
  invoke<HistoryPage>("list_history", {
    projectId: args.projectId,
    sources: args.sources ?? null,
    limit: args.limit ?? null,
    offset: args.offset ?? null,
  });
