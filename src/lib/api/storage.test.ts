import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { invoke } from "@tauri-apps/api/core";
import { getStorageUsage, previewHistoryCleanup, runHistoryCleanup } from "./storage";

const invokeMock = vi.mocked(invoke);

describe("storage api", () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it("getStorageUsage は get_storage_usage を引数なしで呼ぶ", async () => {
    const usage = { history: { sceneSnapshots: [], entitySnapshots: [], ideaEventCount: 0 }, dbFileBytes: 1024 };
    invokeMock.mockResolvedValue(usage);

    await expect(getStorageUsage()).resolves.toEqual(usage);
    expect(invokeMock).toHaveBeenCalledWith("get_storage_usage");
  });

  it("previewHistoryCleanup は preview_history_cleanup を olderThanDays 付きで呼ぶ", async () => {
    const summary = { sceneCount: 3, entityCount: 1, bytes: 4096 };
    invokeMock.mockResolvedValue(summary);

    await expect(previewHistoryCleanup(90)).resolves.toEqual(summary);
    expect(invokeMock).toHaveBeenCalledWith("preview_history_cleanup", { olderThanDays: 90 });
  });

  it("runHistoryCleanup は run_history_cleanup を olderThanDays 付きで呼ぶ", async () => {
    const outcome = {
      deleted: { sceneCount: 3, entityCount: 1, bytes: 4096 },
      compacted: true,
      dbFileBytesBefore: 10_000,
      dbFileBytesAfter: 5_000,
    };
    invokeMock.mockResolvedValue(outcome);

    await expect(runHistoryCleanup(30)).resolves.toEqual(outcome);
    expect(invokeMock).toHaveBeenCalledWith("run_history_cleanup", { olderThanDays: 30 });
  });
});
