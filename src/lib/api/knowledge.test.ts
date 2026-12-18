import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";
import * as api from "./knowledge";
import { exportMarkdownFile } from "./export";
import { deleteProject, renameProject } from "./projects";

const invokeMock = vi.mocked(invoke);

/**
 * Rust側のコマンド名・引数名（camelCase）との対応が崩れていないことを確認する。
 * ここが食い違うと実行時にしか気づけないため、全ラッパーを表で検証する。
 */
const cases: Array<[string, () => Promise<unknown>, string, Record<string, unknown> | undefined]> = [
  ["renameProject", () => renameProject("p1", "新題"), "rename_project", { id: "p1", name: "新題" }],
  ["deleteProject", () => deleteProject("p1"), "delete_project", { id: "p1" }],

  ["createChapter", () => api.createChapter("p1", "第一章"), "create_chapter", { projectId: "p1", title: "第一章", summary: "" }],
  ["listChapters", () => api.listChapters("p1"), "list_chapters", { projectId: "p1" }],
  ["updateChapter", () => api.updateChapter("c1", "題", "概要"), "update_chapter", { id: "c1", title: "題", summary: "概要" }],
  ["deleteChapter", () => api.deleteChapter("c1"), "delete_chapter", { id: "c1" }],
  ["reorderChapters", () => api.reorderChapters("p1", ["c2", "c1"]), "reorder_chapters", { projectId: "p1", orderedIds: ["c2", "c1"] }],

  ["createScene", () => api.createScene("c1", "出発", "概要"), "create_scene", { chapterId: "c1", title: "出発", summary: "概要" }],
  ["listScenes", () => api.listScenes("c1"), "list_scenes", { chapterId: "c1" }],
  ["getScene", () => api.getScene("s1"), "get_scene", { id: "s1" }],
  ["updateSceneMeta", () => api.updateSceneMeta("s1", "題", "概要"), "update_scene_meta", { id: "s1", title: "題", summary: "概要" }],
  ["saveSceneContent", () => api.saveSceneContent("s1", "{}", "本文"), "save_scene_content", { id: "s1", content: "{}", contentText: "本文" }],
  ["deleteScene", () => api.deleteScene("s1"), "delete_scene", { id: "s1" }],
  ["reorderScenes", () => api.reorderScenes("c1", ["s2", "s1"]), "reorder_scenes", { chapterId: "c1", orderedIds: ["s2", "s1"] }],
  ["moveScene", () => api.moveScene("s1", "c2"), "move_scene", { id: "s1", chapterId: "c2" }],
  ["exportMarkdownFile", () => exportMarkdownFile("C:\\a.md", "# x"), "export_markdown_file", { path: "C:\\a.md", contents: "# x" }],

  ["linkSceneEntity", () => api.linkSceneEntity("s1", "e1"), "link_scene_entity", { sceneId: "s1", entityId: "e1" }],
  ["unlinkSceneEntity", () => api.unlinkSceneEntity("s1", "e1"), "unlink_scene_entity", { sceneId: "s1", entityId: "e1" }],
  ["listSceneEntities", () => api.listSceneEntities("s1"), "list_scene_entities", { sceneId: "s1" }],
  ["listEntityScenes", () => api.listEntityScenes("e1"), "list_entity_scenes", { entityId: "e1" }],

  ["createEntity", () => api.createEntity("p1", "character", "アキラ"), "create_entity", { projectId: "p1", kind: "character", name: "アキラ", summary: "", attributes: {}, aliases: [] }],
  ["createEntity(aliases)", () => api.createEntity("p1", "character", "アキラ", "", {}, ["あっくん"]), "create_entity", { projectId: "p1", kind: "character", name: "アキラ", summary: "", attributes: {}, aliases: ["あっくん"] }],
  ["listEntities(all)", () => api.listEntities("p1"), "list_entities", { projectId: "p1", kind: null }],
  ["listEntities(kind)", () => api.listEntities("p1", "location"), "list_entities", { projectId: "p1", kind: "location" }],
  ["getEntity", () => api.getEntity("e1"), "get_entity", { id: "e1" }],
  ["updateEntity", () => api.updateEntity("e1", "名", "概要", { age: 17 }), "update_entity", { id: "e1", name: "名", summary: "概要", attributes: { age: 17 }, aliases: null }],
  ["updateEntity(aliases)", () => api.updateEntity("e1", "名", "概要", { age: 17 }, ["あっくん", "剣士様"]), "update_entity", { id: "e1", name: "名", summary: "概要", attributes: { age: 17 }, aliases: ["あっくん", "剣士様"] }],
  ["updateEntity(aliases=[])", () => api.updateEntity("e1", "名", "概要", {}, []), "update_entity", { id: "e1", name: "名", summary: "概要", attributes: {}, aliases: [] }],
  ["deleteEntity", () => api.deleteEntity("e1"), "delete_entity", { id: "e1" }],

  ["createRelation", () => api.createRelation("p1", "e1", "e2", "出身地"), "create_relation", { projectId: "p1", sourceEntityId: "e1", targetEntityId: "e2", relationType: "出身地", description: "" }],
  ["listRelations", () => api.listRelations("p1"), "list_relations", { projectId: "p1" }],
  ["listEntityRelations", () => api.listEntityRelations("e1"), "list_entity_relations", { entityId: "e1" }],
  ["updateRelation", () => api.updateRelation("r1", "故郷", "説明"), "update_relation", { id: "r1", relationType: "故郷", description: "説明" }],
  ["deleteRelation", () => api.deleteRelation("r1"), "delete_relation", { id: "r1" }],

  ["createIdea", () => api.createIdea("p1", { title: "案", body: "", category: "", sceneId: null, entityId: null }), "create_idea", { projectId: "p1", input: { title: "案", body: "", category: "", sceneId: null, entityId: null }, source: null }],
  ["createIdea(source)", () => api.createIdea("p1", { title: "案", body: "", category: "伏線", sceneId: "s1", entityId: null }, { origin: "ai", parentIdeaId: "i0", aiRunId: "r1" }), "create_idea", { projectId: "p1", input: { title: "案", body: "", category: "伏線", sceneId: "s1", entityId: null }, source: { origin: "ai", parentIdeaId: "i0", aiRunId: "r1" } }],
  ["listIdeas", () => api.listIdeas("p1"), "list_ideas", { projectId: "p1", filter: null }],
  ["listIdeas(filter)", () => api.listIdeas("p1", { status: "adopted", category: "" }), "list_ideas", { projectId: "p1", filter: { status: "adopted", category: "" } }],
  ["listIdeaCategories", () => api.listIdeaCategories("p1"), "list_idea_categories", { projectId: "p1" }],
  ["getIdea", () => api.getIdea("i1"), "get_idea", { id: "i1" }],
  ["updateIdea", () => api.updateIdea("i1", { title: "題", body: "本文", category: "結末", sceneId: null, entityId: "e1" }), "update_idea", { id: "i1", input: { title: "題", body: "本文", category: "結末", sceneId: null, entityId: "e1" } }],
  ["setIdeaStatus", () => api.setIdeaStatus("i1", "on_hold"), "set_idea_status", { id: "i1", status: "on_hold" }],
  ["deleteIdea", () => api.deleteIdea("i1"), "delete_idea", { id: "i1" }],

  ["searchProject", () => api.searchProject("p1", "アキラ"), "search_project", { projectId: "p1", query: "アキラ", limit: null }],
  ["searchProject(limit)", () => api.searchProject("p1", "アキラ", 10), "search_project", { projectId: "p1", query: "アキラ", limit: 10 }],
];

describe("knowledge api", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(undefined);
  });

  it.each(cases)("%s", async (_name, call, command, args) => {
    await call();
    expect(invokeMock).toHaveBeenCalledTimes(1);
    expect(invokeMock).toHaveBeenCalledWith(command, args);
  });
});
