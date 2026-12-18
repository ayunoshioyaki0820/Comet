import { useEffect, useId, useState } from "react";
import { CloseIcon } from "../../components/ui/icons";
import { ENTITY_KINDS, KIND_LABEL } from "../../lib/world/kinds";
import { openEntity } from "../../stores/navigation";
import { useSceneLinkStore } from "../../stores/sceneLinkStore";
import { useStoryStore } from "../../stores/storyStore";
import { useWorldStore } from "../../stores/worldStore";
import type { EntityKind, SceneListItem } from "../../types/knowledge";
import { displayProposals } from "../../lib/ai/drafts";
import { EntityProposals } from "../ai/EntityProposals";
import { AiDraftButton, DraftReview } from "../ai/DraftReview";
import { useAiDraft } from "../ai/useAiDraft";

/**
 * シーン概要。入力欄から離れたときに保存する。
 * 「AIで作成」は提案を出すだけで、「適用」を押すまで概要は変わらない。
 * 「AIで登場人物をまとめる」「AIで設定をまとめて抽出」は、提案を確認して「WORLDに追加」を押したときだけ、
 * WORLDに作成してこのシーンに関連付ける（前者は人物だけ、後者は人物・場所・組織・世界設定）。
 */
function SceneSummary({ scene }: { scene: SceneListItem }) {
  const updateSceneSummary = useStoryStore((s) => s.updateSceneSummary);
  const [draft, setDraft] = useState(scene.summary);
  /** WORLDへの追加の確認画面に渡す、AIの提案（読み取る種類の指定つき）。null なら確認画面は閉じている。 */
  const [proposal, setProposal] = useState<{ text: string; kinds?: readonly EntityKind[] } | null>(null);
  const ai = useAiDraft();
  const textareaId = useId();

  function apply(next: string) {
    setDraft(next);
    void updateSceneSummary(scene.id, next);
  }

  const kind = ai.state.kind;
  const isEntityDraft = kind === "sceneCharacters" || kind === "sceneEntities";
  const hasSummary = draft.trim() !== "";

  return (
    <div>
      <label htmlFor={textareaId} className="text-small font-medium">
        シーン概要
      </label>
      <textarea
        id={textareaId}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => void updateSceneSummary(scene.id, draft)}
        rows={5}
        placeholder="このシーンで起きることを短くまとめます"
        className="c-input mt-1 resize-y"
      />

      <div className="mt-2 flex flex-wrap gap-2">
        <AiDraftButton
          label="AIで概要を作成"
          draft={ai}
          onClick={() => void ai.generate("sceneSummary", { sceneId: scene.id })}
        />
        <AiDraftButton
          label="AIで登場人物をまとめる"
          draft={ai}
          onClick={() => void ai.generate("sceneCharacters", { sceneId: scene.id })}
        />
        <AiDraftButton
          label="AIで設定をまとめて抽出"
          draft={ai}
          onClick={() => void ai.generate("sceneEntities", { sceneId: scene.id })}
        />
      </div>

      <DraftReview
        draft={ai}
        onRetry={() => kind && void ai.generate(kind, { sceneId: scene.id })}
        display={
          isEntityDraft
            ? (text, generating) => (generating ? "項目と属性を読み取っています…" : displayProposals(text))
            : undefined
        }
        actions={
          isEntityDraft
            ? [
                {
                  label: kind === "sceneCharacters" ? "WORLDの人物に追加…" : "WORLDに追加…",
                  onApply: (t) => setProposal({ text: t, kinds: kind === "sceneCharacters" ? ["character"] : undefined }),
                },
              ]
            : [{ label: "概要に適用", onApply: apply }]
        }
        note={
          isEntityDraft
            ? "確認画面で、追加する項目と属性を選べます。追加した項目は、このシーンにも関連付けます。"
            : hasSummary
              ? "現在の概要は、この提案で置き換わります。"
              : undefined
        }
      />

      {proposal !== null && (
        <EntityProposals
          sceneId={scene.id}
          text={proposal.text}
          kinds={proposal.kinds}
          onClose={() => setProposal(null)}
        />
      )}
    </div>
  );
}

/** このシーンに関連付けられた人物・場所・組織・設定。追加・解除と、WORLDへの移動。 */
function SceneLinks({ sceneId }: { sceneId: string }) {
  const linked = useSceneLinkStore((s) => s.entities);
  const error = useSceneLinkStore((s) => s.error);
  const load = useSceneLinkStore((s) => s.load);
  const link = useSceneLinkStore((s) => s.link);
  const unlink = useSceneLinkStore((s) => s.unlink);
  const entities = useWorldStore((s) => s.entities);

  useEffect(() => {
    void load(sceneId);
  }, [sceneId, load]);

  const linkedIds = new Set(linked.map((e) => e.id));
  const candidates = entities.filter((e) => !linkedIds.has(e.id));

  return (
    <div className="space-y-3">
      {linked.length === 0 ? (
        <p className="text-small text-ink-muted">関連付けられた項目はありません。</p>
      ) : (
        <ul className="space-y-0.5">
          {linked.map((e) => (
            <li key={e.id} className="flex items-center gap-1 rounded-md pl-2 hover:bg-surface-sub">
              <button
                type="button"
                onClick={() => openEntity(e.id)}
                title="WORLDで開く"
                className="min-w-0 flex-1 truncate py-1.5 text-left text-small"
              >
                {e.name}
                <span className="ml-1 text-ink-muted">（{KIND_LABEL[e.kind]}）</span>
              </button>
              <button
                type="button"
                aria-label={`${e.name}との関連付けを解除`}
                title="関連付けを解除"
                onClick={() => void unlink(e.id)}
                className="c-icon-btn c-icon-btn--sm"
              >
                <CloseIcon />
              </button>
            </li>
          ))}
        </ul>
      )}

      {entities.length === 0 ? (
        <p className="text-small text-ink-muted">WORLDで人物・場所などを登録すると、ここから関連付けできます。</p>
      ) : candidates.length > 0 ? (
        <select
          aria-label="関連付ける項目を選択"
          value=""
          onChange={(e) => e.target.value && void link(e.target.value)}
          className="c-input c-input--sm"
        >
          <option value="">＋ 人物・場所などを関連付ける…</option>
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
      ) : (
        <p className="text-small text-ink-muted">登録済みの項目はすべて関連付け済みです。</p>
      )}

      {error && (
        <p role="alert" className="text-small text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** 右カラム（STORY）の「情報」タブ：シーンの概要・所属章・関連する人物や場所を、グループ（カード）に分けて表示する。 */
export function RightPanel() {
  const chapters = useStoryStore((s) => s.chapters);
  const scenes = useStoryStore((s) => s.scenes);
  const selectedSceneId = useStoryStore((s) => s.selectedSceneId);
  const moveSceneToChapter = useStoryStore((s) => s.moveSceneToChapter);

  const scene = selectedSceneId
    ? Object.values(scenes)
        .flat()
        .find((sc) => sc.id === selectedSceneId) ?? null
    : null;

  return (
    <div className="space-y-4 p-4">
      <section aria-label="シーン情報" className="c-card space-y-4">
        <h2 className="text-body font-semibold">シーン</h2>
        {scene ? (
          <>
            <SceneSummary key={scene.id} scene={scene} />

            <label className="block">
              <span className="text-small font-medium">所属する章</span>
              <select
                value={scene.chapterId}
                onChange={(e) => void moveSceneToChapter(scene.id, e.target.value)}
                className="c-input c-input--sm mt-1"
              >
                {chapters.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title}
                  </option>
                ))}
              </select>
              <span className="mt-1 block text-caption text-ink-muted">別の章を選ぶと、その章の末尾へ移動します。</span>
            </label>

            <p className="text-small text-ink-muted">
              文字数：<span className="tabular-nums text-ink">{scene.charCount.toLocaleString("ja-JP")}</span>
            </p>
          </>
        ) : (
          <p className="text-small text-ink-muted">シーンを選択すると、概要などを編集できます。</p>
        )}
      </section>

      <section aria-label="関連する人物・場所" className="c-card space-y-3">
        <h2 className="text-body font-semibold">関連する人物・場所</h2>
        {scene ? (
          <SceneLinks key={scene.id} sceneId={scene.id} />
        ) : (
          <p className="text-small text-ink-muted">シーンを選択すると、関連付けを編集できます。</p>
        )}
      </section>
    </div>
  );
}
