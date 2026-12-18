import { useEffect, useMemo } from "react";
import { Badge, type BadgeTone } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import {
  describeEntry,
  entryNotes,
  entryTimeText,
  groupByDay,
  SOURCE_LABEL,
} from "../../lib/history/log";
import { useHistoryLogStore } from "../../stores/historyLogStore";
import { openHistoryTarget } from "../../stores/navigation";
import { useStoryStore } from "../../stores/storyStore";
import type { HistoryEntry, HistorySource } from "../../types/history";

const SOURCE_TONE: Record<HistorySource, BadgeTone> = {
  scene: "accent",
  entity: "warning",
  idea: "success",
};

const FILTERS: ReadonlyArray<{ value: HistorySource | null; label: string }> = [
  { value: null, label: "すべて" },
  { value: "scene", label: SOURCE_LABEL.scene },
  { value: "entity", label: SOURCE_LABEL.entity },
  { value: "idea", label: SOURCE_LABEL.idea },
];

/** 1件。クリックすると、対象（シーン・設定・アイデア）を該当の画面で開き、右カラムの「履歴」タブまで表示する。 */
function EntryRow({ entry }: { entry: HistoryEntry }) {
  const notes = entryNotes(entry);
  return (
    <li>
      <button
        type="button"
        onClick={() => openHistoryTarget(entry.source, entry.refId)}
        title={`${SOURCE_LABEL[entry.source]}を開いて、履歴を確認する`}
        className="flex w-full items-start gap-3 rounded-md px-2 py-2 text-left transition-colors hover:bg-surface-sub"
      >
        <time
          className="w-24 shrink-0 pt-0.5 text-small tabular-nums text-ink-muted"
          dateTime={new Date(entry.startedAt).toISOString()}
        >
          {entryTimeText(entry)}
        </time>
        <Badge tone={SOURCE_TONE[entry.source]} className="mt-0.5">
          {SOURCE_LABEL[entry.source]}
        </Badge>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-body font-medium">「{entry.title}」</span>
          <span className="block text-small">{describeEntry(entry)}</span>
          {notes.length > 0 && <span className="block truncate text-caption text-ink-muted">{notes.join("・")}</span>}
        </span>
      </button>
    </li>
  );
}

/**
 * HISTORYワークスペース（中央）：作品全体の履歴を、新しい順に日付ごとに並べる。
 * シーン本文・設定・アイデアの履歴をまとめて見られる。復元は、各画面の「履歴」タブで行う。
 */
export function HistoryView() {
  const projectId = useStoryStore((s) => s.projectId);

  const source = useHistoryLogStore((s) => s.source);
  const entries = useHistoryLogStore((s) => s.entries);
  const total = useHistoryLogStore((s) => s.total);
  const counts = useHistoryLogStore((s) => s.counts);
  const loading = useHistoryLogStore((s) => s.loading);
  const loadingMore = useHistoryLogStore((s) => s.loadingMore);
  const error = useHistoryLogStore((s) => s.error);

  // HISTORYを開くたび（作品が変わったときも）、先頭から取得し直す
  useEffect(() => {
    void useHistoryLogStore.getState().load(projectId);
  }, [projectId]);

  const groups = useMemo(() => groupByDay(entries), [entries]);

  if (!projectId) {
    return (
      <EmptyState
        title="作品が選択されていません"
        description="左上の作品セレクタで作品を選ぶと、その作品の履歴を確認できます。"
      />
    );
  }

  const allCount = counts.scene + counts.entity + counts.idea;
  const countOf = (value: HistorySource | null) => (value === null ? allCount : counts[value]);
  const remaining = total - entries.length;

  return (
    <section aria-label="作品の履歴" className="mx-auto max-w-3xl px-8 py-8">
      <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-h1 font-semibold">作品の履歴</h1>
          <p className="mt-1 text-small text-ink-muted">
            シーンの本文・設定・アイデアの履歴を、新しい順に確認できます。項目をクリックすると、その項目を開きます。
          </p>
        </div>
        <Button onClick={() => void useHistoryLogStore.getState().refresh()} disabled={loading || loadingMore}>
          更新
        </Button>
      </header>

      <div role="tablist" aria-label="履歴の種類で絞り込み" className="mb-4 flex flex-wrap gap-1">
        {FILTERS.map((f) => (
          <button
            key={f.label}
            type="button"
            role="tab"
            aria-selected={source === f.value}
            onClick={() => void useHistoryLogStore.getState().setSource(f.value)}
            className="c-chip"
          >
            {f.label}
            <span className="ml-1.5 tabular-nums opacity-70">{countOf(f.value).toLocaleString("ja-JP")}</span>
          </button>
        ))}
      </div>

      {error && (
        <p role="alert" className="mb-3 text-small text-danger">
          {error}
        </p>
      )}

      {loading ? (
        <p className="text-body text-ink-muted">読み込み中…</p>
      ) : entries.length === 0 && !error ? (
        <EmptyState
          className="py-12"
          title={source === null ? "まだ履歴がありません" : `${SOURCE_LABEL[source]}の履歴はまだありません`}
          description={
            source === null
              ? "シーンや設定を編集して一定時間がたつと、自動で記録されます。各画面の「履歴」タブで、手動で残すこともできます。"
              : "別の種類を選ぶか、「すべて」に戻してください。"
          }
        />
      ) : (
        <div className="space-y-5">
          {groups.map((group) => (
            <section key={group.key} aria-label={group.label}>
              <h2 className="sticky top-0 z-10 border-b border-line bg-surface py-1.5 text-small font-semibold text-ink-muted">
                {group.label}
              </h2>
              <ul className="mt-1 space-y-0.5">
                {group.entries.map((entry) => (
                  <EntryRow key={`${entry.source}:${entry.id}`} entry={entry} />
                ))}
              </ul>
            </section>
          ))}

          <div className="flex flex-col items-center gap-2 pt-2">
            <p className="text-small text-ink-muted">
              {entries.length.toLocaleString("ja-JP")} / {total.toLocaleString("ja-JP")} 件を表示
            </p>
            {remaining > 0 && (
              <Button onClick={() => void useHistoryLogStore.getState().loadMore()} disabled={loadingMore}>
                {loadingMore ? "読み込み中…" : `さらに読み込む（残り ${remaining.toLocaleString("ja-JP")} 件）`}
              </Button>
            )}
          </div>
        </div>
      )}

      <p className="mt-8 border-t border-line pt-3 text-caption leading-relaxed text-ink-muted">
        シーン・設定・アイデアを削除すると、その履歴も一緒に消えます。復元は、各画面（STORY・WORLD）の右カラム「履歴」タブで行います。
      </p>
    </section>
  );
}
