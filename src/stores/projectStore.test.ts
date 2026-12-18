import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/api/projects", () => ({
  listProjects: vi.fn(),
  createProject: vi.fn(),
  renameProject: vi.fn(),
  deleteProject: vi.fn(),
}));

import { createProject, deleteProject, listProjects, renameProject } from "../lib/api/projects";
import { useProjectStore } from "./projectStore";

const listMock = vi.mocked(listProjects);
const createMock = vi.mocked(createProject);
const renameMock = vi.mocked(renameProject);
const deleteMock = vi.mocked(deleteProject);

const sample = { id: "p1", name: "星の旅", createdAt: 1, updatedAt: 1 };

describe("projectStore", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useProjectStore.setState({ projects: [], status: "idle", error: null });
  });

  it("load: 一覧を取得して反映する", async () => {
    listMock.mockResolvedValue([sample]);
    await useProjectStore.getState().load();

    const state = useProjectStore.getState();
    expect(state.projects).toEqual([sample]);
    expect(state.status).toBe("idle");
    expect(state.error).toBeNull();
  });

  it("load: 失敗時は error にメッセージが入る", async () => {
    listMock.mockRejectedValue("データベースエラー");
    await useProjectStore.getState().load();

    const state = useProjectStore.getState();
    expect(state.status).toBe("error");
    expect(state.error).toBe("データベースエラー");
  });

  it("add: 成功時は先頭に追加して作成した作品を返す", async () => {
    const older = { ...sample, id: "p0", name: "古い作品" };
    useProjectStore.setState({ projects: [older] });
    createMock.mockResolvedValue(sample);

    await expect(useProjectStore.getState().add("星の旅")).resolves.toEqual(sample);
    expect(useProjectStore.getState().projects.map((p) => p.id)).toEqual(["p1", "p0"]);
  });

  it("add: 失敗時は null を返し、一覧は変わらない", async () => {
    createMock.mockRejectedValue("作品名を入力してください。");

    await expect(useProjectStore.getState().add("")).resolves.toBeNull();
    const state = useProjectStore.getState();
    expect(state.projects).toEqual([]);
    expect(state.error).toBe("作品名を入力してください。");
  });

  it("rename: 一覧の該当作品を置き換える", async () => {
    useProjectStore.setState({ projects: [sample] });
    renameMock.mockResolvedValue({ ...sample, name: "新題" });

    await expect(useProjectStore.getState().rename("p1", "新題")).resolves.toBe(true);
    expect(renameMock).toHaveBeenCalledWith("p1", "新題");
    expect(useProjectStore.getState().projects[0].name).toBe("新題");
  });

  it("remove: 成功すると一覧から外れ、失敗すると残って error になる", async () => {
    useProjectStore.setState({ projects: [sample] });
    deleteMock.mockRejectedValueOnce("削除に失敗");
    await expect(useProjectStore.getState().remove("p1")).resolves.toBe(false);
    expect(useProjectStore.getState().projects).toHaveLength(1);
    expect(useProjectStore.getState().error).toBe("削除に失敗");

    deleteMock.mockResolvedValue(undefined);
    await expect(useProjectStore.getState().remove("p1")).resolves.toBe(true);
    expect(useProjectStore.getState().projects).toEqual([]);
  });
});
