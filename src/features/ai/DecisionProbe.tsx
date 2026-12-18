import { useEffect, useState } from "react";
import { aiListCapabilities, aiProbeDecision } from "../../lib/api/ai";
import { toErrorMessage } from "../../lib/api/errors";
import { useAiStore } from "../../stores/aiStore";
import type { ModelCapability, ProbeReport } from "../../types/ai";
import { capabilityStatus, METHOD_LABEL, STATUS_LABEL } from "./capability";

const pct = (v: number | null | undefined) => (v == null ? "-" : `${Math.round(v * 100)}%`);
const yn = (v: boolean) => (v ? "はい" : "いいえ");

/** 開発用の診断。モデルが判定エンジンに使えるかを実測し、結果をコピーできる。作品データには触れない。 */
export function DecisionProbe() {
  const models = useAiStore((s) => s.models);
  const connected = useAiStore((s) => s.status?.connected === true);
  const version = useAiStore((s) => s.status?.version ?? null);
  const [capabilities, setCapabilities] = useState<ModelCapability[]>([]);
  const [model, setModel] = useState("");
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<ProbeReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function loadCapabilities() {
    try {
      setCapabilities(await aiListCapabilities());
    } catch (e) {
      setError(toErrorMessage(e));
    }
  }

  useEffect(() => {
    void loadCapabilities();
  }, []);

  async function run() {
    if (!model || running) return;
    setRunning(true);
    setError(null);
    setReport(null);
    setCopied(false);
    try {
      setReport(await aiProbeDecision(model));
      await loadCapabilities();
    } catch (e) {
      setError(toErrorMessage(e));
    } finally {
      setRunning(false);
    }
  }

  const json = report ? JSON.stringify(report, null, 2) : "";

  async function copy() {
    try {
      await navigator.clipboard.writeText(json);
      setCopied(true);
    } catch {
      setError("コピーできませんでした。下のテキストを選択して手動でコピーしてください。");
    }
  }

  const s = report?.summary;

  return (
    <details className="text-xs">
      <summary className="cursor-pointer font-semibold opacity-70">診断：判定エンジン（開発用）</summary>
      <div className="mt-2 space-y-2">
        <p className="opacity-60">
          選んだモデルが「高速な判定」に使えるかを調べます。作品のデータには触れません。モデルの読み込みを含め、数十秒〜数分かかることがあります。
        </p>
        <div className="flex items-center gap-2">
          <select
            value={model}
            onChange={(e) => setModel(e.target.value)}
            disabled={!connected || running}
            aria-label="検証するモデル"
            className="min-w-0 flex-1 rounded border border-current/30 bg-transparent px-2 py-1"
          >
            <option value="">モデルを選択…</option>
            {models.map((m) => (
              <option key={m.name} value={m.name}>
                {m.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => void run()}
            disabled={!connected || !model || running}
            className="rounded border border-current/30 px-3 py-1 disabled:opacity-40"
          >
            {running ? "検証中…" : "検証する"}
          </button>
        </div>

        {capabilities.length > 0 && (
          <ul className="space-y-0.5 rounded border border-current/15 p-2" aria-label="検証済みのモデル">
            {capabilities.map((c) => {
              const status = capabilityStatus(
                c,
                models.find((m) => m.name === c.model),
                version,
              );
              return (
                <li key={c.model} className="flex flex-wrap items-baseline gap-x-2">
                  <b>{c.model}</b>
                  <span>{METHOD_LABEL[c.recommended] ?? c.recommended}</span>
                  <span className={status === "stale" ? "text-amber-500" : "opacity-60"}>
                    {STATUS_LABEL[status]}（{new Date(c.verifiedAt).toLocaleDateString("ja-JP")}）
                  </span>
                </li>
              );
            })}
          </ul>
        )}

        {error && (
          <p role="alert" className="text-red-500">
            {error}
          </p>
        )}

        {report && s && (
          <div className="space-y-2">
            {report.warmupError ? (
              <p className="text-red-500">{report.warmupError}</p>
            ) : (
              <ul className="space-y-0.5 rounded border border-current/15 p-2">
                <li>
                  推奨される方式（暫定）：<b>{METHOD_LABEL[s.recommended] ?? s.recommended}</b>
                </li>
                <li>確率（logprobs）の取得：{yn(s.logprobsSupported)}</li>
                <li>
                  Yes/Noが先頭の1トークンになる（英語／日本語）：{yn(s.singleTokenDecision)}／{yn(s.singleTokenDecisionJa)}
                </li>
                <li>Yes/Noに入った確率の最小値：{pct(s.minCoverage)}</li>
                <li>
                  正答率（Yes/No／選択肢／一括）：{pct(s.noulAccuracy)}／{pct(s.choiceAccuracy)}／{pct(s.batchAccuracy)}
                </li>
                <li>
                  一括＋確率（位置の特定・確率の取得・正答）：{yn(s.batchLogprobsOk)}／正答率 {pct(s.batchLogprobsAccuracy)}／確率の最小値 {pct(s.batchLogprobsMinCoverage)}
                </li>
                {report.timing && (
                  <li>
                    4問の所要時間（順次／並列／一括／一括+確率）：{report.timing.sequentialMs}／{report.timing.parallelMs}／
                    {report.timing.batchMs}／{report.timing.batchLogprobsMs} ms
                  </li>
                )}
                {report.longTiming && (
                  <li>
                    長文（{report.longTiming.chars}字）の所要時間（1問ずつ／一括+確率）：{report.longTiming.sequential.wallMs}／
                    {report.longTiming.batchLogprobs.wallMs} ms
                    （入力の処理 {report.longTiming.sequential.promptTokens}／{report.longTiming.batchLogprobs.promptTokens} トークン、
                    {report.longTiming.sequential.promptEvalMs}／{report.longTiming.batchLogprobs.promptEvalMs} ms）／正答
                    {report.longTiming.sequential.correct}／{report.longTiming.batchLogprobs.correct} 問
                  </li>
                )}
                <li>失敗した呼び出し：{s.failedCalls}件</li>
                {s.notes.map((n) => (
                  <li key={n} className="opacity-70">
                    {n}
                  </li>
                ))}
              </ul>
            )}
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => void copy()} className="rounded border border-current/30 px-2 py-1">
                結果をコピー
              </button>
              {copied && <span className="opacity-70">コピーしました</span>}
            </div>
            <textarea
              readOnly
              value={json}
              rows={8}
              aria-label="検証結果（JSON）"
              className="w-full resize-y rounded border border-current/30 bg-transparent px-2 py-1 font-mono text-[11px]"
            />
          </div>
        )}
      </div>
    </details>
  );
}
