import { getCurrentWindow } from "@tauri-apps/api/window";
import { ask } from "@tauri-apps/plugin-dialog";
import { flushAllAutosavers } from "../../lib/editor/autosave";

/**
 * 未保存の本文を保存してから、Cometを終了する（ウィンドウを閉じる）。
 * 保存に失敗したときは、保存せずに終了するかどうかを確認する（黙って失わない）。
 * 終了した（しようとした）場合 true、ユーザーが取りやめた場合 false。
 */
export async function quitApp(): Promise<boolean> {
  const saved = await flushAllAutosavers();
  if (!saved) {
    const leave = await ask("本文の保存に失敗しました。保存せずに終了しますか？", {
      title: "Comet",
      kind: "warning",
      okLabel: "保存せずに終了",
      cancelLabel: "戻る",
    });
    if (!leave) return false;
  }
  await getCurrentWindow().destroy();
  return true;
}
