/**
 * 「章（または作品全体）のシーンから、設定をまとめて抽出する」ときの、対象の計画。
 * 画面に依存しない純粋な処理だけを置く（テストできるようにするため）。
 * 作品全体の場合も、章ごとにまとめて、章の順にシーンを並べる（実行は章ごとの繰り返しになる）。
 */

export interface ExtractScene {
  id: string;
  title: string;
  /** 本文の文字数。0 のシーンは本文が空なので、AIには渡さない。 */
  charCount: number;
}

export interface ExtractChapter {
  id: string;
  title: string;
  scenes: ExtractScene[];
}

export type ExtractScope = { kind: "all" } | { kind: "chapter"; chapterId: string };

export interface ExtractPlan {
  /** 実行する章（本文のあるシーンを持つ章だけ。章・シーンとも、一覧の順） */
  chapters: ExtractChapter[];
  /** 実行するシーンの数 */
  sceneCount: number;
  /** 実行するシーンの本文の合計文字数 */
  totalChars: number;
  /** 本文が空のため、対象から外したシーンの数 */
  emptySceneCount: number;
}

/** 範囲（章または作品全体）から、実行する章とシーンの計画を作る。存在しない章を指定したときは、空の計画になる。 */
export function planExtraction(
  chapters: ReadonlyArray<{ id: string; title: string }>,
  scenes: Readonly<Record<string, ReadonlyArray<ExtractScene>>>,
  scope: ExtractScope,
): ExtractPlan {
  const plan: ExtractPlan = { chapters: [], sceneCount: 0, totalChars: 0, emptySceneCount: 0 };
  for (const chapter of chapters) {
    if (scope.kind === "chapter" && chapter.id !== scope.chapterId) continue;
    const runnable: ExtractScene[] = [];
    for (const scene of scenes[chapter.id] ?? []) {
      if (scene.charCount > 0) {
        runnable.push({ id: scene.id, title: scene.title, charCount: scene.charCount });
        plan.totalChars += scene.charCount;
      } else {
        plan.emptySceneCount += 1;
      }
    }
    if (runnable.length === 0) continue;
    plan.chapters.push({ id: chapter.id, title: chapter.title, scenes: runnable });
    plan.sceneCount += runnable.length;
  }
  return plan;
}

/** 範囲の表示名（「作品全体」「章「第一章」」）。 */
export function scopeLabel(scope: ExtractScope, chapters: ReadonlyArray<{ id: string; title: string }>): string {
  if (scope.kind === "all") return "作品全体";
  const chapter = chapters.find((c) => c.id === scope.chapterId);
  return chapter ? `章「${chapter.title}」` : "選んだ章";
}

/** 指定のシーンだけを実行する計画（失敗したシーンの再試行用）。元の計画の章・シーンの順を保つ。 */
export function planFor(plan: ExtractPlan, sceneIds: ReadonlySet<string>): ExtractPlan {
  const result: ExtractPlan = { chapters: [], sceneCount: 0, totalChars: 0, emptySceneCount: 0 };
  for (const chapter of plan.chapters) {
    const scenes = chapter.scenes.filter((s) => sceneIds.has(s.id));
    if (scenes.length === 0) continue;
    result.chapters.push({ id: chapter.id, title: chapter.title, scenes });
    result.sceneCount += scenes.length;
    result.totalChars += scenes.reduce((sum, s) => sum + s.charCount, 0);
  }
  return result;
}
