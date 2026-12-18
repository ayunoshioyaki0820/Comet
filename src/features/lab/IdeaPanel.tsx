import type { ReactNode } from "react";
import { Badge } from "../../components/ui/Badge";
import { EmptyState } from "../../components/ui/EmptyState";
import { ORIGIN_LABEL, STATUS_LABEL } from "../../lib/lab/ideas";
import { KIND_LABEL } from "../../lib/world/kinds";
import { useIdeaStore } from "../../stores/ideaStore";
import { openEntity, openScene } from "../../stores/navigation";
import { useStoryStore } from "../../stores/storyStore";
import { useWorldStore } from "../../stores/worldStore";

function formatTime(ms: number): string {
  return new Date(ms).toLocaleString("ja-JP", { dateStyle: "medium", timeStyle: "short" });
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-caption font-semibold text-ink-muted">{label}</dt>
      <dd className="mt-0.5 text-body">{children}</dd>
    </div>
  );
}

/** 他の画面へ移動するリンク風のボタン。 */
function LinkButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="rounded text-left text-accent underline-offset-2 hover:underline"
    >
      {children}
    </button>
  );
}

/** 右カラム「情報」（LAB）：出どころ、展開元と展開された案、対象のシーン・設定、日時。 */
export function IdeaPanel() {
  const ideas = useIdeaStore((s) => s.ideas);
  const selected = useIdeaStore((s) => s.ideas.find((i) => i.id === s.selectedIdeaId) ?? null);
  const select = useIdeaStore((s) => s.select);
  const scenes = useStoryStore((s) => s.scenes);
  const entities = useWorldStore((s) => s.entities);

  if (!selected) {
    return (
      <EmptyState
        className="py-10"
        title="アイデアが選択されていません"
        description="左の一覧からアイデアを選ぶと、出どころや関連する項目が表示されます。"
      />
    );
  }

  const parent = selected.parentIdeaId ? (ideas.find((i) => i.id === selected.parentIdeaId) ?? null) : null;
  const children = ideas.filter((i) => i.parentIdeaId === selected.id);
  const scene = selected.sceneId ? (Object.values(scenes).flat().find((s) => s.id === selected.sceneId) ?? null) : null;
  const entity = selected.entityId ? (entities.find((e) => e.id === selected.entityId) ?? null) : null;

  return (
    <div className="space-y-4 p-4">
      <section aria-label="アイデア情報" className="c-card">
        <dl className="space-y-3">
          <Row label="状態">
            <Badge tone={selected.status === "adopted" ? "success" : selected.status === "new" ? "neutral" : "warning"}>
              {STATUS_LABEL[selected.status]}
            </Badge>
          </Row>
          <Row label="出どころ">{ORIGIN_LABEL[selected.origin]}</Row>

          {selected.parentIdeaId && (
            <Row label="展開元">
              {parent ? (
                <LinkButton onClick={() => select(parent.id)}>{parent.title}</LinkButton>
              ) : (
                <span className="text-ink-muted">（見つかりません）</span>
              )}
            </Row>
          )}

          <Row label="対象のシーン">
            {scene ? (
              <LinkButton onClick={() => openScene(scene.id)}>{scene.title}</LinkButton>
            ) : (
              <span className="text-ink-muted">{selected.sceneId ? "（見つかりません）" : "指定なし"}</span>
            )}
          </Row>

          <Row label="対象の人物・設定">
            {entity ? (
              <LinkButton onClick={() => openEntity(entity.id)}>
                {entity.name}
                <span className="ml-1 text-small text-ink-muted">（{KIND_LABEL[entity.kind]}）</span>
              </LinkButton>
            ) : (
              <span className="text-ink-muted">{selected.entityId ? "（見つかりません）" : "指定なし"}</span>
            )}
          </Row>

          <Row label="作成">{formatTime(selected.createdAt)}</Row>
          <Row label="更新">{formatTime(selected.updatedAt)}</Row>
        </dl>
      </section>

      {children.length > 0 && (
        <section aria-label="展開された案" className="c-card">
          <h3 className="text-body font-semibold">このアイデアから展開された案（{children.length}）</h3>
          <ul className="mt-2 space-y-0.5">
            {children.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  onClick={() => select(c.id)}
                  className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-small hover:bg-surface-sub"
                >
                  <span className="truncate">{c.title}</span>
                  <span className="shrink-0 text-caption text-ink-muted">{STATUS_LABEL[c.status]}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
