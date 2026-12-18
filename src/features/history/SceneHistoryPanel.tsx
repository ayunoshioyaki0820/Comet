import { useEffect } from "react";
import { Badge, type BadgeTone } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { formatSnapshotTime, KIND_LABEL } from "../../lib/history/snapshots";
import { useHistoryStore } from "../../stores/historyStore";
import type { SnapshotKind } from "../../types/history";
import { ManualSnapshotForm } from "./ManualSnapshotForm";
import { SnapshotViewer } from "./SnapshotViewer";

export const SNAPSHOT_TONE: Record<SnapshotKind, BadgeTone> = {
  auto: "neutral",
  manual: "success",
  before_restore: "warning",
};

/**
 * 右カラム（STORY）の「履歴」タブ：選択中のシーンの本文の履歴。
 * 自動の履歴は、本文が変わって前回から5分以上たったときに保存される。手動で残すこともできる。
 */
export function SceneHistoryPanel({ sceneId }: { sceneId: string | null }) {
  const items = useHistoryStore((s) => s.items);
  const loading = useHistoryStore((s) => s.loading);
  const busy = useHistoryStore((s) => s.busy);
  const error = useHistoryStore((s) => s.error);
  const viewing = useHistoryStore((s) => s.viewing);

  // 開いたとき・シーンが変わったときに、一覧を読み込み直す
  useEffect(() => {
    void useHistoryStore.getState().load(sceneId);
  }, [sceneId]);

  if (!sceneId) {
    return (
      <EmptyState
        className="py-10"
        title="シーンが選択されていません"
        description="左の一覧からシーンを選ぶと、本文の履歴を確認できます。"
      />
    );
  }

  return (
    <div className="space-y-4 p-4">
      <section aria-label="履歴を残す">
        <ManualSnapshotForm
          key={sceneId}
          placeholder="メモ（任意）例：初稿"
          busy={busy}
          note="自動の履歴は、本文が変わって前回から5分以上たったときに保存され、直近50件まで残ります。手動で残した履歴と「復元前の状態」は消えません。"
          onCreate={(label) => useHistoryStore.getState().createManual(label)}
        />
      </section>

      <section aria-label="履歴の一覧" className="space-y-2">
        <div className="flex items-center justify-between">
          <h2 className="text-body font-semibold">履歴（{items.length}件）</h2>
          <Button variant="ghost" onClick={() => void useHistoryStore.getState().refresh()} disabled={loading || busy}>
            更新
          </Button>
        </div>

        {error && (
          <p role="alert" className="text-small text-danger">
            {error}
          </p>
        )}

        {loading ? (
          <p className="text-small text-ink-muted">読み込み中…</p>
        ) : items.length === 0 ? (
          <p className="text-small leading-relaxed text-ink-muted">
            まだ履歴がありません。本文を編集すると自動で保存されます（前回から5分以上たってから）。
          </p>
        ) : (
          <ul className="space-y-1.5">
            {items.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => void useHistoryStore.getState().open(item.id)}
                  disabled={busy}
                  title="本文を確認する"
                  className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-left transition-colors hover:bg-surface-sub disabled:opacity-50"
                >
                  <span className="flex items-center gap-2 text-small">
                    <Badge tone={SNAPSHOT_TONE[item.kind]}>{KIND_LABEL[item.kind]}</Badge>
                    <span className="tabular-nums">{formatSnapshotTime(item.createdAt)}</span>
                  </span>
                  {item.label !== "" && <span className="mt-1 block truncate text-small font-medium">{item.label}</span>}
                  <span className="mt-0.5 block text-caption text-ink-muted">
                    {item.charCount.toLocaleString("ja-JP")} 文字
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {viewing && <SnapshotViewer />}
    </div>
  );
}
