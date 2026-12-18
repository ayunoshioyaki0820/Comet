import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";
import * as api from "./history";

const invokeMock = vi.mocked(invoke);

/** Rust側のコマンド名・引数名（camelCase）との対応が崩れていないことを確認する。 */
const cases: Array<[string, () => Promise<unknown>, string, Record<string, unknown>]> = [
  ["createSceneSnapshot", () => api.createSceneSnapshot("s1", "初稿"), "create_scene_snapshot", { sceneId: "s1", label: "初稿" }],
  ["createSceneSnapshot(省略)", () => api.createSceneSnapshot("s1"), "create_scene_snapshot", { sceneId: "s1", label: null }],
  ["listSceneSnapshots", () => api.listSceneSnapshots("s1"), "list_scene_snapshots", { sceneId: "s1" }],
  ["getSceneSnapshot", () => api.getSceneSnapshot("h1"), "get_scene_snapshot", { id: "h1" }],
  ["restoreSceneSnapshot", () => api.restoreSceneSnapshot("h1"), "restore_scene_snapshot", { id: "h1" }],
  ["createEntitySnapshot", () => api.createEntitySnapshot("e1", "初期設定"), "create_entity_snapshot", { entityId: "e1", label: "初期設定" }],
  ["createEntitySnapshot(省略)", () => api.createEntitySnapshot("e1"), "create_entity_snapshot", { entityId: "e1", label: null }],
  ["listEntitySnapshots", () => api.listEntitySnapshots("e1"), "list_entity_snapshots", { entityId: "e1" }],
  ["getEntitySnapshot", () => api.getEntitySnapshot("h1"), "get_entity_snapshot", { id: "h1" }],
  ["restoreEntitySnapshot", () => api.restoreEntitySnapshot("h1"), "restore_entity_snapshot", { id: "h1" }],
  ["listIdeaEvents", () => api.listIdeaEvents("i1"), "list_idea_events", { ideaId: "i1" }],
  ["listHistory(省略)", () => api.listHistory({ projectId: "p1" }), "list_history", { projectId: "p1", sources: null, limit: null, offset: null }],
  [
    "listHistory",
    () => api.listHistory({ projectId: "p1", sources: ["scene", "idea"], limit: 50, offset: 100 }),
    "list_history",
    { projectId: "p1", sources: ["scene", "idea"], limit: 50, offset: 100 },
  ],
];

describe("history api", () => {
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
