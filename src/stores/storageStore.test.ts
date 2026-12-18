import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/api/storage", () => ({
  getStorageUsage: vi.fn(),
  previewHistoryCleanup: vi.fn(),
  runHistoryCleanup: vi.fn(),
}));

import { getStorageUsage, previewHistoryCleanup, runHistoryCleanup } from "../lib/api/storage";
import type { CleanupOutcome, StorageUsage } from "../types/storage";
import { useStorageStore } from "./storageStore";

const usageMock = vi.mocked(getStorageUsage);
const previewMock = vi.mocked(previewHistoryCleanup);
const runMock = vi.mocked(runHistoryCleanup);

const usage = (dbFileBytes: number): StorageUsage => ({
  history: {
    sceneSnapshots: [
      { kind: "auto", count: 2, bytes: 200 },
      { kind: "manual", count: 1, bytes: 50 },
      { kind: "before_restore", count: 0, bytes: 0 },
    ],
    entitySnapshots: [
      { kind: "auto", count: 0, bytes: 0 },
      { kind: "manual", count: 0, bytes: 0 },
      { kind: "before_restore", count: 0, bytes: 0 },
    ],
    ideaEventCount: 3,
  },
  dbFileBytes,
});

const outcome = (over: Partial<CleanupOutcome> = {}): CleanupOutcome => ({
  deleted: { sceneCount: 2, entityCount: 0, bytes: 2048 },
  compacted: true,
  dbFileBytesBefore: 10_000,
  dbFileBytesAfter: 6_000,
  ...over,
});

describe("storageStore", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useStorageStore.setState({ usage: null, preview: null, previewDays: null, busy: false, error: null, notice: null });
  });

  it("refresh: 容量を反映する。失敗したら error にして、前の表示は残す", async () => {
    usageMock.mockResolvedValueOnce(usage(1000));
    await useStorageStore.getState().refresh();
    expect(useStorageStore.getState().usage?.dbFileBytes).toBe(1000);

    usageMock.mockRejectedValueOnce("取得できません");
    await useStorageStore.getState().refresh();
    expect(useStorageStore.getState().error).toBe("取得できません");
    expect(useStorageStore.getState().usage?.dbFileBytes).toBe(1000);
  });

  it("previewCleanup: 日数つきで調べ、結果を確認した日数とセットで持つ。消さない", async () => {
    previewMock.mockResolvedValue({ sceneCount: 4, entityCount: 1, bytes: 4096 });

    await expect(useStorageStore.getState().previewCleanup(90)).resolves.toBe(true);

    expect(previewMock).toHaveBeenCalledWith(90);
    expect(runMock).not.toHaveBeenCalled();
    const state = useStorageStore.getState();
    expect(state.preview).toEqual({ sceneCount: 4, entityCount: 1, bytes: 4096 });
    expect(state.previewDays).toBe(90);
    expect(state.busy).toBe(false);
  });

  it("previewCleanup: 失敗したら error になり、確認の結果は残らない", async () => {
    previewMock.mockRejectedValue("日数は1〜3650の範囲で指定してください。");

    await expect(useStorageStore.getState().previewCleanup(0)).resolves.toBe(false);

    const state = useStorageStore.getState();
    expect(state.error).toBe("日数は1〜3650の範囲で指定してください。");
    expect(state.preview).toBeNull();
  });

  it("runCleanup: 実行して結果を通知し、確認の結果を破棄し、容量を取り直す", async () => {
    useStorageStore.setState({ preview: { sceneCount: 2, entityCount: 0, bytes: 2048 }, previewDays: 90 });
    runMock.mockResolvedValue(outcome());
    usageMock.mockResolvedValue(usage(6000));

    await expect(useStorageStore.getState().runCleanup(90)).resolves.toBe(true);

    expect(runMock).toHaveBeenCalledWith(90);
    const state = useStorageStore.getState();
    expect(state.notice).toContain("自動履歴 2件");
    expect(state.notice).toContain("縮めました");
    expect(state.preview).toBeNull();
    expect(state.previewDays).toBeNull();
    expect(state.usage?.dbFileBytes).toBe(6000);
    expect(state.busy).toBe(false);
  });

  it("runCleanup: 容量を取り直せなくても、整理の成功として扱う", async () => {
    runMock.mockResolvedValue(outcome());
    usageMock.mockRejectedValue("取得できません");

    await expect(useStorageStore.getState().runCleanup(90)).resolves.toBe(true);

    const state = useStorageStore.getState();
    expect(state.error).toBeNull();
    expect(state.notice).toContain("削除しました");
  });

  it("runCleanup: 失敗したら error になり、確認の結果は残る（もう一度試せる）", async () => {
    useStorageStore.setState({ preview: { sceneCount: 2, entityCount: 0, bytes: 2048 }, previewDays: 90 });
    runMock.mockRejectedValue("他の処理がデータを使用中です。少し待ってから、もう一度お試しください。");

    await expect(useStorageStore.getState().runCleanup(90)).resolves.toBe(false);

    const state = useStorageStore.getState();
    expect(state.error).toContain("使用中");
    expect(state.notice).toBeNull();
    expect(state.preview).not.toBeNull();
    expect(state.busy).toBe(false);
  });

  it("実行中は、二重に実行しない", async () => {
    let finish: (value: CleanupOutcome) => void = () => {};
    runMock.mockReturnValue(
      new Promise<CleanupOutcome>((resolve) => {
        finish = resolve;
      }),
    );
    usageMock.mockResolvedValue(usage(1));

    const first = useStorageStore.getState().runCleanup(90);
    await vi.waitFor(() => expect(runMock).toHaveBeenCalledTimes(1));
    expect(useStorageStore.getState().busy).toBe(true);

    await expect(useStorageStore.getState().runCleanup(90)).resolves.toBe(false);
    await expect(useStorageStore.getState().previewCleanup(90)).resolves.toBe(false);
    expect(runMock).toHaveBeenCalledTimes(1);
    expect(previewMock).not.toHaveBeenCalled();

    finish(outcome());
    await expect(first).resolves.toBe(true);
  });

  it("clearPreview と clearMessages", () => {
    useStorageStore.setState({
      preview: { sceneCount: 1, entityCount: 0, bytes: 1 },
      previewDays: 30,
      error: "e",
      notice: "n",
    });

    useStorageStore.getState().clearPreview();
    expect(useStorageStore.getState().preview).toBeNull();
    expect(useStorageStore.getState().previewDays).toBeNull();
    expect(useStorageStore.getState().error).toBe("e");

    useStorageStore.getState().clearMessages();
    expect(useStorageStore.getState().error).toBeNull();
    expect(useStorageStore.getState().notice).toBeNull();
  });
});
