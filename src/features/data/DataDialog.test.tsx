// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: vi.fn(), open: vi.fn(), save: vi.fn() }));
vi.mock("../../lib/api/backup", () => ({
  createBackup: vi.fn(),
  listBackups: vi.fn(),
  prepareRestore: vi.fn(),
  getRestorePending: vi.fn(),
  cancelRestore: vi.fn(),
}));
vi.mock("../../lib/api/storage", () => ({
  getStorageUsage: vi.fn(),
  previewHistoryCleanup: vi.fn(),
  runHistoryCleanup: vi.fn(),
}));
vi.mock("../../lib/editor/autosave", () => ({ flushAllAutosavers: vi.fn() }));
vi.mock("./quitApp", () => ({ quitApp: vi.fn() }));

import { ask, open, save } from "@tauri-apps/plugin-dialog";
import { cancelRestore, createBackup, getRestorePending, listBackups, prepareRestore } from "../../lib/api/backup";
import { getStorageUsage } from "../../lib/api/storage";
import { flushAllAutosavers } from "../../lib/editor/autosave";
import { useBackupStore } from "../../stores/backupStore";
import { useStorageStore } from "../../stores/storageStore";
import type { BackupInfo } from "../../types/backup";
import { buttonByText, buttonsByText, cleanup, click, pressKey, render, settle } from "../../test/dom";
import { DataDialog } from "./DataDialog";
import { quitApp } from "./quitApp";

const askMock = vi.mocked(ask);
const openMock = vi.mocked(open);
const saveMock = vi.mocked(save);
const createMock = vi.mocked(createBackup);
const listMock = vi.mocked(listBackups);
const prepareMock = vi.mocked(prepareRestore);
const pendingMock = vi.mocked(getRestorePending);
const cancelMock = vi.mocked(cancelRestore);
const flushMock = vi.mocked(flushAllAutosavers);
const quitMock = vi.mocked(quitApp);
const storageUsageMock = vi.mocked(getStorageUsage);

const STARTUP_PATH = "C:\\data\\backups\\startup-20261208-031500.cometbak";

function backup(over: Partial<BackupInfo> = {}): BackupInfo {
  return {
    path: STARTUP_PATH,
    fileName: "startup-20261208-031500.cometbak",
    kind: "startup",
    createdAt: new Date(2026, 11, 8, 3, 15).getTime(),
    sizeBytes: 2048,
    ...over,
  };
}

async function mountDialog() {
  const onClose = vi.fn();
  const rendered = await render(<DataDialog onClose={onClose} />);
  await settle();
  return { onClose, ...rendered };
}

describe("DataDialog", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    flushMock.mockResolvedValue(true);
    listMock.mockResolvedValue([]);
    pendingMock.mockResolvedValue(false);
    // DataDialog は HistoryStorageSection を含む。本物の invoke を呼ばないよう、空の容量を返させる
    storageUsageMock.mockResolvedValue({
      history: { sceneSnapshots: [], entitySnapshots: [], ideaEventCount: 0 },
      dbFileBytes: 0,
    });
    useBackupStore.setState({ backups: [], pending: false, busy: false, error: null, notice: null });
    useStorageStore.setState({ usage: null, preview: null, previewDays: null, busy: false, error: null, notice: null });
  });

  afterEach(() => {
    cleanup();
  });

  it("自動バックアップを、種類・日時・サイズつきで一覧する", async () => {
    listMock.mockResolvedValue([
      backup(),
      backup({
        path: "C:\\data\\backups\\before-migration-20261201-000000.cometbak",
        kind: "before-migration",
        createdAt: new Date(2026, 11, 1, 0, 0).getTime(),
        sizeBytes: 5 * 1024 * 1024,
      }),
    ]);

    const { container } = await mountDialog();

    const text = container.textContent ?? "";
    expect(text).toContain("起動時");
    expect(text).toContain("2026/12/08 03:15");
    expect(text).toContain("2.0 KB");
    expect(text).toContain("更新前");
    expect(text).toContain("5.0 MB");
    expect(buttonsByText(container, "ここから復元")).toHaveLength(2);
  });

  it("自動バックアップが無いときは、その旨を表示する", async () => {
    const { container } = await mountDialog();

    expect(container.textContent).toContain("自動バックアップはまだありません");
    expect(buttonsByText(container, "ここから復元")).toHaveLength(0);
  });

  it("復元が予約されていると、帯が出て、取り消せる", async () => {
    pendingMock.mockResolvedValue(true);
    cancelMock.mockResolvedValue(undefined);
    const { container } = await mountDialog();

    expect(container.querySelector('[role="status"]')?.textContent).toContain("復元が予約されています");

    await click(buttonByText(container, "予約を取り消す"));
    await settle();

    expect(cancelMock).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain("復元が予約されています");
    expect(container.textContent).toContain("復元の予約を取り消しました");
  });

  it("「ここから復元」: 確認して予約し、「あとで」を選ぶと終了しない", async () => {
    listMock.mockResolvedValue([backup()]);
    prepareMock.mockResolvedValue(undefined);
    askMock.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const { container } = await mountDialog();

    await click(buttonByText(container, "ここから復元"));
    await settle();

    expect(askMock).toHaveBeenNthCalledWith(
      1,
      expect.stringContaining("このバックアップから復元しますか？"),
      expect.objectContaining({ okLabel: "復元を予約" }),
    );
    expect(prepareMock).toHaveBeenCalledWith(STARTUP_PATH);
    expect(askMock).toHaveBeenCalledTimes(2);
    expect(quitMock).not.toHaveBeenCalled();
    expect(container.textContent).toContain("復元が予約されています");
  });

  it("予約のあと「今すぐ終了」を選ぶと、アプリを終了する", async () => {
    listMock.mockResolvedValue([backup()]);
    prepareMock.mockResolvedValue(undefined);
    quitMock.mockResolvedValue(true);
    askMock.mockResolvedValueOnce(true).mockResolvedValueOnce(true);
    const { container } = await mountDialog();

    await click(buttonByText(container, "ここから復元"));
    await settle();

    expect(quitMock).toHaveBeenCalledTimes(1);
  });

  it("確認でキャンセルすると、予約しない", async () => {
    listMock.mockResolvedValue([backup()]);
    askMock.mockResolvedValue(false);
    const { container } = await mountDialog();

    await click(buttonByText(container, "ここから復元"));
    await settle();

    expect(prepareMock).not.toHaveBeenCalled();
    expect(askMock).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain("復元が予約されています");
  });

  it("予約に失敗すると、理由を表示して、予約中にはならない", async () => {
    listMock.mockResolvedValue([backup()]);
    askMock.mockResolvedValue(true);
    prepareMock.mockRejectedValue("このファイルは、Cometのバックアップではありません。");
    const { container } = await mountDialog();

    await click(buttonByText(container, "ここから復元"));
    await settle();

    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Cometのバックアップではありません");
    expect(container.textContent).not.toContain("復元が予約されています");
    expect(askMock).toHaveBeenCalledTimes(1); // 終了の確認は出ない
  });

  it("「ファイルを選んで復元」: 選んだファイルで確認する。選ばなければ何もしない", async () => {
    openMock.mockResolvedValueOnce(null as never);
    const { container } = await mountDialog();

    await click(buttonByText(container, "ファイルを選んで復元"));
    await settle();
    expect(askMock).not.toHaveBeenCalled();

    openMock.mockResolvedValueOnce("D:\\backup\\mine.cometbak" as never);
    askMock.mockResolvedValue(false);
    await click(buttonByText(container, "ファイルを選んで復元"));
    await settle();

    expect(askMock).toHaveBeenCalledWith(
      expect.stringContaining("D:\\backup\\mine.cometbak"),
      expect.objectContaining({ okLabel: "復元を予約" }),
    );
    expect(prepareMock).not.toHaveBeenCalled();
  });

  it("「バックアップを作成」: 保存先を選ぶと作成し、サイズを通知する", async () => {
    saveMock.mockResolvedValue("D:\\backup\\a.cometbak");
    createMock.mockResolvedValue(4096);
    const { container } = await mountDialog();

    await click(buttonByText(container, "バックアップを作成…"));
    await settle();

    expect(saveMock).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultPath: expect.stringMatching(/^comet-\d{8}-\d{6}\.cometbak$/),
        filters: [{ name: "Comet バックアップ", extensions: ["cometbak"] }],
      }),
    );
    expect(flushMock).toHaveBeenCalledTimes(1);
    expect(createMock).toHaveBeenCalledWith("D:\\backup\\a.cometbak");
    expect(container.textContent).toContain("バックアップを作成しました（4.0 KB）");
  });

  it("保存先を選ばなければ、作成しない", async () => {
    saveMock.mockResolvedValue(null);
    const { container } = await mountDialog();

    await click(buttonByText(container, "バックアップを作成…"));
    await settle();

    expect(createMock).not.toHaveBeenCalled();
  });

  it("処理中は、操作のボタンを押せない", async () => {
    listMock.mockResolvedValue([backup()]);
    useBackupStore.setState({ busy: true });
    const { container } = await mountDialog();

    // 処理中は、作成ボタンの表示が「処理中…」になる
    for (const label of ["処理中", "ファイルを選んで復元", "ここから復元"]) {
      expect(buttonByText(container, label)?.disabled, label).toBe(true);
    }
  });

  it("Escキーと背景のクリックで閉じるが、ダイアログ内のクリックでは閉じない", async () => {
    const { container, onClose } = await mountDialog();

    await click(container.querySelector('[role="dialog"]'));
    expect(onClose).not.toHaveBeenCalled();

    await click(container.firstElementChild); // 背景
    expect(onClose).toHaveBeenCalledTimes(1);

    await pressKey("Escape");
    expect(onClose).toHaveBeenCalledTimes(2);

    await pressKey("a");
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
