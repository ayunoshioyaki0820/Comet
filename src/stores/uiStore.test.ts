import { beforeEach, describe, expect, it } from "vitest";
import { EDITOR_TEXT_WIDTH, SIDEBAR_LIMITS } from "../lib/layout";
import { RIGHT_PANEL_MIN_WIDTH, useUiStore } from "./uiStore";

const state = () => useUiStore.getState();

describe("uiStore", () => {
  beforeEach(() => {
    useUiStore.setState({
      workspace: "story",
      rightOpen: true,
      rightOpenPreference: null,
      rightTab: "info",
      leftOpen: true,
      leftWidth: SIDEBAR_LIMITS.left.initial,
      rightWidth: SIDEBAR_LIMITS.right.initial,
      focusMode: false,
      editorTextWidth: EDITOR_TEXT_WIDTH.initial,
      editorFont: "serif",
    });
  });

  it("ワークスペースを切り替えられる（HISTORYを含む）", () => {
    for (const workspace of ["lab", "world", "history", "story"] as const) {
      state().setWorkspace(workspace);
      expect(state().workspace).toBe(workspace);
    }
  });

  it("右カラムの開閉とタブを切り替えられる", () => {
    state().setRightOpen(false);
    expect(state().rightOpen).toBe(false);
    state().setRightTab("ai");
    expect(state().rightTab).toBe("ai");
    // タブを選んでも、開閉は変わらない
    expect(state().rightOpen).toBe(false);
  });

  it("showRightTab: 閉じていても開いて、指定のタブを表示する", () => {
    state().setRightOpen(false);
    state().showRightTab("history");
    expect(state().rightOpen).toBe(true);
    expect(state().rightTab).toBe("history");
  });

  it("右カラムを自動で閉じる幅の基準は1100px", () => {
    expect(RIGHT_PANEL_MIN_WIDTH).toBe(1100);
  });

  describe("サイドバーの開閉と幅", () => {
    it("左カラムも開閉できる", () => {
      state().setLeftOpen(false);
      expect(state().leftOpen).toBe(false);
      state().setLeftOpen(true);
      expect(state().leftOpen).toBe(true);
    });

    it("利用者が選んだ開閉は覚え、showRightTab（自動で開く）では書き換えない", () => {
      state().setRightOpen(false);
      expect(state().rightOpenPreference).toBe(false);
      state().showRightTab("ai");
      expect(state().rightOpen).toBe(true);
      expect(state().rightOpenPreference).toBe(false);
    });

    it("幅は、最小〜最大の範囲に収まる", () => {
      state().setSidebarWidth("left", 100);
      expect(state().leftWidth).toBe(SIDEBAR_LIMITS.left.min);
      state().setSidebarWidth("left", 9999);
      expect(state().leftWidth).toBe(SIDEBAR_LIMITS.left.max);
      state().setSidebarWidth("right", 100);
      expect(state().rightWidth).toBe(SIDEBAR_LIMITS.right.min);
      state().setSidebarWidth("right", 9999);
      expect(state().rightWidth).toBe(SIDEBAR_LIMITS.right.max);
    });

    it("左右の幅は独立して変えられる", () => {
      state().setSidebarWidth("left", 360, false);
      expect(state().leftWidth).toBe(360);
      expect(state().rightWidth).toBe(SIDEBAR_LIMITS.right.initial);
    });

    it("初期幅に戻せる", () => {
      state().setSidebarWidth("left", 400);
      state().setSidebarWidth("right", 460);
      state().resetSidebarWidth("left");
      expect(state().leftWidth).toBe(SIDEBAR_LIMITS.left.initial);
      expect(state().rightWidth).toBe(460);
      state().resetSidebarWidth("right");
      expect(state().rightWidth).toBe(SIDEBAR_LIMITS.right.initial);
    });
  });

  describe("集中モード", () => {
    it("切り替えても、サイドバーの開閉と幅の設定は変わらない（解除すると元のレイアウトに戻る）", () => {
      state().setSidebarWidth("left", 360);
      state().toggleFocusMode();
      expect(state().focusMode).toBe(true);
      expect(state().leftOpen).toBe(true);
      expect(state().rightOpen).toBe(true);
      expect(state().leftWidth).toBe(360);
      state().toggleFocusMode();
      expect(state().focusMode).toBe(false);
      expect(state().leftWidth).toBe(360);
    });

    it("STORY以外の画面へ移ると解除される。STORYのままなら保たれる", () => {
      state().setFocusMode(true);
      state().setWorkspace("story");
      expect(state().focusMode).toBe(true);
      state().setWorkspace("world");
      expect(state().focusMode).toBe(false);
    });
  });

  describe("本文の表示設定", () => {
    it("本文の最大幅は、設定できる範囲に収まる", () => {
      state().setEditorTextWidth(960);
      expect(state().editorTextWidth).toBe(960);
      state().setEditorTextWidth(100);
      expect(state().editorTextWidth).toBe(EDITOR_TEXT_WIDTH.min);
      state().setEditorTextWidth(99999);
      expect(state().editorTextWidth).toBe(EDITOR_TEXT_WIDTH.max);
    });

    it("書体を切り替えられる", () => {
      state().setEditorFont("sans");
      expect(state().editorFont).toBe("sans");
      state().setEditorFont("serif");
      expect(state().editorFont).toBe("serif");
    });
  });
});
