import { create } from "zustand";
import { loadDevToolsVisible, saveDevToolsVisible } from "../lib/devMode";
import {
  SIDEBAR_LIMITS,
  clampEditorTextWidth,
  clampSidebarWidth,
  loadLayout,
  saveLayout,
  type EditorFont,
  type Side,
} from "../lib/layout";

/** 画面を切り替えられるワークスペース。 */
export type Workspace = "story" | "lab" | "world" | "history";

/** 右カラムのタブ。 */
export type RightTab = "info" | "ai" | "history";

/** この幅（px）より狭い画面では、右カラムを初期状態で閉じる。 */
export const RIGHT_PANEL_MIN_WIDTH = 1100;

interface UiState {
  workspace: Workspace;
  setWorkspace: (workspace: Workspace) => void;

  /** 左カラム（作品・シーン管理）が開いているか */
  leftOpen: boolean;
  setLeftOpen: (open: boolean) => void;
  /** 左カラムの幅（px）。最小〜最大の範囲に収まる。 */
  leftWidth: number;

  /** 右カラムが開いているか */
  rightOpen: boolean;
  /** 利用者が選んだ右カラムの開閉（保存する）。画面が狭くて自動で閉じたときは変えない。null は未選択。 */
  rightOpenPreference: boolean | null;
  setRightOpen: (open: boolean) => void;
  /** 右カラムの幅（px） */
  rightWidth: number;
  /** 右カラムで選んでいるタブ */
  rightTab: RightTab;
  setRightTab: (tab: RightTab) => void;
  /** 右カラムを開いて、指定のタブを表示する（HISTORY から項目を開くときなど）。 */
  showRightTab: (tab: RightTab) => void;

  /**
   * サイドバーの幅を変える。ドラッグ中は commit=false で呼び（画面だけ更新）、
   * ドラッグが終わったときに commit=true で呼んで保存する。
   */
  setSidebarWidth: (side: Side, width: number, commit?: boolean) => void;
  /** サイドバーの幅を初期値に戻す（ダブルクリック） */
  resetSidebarWidth: (side: Side) => void;

  /** 集中モード（左右のサイドバーを一括で隠してエディターを最大化する）。保存はしない。 */
  focusMode: boolean;
  setFocusMode: (on: boolean) => void;
  toggleFocusMode: () => void;

  /** 本文の最大幅（px）。エディター領域の幅とは独立した設定。 */
  editorTextWidth: number;
  setEditorTextWidth: (width: number) => void;
  /** 本文の書体 */
  editorFont: EditorFont;
  setEditorFont: (font: EditorFont) => void;

  /** 開発者向け機能（判定エンジンの診断・精度テスト）を表示するか。設定はブラウザ側に保存する。 */
  devToolsVisible: boolean;
  setDevToolsVisible: (visible: boolean) => void;
}

const initialLayout = loadLayout();

/** 起動時の右カラム。保存された選択を尊重するが、画面が狭いときは閉じる。 */
function initialRightOpen(preference: boolean | null): boolean {
  const roomy = typeof window === "undefined" || window.innerWidth >= RIGHT_PANEL_MIN_WIDTH;
  return (preference ?? true) && roomy;
}

function persist(state: UiState): void {
  saveLayout({
    leftWidth: state.leftWidth,
    rightWidth: state.rightWidth,
    leftOpen: state.leftOpen,
    rightOpen: state.rightOpenPreference,
    editorTextWidth: state.editorTextWidth,
    editorFont: state.editorFont,
  });
}

export const useUiStore = create<UiState>((set, get) => ({
  workspace: "story",
  // 集中モードはSTORY（エディター）のためのもの。別の画面へ移るときは解除する
  setWorkspace: (workspace) => set((s) => ({ workspace, focusMode: workspace === "story" ? s.focusMode : false })),

  leftOpen: initialLayout.leftOpen,
  setLeftOpen: (leftOpen) => {
    set({ leftOpen });
    persist(get());
  },
  leftWidth: initialLayout.leftWidth,

  rightOpen: initialRightOpen(initialLayout.rightOpen),
  rightOpenPreference: initialLayout.rightOpen,
  setRightOpen: (rightOpen) => {
    set({ rightOpen, rightOpenPreference: rightOpen });
    persist(get());
  },
  rightWidth: initialLayout.rightWidth,
  rightTab: "info",
  setRightTab: (rightTab) => set({ rightTab }),
  showRightTab: (rightTab) => set({ rightOpen: true, rightTab }),

  setSidebarWidth: (side, width, commit = true) => {
    const next = clampSidebarWidth(side, width);
    set(side === "left" ? { leftWidth: next } : { rightWidth: next });
    if (commit) persist(get());
  },
  resetSidebarWidth: (side) => {
    const initial = SIDEBAR_LIMITS[side].initial;
    set(side === "left" ? { leftWidth: initial } : { rightWidth: initial });
    persist(get());
  },

  focusMode: false,
  setFocusMode: (focusMode) => set({ focusMode }),
  toggleFocusMode: () => set((s) => ({ focusMode: !s.focusMode })),

  editorTextWidth: initialLayout.editorTextWidth,
  setEditorTextWidth: (width) => {
    set({ editorTextWidth: clampEditorTextWidth(width) });
    persist(get());
  },
  editorFont: initialLayout.editorFont,
  setEditorFont: (editorFont) => {
    set({ editorFont });
    persist(get());
  },

  devToolsVisible: loadDevToolsVisible(),
  setDevToolsVisible: (devToolsVisible) => {
    saveDevToolsVisible(devToolsVisible);
    set({ devToolsVisible });
  },
}));
