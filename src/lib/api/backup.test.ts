import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";
import { cancelRestore, createBackup, getRestorePending, listBackups, prepareRestore } from "./backup";

const invokeMock = vi.mocked(invoke);

describe("backup api", () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it("createBackup は create_backup を path 付きで呼び、サイズを返す", async () => {
    invokeMock.mockResolvedValue(4096);

    await expect(createBackup("C:\\backup\\a.cometbak")).resolves.toBe(4096);
    expect(invokeMock).toHaveBeenCalledWith("create_backup", { path: "C:\\backup\\a.cometbak" });
  });

  it("listBackups は list_backups を引数なしで呼ぶ", async () => {
    const info = {
      path: "C:\\data\\backups\\startup-20261208-031500.cometbak",
      fileName: "startup-20261208-031500.cometbak",
      kind: "startup",
      createdAt: 1,
      sizeBytes: 10,
    };
    invokeMock.mockResolvedValue([info]);

    await expect(listBackups()).resolves.toEqual([info]);
    expect(invokeMock).toHaveBeenCalledWith("list_backups");
  });

  it("prepareRestore は prepare_restore を path 付きで呼ぶ", async () => {
    invokeMock.mockResolvedValue(undefined);

    await prepareRestore("C:\\backup\\a.cometbak");
    expect(invokeMock).toHaveBeenCalledWith("prepare_restore", { path: "C:\\backup\\a.cometbak" });
  });

  it("getRestorePending は get_restore_pending を引数なしで呼ぶ", async () => {
    invokeMock.mockResolvedValue(true);

    await expect(getRestorePending()).resolves.toBe(true);
    expect(invokeMock).toHaveBeenCalledWith("get_restore_pending");
  });

  it("cancelRestore は cancel_restore を引数なしで呼ぶ", async () => {
    invokeMock.mockResolvedValue(undefined);

    await cancelRestore();
    expect(invokeMock).toHaveBeenCalledWith("cancel_restore");
  });
});
