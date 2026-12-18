import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/api/ai", () => ({
  aiStatus: vi.fn(),
  aiListModels: vi.fn(),
  aiGetSettings: vi.fn(),
  aiSaveSettings: vi.fn(),
  aiSaveProvider: vi.fn(),
  aiSetApiKey: vi.fn(),
  aiClearApiKey: vi.fn(),
  aiChat: vi.fn(),
  aiCancel: vi.fn(),
  aiListRuns: vi.fn(),
}));

import * as api from "../lib/api/ai";
import type { AiSettings, ChatEvent, ChatOutcome, ModelInfo, ProviderStatus } from "../types/ai";
import { buildHistory, useAiStore, type ChatMessage } from "./aiStore";

const m = vi.mocked(api);

const settings = (model: string | null = "m1"): AiSettings => ({
  provider: "ollama",
  baseUrl: "http://127.0.0.1:11434",
  openaiBaseUrl: "https://api.openai.com/v1",
  model,
  numCtx: 8192,
  isLocal: true,
  remoteConsent: false,
  hasApiKey: false,
});
const status = (connected: boolean): ProviderStatus => ({
  connected,
  version: connected ? "0.40.17" : null,
  baseUrl: "http://127.0.0.1:11434",
  error: connected ? null : "Ollamaに接続できません。",
});
const model = (name: string): ModelInfo => ({
  name,
  sizeBytes: null,
  parameterSize: null,
  family: null,
  quantization: null,
  modifiedAt: null,
});
const outcome = (s: ChatOutcome["status"], error: string | null = null): ChatOutcome => ({
  runId: "r1",
  status: s,
  error,
});

const SEND = { projectId: "p1", sceneId: "s1", entityId: null };

/** aiChat を、決まったイベント列を流して終わる実装にする。 */
function chatEmits(events: ChatEvent[], result: ChatOutcome = outcome("completed")) {
  m.aiChat.mockImplementation(async (_args, onEvent) => {
    events.forEach(onEvent);
    return result;
  });
}

const started: ChatEvent = {
  type: "started",
  runId: "r1",
  sources: [{ kind: "scene", id: "s1", title: "出発の朝" }],
  truncated: false,
};
const done: ChatEvent = { type: "done", promptTokens: 1, completionTokens: 2 };

describe("aiStore", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    m.aiListRuns.mockResolvedValue([]);
    m.aiCancel.mockResolvedValue(true);
    useAiStore.setState({
      status: null,
      checking: false,
      models: [],
      settings: settings(),
      messages: [],
      generating: false,
      currentRunId: null,
      runs: [],
      error: null,
    });
  });

  describe("refresh", () => {
    it("接続できていれば、設定・状態・モデル一覧を読み込む", async () => {
      m.aiGetSettings.mockResolvedValue(settings());
      m.aiStatus.mockResolvedValue(status(true));
      m.aiListModels.mockResolvedValue([model("a"), model("b")]);
      await useAiStore.getState().refresh();

      const s = useAiStore.getState();
      expect(s.status?.connected).toBe(true);
      expect(s.models.map((x) => x.name)).toEqual(["a", "b"]);
      expect(s.checking).toBe(false);
      expect(s.error).toBeNull();
    });

    it("接続できなければ、モデル一覧は取りにいかず、エラー扱いにもしない", async () => {
      m.aiGetSettings.mockResolvedValue(settings());
      m.aiStatus.mockResolvedValue(status(false));
      await useAiStore.getState().refresh();

      const s = useAiStore.getState();
      expect(m.aiListModels).not.toHaveBeenCalled();
      expect(s.status?.connected).toBe(false);
      expect(s.models).toEqual([]);
      expect(s.error).toBeNull();
    });

    it("モデル一覧の取得に失敗したら、接続状態は残したまま error を入れる", async () => {
      m.aiGetSettings.mockResolvedValue(settings());
      m.aiStatus.mockResolvedValue(status(true));
      m.aiListModels.mockRejectedValue("モデル一覧を解釈できませんでした");
      await useAiStore.getState().refresh();

      const s = useAiStore.getState();
      expect(s.status?.connected).toBe(true);
      expect(s.error).toBe("モデル一覧を解釈できませんでした");
    });
  });

  describe("settings", () => {
    it("selectModel: 選んだモデルを保存し、設定を更新する", async () => {
      m.aiSaveSettings.mockResolvedValue(settings("m2"));
      await useAiStore.getState().selectModel("m2");

      expect(m.aiSaveSettings).toHaveBeenCalledWith("http://127.0.0.1:11434", "m2", 8192);
      expect(useAiStore.getState().settings?.model).toBe("m2");
    });

    it("saveSettings: モデルは変えずに保存し、保存後に状態を取り直す", async () => {
      m.aiSaveSettings.mockResolvedValue({ ...settings(), numCtx: 16384 });
      m.aiGetSettings.mockResolvedValue({ ...settings(), numCtx: 16384 });
      m.aiStatus.mockResolvedValue(status(true));
      m.aiListModels.mockResolvedValue([]);

      await expect(useAiStore.getState().saveSettings("http://127.0.0.1:11434", 16384)).resolves.toBe(true);
      expect(m.aiSaveSettings).toHaveBeenCalledWith("http://127.0.0.1:11434", null, 16384);
      expect(m.aiStatus).toHaveBeenCalled();
    });

    it("saveSettings: 失敗したら false で error が入る", async () => {
      m.aiSaveSettings.mockRejectedValue("接続先URLは http:// で始めてください");
      await expect(useAiStore.getState().saveSettings("https://x", 8192)).resolves.toBe(false);
      expect(useAiStore.getState().error).toBe("接続先URLは http:// で始めてください");
    });
  });

  describe("send", () => {
    it("トークンを順に積み、完了で done にする。参照元と実行IDも保持する", async () => {
      chatEmits([started, { type: "token", text: "こん" }, { type: "token", text: "にちは" }, done]);
      await useAiStore.getState().send({ ...SEND, question: "  こんにちは？ " });

      const s = useAiStore.getState();
      expect(s.messages.map((x) => [x.role, x.content, x.status])).toEqual([
        ["user", "こんにちは？", "done"],
        ["assistant", "こんにちは", "done"],
      ]);
      expect(s.messages[1].runId).toBe("r1");
      expect(s.messages[1].sources).toEqual(started.type === "started" ? started.sources : []);
      expect(s.generating).toBe(false);
      expect(s.currentRunId).toBeNull();
      expect(m.aiListRuns).toHaveBeenCalledWith("p1", 50);
    });

    it("選択中のモデルと、現在のシーン・項目を渡す", async () => {
      chatEmits([started, done]);
      await useAiStore.getState().send({ projectId: "p1", sceneId: "s1", entityId: "e1", question: "q" });

      expect(m.aiChat.mock.calls[0][0]).toEqual({
        projectId: "p1",
        sceneId: "s1",
        entityId: "e1",
        question: "q",
        history: [],
        model: "m1",
      });
    });

    it("2回目以降は、完了した質問と回答の組を履歴として送る", async () => {
      chatEmits([started, { type: "token", text: "回答1" }, done]);
      await useAiStore.getState().send({ ...SEND, question: "質問1" });

      chatEmits([started, { type: "token", text: "回答2" }, done]);
      await useAiStore.getState().send({ ...SEND, question: "質問2" });

      expect(m.aiChat.mock.calls[1][0].history).toEqual([
        { role: "user", content: "質問1" },
        { role: "assistant", content: "回答1" },
      ]);
    });

    it("失敗した回答は、履歴に含めない", async () => {
      chatEmits([started, { type: "failed", message: "接続できません" }], outcome("failed", "接続できません"));
      await useAiStore.getState().send({ ...SEND, question: "質問1" });
      const failed = useAiStore.getState().messages[1];
      expect(failed.status).toBe("error");
      expect(failed.error).toBe("接続できません");

      chatEmits([started, done]);
      await useAiStore.getState().send({ ...SEND, question: "質問2" });
      expect(m.aiChat.mock.calls[1][0].history).toEqual([]);
    });

    it("中断された回答は、届いた分を残して cancelled にする", async () => {
      chatEmits([started, { type: "token", text: "途中" }, { type: "cancelled" }], outcome("cancelled"));
      await useAiStore.getState().send({ ...SEND, question: "質問" });

      const reply = useAiStore.getState().messages[1];
      expect(reply.status).toBe("cancelled");
      expect(reply.content).toBe("途中");
    });

    it("開始前の失敗（reject）は、回答欄にエラーとして表示する", async () => {
      m.aiChat.mockRejectedValue("使用するモデルを選択してください。");
      await useAiStore.getState().send({ ...SEND, question: "質問" });

      const s = useAiStore.getState();
      expect(s.messages[1].status).toBe("error");
      expect(s.messages[1].error).toBe("使用するモデルを選択してください。");
      expect(s.generating).toBe(false);
    });

    it("終了イベントが届かなくても、結果で状態を確定する", async () => {
      chatEmits([started, { type: "token", text: "回答" }], outcome("completed"));
      await useAiStore.getState().send({ ...SEND, question: "質問" });
      expect(useAiStore.getState().messages[1].status).toBe("done");
    });

    it("モデル未選択なら、AIを呼ばずにエラーにする", async () => {
      useAiStore.setState({ settings: settings(null) });
      await useAiStore.getState().send({ ...SEND, question: "質問" });

      expect(m.aiChat).not.toHaveBeenCalled();
      expect(useAiStore.getState().error).toBe("使用するモデルを選択してください。");
      expect(useAiStore.getState().messages).toEqual([]);
    });

    it("空の質問は送らない。生成中の追加送信も無視する", async () => {
      await useAiStore.getState().send({ ...SEND, question: "   " });
      expect(m.aiChat).not.toHaveBeenCalled();

      let finish!: (o: ChatOutcome) => void;
      m.aiChat.mockImplementation(() => new Promise<ChatOutcome>((resolve) => (finish = resolve)));
      const first = useAiStore.getState().send({ ...SEND, question: "1つ目" });
      expect(useAiStore.getState().generating).toBe(true);

      await useAiStore.getState().send({ ...SEND, question: "2つ目" });
      expect(m.aiChat).toHaveBeenCalledTimes(1);

      finish(outcome("completed"));
      await first;
    });
  });

  describe("cancel", () => {
    it("実行IDが分かっていれば、その処理を中止する", async () => {
      let finish!: (o: ChatOutcome) => void;
      let emit!: (e: ChatEvent) => void;
      m.aiChat.mockImplementation((_a, onEvent) => {
        emit = onEvent;
        return new Promise<ChatOutcome>((resolve) => (finish = resolve));
      });
      const sending = useAiStore.getState().send({ ...SEND, question: "質問" });
      emit(started);
      expect(useAiStore.getState().currentRunId).toBe("r1");

      await useAiStore.getState().cancel();
      expect(m.aiCancel).toHaveBeenCalledWith("r1");

      emit({ type: "cancelled" });
      finish(outcome("cancelled"));
      await sending;
    });

    it("実行IDが決まる前に押されたら、開始イベントが届いた時点で中止する", async () => {
      let finish!: (o: ChatOutcome) => void;
      let emit!: (e: ChatEvent) => void;
      m.aiChat.mockImplementation((_a, onEvent) => {
        emit = onEvent;
        return new Promise<ChatOutcome>((resolve) => (finish = resolve));
      });
      const sending = useAiStore.getState().send({ ...SEND, question: "質問" });

      await useAiStore.getState().cancel();
      expect(m.aiCancel).not.toHaveBeenCalled();

      emit(started);
      expect(m.aiCancel).toHaveBeenCalledWith("r1");

      emit({ type: "cancelled" });
      finish(outcome("cancelled"));
      await sending;
    });

    it("生成中でなければ何もしない", async () => {
      await useAiStore.getState().cancel();
      expect(m.aiCancel).not.toHaveBeenCalled();
    });
  });

  describe("chat management", () => {
    it("clearChat: 会話を消す。ただし生成中は消さない", () => {
      useAiStore.setState({
        messages: [{ id: "x", role: "user", content: "q", status: "done" }],
      });
      useAiStore.setState({ generating: true });
      useAiStore.getState().clearChat();
      expect(useAiStore.getState().messages).toHaveLength(1);

      useAiStore.setState({ generating: false });
      useAiStore.getState().clearChat();
      expect(useAiStore.getState().messages).toEqual([]);
    });

    it("resetForProject: 会話と履歴を空にする", async () => {
      useAiStore.setState({
        messages: [{ id: "x", role: "user", content: "q", status: "done" }],
        runs: [{} as never],
        error: "古いエラー",
      });
      await useAiStore.getState().resetForProject();

      const s = useAiStore.getState();
      expect(s.messages).toEqual([]);
      expect(s.runs).toEqual([]);
      expect(s.error).toBeNull();
    });

    it("loadRuns: 作品がなければ空にする", async () => {
      useAiStore.setState({ runs: [{} as never] });
      await useAiStore.getState().loadRuns(null);
      expect(useAiStore.getState().runs).toEqual([]);
      expect(m.aiListRuns).not.toHaveBeenCalled();
    });
  });

  describe("buildHistory", () => {
    const msg = (role: ChatMessage["role"], content: string, status: ChatMessage["status"] = "done"): ChatMessage => ({
      id: content,
      role,
      content,
      status,
    });

    it("完了した組だけを順に取り出し、最大8件に絞る", () => {
      const messages: ChatMessage[] = [];
      for (let i = 1; i <= 6; i++) messages.push(msg("user", `q${i}`), msg("assistant", `a${i}`));
      const history = buildHistory(messages);

      expect(history).toHaveLength(8);
      expect(history[0]).toEqual({ role: "user", content: "q3" });
      expect(history[7]).toEqual({ role: "assistant", content: "a6" });
    });

    it("回答が完了していない組・回答のない質問は含めない", () => {
      const history = buildHistory([
        msg("user", "q1"),
        msg("assistant", "a1", "error"),
        msg("user", "q2"),
        msg("assistant", "a2"),
        msg("user", "q3"),
        msg("assistant", "a3", "streaming"),
      ]);
      expect(history).toEqual([
        { role: "user", content: "q2" },
        { role: "assistant", content: "a2" },
      ]);
    });
  });
});
