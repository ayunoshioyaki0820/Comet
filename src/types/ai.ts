/** Rust側 `ai::*` の型（camelCase）と対応する。 */

export interface ProviderStatus {
  connected: boolean;
  version: string | null;
  baseUrl: string;
  error: string | null;
}

export interface ModelInfo {
  name: string;
  sizeBytes: number | null;
  parameterSize: string | null;
  family: string | null;
  quantization: string | null;
  modifiedAt: string | null;
}

/** AIの接続先の種類。ollama：Ollama／openai：OpenAI互換API（OpenAI・OpenRouter・LM Studioなど） */
export type AiProviderKind = "ollama" | "openai";

export interface AiSettings {
  /** 使っている接続先の種類 */
  provider: AiProviderKind;
  /** Ollamaの接続先 */
  baseUrl: string;
  /** OpenAI互換APIの接続先（例：https://api.openai.com/v1） */
  openaiBaseUrl: string;
  model: string | null;
  numCtx: number;
  /** 使っている接続先がこのPC内か。false のときは作品データが外部に送られる可能性がある */
  isLocal: boolean;
  /** OpenAI互換APIの接続先（このPCの外）へ、作品の内容を送ることに同意しているか */
  remoteConsent: boolean;
  /** APIキーが保存されているか（キー自体は取得できない） */
  hasApiKey: boolean;
}

/** AIに渡した情報の参照元。元データのIDを持つ。kind: scene | entity | relation | project */
export interface SourceRef {
  kind: string;
  id: string;
  title: string;
}

/** AIへ送る会話履歴の1件（system は送れない） */
export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export type ChatEvent =
  | { type: "started"; runId: string; sources: SourceRef[]; truncated: boolean }
  | { type: "token"; text: string }
  | { type: "done"; promptTokens: number | null; completionTokens: number | null }
  | { type: "cancelled" }
  | { type: "failed"; message: string };

export interface ChatOutcome {
  runId: string;
  status: "completed" | "cancelled" | "failed";
  error: string | null;
}

export type RunStatus = "running" | "completed" | "cancelled" | "failed";

export interface AiRun {
  id: string;
  projectId: string;
  kind: string;
  model: string;
  status: RunStatus;
  prompt: string;
  response: string;
  contextRefs: SourceRef[];
  contextChars: number;
  error: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  startedAt: number;
  finishedAt: number | null;
}

// ---- 判定エンジンの技術検証（Rust側 ai::decision::probe と対応） ----

export interface CandidateView {
  token: string;
  prob: number;
}

export interface NoulCaseResult {
  style: string; // "en" | "ja"
  id: string;
  question: string;
  expectedYes: boolean;
  answerText: string;
  firstToken: string | null;
  firstTokenPolarity: "yes" | "no" | null;
  skippedLeadingTokens: number;
  topAvailable: boolean;
  logprobsPresent: boolean;
  logprobsError: string | null;
  top: CandidateView[];
  yes: number;
  no: number;
  other: number;
  coverage: number;
  pYes: number | null;
  correctByProb: boolean | null;
  correctByText: boolean | null;
  thinkingChars: number;
  elapsedMs: number;
  error: string | null;
}

export interface ChoiceCaseResult {
  id: string;
  question: string;
  expected: string;
  answerText: string;
  firstToken: string | null;
  topAvailable: boolean;
  logprobsPresent: boolean;
  top: CandidateView[];
  labelProbs: Array<{ label: string; prob: number }>;
  coverage: number;
  selectedByProb: string | null;
  correctByProb: boolean | null;
  correctByText: boolean | null;
  elapsedMs: number;
  error: string | null;
}

export interface BatchResult {
  ok: boolean;
  answers: Array<{ id: string; expected: boolean; answer: boolean | null }>;
  correct: number;
  total: number;
  rawText: string;
  elapsedMs: number;
  error: string | null;
}

export interface BatchLogprobCase {
  id: string;
  expected: boolean;
  valueToken: string | null;
  top: CandidateView[];
  trueMass: number;
  falseMass: number;
  other: number;
  coverage: number;
  pTrue: number | null;
  correctByProb: boolean | null;
}

export interface BatchLogprobResult {
  ok: boolean;
  logprobsPresent: boolean;
  logprobsError: string | null;
  cases: BatchLogprobCase[];
  accuracy: number | null;
  minCoverage: number | null;
  rawText: string;
  elapsedMs: number;
  error: string | null;
}

export interface MethodTiming {
  wallMs: number;
  promptTokens: number;
  promptEvalMs: number;
  outputTokens: number;
  evalMs: number;
  correct: number;
  total: number;
  error: string | null;
}

export interface LongTimingResult {
  chars: number;
  sequential: MethodTiming;
  batchLogprobs: MethodTiming;
}

export interface TimingResult {
  sequentialMs: number;
  parallelMs: number;
  batchMs: number;
  batchLogprobsMs: number;
  parallelCorrect: number;
  total: number;
}

export type ProbeRecommendation =
  | "batch-logprobs"
  | "logprobs"
  | "structured-batch"
  | "individual-text"
  | "none";

export interface ProbeSummary {
  logprobsSupported: boolean;
  singleTokenDecision: boolean;
  singleTokenDecisionJa: boolean;
  minCoverage: number | null;
  noulAccuracy: number | null;
  choiceAccuracy: number | null;
  batchOk: boolean;
  batchAccuracy: number | null;
  batchLogprobsOk: boolean;
  batchLogprobsAccuracy: number | null;
  batchLogprobsMinCoverage: number | null;
  failedCalls: number;
  thinkingControl: boolean;
  recommended: ProbeRecommendation;
  notes: string[];
}

export interface ProbeReport {
  model: string;
  ollamaVersion: string | null;
  numCtx: number;
  warmupMs: number | null;
  warmupLoadMs: number | null;
  warmupError: string | null;
  noul: NoulCaseResult[];
  choice: ChoiceCaseResult[];
  batch: BatchResult | null;
  batchLogprobs: BatchLogprobResult | null;
  timing: TimingResult | null;
  longTiming: LongTimingResult | null;
  summary: ProbeSummary;
}

/** 保存されている、モデルごとの判定への対応状況（Rust側 ai::decision::capability と対応） */
export interface ModelCapability {
  model: string;
  /** 検証したときのモデルの更新日時。入れ替えの判定に使う */
  modelModifiedAt: string | null;
  ollamaVersion: string | null;
  /** UNIXミリ秒 */
  verifiedAt: number;
  logprobs: boolean;
  yesNoSingleToken: boolean;
  minYesNoCoverage: number | null;
  batchLogprobs: boolean;
  structuredOutput: boolean;
  thinkingControl: boolean;
  recommended: ProbeRecommendation;
}

// ---- 判定エンジン本体（Rust側 ai::decision::engine / config と対応） ----

/** 判定の依頼。質問は文章（シーンの本文など）に対して行う */
export type DecisionTask =
  | { type: "noul"; questions: string[] }
  | { type: "choice"; question: string; options: string[] }
  | { type: "score"; question: string };

/** 判定の結果。仕様の返却形式に対応する（noul: Yesの確率／choice: 選択肢ごとの確率（確率が取れないときは空）／score: 0〜1の評価と確信度（確率が取れないときは null）） */
export type DecisionOutput =
  | { type: "noul"; probability: number }
  | { type: "choice"; selected: string; probabilities: Record<string, number> }
  | { type: "score"; score: number; confidence: number | null };

export type DecisionStatus = "confident" | "uncertain" | "unavailable";
export type DecisionFallback = "none" | "generative-analysis" | "human-review";

export interface Decision {
  id: string;
  question: string;
  output: DecisionOutput | null;
  /** Yes/No の質問での答え（確率があれば確率から、なければ自己申告） */
  answer: boolean | null;
  status: DecisionStatus;
  method: ProbeRecommendation;
  fallback: DecisionFallback;
  /** フォールバックが必要な理由 */
  reasons: string[];
  /** 判定の経緯・注意点 */
  notes: string[];
}

export interface DecisionReport {
  model: string;
  decisions: Decision[];
  warnings: string[];
  calls: number;
  elapsedMs: number;
}

export interface DecisionConfig {
  minCoverage: number;
  yesThreshold: number;
  noThreshold: number;
}

// ---- 判定精度テスト（Rust側 ai::decision::eval と対応） ----

export interface EvalItem {
  caseId: string;
  question: string;
  expected: boolean;
  /** Yes の確率。信頼できる確率が取れなかったときは null */
  probability: number | null;
  answer: boolean | null;
  status: DecisionStatus;
  method: ProbeRecommendation;
  correct: boolean | null;
}

export interface EvalSummary {
  total: number;
  answered: number;
  correct: number;
  accuracy: number | null;
  unavailable: number;
  withProbability: number;
  confident: number;
  confidentCorrect: number;
  confidentAccuracy: number | null;
  uncertain: number;
  /** 確率の二乗誤差の平均（小さいほど、確率が実際の正解と合っている） */
  brier: number | null;
}

export interface SweepPoint {
  threshold: number;
  confident: number;
  correct: number;
  accuracy: number | null;
  coverage: number;
}

export interface Suggestion {
  yesThreshold: number;
  noThreshold: number;
  confident: number;
  accuracy: number;
  coverage: number;
}

export interface EvalReport {
  model: string;
  cases: number;
  items: EvalItem[];
  summary: EvalSummary;
  sweep: SweepPoint[];
  suggestion: Suggestion | null;
  targetAccuracy: number;
  /** 評価に使った（評価時点の）閾値 */
  config: DecisionConfig;
  warnings: string[];
  calls: number;
  elapsedMs: number;
}
