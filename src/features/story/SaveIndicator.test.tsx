// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SaveStatus } from "../../lib/editor/autosave";
import { buttonByText, cleanup, click, render } from "../../test/dom";
import { SaveIndicator } from "./SaveIndicator";

async function show(status: SaveStatus, error: string | null = null) {
  const onRetry = vi.fn();
  const rendered = await render(<SaveIndicator status={status} error={error} onRetry={onRetry} />);
  return { onRetry, ...rendered };
}

describe("SaveIndicator", () => {
  afterEach(() => {
    cleanup();
  });

  it("状態ごとの表示になる", async () => {
    const labels: Record<SaveStatus, string> = {
      idle: "保存済み",
      dirty: "未保存の変更あり",
      saving: "保存中…",
      saved: "保存済み",
      error: "保存に失敗しました",
    };
    for (const [status, label] of Object.entries(labels) as Array<[SaveStatus, string]>) {
      const { container, unmount } = await show(status);
      expect(container.textContent, status).toContain(label);
      unmount();
    }
  });

  it("失敗したときは、理由と「再保存」ボタンを出し、押すと再試行する", async () => {
    const { container, onRetry } = await show("error", "本文が大きすぎます。");

    expect(container.textContent).toContain("保存に失敗しました");
    expect(container.textContent).toContain("（本文が大きすぎます。）");
    expect(container.querySelector('[title="本文が大きすぎます。"]')).not.toBeNull();

    await click(buttonByText(container, "再保存"));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("理由が分からない失敗でも、再保存はできる（かっこは出ない）", async () => {
    const { container } = await show("error", null);

    expect(container.textContent).not.toContain("（");
    expect(buttonByText(container, "再保存")).toBeDefined();
  });

  it("失敗の状態でなければ、前回の理由が残っていても表示しない", async () => {
    for (const status of ["idle", "dirty", "saving", "saved"] as const) {
      const { container, unmount } = await show(status, "本文が大きすぎます。");
      expect(container.textContent, status).not.toContain("本文が大きすぎます");
      expect(buttonByText(container, "再保存"), status).toBeUndefined();
      unmount();
    }
  });
});
