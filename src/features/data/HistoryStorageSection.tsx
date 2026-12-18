import { useEffect, useState } from "react";
import { formatBytes, historyKindLabel } from "../../lib/backup/format";
import { useStorageStore } from "../../stores/storageStore";
import type { KindUsage } from "../../types/storage";
import { confirmDanger } from "../story/ui";

/** 整理の対象にする「何日より古い自動履歴か」の選択肢。 */
const DAY_OPTIONS = [30, 90, 180, 365];
const DEFAULT_DAYS = 90;

const buttonClass =
  "rounded border border-current/30 px-3 py-1 text-xs hover:bg-current/10 disabled:opacity-40 disabled:hover:bg-transparent";

/** 「自動 2件・1.5 KB ／ 手動 …」の形にする。 */
function describeKinds(rows: KindUsage[]): string {
  return rows.map((r) => `${historyKindLabel(r.kind)} ${r.count}件・${formatBytes(r.bytes)}`).join(" ／ ");
}

const sumBytes = (rows: KindUsage[]) => rows.reduce((total, r) => total + r.bytes, 0);

/**
 * 履歴（シーン・設定の過去の版）が使っている容量の表示と、古い自動履歴の整理。
 * 整理は利用者が操作したときだけ行い、先に対象の件数と容量を見せ、確認してから実行する。
 */
export function HistoryStorageSection() {
  const usage = useStorageStore((s) => s.usage);
  const preview = useStorageStore((s) => s.preview);
  const previewDays = useStorageStore((s) => s.previewDays);
  const busy = useStorageStore((s) => s.busy);
  const error = useStorageStore((s) => s.error);
  const notice = useStorageStore((s) => s.notice);
  const [days, setDays] = useState(DEFAULT_DAYS);

  useEffect(() => {
    void useStorageStore.getState().refresh();
    return () => {
      const state = useStorageStore.getState();
      state.clearPreview();
      state.clearMessages();
    };
  }, []);

  function onChangeDays(value: number) {
    setDays(value);
    useStorageStore.getState().clearPreview(); // 日数が変わったので、前の確認結果は使えない
  }

  async function onRun() {
    const target = useStorageStore.getState().preview;
    if (!target) return;
    const count = target.sceneCount + target.entityCount;
    const confirmed = await confirmDanger(
      `${days}日より古い自動履歴を ${count}件（約${formatBytes(target.bytes)}）削除します。\n\n` +
        "・手動の履歴、復元前の履歴、各シーン・設定の最新の自動履歴1件は残ります。\n" +
        "・削除した履歴は、元に戻せません。\n\nよろしいですか？",
      "整理する",
    );
    if (!confirmed) return;
    await useStorageStore.getState().runCleanup(days);
  }

  const shownPreview = preview && previewDays === days ? preview : null;
  const targetCount = shownPreview ? shownPreview.sceneCount + shownPreview.entityCount : 0;

  return (
    <section aria-label="履歴の容量" className="space-y-2">
      <h3 className="text-xs font-semibold">履歴の容量</h3>
      <p className="text-xs leading-relaxed opacity-70">
        シーン・設定の過去の版（履歴）が使っている容量です。自動履歴は件数が絞られますが、手動・復元前の履歴は残り続けます。
      </p>

      {usage ? (
        <dl className="space-y-1 text-xs">
          <div>
            <dt className="font-semibold">シーンの履歴</dt>
            <dd className="opacity-80">{describeKinds(usage.history.sceneSnapshots)}</dd>
          </div>
          <div>
            <dt className="font-semibold">設定（人物・場所など）の履歴</dt>
            <dd className="opacity-80">{describeKinds(usage.history.entitySnapshots)}</dd>
          </div>
          <div>
            <dt className="font-semibold">合計</dt>
            <dd className="opacity-80">
              履歴 {formatBytes(sumBytes(usage.history.sceneSnapshots) + sumBytes(usage.history.entitySnapshots))}
              （データファイル全体：{formatBytes(usage.dbFileBytes)}）
            </dd>
          </div>
        </dl>
      ) : (
        <p className="text-xs opacity-60">読み込み中…</p>
      )}

      {busy && <p className="text-xs opacity-70">処理中です。データが大きいと、数十秒かかることがあります…</p>}
      {error && (
        <p role="alert" className="rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="rounded border border-current/20 bg-current/5 px-3 py-2 text-xs">
          {notice}
        </p>
      )}

      <div className="space-y-2 rounded border border-current/20 px-3 py-2">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label className="flex items-center gap-2">
            <span>次の期間より古い自動履歴を整理：</span>
            <select
              aria-label="整理する期間"
              value={days}
              disabled={busy}
              onChange={(e) => onChangeDays(Number(e.target.value))}
              className="rounded border border-current/30 bg-transparent px-2 py-1"
            >
              {DAY_OPTIONS.map((d) => (
                <option key={d} value={d}>
                  {d}日
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={busy}
            onClick={() => void useStorageStore.getState().previewCleanup(days)}
            className={buttonClass}
          >
            対象を確認…
          </button>
        </div>

        {shownPreview &&
          (targetCount === 0 ? (
            <p className="text-xs opacity-80">整理の対象になる自動履歴はありません。</p>
          ) : (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span>
                {days}日より古い自動履歴が {targetCount}件（シーン {shownPreview.sceneCount}・設定 {shownPreview.entityCount}、約
                {formatBytes(shownPreview.bytes)}）あります。
              </span>
              <button type="button" disabled={busy} onClick={() => void onRun()} className={buttonClass}>
                整理する
              </button>
            </div>
          ))}

        <p className="text-[11px] leading-relaxed opacity-60">
          消えるのは自動履歴だけです。手動の履歴と復元前の履歴、各シーン・設定の最新の自動履歴1件は残ります。
        </p>
      </div>
    </section>
  );
}
