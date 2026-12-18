import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/api/knowledge", () => ({
  listSceneEntities: vi.fn(),
  linkSceneEntity: vi.fn(),
  unlinkSceneEntity: vi.fn(),
}));

import * as api from "../lib/api/knowledge";
import type { Entity } from "../types/knowledge";
import { useSceneLinkStore } from "./sceneLinkStore";

const m = vi.mocked(api);

const entity = (id: string): Entity => ({
  id,
  projectId: "p1",
  kind: "character",
  name: id,
  aliases: [],
  summary: "",
  attributes: {},
  createdAt: 1,
  updatedAt: 1,
});

describe("sceneLinkStore", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useSceneLinkStore.setState({ sceneId: null, entities: [], error: null });
  });

  it("load: シーンに関連付けられたEntityを読み込む。null なら空にする", async () => {
    m.listSceneEntities.mockResolvedValue([entity("e1")]);
    await useSceneLinkStore.getState().load("s1");
    expect(useSceneLinkStore.getState().entities.map((e) => e.id)).toEqual(["e1"]);

    await useSceneLinkStore.getState().load(null);
    expect(useSceneLinkStore.getState().entities).toEqual([]);
  });

  it("link / unlink: APIを呼んだあと、最新の一覧を取り直す", async () => {
    m.listSceneEntities.mockResolvedValueOnce([]);
    await useSceneLinkStore.getState().load("s1");

    m.linkSceneEntity.mockResolvedValue(undefined);
    m.listSceneEntities.mockResolvedValueOnce([entity("e1")]);
    await useSceneLinkStore.getState().link("e1");
    expect(m.linkSceneEntity).toHaveBeenCalledWith("s1", "e1");
    expect(useSceneLinkStore.getState().entities.map((e) => e.id)).toEqual(["e1"]);

    m.unlinkSceneEntity.mockResolvedValue(undefined);
    m.listSceneEntities.mockResolvedValueOnce([]);
    await useSceneLinkStore.getState().unlink("e1");
    expect(m.unlinkSceneEntity).toHaveBeenCalledWith("s1", "e1");
    expect(useSceneLinkStore.getState().entities).toEqual([]);
  });

  it("link 失敗時は error が入り、一覧は変わらない", async () => {
    m.listSceneEntities.mockResolvedValueOnce([entity("e1")]);
    await useSceneLinkStore.getState().load("s1");

    m.linkSceneEntity.mockRejectedValue("別の作品の人物・設定は関連付けできません。");
    await useSceneLinkStore.getState().link("x");
    const s = useSceneLinkStore.getState();
    expect(s.error).toBe("別の作品の人物・設定は関連付けできません。");
    expect(s.entities.map((e) => e.id)).toEqual(["e1"]);
  });

  it("取得中に別のシーンへ切り替わったら、古い結果は捨てる", async () => {
    let resolveOld!: (value: Entity[]) => void;
    m.listSceneEntities.mockImplementationOnce(
      () =>
        new Promise<Entity[]>((resolve) => {
          resolveOld = resolve;
        }),
    );
    const loadingOld = useSceneLinkStore.getState().load("old");

    m.listSceneEntities.mockResolvedValueOnce([entity("new-entity")]);
    await useSceneLinkStore.getState().load("new");

    resolveOld([entity("old-entity")]);
    await loadingOld;

    const s = useSceneLinkStore.getState();
    expect(s.sceneId).toBe("new");
    expect(s.entities.map((e) => e.id)).toEqual(["new-entity"]);
  });

  it("シーン未選択のときは何もしない", async () => {
    await useSceneLinkStore.getState().link("e1");
    await useSceneLinkStore.getState().unlink("e1");
    expect(m.linkSceneEntity).not.toHaveBeenCalled();
    expect(m.unlinkSceneEntity).not.toHaveBeenCalled();
  });
});
