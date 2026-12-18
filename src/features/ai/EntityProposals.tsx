import { useState } from "react";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { CloseIcon } from "../../components/ui/icons";
import { parseEntityProposals } from "../../lib/ai/drafts";
import {
  BEFORE_APPLY_LABEL,
  describePlan,
  EXISTING_MODE_LABEL,
  planMerge,
  type ExistingMode,
  type MergePlan,
} from "../../lib/ai/proposalMerge";
import { toErrorMessage } from "../../lib/api/errors";
import { ENTITY_KINDS, KIND_LABEL } from "../../lib/world/kinds";
import { useStoryStore } from "../../stores/storyStore";
import { useUiStore } from "../../stores/uiStore";
import { useWorldStore } from "../../stores/worldStore";
import type { EntityKind } from "../../types/knowledge";
import { confirmDanger } from "../story/ui";
import { addEntitiesToWorld, type AddEntitiesResult } from "./addEntities";

interface Row {
  id: number;
  name: string;
  kind: EntityKind;
  summary: string;
  /** 項目名→内容。値は直せる。「追加しない」項目は、ここから外す。 */
  attributes: Record<string, string>;
  checked: boolean;
  /** 同じ名前の項目がすでにWORLDにあるときの扱い。既定は上書きしない。 */
  mode: ExistingMode;
}

const MODES: readonly ExistingMode[] = ["link", "summary", "attributesAdd", "attributesOverwrite"];

function resultMessage(r: AddEntitiesResult): string {
  const parts: string[] = [];
  if (r.created.length > 0) parts.push(`${r.created.length}件をWORLDに追加して、このシーンに関連付けました`);
  if (r.updated.length > 0)
    parts.push(`登録済みの${r.updated.length}件の内容を更新しました（更新前の内容は、履歴に「${BEFORE_APPLY_LABEL}」として残しています）`);
  if (r.linkedExisting.length > 0) parts.push(`登録済みの${r.linkedExisting.length}件をこのシーンに関連付けました`);
  if (r.alreadyLinked.length > 0) parts.push(`${r.alreadyLinked.length}件はすでに関連付け済みでした`);
  return parts.length > 0 ? `${parts.join("。")}。` : "追加・更新された項目はありません。";
}

/** 上書きの内容（現在 → 提案）を見せる。上書きするのは、ここに出ている変更だけ。 */
function MergePreview({ plan }: { plan: MergePlan }) {
  if (plan.unchanged) {
    return (
      <p className="text-caption text-ink-muted">
        登録済みの内容と同じか、反映できる内容がないため、変更はありません（関連付けだけ行います）。
      </p>
    );
  }
  return (
    <div aria-label="変更内容の確認" className="space-y-1.5 rounded-md border border-warning/40 bg-surface-sub p-2 text-caption">
      <p className="text-ink-muted">
        実行前に確認します。上書きする前の内容は、履歴に「{BEFORE_APPLY_LABEL}」として残します。
      </p>
      {plan.summaryChange && (
        <div className="space-y-0.5">
          <p className="font-medium">概要</p>
          <p className="text-ink-muted">現在</p>
          <p className="max-h-24 overflow-auto whitespace-pre-wrap">{plan.summaryChange.from.trim() || "（空）"}</p>
          <p className="text-ink-muted">提案</p>
          <p className="max-h-24 overflow-auto whitespace-pre-wrap">{plan.summaryChange.to}</p>
        </div>
      )}
      {plan.attributeChanges.length > 0 && (
        <div className="space-y-0.5">
          <p className="font-medium">属性</p>
          <ul className="space-y-0.5">
            {plan.attributeChanges.map((c) => (
              <li key={c.key} className="whitespace-pre-wrap break-words">
                {c.kind === "add" ? (
                  <>
                    ＋ {c.key}：{c.to}
                  </>
                ) : (
                  <>
                    {c.key}：{c.from} → {c.to}
                  </>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/**
 * AIが提案した項目（人物・場所・組織・世界設定）を、WORLDに追加する確認画面。
 * 追加する項目の選択と、名前・種類・概要・属性の修正（種類の既定はAIの提案。属性は内容の修正と、追加しない項目の取り消し）ができる。
 * 「追加」を押すまで、作品のデータは変わらない。
 * すでにWORLDにある名前の項目は新しく作らず、このシーンへの関連付けを行う。その概要・属性は、行ごとに選んだときだけ上書きする
 * （既定は上書きしない。上書きする行は、現在と提案の違いを見せ、実行前に確認する）。
 * `kinds` を指定すると、その種類の提案だけを読み取る（省略するとすべて）。
 */
export function EntityProposals({
  sceneId,
  text,
  kinds,
  onClose,
}: {
  sceneId: string;
  text: string;
  kinds?: readonly EntityKind[];
  onClose: () => void;
}) {
  const projectId = useStoryStore((s) => s.projectId);
  const entities = useWorldStore((s) => s.entities);
  const [parsed] = useState(() => parseEntityProposals(text, { kinds }));
  const [rows, setRows] = useState<Row[]>(() =>
    parsed.proposals.map((p, i) => ({
      id: i,
      name: p.name,
      kind: p.kind,
      summary: p.summary,
      attributes: p.attributes,
      checked: true,
      mode: "link",
    })),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<AddEntitiesResult | null>(null);

  const byName = new Map(entities.map((e) => [e.name.trim(), e]));
  const selected = rows.filter((r) => r.checked && r.name.trim() !== "");

  function update(id: number, patch: Partial<Pick<Row, "name" | "kind" | "summary" | "checked" | "mode">>) {
    // 名前を変えると、別の登録済みの項目に当たることがあるので、上書きの選択は「上書きしない」に戻す
    const next = patch.name !== undefined ? { ...patch, mode: "link" as const } : patch;
    setRows((cur) => cur.map((r) => (r.id === id ? { ...r, ...next } : r)));
  }

  function setAttribute(id: number, key: string, value: string) {
    setRows((cur) => cur.map((r) => (r.id === id ? { ...r, attributes: { ...r.attributes, [key]: value } } : r)));
  }

  function removeAttribute(id: number, key: string) {
    setRows((cur) =>
      cur.map((r) => {
        if (r.id !== id) return r;
        const rest = { ...r.attributes };
        delete rest[key];
        return { ...r, attributes: rest };
      }),
    );
  }

  async function onAdd() {
    if (!projectId || busy || selected.length === 0) return;
    setError(null);

    // 上書きする行があれば、内容を示して、実行前に確認する（キャンセルなら何も変えない）
    const overwrites = selected.flatMap((row) => {
      const existing = byName.get(row.name.trim());
      if (!existing || row.mode === "link") return [];
      const plan = planMerge(existing, row, row.mode);
      return plan.unchanged ? [] : [{ name: existing.name, plan }];
    });
    if (overwrites.length > 0) {
      const lines = overwrites.map((o) => `・${o.name}：${describePlan(o.plan)}`);
      const ok = await confirmDanger(
        `次の登録済みの項目を上書きします。\n${lines.join("\n")}\n\n上書きする前の内容は、履歴に「${BEFORE_APPLY_LABEL}」として残します。`,
        "上書きして追加",
      );
      if (!ok) return;
    }

    setBusy(true);
    try {
      setResult(await addEntitiesToWorld(projectId, sceneId, selected.map((r) => ({ ...r, onExisting: r.mode }))));
    } catch (e) {
      setError(toErrorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (result) {
    return (
      <section aria-label="WORLDへの追加結果" className="mt-3 space-y-2 rounded-lg border border-line bg-surface p-3 text-small">
        <p role="status">{resultMessage(result)}</p>
        {result.failed.length > 0 && (
          <ul role="alert" className="space-y-0.5 border-l-2 border-danger pl-3 text-danger">
            {result.failed.map((f) => (
              <li key={f.name}>
                {f.name}：{f.reason}
              </li>
            ))}
          </ul>
        )}
        <div className="flex justify-end gap-2">
          {(result.created.length > 0 || result.updated.length > 0) && (
            <Button onClick={() => useUiStore.getState().setWorkspace("world")}>WORLDで確認</Button>
          )}
          <Button variant="primary" onClick={onClose}>
            閉じる
          </Button>
        </div>
      </section>
    );
  }

  if (rows.length === 0) {
    return (
      <section aria-label="WORLDに追加" className="mt-3 space-y-2 rounded-lg border border-line bg-surface p-3 text-small">
        <p className="text-ink-muted">
          {parsed.format === "json"
            ? "追加できる項目は見つかりませんでした（該当するものがないと判断されました）。"
            : "項目として読み取れませんでした。回答の形式が違うか、途中で切れている可能性があります。もう一度作成してください。"}
        </p>
        <div className="flex justify-end">
          <Button onClick={onClose}>閉じる</Button>
        </div>
      </section>
    );
  }

  return (
    <section aria-label="WORLDに追加" className="mt-3 space-y-3 rounded-lg border border-accent/30 bg-surface p-3 text-small">
      <div>
        <h3 className="text-body font-semibold">WORLDに追加</h3>
        <p className="mt-0.5 text-caption text-ink-muted">
          追加する項目を選び、必要なら名前・種類・概要・属性を直してください。追加した項目は、このシーンにも関連付けます。登録済みの項目の内容は、既定では変更しません。
        </p>
      </div>

      <ul className="space-y-2">
        {rows.map((row) => {
          const existing = byName.get(row.name.trim());
          const label = row.name || "この項目";
          const hasSummary = row.summary.trim() !== "";
          const hasAttributes = Object.values(row.attributes).some((v) => v.trim() !== "");
          const showSummary = !existing || row.mode === "summary";
          const showAttributes = !existing || row.mode === "attributesAdd" || row.mode === "attributesOverwrite";
          const attributeEntries = Object.entries(row.attributes);
          return (
            <li key={row.id} className="space-y-1 rounded-md border border-line p-2">
              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={row.checked}
                  onChange={(e) => update(row.id, { checked: e.target.checked })}
                  aria-label={`${label}を追加する`}
                  className="shrink-0 accent-[var(--color-accent)]"
                />
                <input
                  value={row.name}
                  onChange={(e) => update(row.id, { name: e.target.value })}
                  aria-label="名前"
                  className="c-input c-input--inline min-w-0 flex-1"
                />
                {existing ? (
                  <Badge tone="warning">登録済み（{KIND_LABEL[existing.kind]}）</Badge>
                ) : (
                  <select
                    value={row.kind}
                    onChange={(e) => update(row.id, { kind: e.target.value as EntityKind })}
                    aria-label={`${label}の種類`}
                    className="c-input c-input--sm w-auto shrink-0"
                  >
                    {ENTITY_KINDS.map((k) => (
                      <option key={k.kind} value={k.kind}>
                        {k.label}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {existing && (
                <div className="ml-6 space-y-1.5">
                  <label className="block">
                    <span className="text-caption text-ink-muted">
                      WORLDにある「{existing.name}」（{KIND_LABEL[existing.kind]}）を、このシーンに関連付けます。
                      {existing.kind !== row.kind && `提案の種類（${KIND_LABEL[row.kind]}）とは違いますが、登録済みの種類のままです。`}
                      登録済みの内容は：
                    </span>
                    <select
                      value={row.mode}
                      onChange={(e) => update(row.id, { mode: e.target.value as ExistingMode })}
                      aria-label={`${label}の登録済みの内容の扱い`}
                      className="c-input c-input--sm mt-0.5"
                    >
                      {MODES.map((mode) => (
                        <option
                          key={mode}
                          value={mode}
                          disabled={
                            (mode === "summary" && !hasSummary) ||
                            ((mode === "attributesAdd" || mode === "attributesOverwrite") && !hasAttributes)
                          }
                        >
                          {EXISTING_MODE_LABEL[mode]}
                        </option>
                      ))}
                    </select>
                  </label>
                  {row.mode === "link" ? (
                    <p className="text-caption text-ink-muted">概要・属性は変更しません。</p>
                  ) : (
                    <MergePreview plan={planMerge(existing, row, row.mode)} />
                  )}
                </div>
              )}

              {showSummary && (
                <textarea
                  value={row.summary}
                  onChange={(e) => update(row.id, { summary: e.target.value })}
                  rows={2}
                  aria-label={`${label}の概要`}
                  placeholder="概要（任意）"
                  className="c-input c-input--inline ml-6 w-[calc(100%-1.5rem)] resize-y"
                />
              )}
              {showAttributes && attributeEntries.length > 0 && (
                <ul aria-label={`${label}の属性`} className="ml-6 space-y-1">
                  {attributeEntries.map(([key, value]) => (
                    <li key={key} className="flex items-start gap-1.5">
                      <span className="w-20 shrink-0 break-words pt-1.5 text-caption text-ink-muted">{key}</span>
                      <textarea
                        value={value}
                        onChange={(e) => setAttribute(row.id, key, e.target.value)}
                        rows={1}
                        aria-label={`${label}の${key}`}
                        className="c-input c-input--inline min-w-0 flex-1 resize-y"
                      />
                      <button
                        type="button"
                        aria-label={`${label}の${key}を追加しない`}
                        title="この属性は追加しない"
                        onClick={() => removeAttribute(row.id, key)}
                        className="c-icon-btn c-icon-btn--sm"
                      >
                        <CloseIcon />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>

      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}

      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose} disabled={busy}>
          キャンセル
        </Button>
        <Button variant="primary" onClick={() => void onAdd()} disabled={busy || selected.length === 0 || !projectId}>
          {busy ? "追加中…" : `WORLDに追加（${selected.length}件）`}
        </Button>
      </div>
    </section>
  );
}
