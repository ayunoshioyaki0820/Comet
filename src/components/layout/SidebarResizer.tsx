import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import type { Side } from "../../lib/layout";

interface Props {
  /** 境界線が属するサイドバー（left：左サイドバーの右端／right：右サイドバーの左端） */
  side: Side;
  /** スクリーンリーダー向けの名前 */
  label: string;
  /** 今表示しているサイドバーの幅（px） */
  width: number;
  min: number;
  max: number;
  /** 幅を変えたとき。ドラッグ中は commit=false（画面だけ更新）、ドラッグの終わり・キー操作では commit=true（保存する）。 */
  onResize: (width: number, commit: boolean) => void;
  /** ダブルクリックで初期幅に戻す */
  onReset: () => void;
}

/** キー操作で変える幅（px）。Shiftを押すと大きく動く。 */
const KEY_STEP = 16;
const KEY_STEP_LARGE = 48;

/**
 * サイドバーと中央エディターの境界線。ドラッグで幅を変えられる。
 * 通常時は控えめな線、Hover・Focus・ドラッグ中はAccentで強調する。ドラッグ中はカーソルを左右リサイズ用にする。
 */
export function SidebarResizer({ side, label, width, min, max, onResize, onReset }: Props) {
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{ startX: number; startWidth: number; latest: number } | null>(null);

  // ドラッグ中は、境界線から外れてもカーソルが変わらないようにし、文字が選択されないようにする
  useEffect(() => {
    if (!dragging) return;
    const { body } = document;
    const prevCursor = body.style.cursor;
    const prevUserSelect = body.style.userSelect;
    body.style.cursor = "col-resize";
    body.style.userSelect = "none";
    return () => {
      body.style.cursor = prevCursor;
      body.style.userSelect = prevUserSelect;
    };
  }, [dragging]);

  function clampToRange(value: number): number {
    return Math.min(max, Math.max(min, Math.round(value)));
  }

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { startX: e.clientX, startWidth: width, latest: width };
    setDragging(true);
  }

  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d) return;
    const delta = e.clientX - d.startX;
    // 左サイドバーは右へ動かすと広がり、右サイドバーは左へ動かすと広がる
    const next = clampToRange(side === "left" ? d.startWidth + delta : d.startWidth - delta);
    d.latest = next;
    onResize(next, false);
  }

  function endDrag(e: ReactPointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    setDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    onResize(d.latest, true); // マウスを離したところで確定（保存）する
  }

  function onKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    const step = e.shiftKey ? KEY_STEP_LARGE : KEY_STEP;
    let next: number | null = null;
    if (e.key === "ArrowLeft") next = side === "left" ? width - step : width + step;
    else if (e.key === "ArrowRight") next = side === "left" ? width + step : width - step;
    else if (e.key === "Home") next = min;
    else if (e.key === "End") next = max;
    if (next === null) return;
    e.preventDefault();
    onResize(clampToRange(next), true);
  }

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={Math.round(width)}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      title="ドラッグで幅を変更（ダブルクリックで初期幅に戻す）"
      className="comet-resizer"
      data-dragging={dragging ? "" : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onDoubleClick={onReset}
      onKeyDown={onKeyDown}
    />
  );
}
