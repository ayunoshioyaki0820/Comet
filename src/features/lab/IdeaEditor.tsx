import { useEffect, useId, useRef, useState } from "react";
import { EmptyState } from "../../components/ui/EmptyState";
import { Menu } from "../../components/ui/Menu";
import { SegmentedButtons } from "../../components/ui/SegmentedButtons";
import { updateIdea } from "../../lib/api/knowledge";
import { Autosaver, type SaveStatus } from "../../lib/editor/autosave";
import { IDEA_STATUSES } from "../../lib/lab/ideas";
import { ENTITY_KINDS } from "../../lib/world/kinds";
import { useIdeaStore } from "../../stores/ideaStore";
import { useStoryStore } from "../../stores/storyStore";
import { useWorldStore } from "../../stores/worldStore";
import type { Idea, IdeaInput } from "../../types/knowledge";
import { SaveIndicator } from "../story/SaveIndicator";
import { confirmDanger } from "../story/ui";

const MAX_TITLE = 200;
const MAX_BODY = 10_000;
const MAX_CATEGORY = 50;

const STATUS_OPTIONS = IDEA_STATUSES.map((s) => ({ value: s.status, label: s.label }));

/**
 * 1件分の編集フォーム。`key={idea.id}` で使い、選択が変わるたびに作り直す。
 * 編集が止まって約1秒後に自動保存する。状態（採用・保留など）は、ボタンを押した時点で保存する。
 */
function IdeaForm({ idea }: { idea: Idea }) {
  const [title, setTitle] = useState(idea.title);
  const [body, setBody] = useState(idea.body);
  const [category, setCategory] = useState(idea.category);
  const [sceneId, setSceneId] = useState(idea.sceneId);
  const [entityId, setEntityId] = useState(idea.entityId);
  const [status, setStatus] = useState<SaveStatus>("idle");
  const categoryListId = useId();

  const ideas = useIdeaStore((s) => s.ideas);
  const chapters = useStoryStore((s) => s.chapters);
  const scenes = useStoryStore((s) => s.scenes);
  const entities = useWorldStore((s) => s.entities);

  const saverRef = useRef<Autosaver<IdeaInput> | null>(null);
  if (saverRef.current === null) {
    saverRef.current = new Autosaver<IdeaInput>(async (input) => {
      const updated = await updateIdea(idea.id, input);
      useIdeaStore.getState().applyIdea(updated);
    }, setStatus);
  }
  const saver = saverRef.current;

  // 別のアイデアへ移るときに、未保存の内容を保存する
  useEffect(() => {
    return () => {
      void saver.flush();
    };
  }, [saver]);

  /** 変更後の内容を反映して、保存を予約する。タイトルが空・文字数超過の間は保存しない。 */
  function change(next: Partial<IdeaInput>) {
    const input: IdeaInput = {
      title: next.title ?? title,
      body: next.body ?? body,
      category: next.category ?? category,
      sceneId: next.sceneId === undefined ? sceneId : next.sceneId,
      entityId: next.entityId === undefined ? entityId : next.entityId,
    };
    setTitle(input.title);
    setBody(input.body);
    setCategory(input.category);
    setSceneId(input.sceneId);
    setEntityId(input.entityId);
    if (!isValid(input)) return;
    saver.schedule(input);
  }

  async function onDelete() {
    const ok = await confirmDanger(
      `「${idea.title}」を削除しますか？\nこのアイデアから展開された案は残りますが、展開元の情報は外れます。`,
    );
    if (!ok) return;
    await saver.flush();
    await useIdeaStore.getState().removeIdea(idea.id);
    // 削除できたなら、保存し損ねた内容が残っていても意味がないので捨てる
    if (!useIdeaStore.getState().ideas.some((i) => i.id === idea.id)) saver.discard();
  }

  const existingCategories = [
    ...new Set(ideas.map((i) => i.category).filter((c) => c !== "")),
  ].sort((a, b) => a.localeCompare(b, "ja"));

  const sceneMissing = sceneId !== null && !Object.values(scenes).some((list) => list.some((s) => s.id === sceneId));
  const entityMissing = entityId !== null && !entities.some((e) => e.id === entityId);
  const problem = validationMessage({ title, body, category });

  return (
    <div className="mx-auto max-w-2xl space-y-6 px-8 py-8">
      <header>
        <div className="flex items-center gap-2">
          <input
            value={title}
            onChange={(e) => change({ title: e.target.value })}
            aria-label="タイトル"
            aria-invalid={problem !== null}
            className="c-input min-w-0 flex-1 text-h2 font-semibold"
          />
          <Menu
            label="アイデアのメニュー"
            items={[{ label: "このアイデアを削除", onSelect: () => void onDelete(), danger: true }]}
          />
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          {problem ? (
            <p role="alert" className="text-small text-danger">
              {problem}（直るまで保存されません）
            </p>
          ) : (
            <span />
          )}
          <SaveIndicator status={status} error={null} onRetry={() => void saver.flush()} />
        </div>
      </header>

      <section aria-label="状態" className="space-y-2">
        <h3 className="text-small font-medium">状態</h3>
        <SegmentedButtons
          label="状態を切り替え"
          options={STATUS_OPTIONS}
          value={idea.status}
          onChange={(next) => void useIdeaStore.getState().changeStatus(idea.id, next)}
        />
      </section>

      <label className="block">
        <span className="text-small font-medium">分類（自由入力）</span>
        <input
          value={category}
          list={categoryListId}
          onChange={(e) => change({ category: e.target.value })}
          placeholder="例：伏線、結末、キャラクターの掘り下げ"
          className="c-input mt-1"
        />
        <datalist id={categoryListId}>
          {existingCategories.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
      </label>

      <label className="block">
        <span className="text-small font-medium">本文</span>
        <textarea
          value={body}
          onChange={(e) => change({ body: e.target.value })}
          rows={12}
          placeholder="アイデアの内容を書きます"
          className="c-input mt-1 resize-y leading-relaxed"
        />
        <span className={`text-caption ${[...body].length > MAX_BODY ? "text-danger" : "text-ink-muted"}`}>
          {[...body].length.toLocaleString()} / {MAX_BODY.toLocaleString()}字
        </span>
      </label>

      <section aria-label="対象" className="grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className="text-small font-medium">対象のシーン（任意）</span>
          <select
            value={sceneId ?? ""}
            onChange={(e) => change({ sceneId: e.target.value === "" ? null : e.target.value })}
            className="c-input mt-1"
          >
            <option value="">（指定なし）</option>
            {sceneMissing && <option value={sceneId ?? ""}>（見つからないシーン）</option>}
            {chapters.map((c) =>
              (scenes[c.id] ?? []).length === 0 ? null : (
                <optgroup key={c.id} label={c.title}>
                  {(scenes[c.id] ?? []).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title}
                    </option>
                  ))}
                </optgroup>
              ),
            )}
          </select>
        </label>

        <label className="block">
          <span className="text-small font-medium">対象の人物・設定（任意）</span>
          <select
            value={entityId ?? ""}
            onChange={(e) => change({ entityId: e.target.value === "" ? null : e.target.value })}
            className="c-input mt-1"
          >
            <option value="">（指定なし）</option>
            {entityMissing && <option value={entityId ?? ""}>（見つからない項目）</option>}
            {ENTITY_KINDS.map((k) => {
              const items = entities.filter((e) => e.kind === k.kind);
              return items.length === 0 ? null : (
                <optgroup key={k.kind} label={k.label}>
                  {items.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name}
                    </option>
                  ))}
                </optgroup>
              );
            })}
          </select>
        </label>
      </section>
    </div>
  );
}

/** 保存できない入力ならその理由。問題なければ null。文字数は Rust 側と同じく「文字」で数える。 */
function validationMessage(input: Pick<IdeaInput, "title" | "body" | "category">): string | null {
  if (input.title.trim() === "") return "タイトルを入力してください";
  if ([...input.title.trim()].length > MAX_TITLE) return `タイトルは${MAX_TITLE}文字以内にしてください`;
  if ([...input.body].length > MAX_BODY) return `本文は${MAX_BODY.toLocaleString()}文字以内にしてください`;
  if (/[\r\n]/.test(input.category)) return "分類に改行は使えません";
  if ([...input.category.trim()].length > MAX_CATEGORY) return `分類は${MAX_CATEGORY}文字以内にしてください`;
  return null;
}

function isValid(input: IdeaInput): boolean {
  return validationMessage(input) === null;
}

/** 中央カラム（LAB）：選択中のアイデアの編集。 */
export function IdeaEditor() {
  const idea = useIdeaStore((s) => s.ideas.find((i) => i.id === s.selectedIdeaId) ?? null);
  const hasIdeas = useIdeaStore((s) => s.ideas.length > 0);
  const hasProject = useIdeaStore((s) => s.projectId !== null);

  if (!hasProject) {
    return <EmptyState title="作品が選択されていません" description="左上の作品セレクタで作品を選んでください。" />;
  }
  if (!idea) {
    return hasIdeas ? (
      <EmptyState
        className="py-12"
        title="アイデアを選んでください"
        description="左の一覧からアイデアを選ぶと、ここで編集できます。"
      />
    ) : (
      <EmptyState
        className="py-12"
        title="まだアイデアがありません"
        description="左下の「アイデアを追加」から最初のアイデアを作るか、下の「AIで展開」で案を出せます。"
      />
    );
  }
  return <IdeaForm key={idea.id} idea={idea} />;
}
