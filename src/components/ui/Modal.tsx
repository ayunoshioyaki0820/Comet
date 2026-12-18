import { useEffect, useRef, type ReactNode } from "react";

/**
 * 画面の中央に出すダイアログの枠（背景の暗幕つき）。開いたらダイアログにフォーカスを移す。
 * 閉じる操作（Esc・ボタン）は、中身を持つ側が用意する。
 */
export function Modal({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-6 pt-16">
      {/* ダイアログを開いている間も、上端をつかんでウィンドウを動かせるようにする */}
      <div data-tauri-drag-region aria-hidden="true" className="absolute inset-x-0 top-0 h-14" />
      <div
        ref={ref}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className="flex h-full max-h-[48rem] w-full max-w-5xl flex-col gap-3 rounded-lg border border-line bg-surface p-4 shadow-[0_8px_32px_rgba(37,42,52,0.16)] outline-none"
      >
        {children}
      </div>
    </div>
  );
}
