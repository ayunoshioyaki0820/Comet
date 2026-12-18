/** Rust側 `knowledge::*` の型（camelCase）と対応する。 */

export type EntityKind = "character" | "location" | "organization" | "world_setting";

export interface Chapter {
  id: string;
  projectId: string;
  title: string;
  summary: string;
  position: number;
  createdAt: number;
  updatedAt: number;
}

/** シーン（本文つき） */
export interface Scene {
  id: string;
  projectId: string;
  chapterId: string;
  title: string;
  summary: string;
  /** Tiptap JSON（正本）。未編集なら空文字 */
  content: string;
  /** 検索・文字数用のプレーンテキスト */
  contentText: string;
  position: number;
  createdAt: number;
  updatedAt: number;
}

/** 一覧用（本文を含まない） */
export interface SceneListItem {
  id: string;
  projectId: string;
  chapterId: string;
  title: string;
  summary: string;
  position: number;
  charCount: number;
}

export type EntityAttributes = Record<string, unknown>;

export interface Entity {
  id: string;
  projectId: string;
  kind: EntityKind;
  name: string;
  /** 別名・呼称（愛称・苗字だけ・旧姓・略称・異名など）。表示順。 */
  aliases: string[];
  summary: string;
  attributes: EntityAttributes;
  createdAt: number;
  updatedAt: number;
}

export interface Relation {
  id: string;
  projectId: string;
  sourceEntityId: string;
  targetEntityId: string;
  relationType: string;
  description: string;
  createdAt: number;
  updatedAt: number;
}

export interface SearchHit {
  kind: "chapter" | "scene" | "entity";
  refId: string;
  title: string;
  snippet: string;
}

// ---- LAB（アイデア） ----

/** new=未判断 / adopted=採用 / on_hold=保留 / rejected=却下 */
export type IdeaStatus = "new" | "adopted" | "on_hold" | "rejected";

export type IdeaOrigin = "manual" | "ai";

export interface Idea {
  id: string;
  projectId: string;
  title: string;
  body: string;
  /** 自由入力のラベル。空文字は未分類 */
  category: string;
  status: IdeaStatus;
  origin: IdeaOrigin;
  /** 展開元のアイデア（任意） */
  parentIdeaId: string | null;
  /** このアイデアが対象とするシーン・設定（任意） */
  sceneId: string | null;
  entityId: string | null;
  /** このアイデアを生成したAI実行（任意） */
  aiRunId: string | null;
  createdAt: number;
  updatedAt: number;
}

/** 作成・更新で渡す、利用者が編集できる項目。更新は全項目の置き換えなので、関連（sceneId/entityId）も必ず渡す。 */
export interface IdeaInput {
  title: string;
  body: string;
  category: string;
  sceneId: string | null;
  entityId: string | null;
}

/** 作成時だけ指定できる出どころ。省略すると手入力。 */
export interface IdeaSource {
  origin?: IdeaOrigin;
  parentIdeaId?: string | null;
  aiRunId?: string | null;
}

/** category に空文字を指定すると「未分類」だけ。 */
export interface IdeaFilter {
  status?: IdeaStatus | null;
  category?: string | null;
}

export interface CategoryCount {
  category: string;
  count: number;
}
