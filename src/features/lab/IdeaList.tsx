import { useState, type FormEvent } from "react";
import { Button } from "../../components/ui/Button";
import { PlusIcon } from "../../components/ui/icons";
import { MAX_COMPARE, MIN_COMPARE } from "../../lib/lab/compare";
import {
  categoryCounts,
  filterIdeas,
  IDEA_STATUSES,
  ORIGIN_LABEL,
  STATUS_LABEL,
  statusCounts,
  type StatusFilter,
} from "../../lib/lab/ideas";
import { useCompareStore } from "../../stores/compareStore";
import { createIdeaFromTitle, useIdeaStore } from "../../stores/ideaStore";

const STATUS_TABS: ReadonlyArray<{ value: StatusFilter; label: string }> = [
  { value: "all", label: "すべて" },
  ...IDEA_STATUSES.map((s) => ({ value: s.status as StatusFilter, label: s.label })),
];

/** 分類の絞り込みを select の値にする。分類名は自由入力なので、接頭辞で区別する。 */
const CATEGORY_ALL = "all";
const CATEGORY_NONE = "none";
const CATEGORY_PREFIX = "c:";

function toSelectValue(category: string | null): string {
  if (category === null) return CATEGORY_ALL;
  if (category === "") return CATEGORY_NONE;
  return CATEGORY_PREFIX + category;
}

function fromSelectValue(value: string): string | null {
  if (value === CATEGORY_ALL) return null;
  if (value === CATEGORY_NONE) return "";
  return value.slice(CATEGORY_PREFIX.length);
}

const STATUS_BADGE: Record<string, string> = {
  new: "bg-surface-sub text-ink-muted",
  adopted: "bg-success/15 text-ink",
  on_hold: "bg-warning/20 text-ink",
  rejected: "bg-danger/10 text-ink",
};

/** 左カラム（LAB）：アイデアの一覧、状態・分類での絞り込み、比較の選択、新規作成。 */
export function IdeaList() {
  const projectId = useIdeaStore((s) => s.projectId);
  const ideas = useIdeaStore((s) => s.ideas);
  const selectedIdeaId = useIdeaStore((s) => s.selectedIdeaId);
  const statusFilter = useIdeaStore((s) => s.statusFilter);
  const categoryFilter = useIdeaStore((s) => s.categoryFilter);
  const select = useIdeaStore((s) => s.select);
  const setStatusFilter = useIdeaStore((s) => s.setStatusFilter);
  const setCategoryFilter = useIdeaStore((s) => s.setCategoryFilter);

  const compareIds = useCompareStore((s) => s.ids);
  const comparing = useCompareStore((s) => s.viewing);
  const compareNotice = useCompareStore((s) => s.notice);

  const [title, setTitle] = useState("");
  const [adding, setAdding] = useState(false);

  if (!projectId) {
    return <p className="px-4 py-3 text-xs opacity-60">上の作品名から作品を選ぶと、アイデアを管理できます。</p>;
  }

  const visible = filterIdeas(ideas, { status: statusFilter, category: categoryFilter });
  const byStatus = statusCounts(ideas, categoryFilter);
  const byCategory = categoryCounts(ideas, statusFilter);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) return;
    const created = await createIdeaFromTitle(trimmed);
    if (created) {
      setTitle("");
      setAdding(false);
      // 作成したアイデアが選択されるので、比較ビューを開いていたら閉じてエディタを見せる
      useCompareStore.getState().close();
    }
  }

  return (
    <nav aria-label="アイデアの一覧" className="px-2 py-2 text-sm">
      <div role="tablist" aria-label="状態で絞り込み" className="mb-2 flex flex-wrap gap-1 px-1">
        {STATUS_TABS.map((t) => {
          const active = statusFilter === t.value;
          return (
            <button
              key={t.value}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setStatusFilter(t.value)}
              className="c-chip"
            >
              {t.label}
              <span className="ml-1 tabular-nums opacity-60">{byStatus[t.value]}</span>
            </button>
          );
        })}
      </div>

      <div className="mb-2 px-1">
        <select
          aria-label="分類で絞り込み"
          value={toSelectValue(categoryFilter)}
          onChange={(e) => setCategoryFilter(fromSelectValue(e.target.value))}
          className="c-input c-input--sm"
        >
          <option value={CATEGORY_ALL}>すべての分類（{byCategory.total}）</option>
          <option value={CATEGORY_NONE}>未分類（{byCategory.uncategorized}）</option>
          {byCategory.named.map((c) => (
            <option key={c.category} value={CATEGORY_PREFIX + c.category}>
              {c.category}（{c.count}）
            </option>
          ))}
          {/* 絞り込み中の分類が、状態の絞り込みで0件になっても選択肢から消さない */}
          {categoryFilter !== null &&
            categoryFilter !== "" &&
            !byCategory.named.some((c) => c.category === categoryFilter) && (
              <option value={CATEGORY_PREFIX + categoryFilter}>{categoryFilter}（0）</option>
            )}
        </select>
      </div>

      {ideas.length > 0 && (
        <div className="mb-2 space-y-1 px-1">
          <div className="flex items-center gap-1">
            <Button onClick={() => useCompareStore.getState().open()} disabled={comparing}>
              比較（{compareIds.length}件）
            </Button>
            {compareIds.length > 0 && (
              <Button variant="ghost" onClick={() => useCompareStore.getState().clear()}>
                選択を解除
              </Button>
            )}
          </div>
          <p className="text-caption text-ink-muted">
            各行のチェックで、{MIN_COMPARE}〜{MAX_COMPARE}件を選んで横並びに比べられます。
          </p>
          {compareNotice && (
            <p role="status" className="text-caption text-ink">
              {compareNotice}
            </p>
          )}
        </div>
      )}

      {ideas.length === 0 && (
        <p className="px-2 py-3 text-small text-ink-muted">
          まだアイデアがありません。下のフォームからタイトルを入力して追加してください。
        </p>
      )}
      {ideas.length > 0 && visible.length === 0 && (
        <p className="px-2 py-3 text-small text-ink-muted">この絞り込みに合うアイデアはありません。</p>
      )}

      <ul>
        {visible.map((idea) => (
          <li key={idea.id} className="flex items-start gap-1">
            <input
              type="checkbox"
              checked={compareIds.includes(idea.id)}
              onChange={() => useCompareStore.getState().toggle(idea.id)}
              aria-label={`「${idea.title}」を比較に入れる`}
              className="mt-2.5 shrink-0"
            />
            <button
              type="button"
              onClick={() => {
                select(idea.id);
                // 比較ビューを開いていても、一覧で選んだらエディタを見られるようにする
                useCompareStore.getState().close();
              }}
              aria-current={idea.id === selectedIdeaId ? "true" : undefined}
              className={`min-w-0 flex-1 rounded px-2 py-1.5 text-left ${
                idea.id === selectedIdeaId ? "bg-accent-soft shadow-[inset_2px_0_0_var(--color-accent)]" : "hover:bg-surface-sub"
              }`}
            >
              <span className={`block truncate ${idea.id === selectedIdeaId ? "font-medium" : ""}`}>{idea.title}</span>
              <span className="mt-0.5 flex flex-wrap items-center gap-1 text-caption">
                <span className={`rounded px-1.5 py-0.5 ${STATUS_BADGE[idea.status]}`}>{STATUS_LABEL[idea.status]}</span>
                {idea.category !== "" && <span className="rounded border border-current/25 px-1.5 py-0.5">{idea.category}</span>}
                {idea.origin === "ai" && <span className="rounded border border-current/25 px-1.5 py-0.5 opacity-70">{ORIGIN_LABEL.ai}</span>}
              </span>
            </button>
          </li>
        ))}
      </ul>

      {adding ? (
      <form onSubmit={onSubmit} className="mt-3 space-y-2 px-1">
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={
            categoryFilter ? `新しいアイデア（分類：${categoryFilter}）` : "新しいアイデアのタイトル"
          }
          aria-label="新しいアイデアのタイトル"
          autoFocus
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setAdding(false);
              setTitle("");
            }
          }}
          className="c-input c-input--sm"
        />
        <div className="flex justify-end gap-2">
          <Button
            variant="ghost"
            onClick={() => {
              setAdding(false);
              setTitle("");
            }}
          >
            キャンセル
          </Button>
          <Button type="submit" variant="primary" disabled={title.trim() === ""}>
            追加
          </Button>
        </div>
      </form>
      ) : (
        <div className="mt-3 px-1">
          <Button variant="ghost" className="w-full justify-start" onClick={() => setAdding(true)}>
            <PlusIcon />
            アイデアを追加
          </Button>
        </div>
      )}
    </nav>
  );
}
