import { invoke } from "@tauri-apps/api/core";
import type {
  CategoryCount,
  Chapter,
  Entity,
  EntityAttributes,
  EntityKind,
  Idea,
  IdeaFilter,
  IdeaInput,
  IdeaSource,
  IdeaStatus,
  Relation,
  Scene,
  SceneListItem,
  SearchHit,
} from "../../types/knowledge";

/** Rustコマンド呼び出しの薄いラッパー（Creative Knowledge Core）。 */

// ---- chapters ----
export const createChapter = (projectId: string, title: string, summary = "") =>
  invoke<Chapter>("create_chapter", { projectId, title, summary });

export const listChapters = (projectId: string) =>
  invoke<Chapter[]>("list_chapters", { projectId });

export const updateChapter = (id: string, title: string, summary: string) =>
  invoke<Chapter>("update_chapter", { id, title, summary });

export const deleteChapter = (id: string) => invoke<void>("delete_chapter", { id });

/** orderedIds は作品内の章IDを新しい順にすべて並べたもの。 */
export const reorderChapters = (projectId: string, orderedIds: string[]) =>
  invoke<Chapter[]>("reorder_chapters", { projectId, orderedIds });

// ---- scenes ----
export const createScene = (chapterId: string, title: string, summary = "") =>
  invoke<Scene>("create_scene", { chapterId, title, summary });

export const listScenes = (chapterId: string) =>
  invoke<SceneListItem[]>("list_scenes", { chapterId });

export const getScene = (id: string) => invoke<Scene>("get_scene", { id });

export const updateSceneMeta = (id: string, title: string, summary: string) =>
  invoke<SceneListItem>("update_scene_meta", { id, title, summary });

/** 本文を保存し、更新時刻（UNIXミリ秒）を返す。 */
export const saveSceneContent = (id: string, content: string, contentText: string) =>
  invoke<number>("save_scene_content", { id, content, contentText });

export const deleteScene = (id: string) => invoke<void>("delete_scene", { id });

/** orderedIds は章内のシーンIDを新しい順にすべて並べたもの。 */
export const reorderScenes = (chapterId: string, orderedIds: string[]) =>
  invoke<SceneListItem[]>("reorder_scenes", { chapterId, orderedIds });

/** シーンを別の章の末尾へ移動する。 */
export const moveScene = (id: string, chapterId: string) =>
  invoke<SceneListItem>("move_scene", { id, chapterId });

// ---- scene <-> entity ----
export const linkSceneEntity = (sceneId: string, entityId: string) =>
  invoke<void>("link_scene_entity", { sceneId, entityId });

export const unlinkSceneEntity = (sceneId: string, entityId: string) =>
  invoke<void>("unlink_scene_entity", { sceneId, entityId });

export const listSceneEntities = (sceneId: string) =>
  invoke<Entity[]>("list_scene_entities", { sceneId });

export const listEntityScenes = (entityId: string) =>
  invoke<SceneListItem[]>("list_entity_scenes", { entityId });

// ---- entities ----
export const createEntity = (
  projectId: string,
  kind: EntityKind,
  name: string,
  summary = "",
  attributes: EntityAttributes = {},
  aliases: string[] = [],
) => invoke<Entity>("create_entity", { projectId, kind, name, summary, attributes, aliases });

/** kind を省略すると全種類を返す。 */
export const listEntities = (projectId: string, kind?: EntityKind) =>
  invoke<Entity[]>("list_entities", { projectId, kind: kind ?? null });

export const getEntity = (id: string) => invoke<Entity>("get_entity", { id });

/**
 * aliases を省略すると別名は変えない。配列を渡すと、その一覧に置き換える（空配列はすべて削除）。
 * 前後の空白・空文字・重複・名前と同じものはRust側で整えられる。
 */
export const updateEntity = (
  id: string,
  name: string,
  summary: string,
  attributes: EntityAttributes,
  aliases?: string[],
) => invoke<Entity>("update_entity", { id, name, summary, attributes, aliases: aliases ?? null });

export const deleteEntity = (id: string) => invoke<void>("delete_entity", { id });

// ---- relations ----
export const createRelation = (
  projectId: string,
  sourceEntityId: string,
  targetEntityId: string,
  relationType: string,
  description = "",
) =>
  invoke<Relation>("create_relation", {
    projectId,
    sourceEntityId,
    targetEntityId,
    relationType,
    description,
  });

export const listRelations = (projectId: string) =>
  invoke<Relation[]>("list_relations", { projectId });

export const listEntityRelations = (entityId: string) =>
  invoke<Relation[]>("list_entity_relations", { entityId });

export const updateRelation = (id: string, relationType: string, description: string) =>
  invoke<Relation>("update_relation", { id, relationType, description });

export const deleteRelation = (id: string) => invoke<void>("delete_relation", { id });

// ---- ideas (LAB) ----
/** source を省略すると手入力のアイデア。状態は常に「未判断」で始まる。 */
export const createIdea = (projectId: string, input: IdeaInput, source?: IdeaSource) =>
  invoke<Idea>("create_idea", { projectId, input, source: source ?? null });

/** 新しい順。filter を省略するとすべて。 */
export const listIdeas = (projectId: string, filter?: IdeaFilter) =>
  invoke<Idea[]>("list_ideas", { projectId, filter: filter ?? null });

export const listIdeaCategories = (projectId: string) =>
  invoke<CategoryCount[]>("list_idea_categories", { projectId });

export const getIdea = (id: string) => invoke<Idea>("get_idea", { id });

/** タイトル・本文・分類・関連の置き換え。状態は変わらない。 */
export const updateIdea = (id: string, input: IdeaInput) =>
  invoke<Idea>("update_idea", { id, input });

export const setIdeaStatus = (id: string, status: IdeaStatus) =>
  invoke<Idea>("set_idea_status", { id, status });

export const deleteIdea = (id: string) => invoke<void>("delete_idea", { id });

// ---- search ----
export const searchProject = (projectId: string, query: string, limit?: number) =>
  invoke<SearchHit[]>("search_project", { projectId, query, limit: limit ?? null });
