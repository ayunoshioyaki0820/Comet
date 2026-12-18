import { useEffect } from "react";
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { countChars } from "../../lib/editor/text";
import { formatSnapshotTime, KIND_LABEL } from "../../lib/history/snapshots";
import { useHistoryStore } from "../../stores/historyStore";
import { confirmDanger } from "../story/ui";

function TextColumn({ heading, meta, text }: { heading: string; meta: string; text: string }) {
  return (
    <section aria-label={heading} className="flex min-h-0 flex-1 flex-col rounded-lg border border-line">
      <header className="border-b border-line px-3 py-2">
        <h3 className="text-body font-semibold">{heading}</h3>
        <p className="text-caption text-ink-muted">{meta}</p>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
        {text.trim() === "" ? (
          <p className="text-body text-ink-muted">（本文なし）</p>
        ) : (
          <p className="whitespace-pre-wrap break-words text-body leading-relaxed">{text}</p>
        )}
      </div>
    </section>
  );
}

/**
 * 選んだ履歴と現在の本文を並べて確認するダイアログ。
 * 「この版に戻す」を押して確認したときだけ復元する。戻す前の本文は「復元前の状態」として履歴に残る。
 */
export function SnapshotViewer() {
  const viewing = useHistoryStore((s) => s.viewing);
  const busy = useHistoryStore((s) => s.busy);
  const error = useHistoryStore((s) => s.error);

  // Escで閉じる（復元の実行中は閉じない）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !useHistoryStore.getState().busy) useHistoryStore.getState().closeViewer();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!viewing) return null;
  const { snapshot, currentText } = viewing;

  async function onRestore() {
    if (!viewing || busy) return;
    const ok = await confirmDanger(
      "この版に戻しますか？\n今の本文は「復元前の状態」として履歴に残るので、あとで元に戻せます。",
      "戻す",
    );
    if (!ok) return;
    await useHistoryStore.getState().restore(viewing.snapshot.id);
  }

  const kind = KIND_LABEL[snapshot.kind];
  const when = formatSnapshotTime(snapshot.createdAt);

  return (
    <Modal label="履歴の確認">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-h3 font-semibold">履歴の確認</h2>
          <p className="mt-0.5 text-small text-ink-muted">
            {kind}・{when}
            {snapshot.label !== "" && <>・{snapshot.label}</>}
          </p>
          <p className="mt-0.5 text-caption text-ink-muted">
            本文だけを比べています。戻しても、シーンのタイトル・概要は変わりません。
          </p>
        </div>
        <Button onClick={() => useHistoryStore.getState().closeViewer()} disabled={busy}>
          閉じる
        </Button>
      </header>

      <div className="flex min-h-0 flex-1 gap-3">
        <TextColumn
          heading="履歴の本文"
          meta={`${snapshot.charCount.toLocaleString("ja-JP")} 文字`}
          text={snapshot.contentText}
        />
        <TextColumn
          heading="現在の本文"
          meta={`${countChars(currentText).toLocaleString("ja-JP")} 文字`}
          text={currentText}
        />
      </div>

      {error && (
        <p role="alert" className="text-small text-danger">
          {error}
        </p>
      )}

      <footer className="flex items-center justify-end gap-2">
        <Button variant="ghost" onClick={() => useHistoryStore.getState().closeViewer()} disabled={busy}>
          戻さずに閉じる
        </Button>
        <Button variant="primary" onClick={() => void onRestore()} disabled={busy}>
          {busy ? "処理中…" : "この版に戻す"}
        </Button>
      </footer>
    </Modal>
  );
}
