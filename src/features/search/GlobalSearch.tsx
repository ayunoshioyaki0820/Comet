import { useEffect, useState } from "react";
import { SearchIcon } from "../../components/ui/icons";
import { toErrorMessage } from "../../lib/api/errors";
import { searchProject } from "../../lib/api/knowledge";
import { openEntity, openScene } from "../../stores/navigation";
import { useStoryStore } from "../../stores/storyStore";
import { useUiStore } from "../../stores/uiStore";
import type { SearchHit } from "../../types/knowledge";

const DEBOUNCE_MS = 300;
const KIND_LABEL: Record<SearchHit["kind"], string> = {
  scene: "シーン",
  entity: "設定",
  chapter: "章",
};

/** ヘッダーの作品内検索。シーン本文・設定・章を横断し、結果をクリックすると該当箇所へ移動する。 */
export function GlobalSearch() {
  const projectId = useStoryStore((s) => s.projectId);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const q = query.trim();
    if (!projectId || q === "") {
      setHits([]);
      setError(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      searchProject(projectId, q, 30)
        .then((result) => {
          if (cancelled) return;
          setHits(result);
          setError(null);
        })
        .catch((e) => {
          if (!cancelled) setError(toErrorMessage(e));
        });
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, projectId]);

  function go(hit: SearchHit) {
    if (hit.kind === "scene") openScene(hit.refId);
    else if (hit.kind === "entity") openEntity(hit.refId);
    else useUiStore.getState().setWorkspace("story");
    setOpen(false);
  }

  const showPanel = open && query.trim() !== "";

  return (
    <div
      className="relative"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-faint" />
      <input
        type="search"
        value={query}
        disabled={!projectId}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
        placeholder={projectId ? "作品内を検索" : "作品を選ぶと検索できます"}
        aria-label="作品内を検索"
        className="c-input c-input--sm w-36 pl-8 min-[1050px]:w-44 min-[1280px]:w-64"
      />

      {showPanel && (
        <div
          role="listbox"
          aria-label="検索結果"
          className="absolute right-0 z-20 mt-1 max-h-96 w-96 overflow-y-auto rounded-lg border border-line bg-surface p-1 text-small shadow-[0_4px_16px_rgba(37,42,52,0.08)]"
        >
          {error && <p className="p-2 text-danger">{error}</p>}
          {!error && hits.length === 0 && <p className="p-2 text-ink-muted">見つかりませんでした。</p>}
          {hits.map((hit) => (
            <button
              key={`${hit.kind}-${hit.refId}`}
              type="button"
              role="option"
              aria-selected={false}
              onClick={() => go(hit)}
              className="block w-full rounded-md px-2 py-1.5 text-left hover:bg-surface-sub"
            >
              <span className="mr-2 rounded bg-surface-sub px-1.5 py-0.5 text-caption text-ink-muted">{KIND_LABEL[hit.kind]}</span>
              <span className="font-medium">{hit.title}</span>
              {hit.snippet && <span className="mt-0.5 block truncate text-ink-muted">{hit.snippet}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
