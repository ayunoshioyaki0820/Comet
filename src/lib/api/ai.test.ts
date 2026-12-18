import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => {
  class Channel<T> {
    onmessage: (message: T) => void = () => {};
  }
  return { invoke: vi.fn(), Channel };
});

import { invoke } from "@tauri-apps/api/core";
import type { ChatEvent } from "../../types/ai";
import { aiCancel, aiChat, aiDecide, aiEvaluateDecision, aiExpandIdeas, aiGetDecisionConfig, aiGetSettings, aiListCapabilities, aiListModels, aiListRuns, aiProbeDecision, aiSaveDecisionConfig, aiSaveSettings, aiStatus } from "./ai";

const invokeMock = vi.mocked(invoke);

describe("ai api", () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(undefined);
  });

  const cases: Array<[string, () => Promise<unknown>, string, Record<string, unknown> | undefined]> = [
    ["aiStatus", () => aiStatus(), "ai_status", undefined],
    ["aiListModels", () => aiListModels(), "ai_list_models", undefined],
    ["aiGetSettings", () => aiGetSettings(), "ai_get_settings", undefined],
    ["aiSaveSettings", () => aiSaveSettings("http://127.0.0.1:11434", "m1", 8192), "ai_save_settings", { baseUrl: "http://127.0.0.1:11434", model: "m1", numCtx: 8192 }],
    ["aiSaveSettings(モデル変更なし)", () => aiSaveSettings("http://127.0.0.1:11434", null, 4096), "ai_save_settings", { baseUrl: "http://127.0.0.1:11434", model: null, numCtx: 4096 }],
    ["aiCancel", () => aiCancel("r1"), "ai_cancel", { runId: "r1" }],
    [
      "aiExpandIdeas",
      () => aiExpandIdeas({ projectId: "p1", source: { kind: "scene", id: "s1" }, instruction: "意外性を", count: 3, model: "m1", requestId: "req-1" }),
      "ai_expand_ideas",
      { projectId: "p1", source: { kind: "scene", id: "s1" }, instruction: "意外性を", count: 3, model: "m1", requestId: "req-1" },
    ],
    ["aiListRuns", () => aiListRuns("p1"), "ai_list_runs", { projectId: "p1", limit: null }],
    ["aiListRuns(limit)", () => aiListRuns("p1", 10), "ai_list_runs", { projectId: "p1", limit: 10 }],
    ["aiProbeDecision", () => aiProbeDecision("gemma3:4b"), "ai_probe_decision", { model: "gemma3:4b" }],
    ["aiListCapabilities", () => aiListCapabilities(), "ai_list_capabilities", undefined],
    [
      "aiDecide",
      () => aiDecide("gemma3:4b", "本文", { type: "noul", questions: ["人物は登場しますか？"] }),
      "ai_decide",
      { model: "gemma3:4b", text: "本文", task: { type: "noul", questions: ["人物は登場しますか？"] } },
    ],
    ["aiGetDecisionConfig", () => aiGetDecisionConfig("gemma3:4b"), "ai_get_decision_config", { model: "gemma3:4b" }],
    [
      "aiSaveDecisionConfig",
      () => aiSaveDecisionConfig("gemma3:4b", { minCoverage: 0.9, yesThreshold: 0.85, noThreshold: 0.15 }),
      "ai_save_decision_config",
      { model: "gemma3:4b", config: { minCoverage: 0.9, yesThreshold: 0.85, noThreshold: 0.15 } },
    ],
    ["aiEvaluateDecision", () => aiEvaluateDecision("gemma3:4b"), "ai_evaluate_decision", { model: "gemma3:4b" }],
  ];

  it.each(cases)("%s", async (_name, call, command, args) => {
    await call();
    expect(invokeMock).toHaveBeenCalledTimes(1);
    if (args === undefined) expect(invokeMock).toHaveBeenCalledWith(command);
    else expect(invokeMock).toHaveBeenCalledWith(command, args);
  });

  it("aiChat は ai_chat を呼び、Channel で届いた進捗を onEvent に渡す", async () => {
    const outcome = { runId: "r1", status: "completed", error: null };
    invokeMock.mockResolvedValue(outcome);
    const received: ChatEvent[] = [];

    const result = await aiChat(
      {
        projectId: "p1",
        sceneId: "s1",
        entityId: null,
        question: "主人公の目的は？",
        history: [{ role: "user", content: "前の質問" }],
        model: "m1",
      },
      (e) => received.push(e),
    );
    expect(result).toEqual(outcome);

    const [command, args] = invokeMock.mock.calls[0] as [string, Record<string, unknown>];
    expect(command).toBe("ai_chat");
    expect(args).toMatchObject({
      projectId: "p1",
      sceneId: "s1",
      entityId: null,
      question: "主人公の目的は？",
      history: [{ role: "user", content: "前の質問" }],
      model: "m1",
    });

    // Rust側から Channel 経由でイベントが届いたとき、onEvent に渡る
    const channel = args.onEvent as { onmessage: (e: ChatEvent) => void };
    channel.onmessage({ type: "token", text: "あ" });
    channel.onmessage({ type: "cancelled" });
    expect(received).toEqual([{ type: "token", text: "あ" }, { type: "cancelled" }]);
  });
});
