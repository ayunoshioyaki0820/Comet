import { create } from "zustand";
import { getStorageUsage, previewHistoryCleanup, runHistoryCleanup } from "../lib/api/storage";
import { toErrorMessage } from "../lib/api/errors";
import { describeCleanupOutcome } from "../lib/backup/format";
import type { CleanupSummary, StorageUsage } from "../types/storage";

interface StorageState {
  /** 履歴の容量とデータファイルのサイズ（取得前は null） */
  usage: StorageUsage | null;
  /** 「対象を確認」の結果。確認した日数とセットで持つ（日数を変えたら破棄する） */
  preview: CleanupSummary | null;
  previewDays: number | null;
  /** 実行中は二重に実行しない */
  busy: boolean;
  error: string | null;
  notice: string | null;

  refresh: () => Promise<void>;
  /** 古い自動履歴を整理すると消える件数と容量を調べる（消さない）。成功したら true。 */
  previewCleanup: (olderThanDays: number) => Promise<boolean>;
  /** 古い自動履歴を整理する。成功したら true。 */
  runCleanup: (olderThanDays: number) => Promise<boolean>;
  clearPreview: () => void;
  clearMessages: () => void;
}

export const useStorageStore = create<StorageState>((set, get) => {
  /** busy を立てて処理を実行する。実行中なら何もせず false。 */
  async function run(task: () => Promise<void>): Promise<boolean> {
    if (get().busy) return false;
    set({ busy: true, error: null, notice: null });
    try {
      await task();
      return true;
    } catch (e) {
      set({ error: toErrorMessage(e) });
      return false;
    } finally {
      set({ busy: false });
    }
  }

  return {
    usage: null,
    preview: null,
    previewDays: null,
    busy: false,
    error: null,
    notice: null,

    async refresh() {
      try {
        set({ usage: await getStorageUsage() });
      } catch (e) {
        set({ error: toErrorMessage(e) });
      }
    },

    previewCleanup(olderThanDays) {
      return run(async () => {
        const preview = await previewHistoryCleanup(olderThanDays);
        set({ preview, previewDays: olderThanDays });
      });
    },

    runCleanup(olderThanDays) {
      return run(async () => {
        const outcome = await runHistoryCleanup(olderThanDays);
        set({ preview: null, previewDays: null, notice: describeCleanupOutcome(outcome) });
        // 整理は完了している。容量の表示を取り直せなくても、整理の結果は失敗にしない
        try {
          set({ usage: await getStorageUsage() });
        } catch {
          // 次に開いたときに、取り直される
        }
      });
    },

    clearPreview: () => set({ preview: null, previewDays: null }),
    clearMessages: () => set({ error: null, notice: null }),
  };
});
