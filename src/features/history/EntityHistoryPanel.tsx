import { useEffect } from "react";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { formatSnapshotTime, KIND_LABEL } from "../../lib/history/snapshots";
import { useEntityHistoryStore } from "../../stores/entityHistoryStore";
import { useWorldStore } from "../../stores/worldStore";
import { EntitySnapshotViewer } from "./EntitySnapshotViewer";
import { ManualSnapshotForm } from "./ManualSnapshotForm";
import { SNAPSHOT_TONE } from "./SceneHistoryPanel";

/**
 * 右カラム（WORLD）の「履歴」タブ：選択中の人物・場所・組織・世界設定の履歴。
 * 自動の履歴は、内容が変わって前回から5分以上たったときに保存される。手動で残すこともできる。
 */
export function EntityHistoryPanel() {
  const entityId = useWorldStore((s) => s.selectedEntityId);

  const items = useEntityHistoryStore((s) => s.items);
  const loading = useEntityHistoryStore((s) => s.loading);
  const busy = useEntityHistoryStore((s) => s.busy);
  const error = useEntityHistoryStore((s) => s.error);
  const viewing = useEntityHistoryStore((s) => s.viewing);

  // 開いたとき・選択が変わったときに、一覧を読み込み直す
  useEffect(() => {
    void useEntityHistoryStore.getState().load(entityId);
  }, [entityId]);

  if (!entityId) {
    return (
      <EmptyState
        className="py-10"
        title="項目が選択されていません"
        description="左の一覧から項目を選ぶと、その履歴を確認できます。"
      />
    );
  }

  return (
    <div className="space-y-4 p-4">
      <section aria-label="履歴を残す">
        <ManualSnapshotForm
          key={entityId}
          placeholder="メモ（任意）例：第2部の前の設定"
          busy={busy}
          note="自動の履歴は、名前・概要・属性が変わって前回から5分以上たったときに保存され、直近50件まで残ります。手動で残した履歴と「復元前の状態」は消えません。"
          onCreate={(label) => useEntityHistoryStore.getState().createManual(label)}
        />
      </section>

      <section aria-label="履歴の一覧" className="space-y-2">
        <div className="flex items-center justify-between">
          <h2 className="text-body font-semibold">履歴（{items.length}件）</h2>
          <Button
            variant="ghost"
            onClick={() => void useEntityHistoryStore.getState().refresh()}
            disabled={loading || busy}
          >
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
            まだ履歴がありません。内容を編集すると自動で保存されます（前回から5分以上たってから）。
          </p>
        ) : (
          <ul className="space-y-1.5">
            {items.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  onClick={() => void useEntityHistoryStore.getState().open(item.id)}
                  disabled={busy}
                  title="内容を確認する"
                  className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-left transition-colors hover:bg-surface-sub disabled:opacity-50"
                >
                  <span className="flex items-center gap-2 text-small">
                    <Badge tone={SNAPSHOT_TONE[item.kind]}>{KIND_LABEL[item.kind]}</Badge>
                    <span className="tabular-nums">{formatSnapshotTime(item.createdAt)}</span>
                  </span>
                  {item.label !== "" && <span className="mt-1 block truncate text-small font-medium">{item.label}</span>}
                  <span className="mt-0.5 block truncate text-caption text-ink-muted">{item.name}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {viewing && <EntitySnapshotViewer />}
    </div>
  );
}
