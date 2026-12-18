import { create } from "zustand";
import * as aiApi from "../lib/api/ai";
import { toErrorMessage } from "../lib/api/errors";
import { candidateToSave, expandBlocker, newRequestId } from "../lib/lab/expand";
import type { SourceRef } from "../types/ai";
import type { ExpandSource } from "../types/expand";
import { useIdeaStore } from "./ideaStore";

export type ExpandStatus = "idle" | "running" | "done" | "failed" | "cancelled";

/** 画面に出す候補1件。保存するまでアイデア一覧には入らない。 */
export interface CandidateItem {
  key: string;
  title: string;
  body: string;
  saving: boolean;
  saved: boolean;
  /** 保存したアイデアのID（保存済みのときだけ） */
  ideaId: string | null;
}

export interface GenerateArgs {
  projectId: string;
  source: ExpandSource;
  instruction: string;
  count: number;
  model: string;
}

/** 中止の再試行：Rust側で実行が登録される前（ごく短い隙間）に中止を送ると false が返るため。 */
const CANCEL_RETRIES = 5;
const CANCEL_RETRY_MS = 200;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface ExpandState {
  status: ExpandStatus;
  projectId: string | null;
  /** 今の候補の起点 */
  request: ExpandSource | null;
  runId: string | null;
  candidates: CandidateItem[];
  warnings: string[];
  sources: SourceRef[];
  truncated: boolean;
  error: string | null;
  /** 中止用のキー（実行中だけ意味を持つ） */
  requestId: string | null;

  generate: (args: GenerateArgs) => Promise<void>;
  cancel: () => Promise<void>;
  saveCandidate: (key: string) => Promise<void>;
  /** 作品切り替え時：実行中なら中止し、結果を捨てて初期状態に戻す。 */
  reset: () => Promise<void>;
}

const initial = {
  status: "idle" as ExpandStatus,
  projectId: null as string | null,
  request: null as ExpandSource | null,
  runId: null as string | null,
  candidates: [] as CandidateItem[],
  warnings: [] as string[],
  sources: [] as SourceRef[],
  truncated: false,
  error: null as string | null,
  requestId: null as string | null,
};

export const useExpandStore = create<ExpandState>((set, get) => {
  /** 中止を送る。登録前で false が返ったときは、keepTrying が true の間だけ短い間隔で数回やり直す。 */
  const sendCancel = async (requestId: string, keepTrying: () => boolean) => {
    for (let attempt = 0; attempt <= CANCEL_RETRIES; attempt++) {
      if (attempt > 0) {
        await sleep(CANCEL_RETRY_MS);
        if (!keepTrying()) return;
      }
      const stopped = await aiApi.aiCancel(requestId);
      if (stopped) return;
    }
  };

  return {
    ...initial,

    async generate(args) {
      if (get().status === "running") return;

      const blocker = expandBlocker({
        source: args.source,
        model: args.model,
        instruction: args.instruction,
        count: args.count,
      });
      if (blocker) {
        set({ ...initial, status: "failed", projectId: args.projectId, request: args.source, error: blocker });
        return;
      }

      const requestId = newRequestId();
      set({
        ...initial,
        status: "running",
        projectId: args.projectId,
        request: args.source,
        requestId,
      });

      try {
        const outcome = await aiApi.aiExpandIdeas({
          projectId: args.projectId,
          source: args.source,
          instruction: args.instruction,
          count: args.count,
          model: args.model,
          requestId,
        });
        // 待っている間に作品が切り替わった（reset された）り、別の生成が始まっていたら捨てる
        if (get().requestId !== requestId) return;

        const candidates: CandidateItem[] = outcome.candidates.map((c, i) => ({
          key: `${outcome.runId}-${i}`,
          title: c.title,
          body: c.body,
          saving: false,
          saved: false,
          ideaId: null,
        }));
        set({
          status: outcome.status === "completed" ? "done" : outcome.status === "cancelled" ? "cancelled" : "failed",
          runId: outcome.runId,
          candidates,
          warnings: outcome.warnings,
          sources: outcome.sources,
          truncated: outcome.truncated,
          error: outcome.status === "failed" ? (outcome.error ?? "候補を生成できませんでした。") : null,
          requestId: null,
        });
      } catch (e) {
        // 開始前の失敗（入力の誤りなど）
        if (get().requestId !== requestId) return;
        set({ status: "failed", error: toErrorMessage(e), requestId: null });
      }
    },

    async cancel() {
      const { status, requestId } = get();
      if (status !== "running" || !requestId) return;
      try {
        await sendCancel(requestId, () => get().status === "running" && get().requestId === requestId);
      } catch (e) {
        if (get().requestId === requestId) set({ error: toErrorMessage(e) });
      }
    },

    async saveCandidate(key) {
      const { candidates, request, runId } = get();
      const target = candidates.find((c) => c.key === key);
      // 二重保存を防ぐ（保存中・保存済みは何もしない）
      if (!target || target.saving || target.saved || !request || !runId) return;

      const patch = (change: Partial<CandidateItem>) =>
        set((s) => ({ candidates: s.candidates.map((c) => (c.key === key ? { ...c, ...change } : c)) }));

      patch({ saving: true });
      const ideaStore = useIdeaStore.getState();
      const { input, source } = candidateToSave(target, request, ideaStore.ideas, runId);
      // 選択も絞り込みも変えない（候補を続けて保存できるように）。失敗の理由は ideaStore の error に入る
      const created = await ideaStore.createIdea(input, source, { select: false });

      // 保存を待つ間に reset されて候補が入れ替わっていたら、画面の状態は触らない
      if (get().runId !== runId) return;
      if (created) patch({ saving: false, saved: true, ideaId: created.id });
      else patch({ saving: false });
    },

    async reset() {
      const { status, requestId } = get();
      set({ ...initial });
      if (status !== "running" || !requestId) return;
      try {
        // 状態はもう初期化済みなので、実行が終わっていても数回で打ち切られる
        await sendCancel(requestId, () => true);
      } catch {
        // 作品切り替えのための中止。失敗しても結果は捨てているので、画面には出さない
      }
    },
  };
});
