import { useEffect } from "react";
import { EmptyState } from "../../components/ui/EmptyState";
import { describeEvent, eventPeriod } from "../../lib/history/ideaEvents";
import { formatSnapshotTime } from "../../lib/history/snapshots";
import { useIdeaHistoryStore } from "../../stores/ideaHistoryStore";
import { useIdeaStore } from "../../stores/ideaStore";
import type { IdeaEvent } from "../../types/history";

const KIND_DOT: Record<IdeaEvent["kind"], string> = {
  created: "bg-success",
  status_changed: "bg-warning",
  edited: "bg-ink-faint",
};

function EventTime({ event }: { event: IdeaEvent }) {
  const { start, end } = eventPeriod(event);
  return (
    <time className="text-caption tabular-nums text-ink-muted" dateTime={new Date(start).toISOString()}>
      {formatSnapshotTime(start)}
      {end !== null && <> 〜 {formatSnapshotTime(end)}</>}
    </time>
  );
}

/**
 * 右カラム（LAB）の「履歴」タブ：選択中のアイデアの変遷（作成・状態変更・編集）。読み取り専用。
 * 記録は、アイデアの作成・編集・状態変更と同時に自動で行われる。
 */
export function IdeaHistoryPanel() {
  const ideaId = useIdeaStore((s) => s.selectedIdeaId);
  // 保存のたびに更新時刻が変わるので、変遷を取り直す合図にする
  const updatedAt = useIdeaStore((s) => s.ideas.find((i) => i.id === s.selectedIdeaId)?.updatedAt ?? null);

  const events = useIdeaHistoryStore((s) => s.events);
  const loading = useIdeaHistoryStore((s) => s.loading);
  const error = useIdeaHistoryStore((s) => s.error);

  useEffect(() => {
    void useIdeaHistoryStore.getState().sync(ideaId);
  }, [ideaId, updatedAt]);

  if (!ideaId) {
    return (
      <EmptyState
        className="py-10"
        title="アイデアが選択されていません"
        description="左の一覧からアイデアを選ぶと、その変遷を確認できます。"
      />
    );
  }

  return (
    <div className="space-y-3 p-4">
      <header className="space-y-1">
        <h2 className="text-body font-semibold">アイデアの変遷（{events.length}件）</h2>
        <details className="text-caption text-ink-muted">
          <summary className="cursor-pointer select-none">記録のルール</summary>
          <p className="mt-1 leading-relaxed">
            作成・状態の変更・編集した項目を、自動で記録します。本文などの中身は記録しません。続けて行った編集は、10分以内なら1件にまとまります。
          </p>
        </details>
      </header>

      {error && (
        <p role="alert" className="text-small text-danger">
          {error}
        </p>
      )}

      {loading ? (
        <p className="text-small text-ink-muted">読み込み中…</p>
      ) : events.length === 0 ? (
        <p className="text-small text-ink-muted">記録はまだありません。</p>
      ) : (
        <ol className="space-y-3 border-l border-line pl-4">
          {events.map((event) => (
            <li key={event.id} className="relative">
              <span
                aria-hidden="true"
                className={`absolute -left-[1.3rem] top-1.5 size-2 rounded-full ${KIND_DOT[event.kind]}`}
              />
              <EventTime event={event} />
              <p className="text-small font-medium">{describeEvent(event)}</p>
              <p className="truncate text-caption text-ink-muted">「{event.title}」</p>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
