import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask } from "@tauri-apps/plugin-dialog";
import { useEffect } from "react";
import { flushAllAutosavers, hasPendingAutosaves } from "../lib/editor/autosave";

/**
 * ウィンドウを閉じるとき、未保存の本文があれば先に保存する。
 * 保存に失敗した場合は、終了するかどうかをユーザーに確認する（黙って失わない）。
 */
export function useCloseGuard() {
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;

    try {
      const win = getCurrentWindow();
      void win
        .onCloseRequested(async (event) => {
          if (!hasPendingAutosaves()) return; // 何もなければ、そのまま閉じる
          event.preventDefault();

          const saved = await flushAllAutosavers();
          if (!saved) {
            const leave = await ask("本文の保存に失敗しました。保存せずに終了しますか？", {
              title: "Comet",
              kind: "warning",
              okLabel: "保存せずに終了",
              cancelLabel: "戻る",
            });
            if (!leave) return;
          }
          await win.destroy();
        })
        .then((fn) => {
          if (disposed) fn();
          else unlisten = fn;
        });
    } catch {
      // Tauri の外（ブラウザでの表示確認など）では何もしない
    }

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
}
