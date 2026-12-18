import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";
import { MaximizeIcon, MinimizeIcon, RestoreIcon, WindowCloseIcon } from "../components/ui/icons";

/**
 * 標準のタイトルバーを消すのは Windows だけ（src-tauri/tauri.windows.conf.json）。
 * macOS・Linux は標準のタイトルバーのままなので、独自の操作ボタンは出さない。
 */
const HAS_CUSTOM_TITLE_BAR = typeof navigator !== "undefined" && navigator.userAgent.includes("Windows");

/** Tauri の外（ブラウザでの表示確認など）では null。 */
function currentWindow() {
  try {
    return getCurrentWindow();
  } catch {
    return null;
  }
}

/** 最大化されているか。ドラッグやショートカットでの変化も、サイズ変更の通知で追いかける。 */
function useMaximized(): boolean {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const win = HAS_CUSTOM_TITLE_BAR ? currentWindow() : null;
    if (!win) return;

    let disposed = false;
    let unlisten: (() => void) | undefined;
    const sync = () => {
      void win.isMaximized().then((value) => {
        if (!disposed) setMaximized(value);
      });
    };

    sync();
    void win.onResized(sync).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  return maximized;
}

/**
 * タイトルバー右端の「最小化」「最大化／元に戻す」「閉じる」。
 * ダイアログ（z-50）を開いている間も操作できるように、手前に置く。
 */
export function WindowControls({ fullscreen = false }: { fullscreen?: boolean }) {
  const maximized = useMaximized();
  if (!HAS_CUSTOM_TITLE_BAR) return null;

  const maximizeLabel = maximized ? "元に戻す" : "最大化";

  return (
    <div className="relative z-[60] flex shrink-0 self-stretch">
      <button
        type="button"
        className="c-caption-btn"
        aria-label="最小化"
        title="最小化"
        onClick={() => void currentWindow()?.minimize()}
      >
        <MinimizeIcon />
      </button>
      {/* 全画面（集中モード）の間は、最大化の切り替えは出さない */}
      {!fullscreen && (
        <button
          type="button"
          className="c-caption-btn"
          aria-label={maximizeLabel}
          title={maximizeLabel}
          onClick={() => void currentWindow()?.toggleMaximize()}
        >
          {maximized ? <RestoreIcon /> : <MaximizeIcon />}
        </button>
      )}
      {/* destroy() ではなく close() を使う。useCloseGuard が未保存の本文を保存してから終了する */}
      <button
        type="button"
        className="c-caption-btn c-caption-btn--close"
        aria-label="ウィンドウを閉じる"
        title="閉じる"
        onClick={() => void currentWindow()?.close()}
      >
        <WindowCloseIcon />
      </button>
    </div>
  );
}
