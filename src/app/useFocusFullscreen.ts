import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useRef } from "react";

/**
 * 集中モードの間はウィンドウを全画面にし、解除したら元の状態（通常・最大化）に戻す。
 */
export function useFocusFullscreen(focused: boolean): void {
  // 集中モードで全画面にしたときだけ、直前の状態を覚えておく
  const previous = useRef<{ maximized: boolean } | null>(null);
  // 続けて切り替えても順番が入れ替わらないように、1つずつ実行する
  const queue = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    queue.current = queue.current
      .then(async () => {
        if (focused) {
          if (previous.current) return;
          const win = getCurrentWindow();
          if (await win.isFullscreen()) return;
          const maximized = await win.isMaximized();
          // 枠なしのウィンドウは、最大化したまま全画面にするとタスクバーが残ることがあるので、先に戻す
          if (maximized) await win.unmaximize();
          await win.setFullscreen(true);
          previous.current = { maximized };
        } else if (previous.current) {
          const win = getCurrentWindow();
          const { maximized } = previous.current;
          await win.setFullscreen(false);
          if (maximized) await win.maximize();
          previous.current = null;
        }
      })
      .catch((e) => {
        // Tauri の外（ブラウザでの表示確認など）や失敗時も、集中モード自体は使えるようにする
        console.warn("全画面表示を切り替えられませんでした", e);
      });
  }, [focused]);
}
