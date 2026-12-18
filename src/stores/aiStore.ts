import { create } from "zustand";
import * as api from "../lib/api/ai";
import { toErrorMessage } from "../lib/api/errors";
import type {
  AiProviderKind,
  AiRun,
  AiSettings,
  ChatEvent,
  ChatTurn,
  ModelInfo,
  ProviderStatus,
  SourceRef,
} from "../types/ai";

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: "streaming" | "done" | "cancelled" | "error";
  error?: string;
  runId?: string;
  /** AIに渡した作品情報の参照元（元データのID付き） */
  sources?: SourceRef[];
  /** AIに渡した作品情報が予算に収まらず、一部を省略したか */
  truncated?: boolean;
  /** この回答を求めたときに開いていたシーン・項目。「概要に反映」の対象を、後から開いた画面と取り違えないように記録する。 */
  focus?: { sceneId: string | null; entityId: string | null };
}

export interface SendArgs {
  projectId: string;
  sceneId: string | null;
  entityId: string | null;
  question: string;
}

/** AIに送る会話履歴の最大件数（質問と回答を合わせて）。文字数の上限はRust側でも適用される。 */
const HISTORY_LIMIT = 8;

/** 質問と、その回答が正常に完了した組だけを履歴にする（失敗・中断した回答は含めない）。 */
export function buildHistory(messages: ChatMessage[]): ChatTurn[] {
  const turns: ChatTurn[] = [];
  for (let i = 0; i + 1 < messages.length; i++) {
    const user = messages[i];
    const assistant = messages[i + 1];
    if (user.role === "user" && assistant.role === "assistant" && assistant.status === "done") {
      turns.push({ role: "user", content: user.content }, { role: "assistant", content: assistant.content });
      i++;
    }
  }
  return turns.slice(-HISTORY_LIMIT);
}

let nextMessageId = 1;
const newMessageId = () => `m${nextMessageId++}`;

/** 実行IDが決まる前（開始イベントが届く前）に中止が押されたとき、開始イベントの到着後に中止するための印。 */
let pendingCancel = false;

interface AiState {
  status: ProviderStatus | null;
  checking: boolean;
  models: ModelInfo[];
  settings: AiSettings | null;
  messages: ChatMessage[];
  generating: boolean;
  currentRunId: string | null;
  runs: AiRun[];
  error: string | null;

  /** 接続状態・設定・モデル一覧を取り直す。Ollamaが起動していなくてもエラーにはしない。 */
  refresh: () => Promise<void>;
  selectModel: (name: string) => Promise<void>;
  saveSettings: (baseUrl: string, numCtx: number) => Promise<boolean>;
  /** 接続先の種類と、OpenAI互換APIの接続先・外部送信の同意を保存する。種類を変えるとモデルの選択は解除される。 */
  saveProvider: (provider: AiProviderKind, openaiBaseUrl: string | null, remoteConsent: boolean) => Promise<boolean>;
  /** APIキーを保存する。保存後は接続状態を確認し直す。 */
  setApiKey: (key: string) => Promise<boolean>;
  clearApiKey: () => Promise<boolean>;
  send: (args: SendArgs) => Promise<void>;
  cancel: () => Promise<void>;
  clearChat: () => void;
  /** 作品が切り替わったとき：生成を止め、会話と履歴を空にする。 */
  resetForProject: () => Promise<void>;
  loadRuns: (projectId: string | null) => Promise<void>;
  clearError: () => void;
}

export const useAiStore = create<AiState>((set, get) => ({
  status: null,
  checking: false,
  models: [],
  settings: null,
  messages: [],
  generating: false,
  currentRunId: null,
  runs: [],
  error: null,

  async refresh() {
    set({ checking: true, error: null });
    try {
      const [settings, status] = await Promise.all([api.aiGetSettings(), api.aiStatus()]);
      let models: ModelInfo[] = [];
      let error: string | null = null;
      if (status.connected) {
        try {
          models = await api.aiListModels();
        } catch (e) {
          error = toErrorMessage(e);
        }
      }
      set({ settings, status, models, checking: false, error });
    } catch (e) {
      set({ checking: false, error: toErrorMessage(e) });
    }
  },

  async selectModel(name) {
    const current = get().settings;
    if (!current) return;
    try {
      const settings = await api.aiSaveSettings(current.baseUrl, name, current.numCtx);
      set({ settings, error: null });
    } catch (e) {
      set({ error: toErrorMessage(e) });
    }
  },

  async saveSettings(baseUrl, numCtx) {
    try {
      const settings = await api.aiSaveSettings(baseUrl, null, numCtx);
      set({ settings, error: null });
    } catch (e) {
      set({ error: toErrorMessage(e) });
      return false;
    }
    await get().refresh();
    return true;
  },

  async saveProvider(provider, openaiBaseUrl, remoteConsent) {
    try {
      const settings = await api.aiSaveProvider(provider, openaiBaseUrl, remoteConsent);
      // 接続先が変わるとモデル名も変わるので、古い一覧は捨てて取り直す
      set({ settings, models: [], status: null, error: null });
    } catch (e) {
      set({ error: toErrorMessage(e) });
      return false;
    }
    await get().refresh();
    return true;
  },

  async setApiKey(key) {
    try {
      await api.aiSetApiKey(key);
    } catch (e) {
      set({ error: toErrorMessage(e) });
      return false;
    }
    await get().refresh();
    return true;
  },

  async clearApiKey() {
    try {
      await api.aiClearApiKey();
    } catch (e) {
      set({ error: toErrorMessage(e) });
      return false;
    }
    await get().refresh();
    return true;
  },

  async send(args) {
    const state = get();
    if (state.generating) return;
    const question = args.question.trim();
    if (!question) return;
    const model = state.settings?.model;
    if (!model) {
      set({ error: "使用するモデルを選択してください。" });
      return;
    }

    const history = buildHistory(state.messages);
    const assistantId = newMessageId();
    pendingCancel = false;
    set({
      messages: [
        ...state.messages,
        { id: newMessageId(), role: "user", content: question, status: "done" },
        { id: assistantId, role: "assistant", content: "", status: "streaming", focus: { sceneId: args.sceneId, entityId: args.entityId } },
      ],
      generating: true,
      currentRunId: null,
      error: null,
    });

    const patch = (change: Partial<ChatMessage> | ((m: ChatMessage) => Partial<ChatMessage>)) =>
      set((s) => ({
        messages: s.messages.map((m) =>
          m.id === assistantId ? { ...m, ...(typeof change === "function" ? change(m) : change) } : m,
        ),
      }));

    const onEvent = (e: ChatEvent) => {
      switch (e.type) {
        case "started":
          patch({ runId: e.runId, sources: e.sources, truncated: e.truncated });
          set({ currentRunId: e.runId });
          if (pendingCancel) void api.aiCancel(e.runId).catch(() => undefined);
          break;
        case "token":
          patch((m) => ({ content: m.content + e.text }));
          break;
        case "done":
          patch({ status: "done" });
          break;
        case "cancelled":
          patch({ status: "cancelled" });
          break;
        case "failed":
          patch({ status: "error", error: e.message });
          break;
      }
    };

    try {
      const outcome = await api.aiChat(
        {
          projectId: args.projectId,
          sceneId: args.sceneId,
          entityId: args.entityId,
          question,
          history,
          model,
        },
        onEvent,
      );
      // 終了イベントが届いていない場合の保険
      patch((m) => {
        if (m.status !== "streaming") return {};
        if (outcome.status === "completed") return { status: "done" };
        if (outcome.status === "cancelled") return { status: "cancelled" };
        return { status: "error", error: outcome.error ?? "回答を取得できませんでした。" };
      });
    } catch (e) {
      patch({ status: "error", error: toErrorMessage(e) });
    } finally {
      set({ generating: false, currentRunId: null });
    }

    void get().loadRuns(args.projectId);
  },

  async cancel() {
    if (!get().generating) return;
    const runId = get().currentRunId;
    if (!runId) {
      pendingCancel = true;
      return;
    }
    try {
      await api.aiCancel(runId);
    } catch (e) {
      set({ error: toErrorMessage(e) });
    }
  },

  clearChat() {
    if (get().generating) return;
    set({ messages: [] });
  },

  async resetForProject() {
    if (get().generating) await get().cancel();
    set({ messages: [], runs: [], error: null });
  },

  async loadRuns(projectId) {
    if (!projectId) {
      set({ runs: [] });
      return;
    }
    try {
      const runs = await api.aiListRuns(projectId, 50);
      set({ runs });
    } catch (e) {
      set({ error: toErrorMessage(e) });
    }
  },

  clearError() {
    set({ error: null });
  },
}));
