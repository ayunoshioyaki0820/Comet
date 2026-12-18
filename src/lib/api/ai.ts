import { Channel, invoke } from "@tauri-apps/api/core";
import type {
  AiProviderKind,
  AiRun,
  AiSettings,
  ChatEvent,
  ChatOutcome,
  ChatTurn,
  DecisionConfig,
  DecisionReport,
  DecisionTask,
  EvalReport,
  ModelInfo,
  ModelCapability,
  ProbeReport,
  ProviderStatus,
} from "../../types/ai";
import type { ExpandOutcome, ExpandSource } from "../../types/expand";

/** Rustコマンド呼び出しの薄いラッパー（AI）。 */

export const aiStatus = () => invoke<ProviderStatus>("ai_status");

export const aiListModels = () => invoke<ModelInfo[]>("ai_list_models");

export const aiGetSettings = () => invoke<AiSettings>("ai_get_settings");

/** model が null なら選択中のモデルを変えず、空文字なら選択を解除する。 */
export const aiSaveSettings = (baseUrl: string, model: string | null, numCtx: number) =>
  invoke<AiSettings>("ai_save_settings", { baseUrl, model, numCtx });

/**
 * 接続先の種類と、OpenAI互換APIの接続先・外部送信の同意を保存する。
 * このPCの外のサーバーを使うには、作品の内容を送ることへの同意（remoteConsent=true）が必要。種類を変えると、選択中のモデルは解除される。
 */
export const aiSaveProvider = (provider: AiProviderKind, openaiBaseUrl: string | null, remoteConsent: boolean) =>
  invoke<AiSettings>("ai_save_provider", { provider, openaiBaseUrl, remoteConsent });

/** APIキーを保存する（DBとは別ファイル。バックアップには含まれない）。キーはここからは読み出せない。 */
export const aiSetApiKey = (key: string) => invoke<void>("ai_set_api_key", { key });

export const aiClearApiKey = () => invoke<void>("ai_clear_api_key");

export interface AiChatArgs {
  projectId: string;
  sceneId: string | null;
  entityId: string | null;
  question: string;
  history: ChatTurn[];
  model: string;
}

/**
 * 質問を送る。進捗（開始・トークン・完了など）は onEvent に順に届き、終わると結果が返る。
 * 開始前の失敗（入力の誤りなど）は、返り値の Promise が reject される。
 */
export function aiChat(args: AiChatArgs, onEvent: (event: ChatEvent) => void): Promise<ChatOutcome> {
  const channel = new Channel<ChatEvent>();
  channel.onmessage = onEvent;
  return invoke<ChatOutcome>("ai_chat", { ...args, onEvent: channel });
}

export const aiCancel = (runId: string) => invoke<boolean>("ai_cancel", { runId });

export interface AiExpandArgs {
  projectId: string;
  source: ExpandSource;
  /** 作者からの指示。空でもよい。 */
  instruction: string;
  /** 生成する案の数（1〜5） */
  count: number;
  model: string;
  /** 中止用のキー。aiCancel に渡すと生成を中止できる。 */
  requestId: string;
}

/**
 * アイデアを展開する候補を生成する。候補は保存されない（保存は createIdea）。数十秒〜数分かかることがある。
 * 開始前の失敗（入力の誤りなど）は reject。開始後の失敗や中止は、戻り値の status で伝える。
 */
export const aiExpandIdeas = (args: AiExpandArgs) => invoke<ExpandOutcome>("ai_expand_ideas", { ...args });

export const aiListRuns = (projectId: string, limit?: number) =>
  invoke<AiRun[]>("ai_list_runs", { projectId, limit: limit ?? null });

/** 判定エンジンの技術検証。作品データには触れない。時間がかかることがある。 */
export const aiProbeDecision = (model: string) => invoke<ProbeReport>("ai_probe_decision", { model });

/** 保存されている、モデルごとの判定への対応状況（モデル名順）。 */
export const aiListCapabilities = () => invoke<ModelCapability[]>("ai_list_capabilities");

/** 文章に対する質問を判定する。結果は提案であり、作品データは変更しない。 */
export const aiDecide = (model: string, text: string, task: DecisionTask) =>
  invoke<DecisionReport>("ai_decide", { model, text, task });

/** そのモデルの判定の閾値（モデルごとの保存がなければ、共通の既定値）。 */
export const aiGetDecisionConfig = (model: string) => invoke<DecisionConfig>("ai_get_decision_config", { model });

/** そのモデルの判定の閾値を保存する。範囲外の値はエラー。保存後の値を返す。 */
export const aiSaveDecisionConfig = (model: string, config: DecisionConfig) =>
  invoke<DecisionConfig>("ai_save_decision_config", { model, config });

/** 判定精度テスト。正解つきのデータで正答率と閾値の目安を測る。何も保存しない。数分かかることがある。 */
export const aiEvaluateDecision = (model: string) => invoke<EvalReport>("ai_evaluate_decision", { model });
