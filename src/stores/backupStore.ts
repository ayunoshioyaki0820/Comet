import { create } from "zustand";
import { cancelRestore, createBackup, getRestorePending, listBackups, prepareRestore } from "../lib/api/backup";
import { toErrorMessage } from "../lib/api/errors";
import { formatBytes } from "../lib/backup/format";
import { flushAllAutosavers } from "../lib/editor/autosave";
import type { BackupInfo } from "../types/backup";

interface BackupState {
  /** backups/ にある自動バックアップ（新しい順） */
  backups: BackupInfo[];
  /** 復元が予約されているか（次回起動時に反映される） */
  pending: boolean;
  /** 実行中は二重に実行しない */
  busy: boolean;
  error: string | null;
  notice: string | null;

  /** 一覧と予約状態を取得し直す。 */
  refresh: () => Promise<void>;
  /** 手動バックアップ。未保存の本文を先に保存し、保存できなければ中止する。成功したら true。 */
  create: (path: string) => Promise<boolean>;
  /** 復元を予約する（今のデータはまだ変わらない）。成功したら true。 */
  prepare: (path: string) => Promise<boolean>;
  /** 復元の予約を取り消す。成功したら true。 */
  cancel: () => Promise<boolean>;
  clearMessages: () => void;
}

export const useBackupStore = create<BackupState>((set, get) => {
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
    backups: [],
    pending: false,
    busy: false,
    error: null,
    notice: null,

    async refresh() {
      try {
        const [backups, pending] = await Promise.all([listBackups(), getRestorePending()]);
        set({ backups, pending });
      } catch (e) {
        set({ error: toErrorMessage(e) });
      }
    },

    create(path) {
      return run(async () => {
        const saved = await flushAllAutosavers();
        if (!saved) {
          throw new Error("本文の保存に失敗しているため、バックアップを中止しました。");
        }
        const size = await createBackup(path);
        set({ notice: `バックアップを作成しました（${formatBytes(size)}）：${path}` });
      });
    },

    prepare(path) {
      return run(async () => {
        await prepareRestore(path);
        set({
          pending: true,
          notice: "復元を予約しました。Cometを終了すると、次回の起動時に復元されます。",
        });
      });
    },

    cancel() {
      return run(async () => {
        await cancelRestore();
        set({ pending: false, notice: "復元の予約を取り消しました。" });
      });
    },

    clearMessages: () => set({ error: null, notice: null }),
  };
});
