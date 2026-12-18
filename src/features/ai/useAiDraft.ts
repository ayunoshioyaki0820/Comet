import { useCallback, useEffect, useRef, useState } from "react";
import { buildDraftPrompt, cleanDraft, type DraftKind, type DraftPromptOptions } from "../../lib/ai/drafts";
import * as api from "../../lib/api/ai";
import { toErrorMessage } from "../../lib/api/errors";
import { useAiStore } from "../../stores/aiStore";
import { useStoryStore } from "../../stores/storyStore";
import type { ChatEvent } from "../../types/ai";

export type DraftStatus = "idle" | "generating" | "ready" | "cancelled" | "error";

export interface DraftState {
  status: DraftStatus;
  kind: DraftKind | null;
  /** 整形済みの提案。生成中は、届いた分まで。 */
  text: string;
  error: string | null;
}

/** 提案を作る対象。AIには、このシーン・項目に関わる作品情報が自動で渡される。 */
export interface DraftTarget extends DraftPromptOptions {
  sceneId?: string | null;
  entityId?: string | null;
}

const IDLE: DraftState = { status: "idle", kind: null, text: "", error: null };

/**
 * 「概要」などの下書きをAIに作らせる。既存のAIチャットを1回だけ使い、AIタブの会話には残さない
 * （実行履歴には残る）。結果は提案として持つだけで、作品のデータは変更しない。反映は呼び出し側が、利用者の操作で行う。
 * 画面から外れる（別のシーンへ移るなど）と、生成を中止して結果を捨てる。
 */
export function useAiDraft() {
  const [state, setState] = useState<DraftState>(IDLE);
  const runId = useRef<string | null>(null);
  const pendingCancel = useRef(false);
  /** 生成の世代。古い生成の結果が、新しい状態を上書きしないようにする。 */
  const generation = useRef(0);

  const cancel = useCallback(async () => {
    const id = runId.current;
    if (!id) {
      pendingCancel.current = true; // 開始イベントが届いた時点で中止する
      return;
    }
    try {
      await api.aiCancel(id);
    } catch {
      // 既に終わっているなど。結果は終了イベントで分かる
    }
  }, []);

  /** 提案を捨てて、最初の状態に戻す。生成中なら中止する。 */
  const discard = useCallback(() => {
    generation.current += 1;
    if (runId.current) void api.aiCancel(runId.current).catch(() => undefined);
    runId.current = null;
    setState(IDLE);
  }, []);

  // 画面から外れたら、生成を止めて結果を捨てる
  useEffect(
    () => () => {
      generation.current += 1;
      if (runId.current) void api.aiCancel(runId.current).catch(() => undefined);
    },
    [],
  );

  const generate = useCallback(async (kind: DraftKind, target: DraftTarget = {}) => {
    const fail = (error: string) => setState({ status: "error", kind, text: "", error });

    const projectId = useStoryStore.getState().projectId;
    if (!projectId) return fail("作品を選択してください。");
    if (useAiStore.getState().generating) return fail("AIタブで回答を作成中です。終わってからもう一度お試しください。");

    if (!useAiStore.getState().settings) await useAiStore.getState().refresh();
    const model = useAiStore.getState().settings?.model;
    if (!model) return fail("使用するモデルが選択されていません。右パネルの「AI」タブで、接続とモデルを確認してください。");

    const mine = ++generation.current;
    pendingCancel.current = false;
    runId.current = null;
    setState({ status: "generating", kind, text: "", error: null });

    let raw = "";
    const onEvent = (e: ChatEvent) => {
      if (e.type === "started") {
        if (mine !== generation.current) {
          void api.aiCancel(e.runId).catch(() => undefined); // 既に不要になった生成は止める
          return;
        }
        runId.current = e.runId;
        if (pendingCancel.current) void api.aiCancel(e.runId).catch(() => undefined);
      } else if (e.type === "token" && mine === generation.current) {
        raw += e.text;
        const text = cleanDraft(raw);
        setState((s) => ({ ...s, text }));
      }
    };

    try {
      const outcome = await api.aiChat(
        {
          projectId,
          sceneId: target.sceneId ?? null,
          entityId: target.entityId ?? null,
          question: buildDraftPrompt(kind, { name: target.name, kindLabel: target.kindLabel }),
          history: [],
          model,
        },
        onEvent,
      );
      if (mine !== generation.current) return;
      const text = cleanDraft(raw);
      if (outcome.status === "completed") {
        setState(
          text
            ? { status: "ready", kind, text, error: null }
            : { status: "error", kind, text: "", error: "AIの回答が空でした。もう一度お試しください。" },
        );
      } else if (outcome.status === "cancelled") {
        setState({ status: "cancelled", kind, text, error: null });
      } else {
        setState({ status: "error", kind, text, error: outcome.error ?? "回答を取得できませんでした。" });
      }
    } catch (e) {
      if (mine === generation.current) setState({ status: "error", kind, text: "", error: toErrorMessage(e) });
    } finally {
      if (mine === generation.current) runId.current = null;
    }
  }, []);

  return { state, generate, cancel, discard };
}

export type AiDraft = ReturnType<typeof useAiDraft>;
