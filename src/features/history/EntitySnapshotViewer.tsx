import { useEffect, type ReactNode } from "react";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { attributeLines, changedFields, type EntityContent } from "../../lib/history/entityDiff";
import { formatSnapshotTime, KIND_LABEL } from "../../lib/history/snapshots";
import { useEntityHistoryStore } from "../../stores/entityHistoryStore";
import { confirmDanger } from "../story/ui";

function Section({ heading, changed, children }: { heading: string; changed: boolean; children: ReactNode }) {
  return (
    <div>
      <h4 className="flex items-center gap-2 text-caption font-semibold text-ink-muted">
        {heading}
        {changed && <Badge tone="warning">異なる</Badge>}
      </h4>
      <div className="mt-0.5 text-body">{children}</div>
    </div>
  );
}

function ContentColumn({
  heading,
  content,
  changed,
}: {
  heading: string;
  content: EntityContent;
  changed: { name: boolean; summary: boolean; attributes: boolean };
}) {
  const lines = attributeLines(content.attributes);
  return (
    <section aria-label={heading} className="flex min-h-0 flex-1 flex-col rounded-lg border border-line">
      <header className="border-b border-line px-3 py-2">
        <h3 className="text-body font-semibold">{heading}</h3>
      </header>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-2">
        <Section heading="名前" changed={changed.name}>
          <p className="break-words font-medium">{content.name}</p>
        </Section>
        <Section heading="概要" changed={changed.summary}>
          {content.summary.trim() === "" ? (
            <p className="text-ink-muted">（概要なし）</p>
          ) : (
            <p className="whitespace-pre-wrap break-words leading-relaxed">{content.summary}</p>
          )}
        </Section>
        <Section heading="属性" changed={changed.attributes}>
          {lines.length === 0 ? (
            <p className="text-ink-muted">（属性なし）</p>
          ) : (
            <dl className="space-y-1.5">
              {lines.map((line) => (
                <div key={line.key}>
                  <dt className="text-small font-semibold text-ink-muted">{line.key}</dt>
                  <dd className="whitespace-pre-wrap break-words">
                    {line.value === "" ? <span className="text-ink-muted">（空）</span> : line.value}
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </Section>
      </div>
    </section>
  );
}

/**
 * 選んだ履歴と現在の内容（名前・概要・属性）を並べて確認するダイアログ。
 * 「この版に戻す」を押して確認したときだけ復元する。戻す前の内容は「復元前の状態」として履歴に残る。
 */
export function EntitySnapshotViewer() {
  const viewing = useEntityHistoryStore((s) => s.viewing);
  const busy = useEntityHistoryStore((s) => s.busy);
  const error = useEntityHistoryStore((s) => s.error);

  // Escで閉じる（復元の実行中は閉じない）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !useEntityHistoryStore.getState().busy) useEntityHistoryStore.getState().closeViewer();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!viewing) return null;
  const { snapshot, current } = viewing;
  const past: EntityContent = { name: snapshot.name, summary: snapshot.summary, attributes: snapshot.attributes };
  const changed = changedFields(past, current);
  const nothingChanged = !changed.name && !changed.summary && !changed.attributes;

  async function onRestore() {
    if (!viewing || busy) return;
    const ok = await confirmDanger(
      "この版に戻しますか？\n今の内容は「復元前の状態」として履歴に残るので、あとで元に戻せます。",
      "戻す",
    );
    if (!ok) return;
    await useEntityHistoryStore.getState().restore(viewing.snapshot.id);
  }

  return (
    <Modal label="履歴の確認">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-h3 font-semibold">履歴の確認</h2>
          <p className="mt-0.5 text-small text-ink-muted">
            {KIND_LABEL[snapshot.kind]}・{formatSnapshotTime(snapshot.createdAt)}
            {snapshot.label !== "" && <>・{snapshot.label}</>}
          </p>
          <p className="mt-0.5 text-caption text-ink-muted">
            名前・概要・属性を比べています。戻しても、種類（人物・場所など）や他の項目との関係は変わりません。
          </p>
        </div>
        <Button onClick={() => useEntityHistoryStore.getState().closeViewer()} disabled={busy}>
          閉じる
        </Button>
      </header>

      {nothingChanged && (
        <p className="text-small text-ink-muted">この履歴は、現在の内容と同じです。戻しても変わりません。</p>
      )}

      <div className="flex min-h-0 flex-1 gap-3">
        <ContentColumn heading="履歴の内容" content={past} changed={changed} />
        <ContentColumn heading="現在の内容" content={current} changed={changed} />
      </div>

      {error && (
        <p role="alert" className="text-small text-danger">
          {error}
        </p>
      )}

      <footer className="flex items-center justify-end gap-2">
        <Button variant="ghost" onClick={() => useEntityHistoryStore.getState().closeViewer()} disabled={busy}>
          戻さずに閉じる
        </Button>
        <Button variant="primary" onClick={() => void onRestore()} disabled={busy || nothingChanged}>
          {busy ? "処理中…" : "この版に戻す"}
        </Button>
      </footer>
    </Modal>
  );
}
