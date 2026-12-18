import { ask, open, save } from "@tauri-apps/plugin-dialog";
import { useEffect } from "react";
import { backupKindLabel, defaultBackupFileName, formatBytes, formatDateTime } from "../../lib/backup/format";
import { useBackupStore } from "../../stores/backupStore";
import { confirmDanger } from "../story/ui";
import { HistoryStorageSection } from "./HistoryStorageSection";
import { quitApp } from "./quitApp";

const FILE_FILTERS = [{ name: "Comet バックアップ", extensions: ["cometbak"] }];

const buttonClass =
  "rounded border border-current/30 px-3 py-1 text-xs hover:bg-current/10 disabled:opacity-40 disabled:hover:bg-transparent";

/** 復元の確認 → 予約 → 終了の確認。復元は次回起動時に行われ、今のデータはまだ変わらない。 */
async function startRestore(path: string, description: string): Promise<void> {
  const confirmed = await confirmDanger(
    `このバックアップから復元しますか？\n\n${description}\n\n` +
      "・復元は、Cometを終了して、次に起動したときに行われます。\n" +
      "・予約したあとに書いた内容は、復元で置き換わります。\n" +
      "・復元前のデータは、自動で保管されます（「復元前」の自動バックアップ）。",
    "復元を予約",
  );
  if (!confirmed) return;

  const prepared = await useBackupStore.getState().prepare(path);
  if (!prepared) return;

  const quitNow = await ask(
    "復元を予約しました。Cometを終了すると、次回の起動時に復元されます。\n今すぐ終了しますか？",
    { title: "Comet", kind: "warning", okLabel: "今すぐ終了", cancelLabel: "あとで" },
  );
  if (quitNow) await quitApp();
}

async function createBackupWithDialog(): Promise<void> {
  const path = await save({ defaultPath: defaultBackupFileName(Date.now()), filters: FILE_FILTERS });
  if (!path) return;
  await useBackupStore.getState().create(path);
}

async function restoreFromFile(): Promise<void> {
  const picked = await open({ multiple: false, directory: false, filters: FILE_FILTERS });
  if (typeof picked !== "string") return;
  await startRestore(picked, `ファイル：${picked}`);
}

/** バックアップの作成・自動バックアップの一覧・復元。アプリ全体（すべての作品）のデータが対象。 */
export function DataDialog({ onClose }: { onClose: () => void }) {
  const backups = useBackupStore((s) => s.backups);
  const pending = useBackupStore((s) => s.pending);
  const busy = useBackupStore((s) => s.busy);
  const error = useBackupStore((s) => s.error);
  const notice = useBackupStore((s) => s.notice);

  useEffect(() => {
    useBackupStore.getState().clearMessages();
    void useBackupStore.getState().refresh();
    return () => useBackupStore.getState().clearMessages();
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 pt-16"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {/* ダイアログを開いている間も、上端をつかんでウィンドウを動かせるようにする */}
      <div data-tauri-drag-region aria-hidden="true" className="absolute inset-x-0 top-0 h-14" />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="data-dialog-title"
        className="flex max-h-full w-full max-w-2xl flex-col rounded-lg border border-current/30 bg-[Canvas] text-[CanvasText] shadow-xl"
      >
        <div className="flex items-center justify-between border-b border-current/20 px-5 py-3">
          <h2 id="data-dialog-title" className="text-sm font-semibold">
            データのバックアップと復元
          </h2>
          <button type="button" onClick={onClose} className={buttonClass}>
            閉じる
          </button>
        </div>

        <div className="space-y-5 overflow-y-auto px-5 py-4 text-sm">
          {pending && (
            <div
              role="status"
              className="flex items-center justify-between gap-3 rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs"
            >
              <span>復元が予約されています。Cometを終了して、次に起動したときに復元されます。</span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void useBackupStore.getState().cancel()}
                className={`shrink-0 ${buttonClass}`}
              >
                予約を取り消す
              </button>
            </div>
          )}

          {error && (
            <p role="alert" className="rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-400">
              {error}
            </p>
          )}
          {notice && (
            <p role="status" className="break-all rounded border border-current/20 bg-current/5 px-3 py-2 text-xs">
              {notice}
            </p>
          )}

          <section aria-label="バックアップを作成" className="space-y-2">
            <h3 className="text-xs font-semibold">バックアップを作成</h3>
            <p className="text-xs leading-relaxed opacity-70">
              すべての作品・AIの設定・履歴を、1つのファイル（.cometbak）に書き出します。暗号化はされないので、保管場所に注意してください。
            </p>
            <button type="button" disabled={busy} onClick={() => void createBackupWithDialog()} className={buttonClass}>
              {busy ? "処理中…" : "バックアップを作成…"}
            </button>
          </section>

          <section aria-label="ファイルから復元" className="space-y-2">
            <h3 className="text-xs font-semibold">ファイルから復元</h3>
            <p className="text-xs leading-relaxed opacity-70">
              バックアップファイルを選ぶと、確認のあと、次回の起動時に復元されます。復元前のデータは自動で保管されます。
            </p>
            <button type="button" disabled={busy} onClick={() => void restoreFromFile()} className={buttonClass}>
              ファイルを選んで復元…
            </button>
          </section>

          <section aria-label="自動バックアップ" className="space-y-2">
            <h3 className="text-xs font-semibold">自動バックアップ</h3>
            <p className="text-xs leading-relaxed opacity-70">
              起動時（24時間に1回・7件まで）、データ形式の更新前（3件まで）、復元前（5件まで）に、自動で作られます。古いものから削除されます。
            </p>
            {backups.length === 0 ? (
              <p className="text-xs opacity-60">自動バックアップはまだありません。作品がある状態で起動すると作られます。</p>
            ) : (
              <ul className="divide-y divide-current/10 rounded border border-current/20">
                {backups.map((b) => (
                  <li key={b.path} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
                    <span className="flex min-w-0 flex-wrap items-baseline gap-x-3">
                      <span className="rounded bg-current/10 px-1.5 py-0.5">{backupKindLabel(b.kind)}</span>
                      <span>{formatDateTime(b.createdAt)}</span>
                      <span className="opacity-60">{formatBytes(b.sizeBytes)}</span>
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void startRestore(
                          b.path,
                          `${backupKindLabel(b.kind)}の自動バックアップ（${formatDateTime(b.createdAt)}）`,
                        )
                      }
                      className={`shrink-0 ${buttonClass}`}
                    >
                      ここから復元
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <HistoryStorageSection />
        </div>
      </div>
    </div>
  );
}
