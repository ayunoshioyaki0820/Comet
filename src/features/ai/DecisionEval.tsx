import { useState } from "react";
import { aiEvaluateDecision, aiSaveDecisionConfig } from "../../lib/api/ai";
import { toErrorMessage } from "../../lib/api/errors";
import { useAiStore } from "../../stores/aiStore";
import type { EvalReport } from "../../types/ai";
import { METHOD_LABEL } from "./capability";
import { applySuggestion, describeSuggestion, formatPercent, formatProbability, mistakes } from "./evalView";

const inputClass = "w-full rounded border border-current/30 bg-transparent px-2 py-1";

/**
 * 判定精度テスト。正解つきの文章・質問を、選んだモデルで判定して、正答率と閾値の目安を測る。
 * 作品データには触れず、測るだけでは何も保存しない。閾値の保存は、「このモデルに適用」を押したときだけ。
 */
export function DecisionEval() {
  const models = useAiStore((s) => s.models);
  const connected = useAiStore((s) => s.status?.connected === true);
  const [model, setModel] = useState("");
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<EvalReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [applied, setApplied] = useState<string | null>(null);

  async function run() {
    if (!model || running) return;
    setRunning(true);
    setError(null);
    setReport(null);
    setApplied(null);
    try {
      setReport(await aiEvaluateDecision(model));
    } catch (e) {
      setError(toErrorMessage(e));
    } finally {
      setRunning(false);
    }
  }

  async function apply() {
    if (!report?.suggestion) return;
    setApplied(null);
    try {
      const saved = await aiSaveDecisionConfig(report.model, applySuggestion(report.config, report.suggestion));
      setApplied(
        `${report.model} の閾値を保存しました（Yes ${formatPercent(saved.yesThreshold)} 以上／No ${formatPercent(saved.noThreshold)} 以下）。`,
      );
    } catch (e) {
      setApplied(toErrorMessage(e));
    }
  }

  const s = report?.summary;
  const wrong = report ? mistakes(report.items) : [];

  return (
    <details className="text-xs">
      <summary className="cursor-pointer font-semibold opacity-70">判定精度テスト（開発用）</summary>
      <div className="mt-2 space-y-2">
        <p className="opacity-60">
          正解つきの文章と質問（8場面・32問）を判定して、正答率と、確定扱いにしてよい確率の目安を測ります。モデルの読み込みを含めて数分かかることがあります。問題数は少ないので、結果は目安です。
        </p>
        <div className="flex items-center gap-2">
          <select
            value={model}
            onChange={(e) => setModel(e.target.value)}
            disabled={!connected || running}
            aria-label="精度を測るモデル"
            className={inputClass}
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
            className="shrink-0 rounded border border-current/30 px-3 py-1 disabled:opacity-40"
          >
            {running ? "測定中…" : "精度を測る"}
          </button>
        </div>

        {error && (
          <p role="alert" className="text-red-500">
            {error}
          </p>
        )}

        {report && s && (
          <div className="space-y-2">
            {report.warnings.map((w) => (
              <p key={w} className="text-amber-500">
                {w}
              </p>
            ))}

            <ul className="space-y-0.5 rounded border border-current/15 p-2">
              <li>
                正答率：<b>{formatPercent(s.accuracy)}</b>（{s.correct}／{s.answered} 問。判定できなかった質問 {s.unavailable} 問）
              </li>
              <li>確率が取れた質問：{s.withProbability}／{s.total} 問</li>
              <li>
                現在の閾値（Yes {formatPercent(report.config.yesThreshold)} 以上／No {formatPercent(report.config.noThreshold)} 以下）で確定扱い：
                {s.confident} 問、その正答率 {formatPercent(s.confidentAccuracy)}。不確か：{s.uncertain} 問
              </li>
              <li>確率の二乗誤差（小さいほど確率が正解と合っている）：{s.brier ?? "-"}</li>
              <li className="opacity-70">
                モデルの呼び出し {report.calls} 回／{(report.elapsedMs / 1000).toFixed(0)} 秒
              </li>
            </ul>

            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <caption className="pb-1 text-left opacity-70">閾値ごとの確定扱い（確率が取れた質問が対象）</caption>
                <thead>
                  <tr className="opacity-70">
                    <th className="pr-2 font-normal">閾値</th>
                    <th className="pr-2 font-normal">確定扱い</th>
                    <th className="pr-2 font-normal">正答率</th>
                    <th className="font-normal">割合</th>
                  </tr>
                </thead>
                <tbody>
                  {report.sweep.map((p) => (
                    <tr
                      key={p.threshold}
                      className={report.suggestion?.yesThreshold === p.threshold ? "font-semibold text-emerald-500" : ""}
                    >
                      <td className="pr-2">{formatPercent(p.threshold)}</td>
                      <td className="pr-2">
                        {p.confident} 問
                      </td>
                      <td className="pr-2">{formatPercent(p.accuracy)}</td>
                      <td>{formatPercent(p.coverage)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <p>{describeSuggestion(report.suggestion, report.targetAccuracy)}</p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void apply()}
                disabled={report.suggestion === null}
                className="rounded border border-current/30 px-3 py-1 disabled:opacity-40"
              >
                提案の閾値をこのモデルに適用
              </button>
              {applied && <span className="opacity-80">{applied}</span>}
            </div>

            {wrong.length > 0 && (
              <details>
                <summary className="cursor-pointer opacity-70">誤答（{wrong.length} 問）</summary>
                <ul className="mt-1 space-y-1">
                  {wrong.map((i) => (
                    <li key={`${i.caseId}:${i.question}`} className="rounded border border-current/15 p-1">
                      <div>{i.question}</div>
                      <div className="opacity-70">
                        正解：{i.expected ? "Yes" : "No"}／答え：{i.answer ? "Yes" : "No"}（{formatProbability(i.probability)}）／
                        {METHOD_LABEL[i.method]}
                      </div>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
      </div>
    </details>
  );
}
