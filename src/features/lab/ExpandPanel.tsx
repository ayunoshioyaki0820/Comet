import { useEffect, useRef, useState } from "react";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { SparklesIcon } from "../../components/ui/icons";
import {
  charCount,
  DEFAULT_COUNT,
  expandBlocker,
  MAX_COUNT,
  MAX_INSTRUCTION_CHARS,
} from "../../lib/lab/expand";
import { ENTITY_KINDS } from "../../lib/world/kinds";
import { useAiStore } from "../../stores/aiStore";
import { useExpandStore, type CandidateItem } from "../../stores/expandStore";
import { useIdeaStore } from "../../stores/ideaStore";
import { useStoryStore } from "../../stores/storyStore";
import { useWorldStore } from "../../stores/worldStore";
import type { ExpandSource, ExpandStartKind } from "../../types/expand";
import { SourceList } from "../ai/AiPanel";
import { confirmDanger } from "../story/ui";

const KIND_OPTIONS: ReadonlyArray<{ kind: ExpandStartKind; label: string }> = [
  { kind: "idea", label: "選択中のアイデア" },
  { kind: "scene", label: "シーン" },
  { kind: "entity", label: "人物・設定" },
];

const COUNT_OPTIONS = Array.from({ length: MAX_COUNT }, (_, i) => i + 1);

/** 候補1件。保存すると「保存済み」になり、アイデアを開ける。 */
function CandidateCard({
  candidate,
  onSave,
  onOpen,
}: {
  candidate: CandidateItem;
  onSave: () => void;
  onOpen: () => void;
}) {
  return (
    <li className="c-card space-y-2">
      <h4 className="text-body font-semibold">{candidate.title}</h4>
      <p className="whitespace-pre-wrap text-body leading-relaxed">{candidate.body}</p>
      <div className="flex items-center justify-end gap-2">
        {candidate.saved ? (
          <>
            <Badge tone="success">保存済み</Badge>
            <Button onClick={onOpen}>開く</Button>
          </>
        ) : (
          <Button variant="primary" onClick={onSave} disabled={candidate.saving}>
            {candidate.saving ? "保存中…" : "保存"}
          </Button>
        )}
      </div>
    </li>
  );
}

/**
 * 中央カラム（LAB）の下に置く「AIで展開」。
 * 起点（アイデア・シーン・人物/設定）と指示から、AIが複数の案を出す。案は「候補」として見せるだけで、
 * 「保存」を押した案だけがアイデアになる。Ollamaに接続できなくても、手入力・保存・管理は使える。
 */
export function ExpandPanel() {
  const projectId = useIdeaStore((s) => s.projectId);
  const ideas = useIdeaStore((s) => s.ideas);
  const selectedIdeaId = useIdeaStore((s) => s.selectedIdeaId);
  const chapters = useStoryStore((s) => s.chapters);
  const scenes = useStoryStore((s) => s.scenes);
  const entities = useWorldStore((s) => s.entities);

  const aiSettings = useAiStore((s) => s.settings);
  const aiStatus = useAiStore((s) => s.status);
  const checking = useAiStore((s) => s.checking);

  const status = useExpandStore((s) => s.status);
  const candidates = useExpandStore((s) => s.candidates);
  const warnings = useExpandStore((s) => s.warnings);
  const sources = useExpandStore((s) => s.sources);
  const truncated = useExpandStore((s) => s.truncated);
  const error = useExpandStore((s) => s.error);

  const [kind, setKind] = useState<ExpandStartKind>("idea");
  const [sceneId, setSceneId] = useState("");
  const [entityId, setEntityId] = useState("");
  const [instruction, setInstruction] = useState("");
  const [count, setCount] = useState(DEFAULT_COUNT);
  const rootRef = useRef<HTMLElement | null>(null);

  // 設定・接続状態がまだ無ければ取得する（AIタブを開いていなくても、モデルと接続を確認するため）
  useEffect(() => {
    const ai = useAiStore.getState();
    if (!ai.settings || !ai.status) void ai.refresh();
  }, []);

  if (!projectId) return null;

  const running = status === "running";
  const connected = aiStatus?.connected === true;
  const model = aiSettings?.model ? aiSettings.model : null;

  const selectedIdea = ideas.find((i) => i.id === selectedIdeaId) ?? null;
  // 削除されたシーン・設定が選ばれたままにならないよう、存在するものだけを有効にする
  const sceneExists = sceneId !== "" && Object.values(scenes).some((list) => list.some((s) => s.id === sceneId));
  const entityExists = entityId !== "" && entities.some((e) => e.id === entityId);
  const sourceId =
    kind === "idea" ? (selectedIdea?.id ?? "") : kind === "scene" ? (sceneExists ? sceneId : "") : entityExists ? entityId : "";
  const source: ExpandSource | null = sourceId === "" ? null : { kind, id: sourceId };

  const blocker = expandBlocker({ source, model, instruction, count });
  const remaining = MAX_INSTRUCTION_CHARS - charCount(instruction);
  const unsaved = candidates.filter((c) => !c.saved);
  const hasUnsaved = unsaved.length > 0;
  const canGenerate = connected && !checking && !running && source !== null && blocker === null;

  async function onGenerate() {
    if (!canGenerate || !projectId || !source || !model) return;
    if (hasUnsaved && !(await confirmDanger("保存していない候補は消えます。新しく生成しますか？"))) return;
    await useExpandStore.getState().generate({ projectId, source, instruction, count, model });
  }

  /** 保存していない候補を、上から順にすべて保存する。 */
  async function saveAll() {
    for (const c of useExpandStore.getState().candidates) {
      if (!c.saved && !c.saving) await useExpandStore.getState().saveCandidate(c.key);
    }
  }

  function openIdea(ideaId: string | null) {
    if (!ideaId) return;
    const ideaStore = useIdeaStore.getState();
    // 絞り込みで一覧から隠れないよう、絞り込みを解除して選択する
    ideaStore.setStatusFilter("all");
    ideaStore.setCategoryFilter(null);
    ideaStore.select(ideaId);
    rootRef.current?.closest("main")?.scrollTo({ top: 0, behavior: "smooth" });
  }

  const sceneLabel = selectedIdea ? `「${selectedIdea.title}」` : null;
  const reason = !connected
    ? checking || aiStatus === null
      ? "Ollamaへの接続を確認しています…"
      : "AIに接続できないため、生成は使えません"
    : blocker;

  return (
    <section
      ref={rootRef}
      aria-label="AIで展開"
      className="mx-auto max-w-2xl space-y-4 border-t border-line px-8 py-8"
    >
      <header>
        <h2 className="flex items-center gap-2 text-h3 font-semibold">
          <SparklesIcon size={18} />
          AIで展開
        </h2>
        <p className="mt-1 text-small text-ink-muted">
          起点と指示から、AIが複数の案を出します。案は候補として表示するだけで、「保存」を押した案だけがアイデアになります。
        </p>
      </header>

      {!checking && aiStatus !== null && !connected && (
        <div role="status" className="c-card space-y-2 text-small">
          <p className="leading-relaxed">
            {aiStatus.error ?? "AIに接続できません。"}
            {aiSettings?.provider === "openai"
              ? "接続先のURL・APIキー・ネットワークを確認してから「再確認」を押してください。"
              : "Ollamaを起動してから「再確認」を押してください。"}
            アイデアの手入力・保存・分類・状態管理は、このまま使えます。
          </p>
          <Button onClick={() => void useAiStore.getState().refresh()}>再確認</Button>
        </div>
      )}

      <fieldset disabled={running} className="space-y-4 disabled:opacity-60">
        <label className="block">
          <span className="text-small font-medium">展開の起点</span>
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as ExpandStartKind)}
            className="c-input mt-1"
          >
            {KIND_OPTIONS.map((o) => (
              <option key={o.kind} value={o.kind}>
                {o.label}
              </option>
            ))}
          </select>
        </label>

        {kind === "idea" && (
          <p className="text-small">
            {sceneLabel ? (
              <>
                起点：<span className="font-medium">{sceneLabel}</span>（上で編集中のアイデア）
              </>
            ) : (
              <span className="text-ink-muted">左の一覧でアイデアを選ぶと、それを起点にできます。</span>
            )}
          </p>
        )}

        {kind === "scene" && (
          <label className="block">
            <span className="text-small font-medium">起点のシーン</span>
            <select
              value={sceneExists ? sceneId : ""}
              onChange={(e) => setSceneId(e.target.value)}
              className="c-input mt-1"
            >
              <option value="">（選んでください）</option>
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
        )}

        {kind === "entity" && (
          <label className="block">
            <span className="text-small font-medium">起点の人物・設定</span>
            <select
              value={entityExists ? entityId : ""}
              onChange={(e) => setEntityId(e.target.value)}
              className="c-input mt-1"
            >
              <option value="">（選んでください）</option>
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
        )}

        <label className="block">
          <span className="text-small font-medium">指示（任意）</span>
          <textarea
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
            rows={3}
            placeholder="例：もっと意外な展開で／主人公の過去に触れる案を中心に"
            className="c-input mt-1 resize-y"
          />
          <span className={`text-caption ${remaining < 0 ? "text-danger" : "text-ink-muted"}`}>
            {remaining >= 0 ? `残り${remaining.toLocaleString()}文字` : `${(-remaining).toLocaleString()}文字超過`}
          </span>
        </label>

        <label className="block">
          <span className="text-small font-medium">案の数</span>
          <select
            value={count}
            onChange={(e) => setCount(Number(e.target.value))}
            className="c-input mt-1 w-28"
          >
            {COUNT_OPTIONS.map((n) => (
              <option key={n} value={n}>
                {n}件
              </option>
            ))}
          </select>
        </label>
      </fieldset>

      <div className="flex flex-wrap items-center gap-3">
        {running ? (
          <Button onClick={() => void useExpandStore.getState().cancel()}>中止</Button>
        ) : (
          <Button variant="primary" onClick={() => void onGenerate()} disabled={!canGenerate}>
            候補を生成
          </Button>
        )}
        {!running && reason && <span className="text-small text-ink-muted">{reason}</span>}
        {model && !running && <span className="text-caption text-ink-faint">使用モデル：{model}</span>}
      </div>

      {running && (
        <p role="status" className="text-small text-ink-muted">
          生成しています…。モデルやPCの性能によっては、数十秒から数分かかることがあります。「中止」でいつでも止められます。
        </p>
      )}

      {error && (
        <p role="alert" className="text-small text-danger">
          {error}
        </p>
      )}
      {status === "cancelled" && <p className="text-small text-ink-muted">生成を中止しました。</p>}
      {warnings.length > 0 && (
        <ul role="status" className="space-y-0.5 border-l-2 border-warning pl-3 text-small">
          {warnings.map((w, i) => (
            <li key={i}>{w}</li>
          ))}
        </ul>
      )}
      {truncated && (
        <p className="border-l-2 border-warning pl-3 text-small">
          作品情報が長いため、一部を省略してAIに渡しました。内容が足りない場合は、起点を絞るか、AIタブの設定でコンテキスト長を大きくしてください。
        </p>
      )}

      {candidates.length > 0 && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-body font-semibold">候補（{candidates.length}件）</h3>
            {unsaved.length >= 2 && (
              <Button onClick={() => void saveAll()}>未保存の{unsaved.length}件をすべて保存</Button>
            )}
          </div>
          <p className="text-caption text-ink-muted">
            候補は保存するまでアイデア一覧に入りません。保存後は、エディタで編集できます。
          </p>
          <ul className="space-y-3">
            {candidates.map((c) => (
              <CandidateCard
                key={c.key}
                candidate={c}
                onSave={() => void useExpandStore.getState().saveCandidate(c.key)}
                onOpen={() => openIdea(c.ideaId)}
              />
            ))}
          </ul>
        </div>
      )}

      {sources.length > 0 && <SourceList sources={sources} truncated={truncated} />}
    </section>
  );
}
