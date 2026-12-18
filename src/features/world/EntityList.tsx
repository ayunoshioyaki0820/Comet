import { useState, type FormEvent } from "react";
import { Button } from "../../components/ui/Button";
import { PlusIcon } from "../../components/ui/icons";
import { ENTITY_KINDS, KIND_LABEL } from "../../lib/world/kinds";
import { useWorldStore, type KindFilter } from "../../stores/worldStore";
import type { EntityKind } from "../../types/knowledge";

const FILTERS: ReadonlyArray<{ value: KindFilter; label: string }> = [
  { value: "all", label: "すべて" },
  ...ENTITY_KINDS.map((k) => ({ value: k.kind as KindFilter, label: k.label })),
];

/** 左カラム（WORLD）：人物・場所・組織・世界設定の一覧、種類での絞り込み、新規作成。 */
export function EntityList() {
  const entities = useWorldStore((s) => s.entities);
  const selectedEntityId = useWorldStore((s) => s.selectedEntityId);
  const kindFilter = useWorldStore((s) => s.kindFilter);
  const select = useWorldStore((s) => s.select);
  const setKindFilter = useWorldStore((s) => s.setKindFilter);
  const createEntity = useWorldStore((s) => s.createEntity);

  const [name, setName] = useState("");
  const [adding, setAdding] = useState(false);
  const [chosenKind, setChosenKind] = useState<EntityKind>("character");
  // 種類で絞り込んでいるときは、新規作成の種類もそれに合わせる
  const newKind: EntityKind = kindFilter === "all" ? chosenKind : kindFilter;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    const created = await createEntity(newKind, trimmed);
    if (created) {
      setName("");
      setAdding(false);
    }
  }

  const groups = ENTITY_KINDS.filter((k) => kindFilter === "all" || k.kind === kindFilter).map((k) => ({
    ...k,
    items: entities.filter((e) => e.kind === k.kind),
  }));

  return (
    <nav aria-label="人物・設定の一覧" className="px-2 py-2 text-sm">
      <div role="tablist" aria-label="種類で絞り込み" className="mb-2 flex flex-wrap gap-1 px-1">
        {FILTERS.map((f) => {
          const count =
            f.value === "all" ? entities.length : entities.filter((e) => e.kind === f.value).length;
          const active = kindFilter === f.value;
          return (
            <button
              key={f.value}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setKindFilter(f.value)}
              className="c-chip"
            >
              {f.label}
              <span className="ml-1 tabular-nums opacity-60">{count}</span>
            </button>
          );
        })}
      </div>

      {entities.length === 0 && (
        <p className="px-2 py-3 text-small text-ink-muted">
          まだ登録がありません。下のフォームから人物・場所・組織・世界設定を追加してください。
        </p>
      )}

      {groups.map((group) =>
        group.items.length === 0 ? null : (
          <section key={group.kind} className="mb-3">
            {kindFilter === "all" && (
              <h3 className="px-2 pb-1 text-caption font-semibold text-ink-muted">
                {group.label}
              </h3>
            )}
            <ul>
              {group.items.map((entity) => (
                <li key={entity.id}>
                  <button
                    type="button"
                    onClick={() => select(entity.id)}
                    aria-current={entity.id === selectedEntityId ? "true" : undefined}
                    className={`w-full truncate rounded-md px-2 py-1.5 text-left text-small ${
                      entity.id === selectedEntityId
                        ? "bg-accent-soft font-medium shadow-[inset_2px_0_0_var(--color-accent)]"
                        : "hover:bg-surface-sub"
                    }`}
                  >
                    {entity.name}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ),
      )}

      {adding ? (
      <form onSubmit={onSubmit} className="mt-2 space-y-2 px-1">
        <div className="flex gap-2">
          <select
            aria-label="追加する種類"
            value={newKind}
            disabled={kindFilter !== "all"}
            onChange={(e) => setChosenKind(e.target.value as EntityKind)}
            className="c-input c-input--sm w-auto"
          >
            {ENTITY_KINDS.map((k) => (
              <option key={k.kind} value={k.kind}>
                {k.label}
              </option>
            ))}
          </select>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={`新しい${KIND_LABEL[newKind]}の名前`}
            aria-label="新しい項目の名前"
            autoFocus
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setAdding(false);
                setName("");
              }
            }}
            className="c-input c-input--sm min-w-0 flex-1"
          />
        </div>
        <div className="flex justify-end gap-2">
          <Button
            variant="ghost"
            onClick={() => {
              setAdding(false);
              setName("");
            }}
          >
            キャンセル
          </Button>
          <Button type="submit" variant="primary" disabled={name.trim() === ""}>
            追加
          </Button>
        </div>
      </form>
      ) : (
        <div className="mt-2 px-1">
          <Button variant="ghost" className="w-full justify-start" onClick={() => setAdding(true)}>
            <PlusIcon />
            項目を追加
          </Button>
        </div>
      )}
    </nav>
  );
}
