// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: vi.fn(), open: vi.fn(), save: vi.fn() }));
vi.mock("../../lib/api/storage", () => ({
  getStorageUsage: vi.fn(),
  previewHistoryCleanup: vi.fn(),
  runHistoryCleanup: vi.fn(),
}));

import { ask } from "@tauri-apps/plugin-dialog";
import { getStorageUsage, previewHistoryCleanup, runHistoryCleanup } from "../../lib/api/storage";
import { useStorageStore } from "../../stores/storageStore";
import type { CleanupOutcome, CleanupSummary, StorageUsage } from "../../types/storage";
import { buttonByText, buttonsByText, cleanup, click, render, selectOption, settle } from "../../test/dom";
import { HistoryStorageSection } from "./HistoryStorageSection";

const askMock = vi.mocked(ask);
const usageMock = vi.mocked(getStorageUsage);
const previewMock = vi.mocked(previewHistoryCleanup);
const runMock = vi.mocked(runHistoryCleanup);

const MB = 1024 * 1024;

function usage(over: Partial<StorageUsage> = {}): StorageUsage {
  return {
    history: {
      sceneSnapshots: [
        { kind: "auto", count: 3, bytes: 1536 },
        { kind: "manual", count: 1, bytes: 2048 },
      ],
      entitySnapshots: [{ kind: "auto", count: 2, bytes: 512 }],
      ideaEventCount: 4,
    },
    dbFileBytes: 5 * MB,
    ...over,
  };
}

function summary(over: Partial<CleanupSummary> = {}): CleanupSummary {
  return { sceneCount: 3, entityCount: 2, bytes: 1200, ...over };
}

function outcome(over: Partial<CleanupOutcome> = {}): CleanupOutcome {
  return {
    deleted: summary(),
    compacted: true,
    dbFileBytesBefore: 5 * MB,
    dbFileBytesAfter: 3 * MB,
    ...over,
  };
}

async function mountSection() {
  const rendered = await render(<HistoryStorageSection />);
  await settle();
  return rendered;
}

function daysSelect(container: HTMLElement): HTMLSelectElement {
  const select = container.querySelector<HTMLSelectElement>('select[aria-label="整理する期間"]');
  if (!select) throw new Error("期間の選択が見つかりません");
  return select;
}

describe("HistoryStorageSection", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    usageMock.mockResolvedValue(usage());
    useStorageStore.setState({ usage: null, preview: null, previewDays: null, busy: false, error: null, notice: null });
  });

  afterEach(() => {
    cleanup();
  });

  it("履歴の容量を、種類ごとの件数・サイズと、データファイル全体のサイズで表示する", async () => {
    const { container } = await mountSection();

    const text = container.textContent ?? "";
    expect(text).toContain("自動 3件・1.5 KB");
    expect(text).toContain("手動 1件・2.0 KB");
    expect(text).toContain("自動 2件・512 B");
    // 履歴の合計 = 1536 + 2048 + 512 = 4096 バイト
    expect(text).toContain("履歴 4.0 KB");
    expect(text).toContain("データファイル全体：5.0 MB");
    expect(usageMock).toHaveBeenCalledTimes(1);
  });

  it("容量を取得できないときは、理由を表示する", async () => {
    usageMock.mockRejectedValue("データを読み込めませんでした。");
    const { container } = await mountSection();

    expect(container.querySelector('[role="alert"]')?.textContent).toContain("データを読み込めませんでした");
  });

  it("「対象を確認」: 既定の90日で調べ、件数と容量を表示する（まだ消さない）", async () => {
    previewMock.mockResolvedValue(summary());
    const { container } = await mountSection();

    expect(daysSelect(container).value).toBe("90");
    await click(buttonByText(container, "対象を確認"));
    await settle();

    expect(previewMock).toHaveBeenCalledWith(90);
    const text = container.textContent ?? "";
    expect(text).toContain("90日より古い自動履歴が 5件");
    expect(text).toContain("シーン 3・設定 2");
    expect(text).toContain("約1.2 KB");
    expect(buttonsByText(container, "整理する")).toHaveLength(1);
    expect(runMock).not.toHaveBeenCalled();
    expect(askMock).not.toHaveBeenCalled();
  });

  it("対象が0件なら、その旨を表示し、「整理する」は出さない", async () => {
    previewMock.mockResolvedValue(summary({ sceneCount: 0, entityCount: 0, bytes: 0 }));
    const { container } = await mountSection();

    await click(buttonByText(container, "対象を確認"));
    await settle();

    expect(container.textContent).toContain("整理の対象になる自動履歴はありません。");
    expect(buttonsByText(container, "整理する")).toHaveLength(0);
  });

  it("期間を変えると、前の確認結果は消える（確認し直さないと整理できない）", async () => {
    previewMock.mockResolvedValue(summary());
    const { container } = await mountSection();

    await click(buttonByText(container, "対象を確認"));
    await settle();
    expect(buttonsByText(container, "整理する")).toHaveLength(1);

    await selectOption(daysSelect(container), "30");
    await settle();

    expect(daysSelect(container).value).toBe("30");
    expect(container.textContent).not.toContain("より古い自動履歴が");
    expect(buttonsByText(container, "整理する")).toHaveLength(0);

    previewMock.mockResolvedValue(summary({ sceneCount: 7, entityCount: 0 }));
    await click(buttonByText(container, "対象を確認"));
    await settle();

    expect(previewMock).toHaveBeenLastCalledWith(30);
    expect(container.textContent).toContain("30日より古い自動履歴が 7件");
  });

  it("確認ダイアログで承認すると、整理を実行し、結果を通知して、容量を取り直す", async () => {
    previewMock.mockResolvedValue(summary());
    runMock.mockResolvedValue(outcome());
    askMock.mockResolvedValue(true);
    const { container } = await mountSection();

    // 整理後の容量（データファイルは 3 MB）
    usageMock.mockResolvedValue(usage({ dbFileBytes: 3 * MB }));

    await click(buttonByText(container, "対象を確認"));
    await settle();
    await click(buttonByText(container, "整理する"));
    await settle();

    expect(askMock).toHaveBeenCalledTimes(1);
    expect(askMock).toHaveBeenCalledWith(
      expect.stringContaining("90日より古い自動履歴を 5件"),
      expect.objectContaining({ okLabel: "整理する" }),
    );
    expect(runMock).toHaveBeenCalledWith(90);

    const text = container.textContent ?? "";
    expect(text).toContain("自動履歴 5件（約1.2 KB）を削除しました。");
    expect(text).toContain("5.0 MB → 3.0 MB");
    expect(usageMock).toHaveBeenCalledTimes(2); // 表示時 + 整理後の取り直し
    expect(text).toContain("データファイル全体：3.0 MB");
    // 整理が済んだので、確認結果は使い終わり
    expect(buttonsByText(container, "整理する")).toHaveLength(0);
  });

  it("確認ダイアログの説明に、残るものと、元に戻せないことを書く", async () => {
    previewMock.mockResolvedValue(summary());
    askMock.mockResolvedValue(false);
    const { container } = await mountSection();

    await click(buttonByText(container, "対象を確認"));
    await settle();
    await click(buttonByText(container, "整理する"));
    await settle();

    const message = String(askMock.mock.calls[0]?.[0]);
    expect(message).toContain("手動の履歴");
    expect(message).toContain("復元前の履歴");
    expect(message).toContain("最新の自動履歴1件");
    expect(message).toContain("元に戻せません");
  });

  it("確認ダイアログでキャンセルすると、整理を実行しない", async () => {
    previewMock.mockResolvedValue(summary());
    askMock.mockResolvedValue(false);
    const { container } = await mountSection();

    await click(buttonByText(container, "対象を確認"));
    await settle();
    await click(buttonByText(container, "整理する"));
    await settle();

    expect(askMock).toHaveBeenCalledTimes(1);
    expect(runMock).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain("削除しました");
    expect(usageMock).toHaveBeenCalledTimes(1);
    // 確認結果は残るので、あらためて整理できる
    expect(buttonsByText(container, "整理する")).toHaveLength(1);
  });

  it("データファイルを縮められなかったときも、削除は完了として通知する", async () => {
    previewMock.mockResolvedValue(summary());
    runMock.mockResolvedValue(outcome({ compacted: false, dbFileBytesAfter: 5 * MB }));
    askMock.mockResolvedValue(true);
    const { container } = await mountSection();

    await click(buttonByText(container, "対象を確認"));
    await settle();
    await click(buttonByText(container, "整理する"));
    await settle();

    const text = container.textContent ?? "";
    expect(text).toContain("自動履歴 5件（約1.2 KB）を削除しました。");
    expect(text).toContain("データファイルの縮小はできませんでした（削除は完了しています）。");
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("確認に失敗すると、理由を表示し、整理には進めない", async () => {
    previewMock.mockRejectedValue("整理する期間は、1〜3650日で指定してください。");
    const { container } = await mountSection();

    await click(buttonByText(container, "対象を確認"));
    await settle();

    expect(container.querySelector('[role="alert"]')?.textContent).toContain("1〜3650日");
    expect(buttonsByText(container, "整理する")).toHaveLength(0);
  });

  it("整理の実行に失敗すると、理由を表示し、成功の通知は出さない", async () => {
    previewMock.mockResolvedValue(summary());
    runMock.mockRejectedValue("他の処理がデータを使用中です。しばらくしてから、もう一度お試しください。");
    askMock.mockResolvedValue(true);
    const { container } = await mountSection();

    await click(buttonByText(container, "対象を確認"));
    await settle();
    await click(buttonByText(container, "整理する"));
    await settle();

    expect(container.querySelector('[role="alert"]')?.textContent).toContain("他の処理がデータを使用中です");
    expect(container.textContent).not.toContain("削除しました");
    expect(usageMock).toHaveBeenCalledTimes(1);
  });

  it("処理中は、期間の選択と操作のボタンを押せず、処理中の表示が出る", async () => {
    useStorageStore.setState({ busy: true, preview: summary(), previewDays: 90 });
    const { container } = await mountSection();

    expect(daysSelect(container).disabled).toBe(true);
    expect(buttonByText(container, "対象を確認")?.disabled).toBe(true);
    expect(buttonByText(container, "整理する")?.disabled).toBe(true);
    expect(container.textContent).toContain("処理中です");
  });

  it("閉じる（表示をやめる）と、確認結果と通知は破棄される", async () => {
    previewMock.mockResolvedValue(summary());
    const { container, unmount } = await mountSection();

    await click(buttonByText(container, "対象を確認"));
    await settle();
    expect(useStorageStore.getState().preview).not.toBeNull();

    unmount();

    expect(useStorageStore.getState().preview).toBeNull();
    expect(useStorageStore.getState().previewDays).toBeNull();
  });
});
