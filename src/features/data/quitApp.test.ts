import { beforeEach, describe, expect, it, vi } from "vitest";

const destroy = vi.fn();
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ destroy }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ ask: vi.fn() }));
vi.mock("../../lib/editor/autosave", () => ({ flushAllAutosavers: vi.fn() }));

import { ask } from "@tauri-apps/plugin-dialog";
import { flushAllAutosavers } from "../../lib/editor/autosave";
import { quitApp } from "./quitApp";

const askMock = vi.mocked(ask);
const flushMock = vi.mocked(flushAllAutosavers);

describe("quitApp", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    destroy.mockResolvedValue(undefined);
  });

  it("保存できたら、確認なしでウィンドウを閉じる", async () => {
    flushMock.mockResolvedValue(true);

    await expect(quitApp()).resolves.toBe(true);

    expect(askMock).not.toHaveBeenCalled();
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it("保存に失敗したら確認し、「戻る」なら閉じない", async () => {
    flushMock.mockResolvedValue(false);
    askMock.mockResolvedValue(false);

    await expect(quitApp()).resolves.toBe(false);

    expect(askMock).toHaveBeenCalledTimes(1);
    expect(destroy).not.toHaveBeenCalled();
  });

  it("保存に失敗しても、「保存せずに終了」を選べば閉じる", async () => {
    flushMock.mockResolvedValue(false);
    askMock.mockResolvedValue(true);

    await expect(quitApp()).resolves.toBe(true);

    expect(destroy).toHaveBeenCalledTimes(1);
  });
});
