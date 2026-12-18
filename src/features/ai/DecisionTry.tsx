import { useEffect, useState } from "react";
import { aiDecide, aiGetDecisionConfig, aiSaveDecisionConfig } from "../../lib/api/ai";
import { toErrorMessage } from "../../lib/api/errors";
import { useAiStore } from "../../stores/aiStore";
import type { DecisionConfig, DecisionReport } from "../../types/ai";
import { METHOD_LABEL } from "./capability";
import {
  buildTask,
  DECISION_STATUS_LABEL,
  describeOutput,
  FALLBACK_LABEL,
  TASK_KIND_LABEL,
  type TaskKind,
} from "./decisionInput";

const inputClass = "w-full rounded border border-current/30 bg-transparent px-2 py-1";

/**
 * 判定エンジンの試用。文章を貼り付けて、質問を判定する。作品データには触れず、何も保存しない。
 * 結果は提案であり、確定事実ではない。確率が低い・信頼できない場合は、理由と次の手段が表示される。
 */
export function DecisionTry() {
  const models = useAiStore((s) => s.models);
  const connected = useAiStore((s) => s.status?.connected === true);
  const [model, setModel] = useState("");
  const [text, setText] = useState("");
  const [kind, setKind] = useState<TaskKind>("noul");
  const [questions, setQuestions] = useState("");
  const [question, setQuestion] = useState("");
  const [options, setOptions] = useState("");
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<DecisionReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [config, setConfig] = useState<DecisionConfig | null>(null);
  const [minCoverage, setMinCoverage] = useState("");
  const [yesThreshold, setYesThreshold] = useState("");
  const [noThreshold, setNoThreshold] = useState("");
  const [configMessage, setConfigMessage] = useState<string | null>(null);

  function showConfig(c: DecisionConfig) {
    setConfig(c);
    setMinCoverage(String(c.minCoverage));
    setYesThreshold(String(c.yesThreshold));
    setNoThreshold(String(c.noThreshold));
  }

  // 閾値はモデルごとに保存する。選択中のモデルの閾値を読み込む
  useEffect(() => {
    setConfigMessage(null);
    if (!model) {
      setConfig(null);
      return;
    }
    aiGetDecisionConfig(model)
      .then(showConfig)
      .catch((e) => setError(toErrorMessage(e)));
  }, [model]);

  async function run() {
    if (!model || running) return;
    if (text.trim() === "") {
      setError("判定する文章を入力してください。");
      return;
    }
    const built = buildTask({ kind, questions, question, options });
    if (!built.ok) {
      setError(built.error);
      return;
    }
    setRunning(true);
    setError(null);
    setReport(null);
    try {
      setReport(await aiDecide(model, text, built.task));
    } catch (e) {
      setError(toErrorMessage(e));
    } finally {
      setRunning(false);
    }
  }

  async function saveConfig() {
    if (!model) return;
    const next = {
      minCoverage: Number(minCoverage),
      yesThreshold: Number(yesThreshold),
      noThreshold: Number(noThreshold),
    };
    setConfigMessage(null);
    try {
      showConfig(await aiSaveDecisionConfig(model, next));
      setConfigMessage("保存しました。");
    } catch (e) {
      setConfigMessage(toErrorMessage(e));
    }
  }

  return (
    <details className="text-xs">
      <summary className="cursor-pointer font-semibold opacity-70">判定エンジンを試す（開発用）</summary>
      <div className="mt-2 space-y-2">
        <p className="opacity-60">
          文章に対する質問を、判定エンジンで判定します。診断で検証済みのモデルは確率つきで判定します。未検証のモデルでも、出力の形式が合えば結果を返します（自己申告で、確信度なし）。結果は提案であり、作品のデータは変更しません。
        </p>

        <select
          value={model}
          onChange={(e) => setModel(e.target.value)}
          disabled={!connected || running}
          aria-label="判定に使うモデル"
          className={inputClass}
        >
          <option value="">モデルを選択…</option>
          {models.map((m) => (
            <option key={m.name} value={m.name}>
              {m.name}
            </option>
          ))}
        </select>

        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={5}
          placeholder="判定する文章（シーンの本文など）"
          aria-label="判定する文章"
          className={inputClass}
        />

        <select
          value={kind}
          onChange={(e) => setKind(e.target.value as TaskKind)}
          aria-label="判定の種類"
          className={inputClass}
        >
          {(Object.keys(TASK_KIND_LABEL) as TaskKind[]).map((k) => (
            <option key={k} value={k}>
              {TASK_KIND_LABEL[k]}
            </option>
          ))}
        </select>

        {kind === "noul" ? (
          <textarea
            value={questions}
            onChange={(e) => setQuestions(e.target.value)}
            rows={3}
            placeholder="質問（1行につき1つ。例：ミナはこの場面に登場しますか？）"
            aria-label="質問（Yes/No）"
            className={inputClass}
          />
        ) : (
          <input
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="質問"
            aria-label="質問"
            className={inputClass}
          />
        )}
        {kind === "choice" && (
          <textarea
            value={options}
            onChange={(e) => setOptions(e.target.value)}
            rows={3}
            placeholder="選択肢（1行につき1つ。2〜8個）"
            aria-label="選択肢"
            className={inputClass}
          />
        )}

        <button
          type="button"
          onClick={() => void run()}
          disabled={!connected || !model || running}
          className="rounded border border-current/30 px-3 py-1 disabled:opacity-40"
        >
          {running ? "判定中…" : "判定する"}
        </button>

        {error && (
          <p role="alert" className="text-red-500">
            {error}
          </p>
        )}

        {report && (
          <div className="space-y-2">
            <p className="opacity-60">
              モデルの呼び出し {report.calls} 回／{(report.elapsedMs / 1000).toFixed(1)} 秒
            </p>
            {report.warnings.map((w) => (
              <p key={w} className="text-amber-500">
                {w}
              </p>
            ))}
            <ul className="space-y-2">
              {report.decisions.map((d) => (
                <li key={d.id} className="space-y-0.5 rounded border border-current/15 p-2">
                  <div className="font-semibold">{d.question}</div>
                  <div>{describeOutput(d.output, d.answer)}</div>
                  <div className="opacity-70">
                    {DECISION_STATUS_LABEL[d.status]}／{METHOD_LABEL[d.method]}
                  </div>
                  {d.fallback !== "none" && <div className="text-amber-500">{FALLBACK_LABEL[d.fallback]}</div>}
                  {d.reasons.map((r) => (
                    <div key={r} className="opacity-80">
                      理由：{r}
                    </div>
                  ))}
                  {d.notes.map((n) => (
                    <div key={n} className="opacity-60">
                      {n}
                    </div>
                  ))}
                </li>
              ))}
            </ul>
          </div>
        )}

        <fieldset className="space-y-1 rounded border border-current/15 p-2">
          <legend className="px-1 opacity-70">閾値（選択中のモデル用）</legend>
          <label className="flex items-center justify-between gap-2">
            確率を信頼する下限（0.5〜1）
            <input
              type="number"
              step="0.01"
              value={minCoverage}
              onChange={(e) => setMinCoverage(e.target.value)}
              className="w-20 rounded border border-current/30 bg-transparent px-1 py-0.5"
            />
          </label>
          <label className="flex items-center justify-between gap-2">
            Yesと判定する確率（0.5より大きく1以下）
            <input
              type="number"
              step="0.01"
              value={yesThreshold}
              onChange={(e) => setYesThreshold(e.target.value)}
              className="w-20 rounded border border-current/30 bg-transparent px-1 py-0.5"
            />
          </label>
          <label className="flex items-center justify-between gap-2">
            Noと判定する確率（0以上0.5未満）
            <input
              type="number"
              step="0.01"
              value={noThreshold}
              onChange={(e) => setNoThreshold(e.target.value)}
              className="w-20 rounded border border-current/30 bg-transparent px-1 py-0.5"
            />
          </label>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void saveConfig()}
              disabled={config === null}
              className="rounded border border-current/30 px-2 py-1 disabled:opacity-40"
            >
              閾値を保存
            </button>
            {configMessage && <span className="opacity-70">{configMessage}</span>}
          </div>
        </fieldset>
      </div>
    </details>
  );
}
