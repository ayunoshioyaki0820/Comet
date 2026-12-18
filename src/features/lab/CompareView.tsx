import type { ReactNode } from "react";
import { Button } from "../../components/ui/Button";
import { SegmentedButtons } from "../../components/ui/SegmentedButtons";
import { comparedIdeas } from "../../lib/lab/compare";
import { IDEA_STATUSES, ORIGIN_LABEL } from "../../lib/lab/ideas";
import { KIND_LABEL } from "../../lib/world/kinds";
import { useCompareStore } from "../../stores/compareStore";
import { useIdeaStore } from "../../stores/ideaStore";
import { openEntity, openScene } from "../../stores/navigation";
import { useStoryStore } from "../../stores/storyStore";
import { useWorldStore } from "../../stores/worldStore";
import type { Idea } from "../../types/knowledge";

const STATUS_OPTIONS = IDEA_STATUSES.map((s) => ({ value: s.status, label: s.label }));

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-caption font-semibold text-ink-muted">{label}</dt>
      <dd className="mt-0.5 text-body">{children}</dd>
    </div>
  );
}

function LinkButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="rounded text-left text-accent underline-offset-2 hover:underline">
      {children}
    </button>
  );
}

/** 比較の1列。状態はその場で変えられる。本文などの編集は「編集で開く」からエディタで行う。 */
function CompareColumn({ idea, ideas }: { idea: Idea; ideas: readonly Idea[] }) {
  const scenes = useStoryStore((s) => s.scenes);
  const entities = useWorldStore((s) => s.entities);

  const parent = idea.parentIdeaId ? (ideas.find((i) => i.id === idea.parentIdeaId) ?? null) : null;
  const scene = idea.sceneId ? (Object.values(scenes).flat().find((s) => s.id === idea.sceneId) ?? null) : null;
  const entity = idea.entityId ? (entities.find((e) => e.id === idea.entityId) ?? null) : null;

  function openInEditor() {
    const ideaStore = useIdeaStore.getState();
    // 絞り込みで一覧から隠れないよう、絞り込みを解除して選択する
    ideaStore.setStatusFilter("all");
    ideaStore.setCategoryFilter(null);
    ideaStore.select(idea.id);
    useCompareStore.getState().close();
  }

  return (
    <li className="c-card flex w-80 shrink-0 flex-col gap-3">
      <header className="flex items-start justify-between gap-2">
        <h3 className="min-w-0 break-words text-h3 font-semibold">{idea.title}</h3>
        <Button
          variant="ghost"
          onClick={() => useCompareStore.getState().toggle(idea.id)}
          aria-label={`「${idea.title}」を比較から外す`}
        >
          外す
        </Button>
      </header>

      <SegmentedButtons
        label="状態を切り替え"
        options={STATUS_OPTIONS}
        value={idea.status}
        onChange={(next) => void useIdeaStore.getState().changeStatus(idea.id, next)}
      />

      <dl className="space-y-2">
        <Field label="分類">{idea.category !== "" ? idea.category : <span className="text-ink-muted">未分類</span>}</Field>
        <Field label="出どころ">{ORIGIN_LABEL[idea.origin]}</Field>
        {idea.parentIdeaId && (
          <Field label="展開元">
            {parent ? parent.title : <span className="text-ink-muted">（見つかりません）</span>}
          </Field>
        )}
        <Field label="対象のシーン">
          {scene ? (
            <LinkButton onClick={() => openScene(scene.id)}>{scene.title}</LinkButton>
          ) : (
            <span className="text-ink-muted">{idea.sceneId ? "（見つかりません）" : "指定なし"}</span>
          )}
        </Field>
        <Field label="対象の人物・設定">
          {entity ? (
            <LinkButton onClick={() => openEntity(entity.id)}>
              {entity.name}
              <span className="ml-1 text-small text-ink-muted">（{KIND_LABEL[entity.kind]}）</span>
            </LinkButton>
          ) : (
            <span className="text-ink-muted">{idea.entityId ? "（見つかりません）" : "指定なし"}</span>
          )}
        </Field>
      </dl>

      <section aria-label="本文" className="min-h-0 flex-1 overflow-y-auto border-t border-line pt-3">
        <h4 className="text-caption font-semibold text-ink-muted">本文</h4>
        {idea.body.trim() === "" ? (
          <p className="mt-0.5 text-body text-ink-muted">（本文なし）</p>
        ) : (
          <p className="mt-0.5 whitespace-pre-wrap break-words text-body leading-relaxed">{idea.body}</p>
        )}
      </section>

      <Button onClick={openInEditor}>編集で開く</Button>
    </li>
  );
}

/** 中央カラム（LAB）：選んだアイデア（2〜4件）の横並び比較。 */
export function CompareView() {
  const ids = useCompareStore((s) => s.ids);
  const ideas = useIdeaStore((s) => s.ideas);
  const items = comparedIdeas(ids, ideas);

  return (
    <section aria-label="アイデアの比較" className="flex h-full flex-col px-8 py-6">
      <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-h2 font-semibold">アイデアの比較（{items.length}件）</h2>
          <p className="mt-1 text-small text-ink-muted">
            状態はここで変更できます。本文などを直すときは、各列の「編集で開く」を使ってください。
          </p>
        </div>
        <Button onClick={() => useCompareStore.getState().close()}>一覧に戻る</Button>
      </header>

      <ul className="flex min-h-0 flex-1 items-stretch gap-3 overflow-x-auto pb-2">
        {items.map((idea) => (
          <CompareColumn key={idea.id} idea={idea} ideas={ideas} />
        ))}
      </ul>
    </section>
  );
}
