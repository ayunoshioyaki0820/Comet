import type { Entity, EntityAttributes, IdeaStatus, Scene } from "./knowledge";

/** Rust側 `knowledge::scene_history` / `knowledge::entity_history` の型（camelCase）と対応する。 */

/** auto=自動 / manual=手動（メモ付き）/ before_restore=復元の直前の状態 */
export type SnapshotKind = "auto" | "manual" | "before_restore";

// ---- シーン本文 ----

/** 一覧用（本文を含まない）。 */
export interface SceneSnapshotItem {
  id: string;
  sceneId: string;
  kind: SnapshotKind;
  label: string;
  /** 保存した時点のシーンタイトル（表示用。復元では戻さない） */
  title: string;
  charCount: number;
  createdAt: number;
}

/** 本文つき。 */
export interface SceneSnapshot extends SceneSnapshotItem {
  /** Tiptap JSON */
  content: string;
  contentText: string;
}

/** 復元の結果。backup は復元の直前に残した履歴（すでに同じ内容だったときは null）。 */
export interface RestoreOutcome {
  scene: Scene;
  backup: SceneSnapshotItem | null;
}

// ---- 設定（人物・場所・組織・世界設定） ----

/** 一覧用（概要・属性を含まない）。 */
export interface EntitySnapshotItem {
  id: string;
  entityId: string;
  kind: SnapshotKind;
  label: string;
  /** 保存した時点の名前 */
  name: string;
  createdAt: number;
}

/** 名前・概要・属性つき。 */
export interface EntitySnapshot extends EntitySnapshotItem {
  summary: string;
  attributes: EntityAttributes;
}

/** 復元の結果。backup は復元の直前に残した履歴（すでに同じ内容だったときは null）。 */
export interface EntityRestoreOutcome {
  entity: Entity;
  backup: EntitySnapshotItem | null;
}

// ---- アイデアの変遷 ----

/** created=作成 / status_changed=状態変更 / edited=編集 */
export type IdeaEventKind = "created" | "status_changed" | "edited";

/** 編集で変わった項目 */
export type IdeaEventField = "title" | "body" | "category" | "scene" | "entity";

/** アイデアの変遷（いつ・何が・どう変わったか）。本文などの中身は持たない。 */
export interface IdeaEvent {
  id: string;
  ideaId: string;
  kind: IdeaEventKind;
  /** 状態変更のときだけ */
  fromStatus: IdeaStatus | null;
  toStatus: IdeaStatus | null;
  /** 編集のときだけ。変わった項目（title, body, category, scene, entity の順） */
  fields: IdeaEventField[];
  /** そのイベントの時点のアイデアのタイトル */
  title: string;
  createdAt: number;
  /** 編集を統合したときの最後の時刻。統合しないイベントでは createdAt と同じ */
  updatedAt: number;
}

// ---- 作品全体の履歴（HISTORY） ----

/** 履歴の出どころ（どの種類の項目の履歴か） */
export type HistorySource = "scene" | "entity" | "idea";

/** シーン・設定は auto / manual / before_restore、アイデアは created / status_changed / edited */
export type HistoryKind = SnapshotKind | IdeaEventKind;

/** 作品全体の時系列の1件。source ごとに使う項目が違う（使わない項目は空）。 */
export interface HistoryEntry {
  /** 履歴（スナップショット／イベント）自体のID */
  id: string;
  source: HistorySource;
  /** 履歴の対象（シーン・設定・アイデア）のID */
  refId: string;
  kind: HistoryKind;
  /** 手動の履歴のメモ（シーン・設定のみ。無ければ空文字） */
  label: string;
  /** その時点のタイトル（シーン・アイデア）または名前（設定） */
  title: string;
  /** その時点の文字数（シーンの履歴のみ） */
  charCount: number | null;
  /** 状態変更のときだけ（アイデア） */
  fromStatus: IdeaStatus | null;
  toStatus: IdeaStatus | null;
  /** 編集で変わった項目（アイデアのみ） */
  fields: IdeaEventField[];
  /** 記録の開始時刻 */
  startedAt: number;
  /** 並び順に使う時刻。統合されたアイデアの編集では最後の編集の時刻（それ以外は startedAt と同じ） */
  at: number;
}

/** 種類ごとの総件数（絞り込みに関係なく、作品全体） */
export interface HistoryCounts {
  scene: number;
  entity: number;
  idea: number;
}

export interface HistoryPage {
  /** 新しい順 */
  entries: HistoryEntry[];
  /** 絞り込んだ範囲の総件数 */
  total: number;
  counts: HistoryCounts;
}
