import { describe, expect, it } from "vitest";
import { loadDevToolsVisible, saveDevToolsVisible } from "./devMode";

function fakeStorage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
}

const brokenStorage = {
  getItem: () => {
    throw new Error("denied");
  },
  setItem: () => {
    throw new Error("denied");
  },
  removeItem: () => {
    throw new Error("denied");
  },
};

describe("devMode（開発者向け機能の表示設定）", () => {
  it("何も保存されていなければ、表示しない", () => {
    expect(loadDevToolsVisible(fakeStorage())).toBe(false);
  });

  it("保存すると読み込める。false にすると初期状態に戻る", () => {
    const storage = fakeStorage();

    saveDevToolsVisible(true, storage);
    expect(loadDevToolsVisible(storage)).toBe(true);

    saveDevToolsVisible(false, storage);
    expect(loadDevToolsVisible(storage)).toBe(false);
    expect(storage.data.size).toBe(0);
  });

  it("想定外の値が保存されていても、表示しない", () => {
    const storage = fakeStorage();
    storage.setItem("comet.devToolsVisible", "true");
    expect(loadDevToolsVisible(storage)).toBe(false);
  });

  it("保存先が無い・使えないときも、例外にせず「表示しない」のまま", () => {
    expect(loadDevToolsVisible(null)).toBe(false);
    expect(() => saveDevToolsVisible(true, null)).not.toThrow();

    expect(loadDevToolsVisible(brokenStorage)).toBe(false);
    expect(() => saveDevToolsVisible(true, brokenStorage)).not.toThrow();
    expect(() => saveDevToolsVisible(false, brokenStorage)).not.toThrow();
  });
});
