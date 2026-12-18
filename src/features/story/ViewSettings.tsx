import { useEffect, useId, useRef, useState } from "react";
import { SlidersIcon } from "../../components/ui/icons";
import { EDITOR_TEXT_WIDTH } from "../../lib/layout";
import { useUiStore } from "../../stores/uiStore";

/**
 * 本文の表示設定。サイドバーの幅とは独立して、本文（文章の行）の最大幅と書体を変えられる。
 * 画面が広くても行が長くなりすぎないようにするための設定で、変更は保存され、次回起動時にも使われる。
 */
export function ViewSettings() {
  const editorTextWidth = useUiStore((s) => s.editorTextWidth);
  const setEditorTextWidth = useUiStore((s) => s.setEditorTextWidth);
  const editorFont = useUiStore((s) => s.editorFont);
  const setEditorFont = useUiStore((s) => s.setEditorFont);

  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const widthId = useId();
  const fontName = useId();

  // 外側をクリックしたら閉じる
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  return (
    <div
      ref={rootRef}
      className="relative"
      onKeyDown={(e) => {
        if (open && e.key === "Escape") {
          e.stopPropagation();
          setOpen(false);
          triggerRef.current?.focus();
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className="c-icon-btn"
        aria-label="表示設定"
        title="本文の幅・書体"
        aria-haspopup="true"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <SlidersIcon size={18} />
      </button>

      {open && (
        <div role="group" aria-label="表示設定" className="c-menu bottom-full right-0 mb-2 w-72 space-y-4 p-4">
          <div>
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={widthId} className="text-small font-medium">
                本文の幅
              </label>
              <span className="text-small tabular-nums text-ink-muted">{editorTextWidth}px</span>
            </div>
            <input
              id={widthId}
              type="range"
              min={EDITOR_TEXT_WIDTH.min}
              max={EDITOR_TEXT_WIDTH.max}
              step={EDITOR_TEXT_WIDTH.step}
              value={editorTextWidth}
              onChange={(e) => setEditorTextWidth(Number(e.target.value))}
              className="mt-2 w-full accent-[var(--color-accent)]"
            />
            <div className="mt-1 flex items-center justify-between text-caption text-ink-muted">
              <span>狭い</span>
              <button
                type="button"
                className="rounded px-1 underline hover:text-ink disabled:no-underline disabled:opacity-40"
                disabled={editorTextWidth === EDITOR_TEXT_WIDTH.initial}
                onClick={() => setEditorTextWidth(EDITOR_TEXT_WIDTH.initial)}
              >
                初期値に戻す
              </button>
              <span>広い</span>
            </div>
          </div>

          <fieldset className="space-y-1">
            <legend className="mb-1 text-small font-medium">書体</legend>
            {(
              [
                { value: "serif", label: "明朝体" },
                { value: "sans", label: "ゴシック体" },
              ] as const
            ).map((f) => (
              <label key={f.value} className="flex cursor-pointer items-center gap-2 py-0.5 text-small">
                <input
                  type="radio"
                  name={fontName}
                  checked={editorFont === f.value}
                  onChange={() => setEditorFont(f.value)}
                  className="accent-[var(--color-accent)]"
                />
                {f.label}
              </label>
            ))}
          </fieldset>
        </div>
      )}
    </div>
  );
}
