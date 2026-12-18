import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExpandOutcome, ExpandSource } from "../types/expand";
import type { Idea } from "../types/knowledge";

vi.mock("../lib/api/ai", () => ({
  aiExpandIdeas: vi.fn(),
  aiCancel: vi.fn(),
}));
vi.mock("../lib/api/knowledge", () => ({
  createIdea: vi.fn(),
}));

import * as aiApi from "../lib/api/ai";
import * as knowledgeApi from "../lib/api/knowledge";
import { useExpandStore } from "./expandStore";
import { useIdeaStore } from "./ideaStore";

const ai = vi.mocked(aiApi);
const knowledge = vi.mocked(knowledgeApi);

function idea(over: Partial<Idea> & { id: string }): Idea {
  return {
    projectId: "p1",
    title: over.id,
    body: "",
    category: "",
    status: "new",
    origin: "manual",
    parentIdeaId: null,
    sceneId: null,
    entityId: null,
    aiRunId: null,
    createdAt: 0,
    updatedAt: 0,
    ...over,
  };
}

function outcome(over: Partial<ExpandOutcome> = {}): ExpandOutcome {
  return {
    runId: "run1",
    status: "completed",
    error: null,
    candidates: [
      { title: "案A", body: "本文A" },
      { title: "案B", body: "本文B" },
    ],
    warnings: [],
    sources: [],
    truncated: false,
    ...over,
  };
}

const args = {
  projectId: "p1",
  source: { kind: "idea" as const, id: "i1" },
  instruction: "もっと意外な展開で",
  count: 3,
  model: "m1",
};

const resetStores = () => {
  useExpandStore.setState({
    status: "idle",
    projectId: null,
    request: null,
    runId: null,
    candidates: [],
    warnings: [],
    sources: [],
    truncated: false,
    error: null,
    requestId: null,
  });
  useIdeaStore.setState({
    projectId: "p1",
    ideas: [],
    selectedIdeaId: null,
    statusFilter: "all",
    categoryFilter: null,
    error: null,
  });
};

/** generate を、結果を後から返せる形で始める。 */
function startPending() {
  let resolve: (o: ExpandOutcome) => void = () => {};
  let reject: (e: unknown) => void = () => {};
  ai.aiExpandIdeas.mockReturnValue(
    new Promise<ExpandOutcome>((res, rej) => {
      resolve = res;
      reject = rej;
    }),
  );
  const done = useExpandStore.getState().generate(args);
  return { resolve, reject, done };
}

describe("expandStore", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    resetStores();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("generate", () => {
    it("候補を生成して保持する（まだ保存はしない）", async () => {
      ai.aiExpandIdeas.mockResolvedValue(
        outcome({
          warnings: ["1件を除外しました"],
          truncated: true,
          sources: [{ kind: "scene", id: "s1", title: "出会い" }] as ExpandOutcome["sources"],
        }),
      );

      await useExpandStore.getState().generate(args);

      const s = useExpandStore.getState();
      expect(s.status).toBe("done");
      expect(s.runId).toBe("run1");
      expect(s.request).toEqual(args.source);
      expect(s.candidates.map((c) => [c.title, c.body, c.saved, c.saving, c.ideaId])).toEqual([
        ["案A", "本文A", false, false, null],
        ["案B", "本文B", false, false, null],
      ]);
      expect(new Set(s.candidates.map((c) => c.key)).size).toBe(2);
      expect(s.warnings).toEqual(["1件を除外しました"]);
      expect(s.truncated).toBe(true);
      expect(s.sources).toHaveLength(1);
      expect(s.error).toBeNull();
      expect(s.requestId).toBeNull();
      // 生成しただけでは保存されない
      expect(knowledge.createIdea).not.toHaveBeenCalled();
      expect(useIdeaStore.getState().ideas).toEqual([]);
    });

    it("起点・指示・案の数・モデルと、中止用のキーを渡す", async () => {
      ai.aiExpandIdeas.mockResolvedValue(outcome());
      await useExpandStore.getState().generate(args);

      expect(ai.aiExpandIdeas).toHaveBeenCalledTimes(1);
      const sent = ai.aiExpandIdeas.mock.calls[0][0];
      expect(sent).toMatchObject({
        projectId: "p1",
        source: { kind: "idea", id: "i1" },
        instruction: "もっと意外な展開で",
        count: 3,
        model: "m1",
      });
      expect(typeof sent.requestId).toBe("string");
      expect(sent.requestId.length).toBeGreaterThan(0);
    });

    it("生成中は running になり、中止用のキーを持つ", async () => {
      const { resolve, done } = startPending();
      const s = useExpandStore.getState();
      expect(s.status).toBe("running");
      expect(s.requestId).toBe(ai.aiExpandIdeas.mock.calls[0][0].requestId);

      resolve(outcome());
      await done;
      expect(useExpandStore.getState().status).toBe("done");
    });

    it("実行中にもう一度呼んでも、二重に始めない", async () => {
      const { resolve, done } = startPending();
      await useExpandStore.getState().generate(args);
      expect(ai.aiExpandIdeas).toHaveBeenCalledTimes(1);
      resolve(outcome());
      await done;
    });

    it("開始前の失敗（reject）は error にして failed にする", async () => {
      ai.aiExpandIdeas.mockRejectedValue("起点が見つかりません。");
      await useExpandStore.getState().generate(args);

      const s = useExpandStore.getState();
      expect(s.status).toBe("failed");
      expect(s.error).toBe("起点が見つかりません。");
      expect(s.candidates).toEqual([]);
      expect(s.requestId).toBeNull();
    });

    it("開始後の失敗は、実行IDと理由を保持して failed にする", async () => {
      ai.aiExpandIdeas.mockResolvedValue(
        outcome({ status: "failed", error: "モデルが応答しませんでした", candidates: [] }),
      );
      await useExpandStore.getState().generate(args);

      const s = useExpandStore.getState();
      expect(s.status).toBe("failed");
      expect(s.error).toBe("モデルが応答しませんでした");
      expect(s.runId).toBe("run1");
      expect(s.candidates).toEqual([]);
    });

    it("中止された結果は cancelled にする（エラーにはしない）", async () => {
      ai.aiExpandIdeas.mockResolvedValue(outcome({ status: "cancelled", candidates: [] }));
      await useExpandStore.getState().generate(args);

      const s = useExpandStore.getState();
      expect(s.status).toBe("cancelled");
      expect(s.error).toBeNull();
    });

    it("始められない入力（指示が長すぎるなど）はAPIを呼ばず、理由を error にする", async () => {
      await useExpandStore.getState().generate({ ...args, instruction: "あ".repeat(1001) });

      expect(ai.aiExpandIdeas).not.toHaveBeenCalled();
      const s = useExpandStore.getState();
      expect(s.status).toBe("failed");
      expect(s.error).toContain("1000");
    });

    it("待っている間に作品が切り替わったら（reset）、結果を捨てる", async () => {
      ai.aiCancel.mockResolvedValue(true);
      const { resolve, done } = startPending();

      await useExpandStore.getState().reset();
      resolve(outcome());
      await done;

      const s = useExpandStore.getState();
      expect(s.status).toBe("idle");
      expect(s.candidates).toEqual([]);
      expect(s.runId).toBeNull();
    });

    it("待っている間にreject されても、reset 後なら error を出さない", async () => {
      ai.aiCancel.mockResolvedValue(true);
      const { reject, done } = startPending();

      await useExpandStore.getState().reset();
      reject("失敗しました");
      await done;

      expect(useExpandStore.getState().error).toBeNull();
      expect(useExpandStore.getState().status).toBe("idle");
    });

    it("新しく生成すると、前の候補は入れ替わる", async () => {
      ai.aiExpandIdeas.mockResolvedValueOnce(outcome({ runId: "run1" }));
      await useExpandStore.getState().generate(args);
      ai.aiExpandIdeas.mockResolvedValueOnce(
        outcome({ runId: "run2", candidates: [{ title: "案C", body: "本文C" }] }),
      );
      await useExpandStore.getState().generate(args);

      const s = useExpandStore.getState();
      expect(s.runId).toBe("run2");
      expect(s.candidates.map((c) => c.title)).toEqual(["案C"]);
    });
  });

  describe("cancel", () => {
    it("実行中のキーで中止を送る", async () => {
      ai.aiCancel.mockResolvedValue(true);
      const { resolve, done } = startPending();
      const requestId = ai.aiExpandIdeas.mock.calls[0][0].requestId;

      await useExpandStore.getState().cancel();

      expect(ai.aiCancel).toHaveBeenCalledTimes(1);
      expect(ai.aiCancel).toHaveBeenCalledWith(requestId);

      resolve(outcome({ status: "cancelled", candidates: [] }));
      await done;
      expect(useExpandStore.getState().status).toBe("cancelled");
    });

    it("実行が登録される前で false が返ったら、短い間隔でやり直す", async () => {
      vi.useFakeTimers();
      ai.aiCancel.mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
      const { resolve, done } = startPending();

      const cancelling = useExpandStore.getState().cancel();
      await vi.advanceTimersByTimeAsync(500);
      await cancelling;

      expect(ai.aiCancel).toHaveBeenCalledTimes(3);

      resolve(outcome({ status: "cancelled", candidates: [] }));
      await done;
    });

    it("何度やっても false なら、数回で打ち切る", async () => {
      vi.useFakeTimers();
      ai.aiCancel.mockResolvedValue(false);
      const { resolve, done } = startPending();

      const cancelling = useExpandStore.getState().cancel();
      await vi.advanceTimersByTimeAsync(5000);
      await cancelling;

      expect(ai.aiCancel.mock.calls.length).toBeGreaterThan(1);
      expect(ai.aiCancel.mock.calls.length).toBeLessThanOrEqual(6);

      resolve(outcome());
      await done;
    });

    it("再試行の途中で生成が終わったら、そこでやめる", async () => {
      vi.useFakeTimers();
      ai.aiCancel.mockResolvedValue(false);
      const { resolve, done } = startPending();

      const cancelling = useExpandStore.getState().cancel();
      await vi.advanceTimersByTimeAsync(0);
      expect(ai.aiCancel).toHaveBeenCalledTimes(1);

      resolve(outcome());
      await done;
      await vi.advanceTimersByTimeAsync(2000);
      await cancelling;

      expect(ai.aiCancel).toHaveBeenCalledTimes(1);
    });

    it("中止の送信に失敗したら error に入れる", async () => {
      ai.aiCancel.mockRejectedValue("中止できませんでした");
      const { resolve, done } = startPending();

      await useExpandStore.getState().cancel();
      expect(useExpandStore.getState().error).toBe("中止できませんでした");

      resolve(outcome());
      await done;
    });

    it("実行中でなければ何もしない", async () => {
      await useExpandStore.getState().cancel();
      expect(ai.aiCancel).not.toHaveBeenCalled();
    });
  });

  describe("saveCandidate", () => {
    async function generated(source: ExpandSource = args.source) {
      ai.aiExpandIdeas.mockResolvedValue(outcome());
      await useExpandStore.getState().generate({ ...args, source });
      return useExpandStore.getState().candidates;
    }

    it("選んだ案だけを、AI由来・展開元・実行ID付きで保存する", async () => {
      useIdeaStore.setState({
        ideas: [idea({ id: "i1", category: "伏線", sceneId: "s1", entityId: "e1" })],
        selectedIdeaId: "i1",
        statusFilter: "adopted",
        categoryFilter: "伏線",
      });
      const [first] = await generated();
      knowledge.createIdea.mockResolvedValue(
        idea({ id: "new1", origin: "ai", parentIdeaId: "i1", aiRunId: "run1", title: "案A" }),
      );

      await useExpandStore.getState().saveCandidate(first.key);

      expect(knowledge.createIdea).toHaveBeenCalledTimes(1);
      expect(knowledge.createIdea).toHaveBeenCalledWith(
        "p1",
        { title: "案A", body: "本文A", category: "伏線", sceneId: "s1", entityId: "e1" },
        { origin: "ai", parentIdeaId: "i1", aiRunId: "run1" },
      );
      const s = useExpandStore.getState();
      const saved = s.candidates.find((c) => c.key === first.key);
      expect(saved).toMatchObject({ saved: true, saving: false, ideaId: "new1" });
      // 選んでいない案は、保存されないまま
      expect(s.candidates.find((c) => c.key !== first.key)).toMatchObject({ saved: false, ideaId: null });
      // アイデア一覧には追加されるが、選択も絞り込みも変わらない
      const ideas = useIdeaStore.getState();
      expect(ideas.ideas.map((i) => i.id)).toEqual(["new1", "i1"]);
      expect(ideas.selectedIdeaId).toBe("i1");
      expect(ideas.statusFilter).toBe("adopted");
      expect(ideas.categoryFilter).toBe("伏線");
    });

    it("シーン起点の案は、そのシーンを対象にして保存する", async () => {
      const [first] = await generated({ kind: "scene", id: "s9" });
      knowledge.createIdea.mockResolvedValue(idea({ id: "n", origin: "ai", sceneId: "s9" }));

      await useExpandStore.getState().saveCandidate(first.key);

      expect(knowledge.createIdea).toHaveBeenCalledWith(
        "p1",
        { title: "案A", body: "本文A", category: "", sceneId: "s9", entityId: null },
        { origin: "ai", parentIdeaId: null, aiRunId: "run1" },
      );
    });

    it("保存中・保存済みの案は、二重に保存しない", async () => {
      const [first] = await generated();
      let resolveCreate: (i: Idea) => void = () => {};
      knowledge.createIdea.mockReturnValue(new Promise<Idea>((r) => (resolveCreate = r)));

      const p1 = useExpandStore.getState().saveCandidate(first.key);
      // 保存中にもう一度押された
      await useExpandStore.getState().saveCandidate(first.key);
      expect(useExpandStore.getState().candidates[0].saving).toBe(true);

      resolveCreate(idea({ id: "new1", origin: "ai" }));
      await p1;
      // 保存済みになってから押された
      await useExpandStore.getState().saveCandidate(first.key);

      expect(knowledge.createIdea).toHaveBeenCalledTimes(1);
    });

    it("保存に失敗したら、保存済みにせず、やり直せる状態に戻す", async () => {
      const [first] = await generated();
      knowledge.createIdea.mockRejectedValueOnce("保存に失敗しました");

      await useExpandStore.getState().saveCandidate(first.key);

      const failed = useExpandStore.getState().candidates[0];
      expect(failed).toMatchObject({ saved: false, saving: false, ideaId: null });
      expect(useIdeaStore.getState().error).toBe("保存に失敗しました");
      expect(useIdeaStore.getState().ideas).toEqual([]);

      knowledge.createIdea.mockResolvedValueOnce(idea({ id: "new1", origin: "ai" }));
      await useExpandStore.getState().saveCandidate(first.key);
      expect(useExpandStore.getState().candidates[0]).toMatchObject({ saved: true, ideaId: "new1" });
    });

    it("存在しない案や、候補が無いときは何もしない", async () => {
      await useExpandStore.getState().saveCandidate("none");
      expect(knowledge.createIdea).not.toHaveBeenCalled();
    });

    it("保存を待つ間に reset されたら、画面の状態は触らない", async () => {
      const [first] = await generated();
      let resolveCreate: (i: Idea) => void = () => {};
      knowledge.createIdea.mockReturnValue(new Promise<Idea>((r) => (resolveCreate = r)));

      const saving = useExpandStore.getState().saveCandidate(first.key);
      await useExpandStore.getState().reset();
      resolveCreate(idea({ id: "new1", origin: "ai" }));
      await saving;

      const s = useExpandStore.getState();
      expect(s.status).toBe("idle");
      expect(s.candidates).toEqual([]);
    });
  });

  describe("reset", () => {
    it("結果を捨てて初期状態に戻す（実行中でなければ中止は送らない）", async () => {
      ai.aiExpandIdeas.mockResolvedValue(outcome());
      await useExpandStore.getState().generate(args);

      await useExpandStore.getState().reset();

      const s = useExpandStore.getState();
      expect(s.status).toBe("idle");
      expect(s.projectId).toBeNull();
      expect(s.request).toBeNull();
      expect(s.candidates).toEqual([]);
      expect(s.warnings).toEqual([]);
      expect(ai.aiCancel).not.toHaveBeenCalled();
    });

    it("実行中なら、中止を送ってから初期状態に戻す", async () => {
      ai.aiCancel.mockResolvedValue(true);
      const { resolve, done } = startPending();
      const requestId = ai.aiExpandIdeas.mock.calls[0][0].requestId;

      await useExpandStore.getState().reset();

      expect(ai.aiCancel).toHaveBeenCalledWith(requestId);
      expect(useExpandStore.getState().status).toBe("idle");
      expect(useExpandStore.getState().requestId).toBeNull();

      resolve(outcome({ status: "cancelled", candidates: [] }));
      await done;
      expect(useExpandStore.getState().status).toBe("idle");
    });

    it("中止の送信に失敗しても、例外にせず初期状態に戻す", async () => {
      ai.aiCancel.mockRejectedValue("失敗");
      const { resolve, done } = startPending();

      await expect(useExpandStore.getState().reset()).resolves.toBeUndefined();
      expect(useExpandStore.getState().error).toBeNull();

      resolve(outcome());
      await done;
    });
  });
});
