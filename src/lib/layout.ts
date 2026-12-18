/**
 * 画面レイアウトの設定（サイドバーの幅・開閉、本文の表示幅、本文の書体）と、その保存・幅の計算。
 * 画面の表示設定であって作品のデータではないので、DBではなくブラウザ側（localStorage）に保存する。
 * 画面に依存しない処理だけをここに置き、テストできるようにする。
 * 保存先が使えない環境でも、エラーにはせず、その起動中だけ有効にする。
 */

export type Side = "left" | "right";
export type EditorFont = "serif" | "sans";

interface WidthLimits {
  initial: number;
  min: number;
  max: number;
}

/** 左右サイドバーの幅（px）。初期値・最小・最大。 */
export const SIDEBAR_LIMITS: Record<Side, WidthLimits> = {
  left: { initial: 280, min: 200, max: 450 },
  right: { initial: 320, min: 240, max: 480 },
};

/** 中央のエディター領域に、最低限確保する幅（px）。左右のサイドバーを広げてもこれより狭くしない。 */
export const EDITOR_MIN_WIDTH = 480;

/** 本文（文章の行）の最大幅（px）。エディター領域の幅とは独立した設定。 */
export const EDITOR_TEXT_WIDTH = { initial: 800, min: 560, max: 1100, step: 20 } as const;

export interface StoredLayout {
  leftWidth: number;
  rightWidth: number;
  leftOpen: boolean;
  /** null は「まだ選んでいない」。そのときは画面の広さで開閉を決める。 */
  rightOpen: boolean | null;
  editorTextWidth: number;
  editorFont: EditorFont;
}

export const DEFAULT_LAYOUT: StoredLayout = {
  leftWidth: SIDEBAR_LIMITS.left.initial,
  rightWidth: SIDEBAR_LIMITS.right.initial,
  leftOpen: true,
  rightOpen: null,
  editorTextWidth: EDITOR_TEXT_WIDTH.initial,
  editorFont: "serif",
};

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** サイドバーの幅を、最小〜最大の範囲に収める（数値でないときは初期値）。 */
export function clampSidebarWidth(side: Side, width: number): number {
  const { initial, min, max } = SIDEBAR_LIMITS[side];
  if (!Number.isFinite(width)) return initial;
  return clamp(Math.round(width), min, max);
}

/** 本文の最大幅を、設定できる範囲に収める（数値でないときは初期値）。 */
export function clampEditorTextWidth(width: number): number {
  if (!Number.isFinite(width)) return EDITOR_TEXT_WIDTH.initial;
  return clamp(Math.round(width), EDITOR_TEXT_WIDTH.min, EDITOR_TEXT_WIDTH.max);
}

/**
 * ウィンドウの幅に合わせて、実際に表示するサイドバーの幅を決める（閉じている側は0）。
 * エディターが EDITOR_MIN_WIDTH を下回るときは、まず右、次に左を、最小幅まで縮める。
 */
export function fitSidebarWidths(input: {
  left: number;
  right: number;
  leftOpen: boolean;
  rightOpen: boolean;
  viewport: number;
}): { left: number; right: number } {
  let left = input.leftOpen ? clampSidebarWidth("left", input.left) : 0;
  let right = input.rightOpen ? clampSidebarWidth("right", input.right) : 0;

  let over = left + right - Math.max(0, input.viewport - EDITOR_MIN_WIDTH);
  if (over > 0 && right > 0) {
    const cut = Math.min(over, right - SIDEBAR_LIMITS.right.min);
    right -= cut;
    over -= cut;
  }
  if (over > 0 && left > 0) {
    const cut = Math.min(over, left - SIDEBAR_LIMITS.left.min);
    left -= cut;
  }
  return { left, right };
}

/**
 * ドラッグで広げられる幅の上限。反対側のサイドバー（otherWidth。閉じていれば0）と、
 * エディターの最低幅を考慮するので、両側を最大にしてエディターが極端に狭くなることはない。
 */
export function maxSidebarWidth(side: Side, viewport: number, otherWidth: number): number {
  const { min, max } = SIDEBAR_LIMITS[side];
  return Math.max(min, Math.min(max, viewport - EDITOR_MIN_WIDTH - otherWidth));
}

// ---- 保存・復元 ------------------------------------------------------------

const KEY = "comet.layout";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** 保存された設定を読む。何も保存されていない・壊れている・読めないときは初期値。値は範囲内に収める。 */
export function loadLayout(storage: StorageLike | null = defaultStorage()): StoredLayout {
  if (!storage) return { ...DEFAULT_LAYOUT };
  try {
    const raw = storage.getItem(KEY);
    if (!raw) return { ...DEFAULT_LAYOUT };
    const data: unknown = JSON.parse(raw);
    if (typeof data !== "object" || data === null) return { ...DEFAULT_LAYOUT };
    const d = data as Record<string, unknown>;
    return {
      leftWidth: typeof d.leftWidth === "number" ? clampSidebarWidth("left", d.leftWidth) : DEFAULT_LAYOUT.leftWidth,
      rightWidth:
        typeof d.rightWidth === "number" ? clampSidebarWidth("right", d.rightWidth) : DEFAULT_LAYOUT.rightWidth,
      leftOpen: typeof d.leftOpen === "boolean" ? d.leftOpen : DEFAULT_LAYOUT.leftOpen,
      rightOpen: typeof d.rightOpen === "boolean" ? d.rightOpen : null,
      editorTextWidth:
        typeof d.editorTextWidth === "number"
          ? clampEditorTextWidth(d.editorTextWidth)
          : DEFAULT_LAYOUT.editorTextWidth,
      editorFont: d.editorFont === "sans" ? "sans" : "serif",
    };
  } catch {
    return { ...DEFAULT_LAYOUT };
  }
}

/** 設定を保存する。保存できなくても例外にしない（今回の起動中だけ有効になる）。 */
export function saveLayout(layout: StoredLayout, storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(KEY, JSON.stringify(layout));
  } catch {
    // 保存できない環境では、今回の起動中だけ有効になる
  }
}
