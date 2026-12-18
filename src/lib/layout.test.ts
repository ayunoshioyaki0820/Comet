import { describe, expect, it } from "vitest";
import {
  DEFAULT_LAYOUT,
  EDITOR_MIN_WIDTH,
  EDITOR_TEXT_WIDTH,
  SIDEBAR_LIMITS,
  clampEditorTextWidth,
  clampSidebarWidth,
  fitSidebarWidths,
  loadLayout,
  maxSidebarWidth,
  saveLayout,
} from "./layout";

function fakeStorage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
}

const brokenStorage = {
  getItem: () => {
    throw new Error("denied");
  },
  setItem: () => {
    throw new Error("denied");
  },
};

describe("layout（サイドバー幅・本文幅の計算）", () => {
  it("初期値・最小・最大は、デザインシステムの値", () => {
    expect(SIDEBAR_LIMITS.left).toEqual({ initial: 280, min: 200, max: 450 });
    expect(SIDEBAR_LIMITS.right).toEqual({ initial: 320, min: 240, max: 480 });
    expect(EDITOR_TEXT_WIDTH.initial).toBe(800);
  });

  it("サイドバーの幅は、最小〜最大に収まる。数値でなければ初期値", () => {
    expect(clampSidebarWidth("left", 100)).toBe(200);
    expect(clampSidebarWidth("left", 999)).toBe(450);
    expect(clampSidebarWidth("left", 300.6)).toBe(301);
    expect(clampSidebarWidth("right", 100)).toBe(240);
    expect(clampSidebarWidth("right", 999)).toBe(480);
    expect(clampSidebarWidth("right", Number.NaN)).toBe(320);
  });

  it("本文の幅は、設定できる範囲に収まる", () => {
    expect(clampEditorTextWidth(100)).toBe(EDITOR_TEXT_WIDTH.min);
    expect(clampEditorTextWidth(5000)).toBe(EDITOR_TEXT_WIDTH.max);
    expect(clampEditorTextWidth(Number.NaN)).toBe(EDITOR_TEXT_WIDTH.initial);
  });

  describe("fitSidebarWidths", () => {
    it("余裕があるときは、そのままの幅", () => {
      expect(fitSidebarWidths({ left: 280, right: 320, leftOpen: true, rightOpen: true, viewport: 1600 })).toEqual({
        left: 280,
        right: 320,
      });
    });

    it("閉じている側は0になる", () => {
      expect(fitSidebarWidths({ left: 280, right: 320, leftOpen: false, rightOpen: true, viewport: 1600 })).toEqual({
        left: 0,
        right: 320,
      });
      expect(fitSidebarWidths({ left: 280, right: 320, leftOpen: false, rightOpen: false, viewport: 1600 })).toEqual({
        left: 0,
        right: 0,
      });
    });

    it("エディターの最低幅を割るときは、右、次に左の順に縮める", () => {
      // 1000 - 480 = 520 が左右の合計の上限。450 + 480 = 930 → 410 オーバー。右を 480→240 まで（240縮む）、さらに左を縮める
      const result = fitSidebarWidths({ left: 450, right: 480, leftOpen: true, rightOpen: true, viewport: 1000 });
      expect(result.left + result.right).toBeLessThanOrEqual(1000 - EDITOR_MIN_WIDTH);
      expect(result.right).toBe(SIDEBAR_LIMITS.right.min);
      expect(result.left).toBe(520 - SIDEBAR_LIMITS.right.min);
    });

    it("縮める余地がなければ、最小幅で止まる（エディターが多少狭くなってもサイドバーは潰さない）", () => {
      const result = fitSidebarWidths({ left: 450, right: 480, leftOpen: true, rightOpen: true, viewport: 600 });
      expect(result).toEqual({ left: SIDEBAR_LIMITS.left.min, right: SIDEBAR_LIMITS.right.min });
    });
  });

  describe("maxSidebarWidth（ドラッグの上限）", () => {
    it("広い画面では、設定上の最大幅", () => {
      expect(maxSidebarWidth("left", 1920, 320)).toBe(450);
      expect(maxSidebarWidth("right", 1920, 280)).toBe(480);
    });

    it("狭い画面では、反対側の幅とエディターの最低幅を引いた分まで", () => {
      expect(maxSidebarWidth("left", 1100, 320)).toBe(1100 - EDITOR_MIN_WIDTH - 320);
    });

    it("どんなに狭くても、最小幅を下回らない", () => {
      expect(maxSidebarWidth("left", 500, 400)).toBe(SIDEBAR_LIMITS.left.min);
    });
  });

  describe("保存と復元", () => {
    it("何も保存されていなければ、初期値", () => {
      expect(loadLayout(fakeStorage())).toEqual(DEFAULT_LAYOUT);
      expect(loadLayout(fakeStorage()).rightOpen).toBeNull();
    });

    it("保存すると、次回読み込める", () => {
      const storage = fakeStorage();
      const layout = {
        leftWidth: 320,
        rightWidth: 400,
        leftOpen: false,
        rightOpen: true,
        editorTextWidth: 960,
        editorFont: "sans" as const,
      };
      saveLayout(layout, storage);
      expect(loadLayout(storage)).toEqual(layout);
    });

    it("範囲外や型の違う値は、範囲内に直す・初期値に戻す", () => {
      const storage = fakeStorage();
      storage.setItem(
        "comet.layout",
        JSON.stringify({
          leftWidth: 9999,
          rightWidth: "wide",
          leftOpen: "yes",
          rightOpen: 1,
          editorTextWidth: 10,
          editorFont: "comic",
        }),
      );
      expect(loadLayout(storage)).toEqual({
        leftWidth: 450,
        rightWidth: 320,
        leftOpen: true,
        rightOpen: null,
        editorTextWidth: EDITOR_TEXT_WIDTH.min,
        editorFont: "serif",
      });
    });

    it("壊れたデータでも、初期値になる", () => {
      const storage = fakeStorage();
      storage.setItem("comet.layout", "{not json");
      expect(loadLayout(storage)).toEqual(DEFAULT_LAYOUT);
      storage.setItem("comet.layout", "null");
      expect(loadLayout(storage)).toEqual(DEFAULT_LAYOUT);
    });

    it("保存先が無い・使えないときも、例外にしない", () => {
      expect(loadLayout(null)).toEqual(DEFAULT_LAYOUT);
      expect(() => saveLayout(DEFAULT_LAYOUT, null)).not.toThrow();
      expect(loadLayout(brokenStorage)).toEqual(DEFAULT_LAYOUT);
      expect(() => saveLayout(DEFAULT_LAYOUT, brokenStorage)).not.toThrow();
    });
  });
});
