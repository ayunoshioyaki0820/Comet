import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/api/knowledge", () => ({
  listEntities: vi.fn(),
  listRelations: vi.fn(),
  createEntity: vi.fn(),
  deleteEntity: vi.fn(),
  createRelation: vi.fn(),
  deleteRelation: vi.fn(),
}));

import * as api from "../lib/api/knowledge";
import type { Entity, EntityKind, Relation } from "../types/knowledge";
import { useWorldStore } from "./worldStore";

const m = vi.mocked(api);

const entity = (id: string, kind: EntityKind = "character", name = id): Entity => ({
  id,
  projectId: "p1",
  kind,
  name,
  aliases: [],
  summary: "",
  attributes: {},
  createdAt: 1,
  updatedAt: 1,
});

const relation = (id: string, source: string, target: string): Relation => ({
  id,
  projectId: "p1",
  sourceEntityId: source,
  targetEntityId: target,
  relationType: "知人",
  description: "",
  createdAt: 1,
  updatedAt: 1,
});

function seed() {
  useWorldStore.setState({
    projectId: "p1",
    entities: [entity("e1"), entity("e2", "location")],
    relations: [relation("r1", "e1", "e2")],
    selectedEntityId: null,
    kindFilter: "all",
    error: null,
  });
}

describe("worldStore", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    seed();
  });

  it("load: 人物・設定と関係を読み込む。作品がなければ空にする", async () => {
    m.listEntities.mockResolvedValue([entity("a")]);
    m.listRelations.mockResolvedValue([relation("r", "a", "b")]);
    await useWorldStore.getState().load("p2");

    let s = useWorldStore.getState();
    expect(s.projectId).toBe("p2");
    expect(s.entities.map((e) => e.id)).toEqual(["a"]);
    expect(s.relations).toHaveLength(1);

    await useWorldStore.getState().load(null);
    s = useWorldStore.getState();
    expect(s.entities).toEqual([]);
    expect(s.projectId).toBeNull();
  });

  it("load: 失敗時は error が入り、前の作品のデータは残らない", async () => {
    m.listEntities.mockRejectedValue("データベースエラー");
    m.listRelations.mockResolvedValue([]);
    await useWorldStore.getState().load("p2");

    const s = useWorldStore.getState();
    expect(s.error).toBe("データベースエラー");
    expect(s.entities).toEqual([]);
  });

  it("createEntity: 一覧に追加して選択し、作成したEntityを返す", async () => {
    m.createEntity.mockResolvedValue(entity("e3", "organization", "星見の会"));
    const created = await useWorldStore.getState().createEntity("organization", "星見の会");

    expect(m.createEntity).toHaveBeenCalledWith("p1", "organization", "星見の会");
    expect(created?.id).toBe("e3");
    const s = useWorldStore.getState();
    expect(s.entities.map((e) => e.id)).toEqual(["e1", "e2", "e3"]);
    expect(s.selectedEntityId).toBe("e3");
  });

  it("createEntity: 失敗時は null を返し、一覧は変わらない", async () => {
    m.createEntity.mockRejectedValue("名前を入力してください。");
    await expect(useWorldStore.getState().createEntity("character", "")).resolves.toBeNull();

    const s = useWorldStore.getState();
    expect(s.error).toBe("名前を入力してください。");
    expect(s.entities).toHaveLength(2);
  });

  it("applyEntity: 該当のEntityだけを置き換える", () => {
    useWorldStore.getState().applyEntity({ ...entity("e1"), name: "新しい名前" });
    const names = useWorldStore.getState().entities.map((e) => e.name);
    expect(names).toEqual(["新しい名前", "e2"]);
  });

  it("applyEntity: 別名の変更も一覧に反映する（他のEntityはそのまま）", () => {
    useWorldStore.getState().applyEntity({ ...entity("e1"), aliases: ["あっくん", "剣士様"] });
    let s = useWorldStore.getState();
    expect(s.entities.find((e) => e.id === "e1")?.aliases).toEqual(["あっくん", "剣士様"]);
    expect(s.entities.find((e) => e.id === "e2")?.aliases).toEqual([]);

    // 別名をすべて消した状態も反映される
    useWorldStore.getState().applyEntity({ ...entity("e1"), aliases: [] });
    s = useWorldStore.getState();
    expect(s.entities.find((e) => e.id === "e1")?.aliases).toEqual([]);
  });

  it("load: 別名つきのEntityをそのまま保持する", async () => {
    m.listEntities.mockResolvedValue([{ ...entity("a"), aliases: ["あっくん"] }]);
    m.listRelations.mockResolvedValue([]);
    await useWorldStore.getState().load("p2");
    expect(useWorldStore.getState().entities[0].aliases).toEqual(["あっくん"]);
  });

  it("removeEntity: 関連する関係も画面から外し、選択中なら選択を解除する", async () => {
    m.deleteEntity.mockResolvedValue(undefined);
    useWorldStore.setState({ selectedEntityId: "e1" });
    await useWorldStore.getState().removeEntity("e1");

    const s = useWorldStore.getState();
    expect(s.entities.map((e) => e.id)).toEqual(["e2"]);
    expect(s.relations).toEqual([]);
    expect(s.selectedEntityId).toBeNull();
  });

  it("removeEntity: 別のEntityを選択中なら選択は変わらない", async () => {
    m.deleteEntity.mockResolvedValue(undefined);
    useWorldStore.setState({ selectedEntityId: "e2" });
    await useWorldStore.getState().removeEntity("e1");
    expect(useWorldStore.getState().selectedEntityId).toBe("e2");
  });

  it("addRelation: 成功時は true で一覧に追加、失敗時は false で error", async () => {
    m.createRelation.mockResolvedValueOnce(relation("r2", "e2", "e1"));
    await expect(useWorldStore.getState().addRelation("e2", "e1", "知人", "")).resolves.toBe(true);
    expect(m.createRelation).toHaveBeenCalledWith("p1", "e2", "e1", "知人", "");
    expect(useWorldStore.getState().relations).toHaveLength(2);

    m.createRelation.mockRejectedValueOnce("同じ関係がすでに登録されています。");
    await expect(useWorldStore.getState().addRelation("e2", "e1", "知人", "")).resolves.toBe(false);
    expect(useWorldStore.getState().error).toBe("同じ関係がすでに登録されています。");
    expect(useWorldStore.getState().relations).toHaveLength(2);
  });

  it("removeRelation: 一覧から外す", async () => {
    m.deleteRelation.mockResolvedValue(undefined);
    await useWorldStore.getState().removeRelation("r1");
    expect(useWorldStore.getState().relations).toEqual([]);
  });

  it("select / setKindFilter", () => {
    useWorldStore.getState().select("e2");
    useWorldStore.getState().setKindFilter("location");
    const s = useWorldStore.getState();
    expect(s.selectedEntityId).toBe("e2");
    expect(s.kindFilter).toBe("location");
  });
});
