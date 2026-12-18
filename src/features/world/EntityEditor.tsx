import { useEffect, useId, useRef, useState } from "react";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { CloseIcon, PlusIcon } from "../../components/ui/icons";
import { Menu } from "../../components/ui/Menu";
import { updateEntity } from "../../lib/api/knowledge";
import { Autosaver, type SaveStatus } from "../../lib/editor/autosave";
import { cleanAliases } from "../../lib/world/aliases";
import {
  duplicateKeys,
  fromRows,
  newRow,
  toRows,
  type AttributeRow,
} from "../../lib/world/attributes";
import { ATTRIBUTE_PRESETS, KIND_LABEL } from "../../lib/world/kinds";
import { useEntityHistoryStore } from "../../stores/entityHistoryStore";
import { useWorldStore } from "../../stores/worldStore";
import type { Entity } from "../../types/knowledge";
import { AiDraftButton, DraftReview } from "../ai/DraftReview";
import { useAiDraft } from "../ai/useAiDraft";
import { SaveIndicator } from "../story/SaveIndicator";
import { confirmDanger } from "../story/ui";
import { AliasEditor } from "./AliasEditor";

interface SavePayload {
  name: string;
  summary: string;
  attributes: Record<string, string>;
  aliases: string[];
}

/**
 * 1件分の編集フォーム。`key={entity.id}` で使い、選択が変わるたびに作り直す。
 * 編集が止まって約1秒後に自動保存する（STORYの本文と同じ仕組み）。
 */
function EntityForm({ entity }: { entity: Entity }) {
  const [name, setName] = useState(entity.name);
  const [summary, setSummary] = useState(entity.summary);
  const [rows, setRows] = useState<AttributeRow[]>(() => toRows(entity.attributes));
  const [aliases, setAliases] = useState<string[]>(entity.aliases);
  const [status, setStatus] = useState<SaveStatus>("idle");
  const ai = useAiDraft();
  const summaryId = useId();
  const pendingSummary = useWorldStore((s) => s.pendingSummary);

  const saverRef = useRef<Autosaver<SavePayload> | null>(null);
  if (saverRef.current === null) {
    saverRef.current = new Autosaver<SavePayload>(async (p) => {
      const updated = await updateEntity(entity.id, p.name, p.summary, p.attributes, p.aliases);
      useWorldStore.getState().applyEntity(updated);
    }, setStatus);
  }
  const saver = saverRef.current;

  // 別の項目へ移るときに、未保存の内容を保存する
  useEffect(() => {
    return () => {
      void saver.flush();
    };
  }, [saver]);

  /** 変更後の内容を反映して、保存を予約する。名前が空の間は保存しない。 */
  function change(next: { name?: string; summary?: string; rows?: AttributeRow[]; aliases?: string[] }) {
    const n = next.name ?? name;
    const s = next.summary ?? summary;
    const r = next.rows ?? rows;
    const a = next.aliases ?? aliases;
    if (next.name !== undefined) setName(n);
    if (next.summary !== undefined) setSummary(s);
    if (next.rows !== undefined) setRows(r);
    if (next.aliases !== undefined) setAliases(a);
    if (n.trim() === "") return;
    saver.schedule({ name: n, summary: s, attributes: fromRows(r), aliases: cleanAliases(n, a) });
  }

  function updateRow(id: number, patch: Partial<Pick<AttributeRow, "key" | "value">>) {
    change({ rows: rows.map((row) => (row.id === id ? { ...row, ...patch } : row)) });
  }

  // AIタブの「概要に反映」の依頼。フォームが単独で反映・保存する（自動保存と食い違わないように）
  useEffect(() => {
    if (!pendingSummary || pendingSummary.entityId !== entity.id) return;
    const next =
      pendingSummary.mode === "append" && summary.trim() !== ""
        ? `${summary.trimEnd()}\n\n${pendingSummary.text}`
        : pendingSummary.text;
    change({ summary: next });
    useWorldStore.getState().clearPendingSummary();
  }, [pendingSummary]); // eslint-disable-line react-hooks/exhaustive-deps

  async function onDelete() {
    const ok = await confirmDanger(
      `「${entity.name}」を削除しますか？\n他の項目との関係や、シーンとの関連付けも削除されます。`,
    );
    if (!ok) return;
    await saver.flush();
    await useWorldStore.getState().removeEntity(entity.id);
    // 削除できたなら、保存し損ねた内容が残っていても意味がないので捨てる
    if (!useWorldStore.getState().entities.some((e) => e.id === entity.id)) saver.discard();
  }

  const presetsToAdd = ATTRIBUTE_PRESETS[entity.kind].filter(
    (preset) => !rows.some((row) => row.key.trim() === preset),
  );
  const duplicates = duplicateKeys(rows);
  const listId = `attribute-keys-${entity.kind}`;
  const nameEmpty = name.trim() === "";

  function generateSummary() {
    void ai.generate("entitySummary", {
      entityId: entity.id,
      name: name.trim(),
      kindLabel: KIND_LABEL[entity.kind],
    });
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6 px-8 py-8">
      <header>
        <div className="flex items-center gap-2">
          <Badge>{KIND_LABEL[entity.kind]}</Badge>
          <div className="ml-auto flex items-center gap-2">
            <SaveIndicator status={status} error={null} onRetry={() => void saver.flush()} />
            <Menu
              label="項目のメニュー"
              items={[{ label: "この項目を削除", onSelect: () => void onDelete(), danger: true }]}
            />
          </div>
        </div>
        <input
          value={name}
          onChange={(e) => change({ name: e.target.value })}
          aria-label="名前"
          aria-invalid={nameEmpty}
          className="c-input mt-2 text-h2 font-semibold"
        />
        {nameEmpty && (
          <p role="alert" className="mt-1 text-small text-danger">
            名前を入力してください（空の間は保存されません）。
          </p>
        )}
      </header>

      <AliasEditor name={name} aliases={aliases} onChange={(next) => change({ aliases: next })} />

      <div>
        <div className="flex items-center justify-between gap-2">
          <label htmlFor={summaryId} className="text-small font-medium">
            概要
          </label>
          <AiDraftButton label="AIで概要を作成" draft={ai} disabled={nameEmpty} onClick={generateSummary} />
        </div>
        <textarea
          id={summaryId}
          value={summary}
          onChange={(e) => change({ summary: e.target.value })}
          rows={5}
          placeholder={`この${KIND_LABEL[entity.kind]}について、物語に関わる要点を書きます`}
          className="c-input mt-1 resize-y leading-relaxed"
        />
        <DraftReview
          draft={ai}
          onRetry={generateSummary}
          actions={[{ label: "概要に適用", onApply: (t) => change({ summary: t }) }]}
          note={summary.trim() !== "" ? "現在の概要は、この提案で置き換わります。" : undefined}
        />
      </div>

      <section aria-label="属性" className="space-y-2">
        <h3 className="text-small font-medium">属性</h3>

        <datalist id={listId}>
          {ATTRIBUTE_PRESETS[entity.kind].map((p) => (
            <option key={p} value={p} />
          ))}
        </datalist>

        {rows.length === 0 ? (
          <p className="text-small text-ink-muted">属性はまだありません。下のボタンから追加できます。</p>
        ) : (
          <ul className="space-y-2">
            {rows.map((row) => (
              <li key={row.id} className="flex items-start gap-2">
                <input
                  value={row.key}
                  list={listId}
                  onChange={(e) => updateRow(row.id, { key: e.target.value })}
                  placeholder="項目名"
                  aria-label="項目名"
                  className="c-input c-input--sm w-32 shrink-0"
                />
                <textarea
                  value={row.value}
                  onChange={(e) => updateRow(row.id, { value: e.target.value })}
                  rows={1}
                  placeholder="内容"
                  aria-label={`${row.key || "項目"}の内容`}
                  className="c-input c-input--sm min-w-0 flex-1 resize-y"
                />
                <button
                  type="button"
                  aria-label="この項目を削除"
                  title="この項目を削除"
                  onClick={() => change({ rows: rows.filter((r) => r.id !== row.id) })}
                  className="c-icon-btn"
                >
                  <CloseIcon />
                </button>
              </li>
            ))}
          </ul>
        )}

        {duplicates.length > 0 && (
          <p className="border-l-2 border-warning pl-3 text-small">
            同じ項目名があります（{duplicates.join("、")}）。保存されるのは後の行の内容です。
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button onClick={() => change({ rows: [...rows, newRow()] })}>
            <PlusIcon />
            項目を追加
          </Button>
          {presetsToAdd.map((preset) => (
            <button
              key={preset}
              type="button"
              onClick={() => change({ rows: [...rows, newRow(preset)] })}
              className="c-chip border border-dashed border-line"
            >
              ＋ {preset}
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}

/** 中央カラム（WORLD）：選択中の人物・場所・組織・設定の編集。 */
export function EntityEditor() {
  const entity = useWorldStore((s) => s.entities.find((e) => e.id === s.selectedEntityId) ?? null);
  const hasEntities = useWorldStore((s) => s.entities.length > 0);
  const hasProject = useWorldStore((s) => s.projectId !== null);
  // 履歴からの復元に成功したら増える。フォームを作り直して、戻した内容を表示・自動保存の基準にする
  const reloadToken = useEntityHistoryStore((s) => s.reloadToken);

  if (!hasProject) {
    return <EmptyState title="作品が選択されていません" description="左上の作品セレクタで作品を選んでください。" />;
  }
  if (!entity) {
    return hasEntities ? (
      <EmptyState
        title="項目を選んでください"
        description="左の一覧から人物・場所・組織・世界設定を選ぶと、ここで編集できます。"
      />
    ) : (
      <EmptyState
        title="まだ設定がありません"
        description="左下の「項目を追加」から、人物・場所・組織・世界設定を追加してください。シーンとの関連付けや、AIによる概要の作成にも使えます。"
      />
    );
  }
  return <EntityForm key={`${entity.id}:${reloadToken}`} entity={entity} />;
}
