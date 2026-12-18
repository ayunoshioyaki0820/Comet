import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/api/backup", () => ({
  createBackup: vi.fn(),
  listBackups: vi.fn(),
  prepareRestore: vi.fn(),
  getRestorePending: vi.fn(),
  cancelRestore: vi.fn(),
}));
vi.mock("../lib/editor/autosave", () => ({
  flushAllAutosavers: vi.fn(),
}));

import { cancelRestore, createBackup, getRestorePending, listBackups, prepareRestore } from "../lib/api/backup";
import { flushAllAutosavers } from "../lib/editor/autosave";
import type { BackupInfo } from "../types/backup";
import { useBackupStore } from "./backupStore";

const createMock = vi.mocked(createBackup);
const listMock = vi.mocked(listBackups);
const prepareMock = vi.mocked(prepareRestore);
const pendingMock = vi.mocked(getRestorePending);
const cancelMock = vi.mocked(cancelRestore);
const flushMock = vi.mocked(flushAllAutosavers);

const info: BackupInfo = {
  path: "C:\\data\\backups\\startup-20261208-031500.cometbak",
  fileName: "startup-20261208-031500.cometbak",
  kind: "startup",
  createdAt: 1,
  sizeBytes: 2048,
};

describe("backupStore", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    flushMock.mockResolvedValue(true);
    useBackupStore.setState({ backups: [], pending: false, busy: false, error: null, notice: null });
  });

  it("refresh: 一覧と予約状態を反映する", async () => {
    listMock.mockResolvedValue([info]);
    pendingMock.mockResolvedValue(true);

    await useBackupStore.getState().refresh();

    const state = useBackupStore.getState();
    expect(state.backups).toEqual([info]);
    expect(state.pending).toBe(true);
    expect(state.error).toBeNull();
  });

  it("refresh: 失敗時は error にメッセージが入り、前の一覧は残る", async () => {
    useBackupStore.setState({ backups: [info] });
    listMock.mockRejectedValue("一覧を取得できません");
    pendingMock.mockResolvedValue(false);

    await useBackupStore.getState().refresh();

    const state = useBackupStore.getState();
    expect(state.error).toBe("一覧を取得できません");
    expect(state.backups).toEqual([info]);
  });

  it("create: 本文を保存してからバックアップし、サイズ付きの通知を出す", async () => {
    createMock.mockResolvedValue(1536);

    await expect(useBackupStore.getState().create("C:\\b\\a.cometbak")).resolves.toBe(true);

    expect(flushMock).toHaveBeenCalledTimes(1);
    expect(createMock).toHaveBeenCalledWith("C:\\b\\a.cometbak");
    const state = useBackupStore.getState();
    expect(state.notice).toBe("バックアップを作成しました（1.5 KB）：C:\\b\\a.cometbak");
    expect(state.error).toBeNull();
    expect(state.busy).toBe(false);
  });

  it("create: 本文を保存できなければ、バックアップせずに中止する", async () => {
    flushMock.mockResolvedValue(false);

    await expect(useBackupStore.getState().create("C:\\b\\a.cometbak")).resolves.toBe(false);

    expect(createMock).not.toHaveBeenCalled();
    const state = useBackupStore.getState();
    expect(state.error).toContain("保存に失敗");
    expect(state.notice).toBeNull();
    expect(state.busy).toBe(false);
  });

  it("create: Rust側の失敗は error になり、busy が戻る", async () => {
    createMock.mockRejectedValue("バックアップファイルの拡張子は .cometbak です。");

    await expect(useBackupStore.getState().create("C:\\b\\a.txt")).resolves.toBe(false);

    const state = useBackupStore.getState();
    expect(state.error).toBe("バックアップファイルの拡張子は .cometbak です。");
    expect(state.busy).toBe(false);
  });

  it("実行中は、二重に実行しない", async () => {
    let finish: (size: number) => void = () => {};
    createMock.mockReturnValue(
      new Promise<number>((resolve) => {
        finish = resolve;
      }),
    );

    const first = useBackupStore.getState().create("C:\\b\\a.cometbak");
    await vi.waitFor(() => expect(createMock).toHaveBeenCalledTimes(1));
    expect(useBackupStore.getState().busy).toBe(true);

    await expect(useBackupStore.getState().create("C:\\b\\b.cometbak")).resolves.toBe(false);
    await expect(useBackupStore.getState().prepare("C:\\b\\c.cometbak")).resolves.toBe(false);
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(prepareMock).not.toHaveBeenCalled();

    finish(10);
    await expect(first).resolves.toBe(true);
    expect(useBackupStore.getState().busy).toBe(false);
  });

  it("prepare: 成功すると予約中になり、通知を出す", async () => {
    prepareMock.mockResolvedValue(undefined);

    await expect(useBackupStore.getState().prepare(info.path)).resolves.toBe(true);

    expect(prepareMock).toHaveBeenCalledWith(info.path);
    const state = useBackupStore.getState();
    expect(state.pending).toBe(true);
    expect(state.notice).toContain("次回の起動時に復元されます");
  });

  it("prepare: 失敗時は予約中にならず、error になる", async () => {
    prepareMock.mockRejectedValue("このファイルは、Cometのバックアップではありません。");

    await expect(useBackupStore.getState().prepare("C:\\b\\x.cometbak")).resolves.toBe(false);

    const state = useBackupStore.getState();
    expect(state.pending).toBe(false);
    expect(state.error).toBe("このファイルは、Cometのバックアップではありません。");
  });

  it("cancel: 予約を取り消す。失敗したら予約中のまま", async () => {
    useBackupStore.setState({ pending: true });
    cancelMock.mockRejectedValueOnce("取り消せません");
    await expect(useBackupStore.getState().cancel()).resolves.toBe(false);
    expect(useBackupStore.getState().pending).toBe(true);
    expect(useBackupStore.getState().error).toBe("取り消せません");

    cancelMock.mockResolvedValue(undefined);
    await expect(useBackupStore.getState().cancel()).resolves.toBe(true);
    expect(useBackupStore.getState().pending).toBe(false);
    expect(useBackupStore.getState().error).toBeNull();
  });

  it("clearMessages: 通知とエラーを消す", () => {
    useBackupStore.setState({ error: "e", notice: "n" });
    useBackupStore.getState().clearMessages();
    expect(useBackupStore.getState().error).toBeNull();
    expect(useBackupStore.getState().notice).toBeNull();
  });
});
