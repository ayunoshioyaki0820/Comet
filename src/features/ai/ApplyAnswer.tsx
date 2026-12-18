import { useState } from "react";
import { Button } from "../../components/ui/Button";
import { appendToSummary, CHARACTERS_HEADING, cleanDraft, parseEntityProposals } from "../../lib/ai/drafts";
import type { ChatMessage } from "../../stores/aiStore";
import { useStoryStore } from "../../stores/storyStore";
import { useWorldStore } from "../../stores/worldStore";
import { EntityProposals } from "./EntityProposals";

/**
 * AIタブの回答を、シーン概要／設定の概要に反映する操作。
 * 自由な指示（「このシーンの概要を作って」など）で作らせた回答も、ここから反映できる。
 * 対象は、その回答を求めたときに開いていたシーン・項目（`focus`）。後から別の画面を開いていても、取り違えない。
 * 押しただけでは変わらず、「置き換える」か「末尾に追記」を選んで初めて反映する。
 */
export function ApplyAnswer({ message }: { message: ChatMessage }) {
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const focus = message.focus;

  const scene = useStoryStore((s) => {
    if (!focus?.sceneId) return null;
    for (const list of Object.values(s.scenes)) {
      const found = list.find((sc) => sc.id === focus.sceneId);
      if (found) return found;
    }
    return null;
  });
  const entity = useWorldStore((s) => (focus?.entityId ? (s.entities.find((e) => e.id === focus.entityId) ?? null) : null));
  const selectedEntityId = useWorldStore((s) => s.selectedEntityId);
  const updateSceneSummary = useStoryStore((s) => s.updateSceneSummary);
  const requestSummary = useWorldStore((s) => s.requestSummary);

  const text = cleanDraft(message.content);
  if (message.role !== "assistant" || message.status !== "done" || text === "") return null;

  // 設定は、編集フォームが開いている（選択中の）ときだけ反映できる。フォームが保存を担当するため
  const target = scene
    ? { label: "シーン", name: scene.title }
    : entity && entity.id === selectedEntityId
      ? { label: "設定", name: entity.name }
      : null;
  if (!target) return null;

  // 設定の提案（人物・場所・組織・世界設定のJSON、または見出し「【登場人物】」で始まる行形式）は、概要ではなくWORLDへ追加する。
  // 見出しの無い普通の文章を、人物の行として読まないようにする
  const proposals = parseEntityProposals(text);
  const isEntities =
    !!scene &&
    proposals.proposals.length > 0 &&
    (proposals.format === "json" || (proposals.format === "lines" && text.startsWith(CHARACTERS_HEADING)));
  const onlyCharacters = proposals.proposals.every((p) => p.kind === "character");

  function apply(mode: "replace" | "append") {
    if (scene) {
      void updateSceneSummary(scene.id, mode === "replace" ? text : appendToSummary(scene.summary, text));
    } else if (entity) {
      requestSummary(entity.id, text, mode);
    }
    setOpen(false);
    setDone(mode === "replace" ? "概要を置き換えました。" : "概要の末尾に追記しました。");
  }

  if (done) {
    return (
      <p role="status" className="mt-1 text-left text-caption text-ink-muted">
        {done}
      </p>
    );
  }
  if (adding && scene) {
    return <EntityProposals sceneId={scene.id} text={text} onClose={() => setAdding(false)} />;
  }
  if (!open) {
    return (
      <div className="mt-1 text-left">
        {isEntities ? (
          <Button variant="ghost" onClick={() => setAdding(true)}>
            {onlyCharacters ? "WORLDの人物に追加…" : "WORLDに追加…"}
          </Button>
        ) : (
          <Button variant="ghost" onClick={() => setOpen(true)}>
            概要に反映…
          </Button>
        )}
      </div>
    );
  }
  return (
    <div className="mt-1 space-y-2 rounded-md border border-line bg-surface-sub p-2 text-left text-caption">
      <p>
        {target.label}「{target.name}」の概要に、この回答を反映します。
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => apply("replace")}>
          置き換える
        </Button>
        <Button onClick={() => apply("append")}>末尾に追記</Button>
        <Button variant="ghost" onClick={() => setOpen(false)}>
          キャンセル
        </Button>
      </div>
    </div>
  );
}
