import { useEffect } from "react";
import { useProjectStore } from "../stores/projectStore";

/** 一瞬だけ表示されて、ちらつかないための最短表示時間（ページの読み込み開始から）。 */
const MIN_VISIBLE_MS = 700;
/** 読み込みが終わらなくても、画面を操作できるようにする上限。 */
const MAX_WAIT_MS = 8000;
/** フェードアウト（index.html の transition）が終わるのを待つ時間。 */
const FADE_MS = 260;

/**
 * 起動中の画面（index.html の #splash）を、作品一覧の読み込みが終わったら消す。
 *
 * 子コンポーネントの effect は親より先に実行されるので、この時点で ProjectBar の load() は呼ばれている。
 * 左パネルを閉じていて読み込みが始まらない場合は、待たずに消す。
 */
export function useSplashScreen(): void {
  useEffect(() => {
    const splash = document.getElementById("splash");
    if (!splash) return;

    const timers: number[] = [];
    let leaving = false;
    const leave = () => {
      if (leaving) return;
      leaving = true;
      timers.push(
        window.setTimeout(
          () => {
            splash.setAttribute("data-leaving", "");
            timers.push(window.setTimeout(() => splash.remove(), FADE_MS));
          },
          Math.max(0, MIN_VISIBLE_MS - performance.now()),
        ),
      );
    };

    // 成功でも失敗でも消す（失敗の理由は、アプリ側のエラー表示で伝える）
    const unsubscribe = useProjectStore.subscribe((state) => {
      if (state.status !== "loading") leave();
    });
    if (useProjectStore.getState().status !== "loading") leave();
    timers.push(window.setTimeout(leave, MAX_WAIT_MS));

    return () => {
      unsubscribe();
      timers.forEach((id) => window.clearTimeout(id));
    };
  }, []);
}
