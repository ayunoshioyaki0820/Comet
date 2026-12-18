import { useEffect, useState, type FormEvent } from "react";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { CloseIcon, PlusIcon } from "../../components/ui/icons";
import { toErrorMessage } from "../../lib/api/errors";
import { listEntityScenes } from "../../lib/api/knowledge";
import { ENTITY_KINDS, KIND_LABEL, RELATION_TYPE_SUGGESTIONS } from "../../lib/world/kinds";
import { openEntity, openScene } from "../../stores/navigation";
import { useStoryStore } from "../../stores/storyStore";
import { useWorldStore } from "../../stores/worldStore";
import type { Entity, SceneListItem } from "../../types/knowledge";

type Direction = "out" | "in";

/** この項目と、ほかの項目との関係の一覧と追加フォーム。追加フォームは、ボタンを押したときだけ開く。 */
function Relations({ entity }: { entity: Entity }) {
  const entities = useWorldStore((s) => s.entities);
  const relations = useWorldStore((s) => s.relations);
  const addRelation = useWorldStore((s) => s.addRelation);
  const removeRelation = useWorldStore((s) => s.removeRelation);

  const [adding, setAdding] = useState(false);
  const [direction, setDirection] = useState<Direction>("out");
  const [otherId, setOtherId] = useState("");
  const [type, setType] = useState("");
  const [description, setDescription] = useState("");

  const byId = new Map(entities.map((e) => [e.id, e]));
  const mine = relations.filter((r) => r.sourceEntityId === entity.id || r.targetEntityId === entity.id);
  const candidates = entities.filter((e) => e.id !== entity.id);

  function closeForm() {
    setAdding(false);
    setType("");
    setDescription("");
    setOtherId("");
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!otherId || type.trim() === "") return;
    const [source, target] = direction === "out" ? [entity.id, otherId] : [otherId, entity.id];
    if (await addRelation(source, target, type.trim(), description.trim())) closeForm();
  }

  return (
    <section aria-label="関係" className="c-card space-y-3">
      <h2 className="text-body font-semibold">関係</h2>

      {mine.length === 0 ? (
        <p className="text-small text-ink-muted">登録された関係はありません。</p>
      ) : (
        <ul className="space-y-1.5">
          {mine.map((r) => {
            const outgoing = r.sourceEntityId === entity.id;
            const other = byId.get(outgoing ? r.targetEntityId : r.sourceEntityId);
            return (
              <li key={r.id} className="rounded-md border border-line px-2 py-1.5 text-small">
                <div className="flex items-center gap-1.5">
                  <span aria-label={outgoing ? "この項目から相手へ" : "相手からこの項目へ"} className="shrink-0 text-ink-muted">
                    {outgoing ? "→" : "←"}
                  </span>
                  <Badge>{r.relationType}</Badge>
                  {other ? (
                    <button
                      type="button"
                      onClick={() => openEntity(other.id)}
                      className="min-w-0 flex-1 truncate rounded text-left hover:underline"
                    >
                      {other.name}
                      <span className="ml-1 text-ink-muted">（{KIND_LABEL[other.kind]}）</span>
                    </button>
                  ) : (
                    <span className="flex-1 text-ink-muted">（不明）</span>
                  )}
                  <button
                    type="button"
                    aria-label="この関係を削除"
                    title="この関係を削除"
                    onClick={() => void removeRelation(r.id)}
                    className="c-icon-btn c-icon-btn--sm"
                  >
                    <CloseIcon />
                  </button>
                </div>
                {r.description && <p className="mt-1 text-ink-muted">{r.description}</p>}
              </li>
            );
          })}
        </ul>
      )}

      {candidates.length === 0 ? (
        <p className="text-small text-ink-muted">関係を追加するには、ほかの項目を先に登録してください。</p>
      ) : adding ? (
        <form onSubmit={onSubmit} className="space-y-2">
          <select
            aria-label="関係の向き"
            value={direction}
            onChange={(e) => setDirection(e.target.value as Direction)}
            className="c-input c-input--sm"
          >
            <option value="out">この項目 → 相手</option>
            <option value="in">相手 → この項目</option>
          </select>
          <select
            autoFocus
            aria-label="関係の相手"
            value={otherId}
            onChange={(e) => setOtherId(e.target.value)}
            className="c-input c-input--sm"
          >
            <option value="">相手を選択…</option>
            {ENTITY_KINDS.map((k) => {
              const items = candidates.filter((c) => c.kind === k.kind);
              return items.length === 0 ? null : (
                <optgroup key={k.kind} label={k.label}>
                  {items.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </optgroup>
              );
            })}
          </select>
          <input
            value={type}
            list="relation-type-suggestions"
            onChange={(e) => setType(e.target.value)}
            placeholder="関係の種類（例：友人、所属）"
            aria-label="関係の種類"
            className="c-input c-input--sm"
          />
          <datalist id="relation-type-suggestions">
            {RELATION_TYPE_SUGGESTIONS.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="補足（任意）"
            aria-label="関係の補足"
            className="c-input c-input--sm"
          />
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={closeForm}>
              キャンセル
            </Button>
            <Button type="submit" variant="primary" disabled={!otherId || type.trim() === ""}>
              追加
            </Button>
          </div>
        </form>
      ) : (
        <Button className="w-full" onClick={() => setAdding(true)}>
          <PlusIcon />
          関係を追加
        </Button>
      )}
    </section>
  );
}

/** この項目が関連付けられているシーン。クリックでSTORYのそのシーンを開く。 */
function AppearingScenes({ entity }: { entity: Entity }) {
  const chapters = useStoryStore((s) => s.chapters);
  const [scenes, setScenes] = useState<SceneListItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setScenes(null);
    setError(null);
    listEntityScenes(entity.id)
      .then((list) => {
        if (!cancelled) setScenes(list);
      })
      .catch((e) => {
        if (!cancelled) setError(toErrorMessage(e));
      });
    return () => {
      cancelled = true;
    };
  }, [entity.id]);

  const chapterTitle = (id: string) => chapters.find((c) => c.id === id)?.title ?? "";

  return (
    <section aria-label="登場シーン" className="c-card space-y-3">
      <h2 className="text-body font-semibold">登場シーン</h2>
      {error && (
        <p role="alert" className="text-small text-danger">
          {error}
        </p>
      )}
      {!error && scenes === null && <p className="text-small text-ink-muted">読み込み中…</p>}
      {scenes && scenes.length === 0 && (
        <p className="text-small leading-relaxed text-ink-muted">
          関連付けられたシーンはありません。STORYのシーンから関連付けできます。
        </p>
      )}
      {scenes && scenes.length > 0 && (
        <ul className="space-y-0.5">
          {scenes.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                onClick={() => openScene(s.id)}
                title="STORYでこのシーンを開く"
                className="w-full truncate rounded-md px-2 py-1.5 text-left text-small hover:bg-surface-sub"
              >
                <span className="text-ink-muted">{chapterTitle(s.chapterId)}　</span>
                {s.title}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** 右カラム（WORLD）：関係と登場シーン。 */
export function EntityPanel() {
  const entity = useWorldStore((s) => s.entities.find((e) => e.id === s.selectedEntityId) ?? null);

  if (!entity) {
    return (
      <EmptyState
        className="py-10"
        title="項目が選択されていません"
        description="左の一覧から項目を選ぶと、関係と登場シーンが表示されます。"
      />
    );
  }
  return (
    <div className="space-y-4 p-4">
      <Relations key={`r-${entity.id}`} entity={entity} />
      <AppearingScenes key={`s-${entity.id}`} entity={entity} />
    </div>
  );
}
