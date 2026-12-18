import type { ReactNode } from "react";
import { Button } from "../../components/ui/Button";
import { SparklesIcon } from "../../components/ui/icons";
import { useAiStore } from "../../stores/aiStore";
import type { AiDraft } from "./useAiDraft";

/** 「AIで作成」ボタン。AIタブで回答を作成中のときは押せない。 */
export function AiDraftButton(props: { label: string; onClick: () => void; draft: AiDraft; disabled?: boolean }) {
  const chatBusy = useAiStore((s) => s.generating);
  const busy = props.draft.state.status === "generating" || chatBusy;
  return (
    <Button onClick={props.onClick} disabled={props.disabled || busy} title={chatBusy ? "AIタブで回答を作成中です" : undefined}>
      <SparklesIcon />
      {props.label}
    </Button>
  );
}

export interface ApplyAction {
  label: string;
  onApply: (text: string) => void;
}

/**
 * AIの提案の表示と操作。提案は、利用者の文章と区別できる見た目で出し、
 * 「適用」を押すまで作品には反映しない（作品の決定権は作者にある）。
 */
export function DraftReview(props: {
  draft: AiDraft;
  /** 提案を作品へ反映する操作（最初のものを主操作として強調する）。反映したら、提案は閉じる。 */
  actions: ApplyAction[];
  /** 提案の下に添える補足（「現在の概要は置き換わります」など） */
  note?: ReactNode;
  /** 再生成するときの操作（直前と同じ内容で作り直す） */
  onRetry: () => void;
  /** 提案の表示用の文章に変える（JSONの提案を読みやすくするなど）。適用するのは元の提案のままで、表示だけを変える。 */
  display?: (text: string, generating: boolean) => string;
}) {
  const { state, cancel, discard } = props.draft;
  if (state.status === "idle") return null;

  const generating = state.status === "generating";
  return (
    <section
      aria-label="AIの提案"
      className="mt-3 space-y-2 rounded-lg border border-accent/30 bg-accent-soft/60 p-3 text-small"
    >
      <p className="flex items-center gap-1.5 text-caption font-semibold text-accent">
        <SparklesIcon size={14} />
        {generating ? "AIの提案（作成中…）" : "AIの提案（まだ反映されていません）"}
      </p>

      {state.text ? (
        <p className="whitespace-pre-wrap leading-relaxed text-ink">
          {props.display ? props.display(state.text, generating) : state.text}
          {generating && <span className="text-ink-muted">▍</span>}
        </p>
      ) : (
        generating && <p className="text-ink-muted">作品の内容を読み込んで考えています…</p>
      )}

      {state.status === "cancelled" && <p className="text-caption text-ink-muted">（中止しました）</p>}
      {state.error && (
        <p role="alert" className="text-danger">
          {state.error}
        </p>
      )}
      {state.status === "ready" && props.note && <p className="text-caption text-ink-muted">{props.note}</p>}

      <div className="flex flex-wrap justify-end gap-2">
        {generating ? (
          <Button onClick={() => void cancel()}>停止</Button>
        ) : (
          <>
            <Button variant="ghost" onClick={discard}>
              破棄
            </Button>
            <Button onClick={props.onRetry}>{state.status === "ready" ? "再生成" : "もう一度作成"}</Button>
            {state.status === "ready" &&
              props.actions.map((a, i) => (
                <Button
                  key={a.label}
                  variant={i === 0 ? "primary" : "secondary"}
                  onClick={() => {
                    a.onApply(state.text);
                    discard();
                  }}
                >
                  {a.label}
                </Button>
              ))}
          </>
        )}
      </div>
    </section>
  );
}
