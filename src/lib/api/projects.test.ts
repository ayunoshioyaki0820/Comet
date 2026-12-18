import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";
import { toErrorMessage } from "./errors";
import { createProject, listProjects } from "./projects";

const invokeMock = vi.mocked(invoke);

describe("projects api", () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it("createProject は create_project を name 付きで呼ぶ", async () => {
    const project = { id: "p1", name: "星の旅", createdAt: 1, updatedAt: 1 };
    invokeMock.mockResolvedValue(project);

    await expect(createProject("星の旅")).resolves.toEqual(project);
    expect(invokeMock).toHaveBeenCalledWith("create_project", { name: "星の旅" });
  });

  it("listProjects は list_projects を呼ぶ", async () => {
    invokeMock.mockResolvedValue([]);

    await expect(listProjects()).resolves.toEqual([]);
    expect(invokeMock).toHaveBeenCalledWith("list_projects");
  });
});

describe("toErrorMessage", () => {
  it("文字列・Error・その他を表示用メッセージにする", () => {
    expect(toErrorMessage("作品名を入力してください。")).toBe("作品名を入力してください。");
    expect(toErrorMessage(new Error("boom"))).toBe("boom");
    expect(toErrorMessage(undefined)).toBe("不明なエラーが発生しました。");
  });
});
