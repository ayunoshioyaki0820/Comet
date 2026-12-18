import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Autosaver,
  flushAllAutosavers,
  hasPendingAutosaves,
  type SaveStatus,
} from "./autosave";

function setup(save: (value: string) => Promise<void>) {
  const statuses: SaveStatus[] = [];
  const saver = new Autosaver<string>(save, (s) => statuses.push(s), 1000);
  return { saver, statuses };
}

describe("Autosaver", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("編集が止まって1秒後に、最新の内容だけを1回保存する", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const { saver, statuses } = setup(save);

    saver.schedule("a");
    await vi.advanceTimersByTimeAsync(500);
    saver.schedule("ab");
    await vi.advanceTimersByTimeAsync(500);
    saver.schedule("abc");
    await vi.advanceTimersByTimeAsync(999);
    expect(save).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith("abc");
    expect(statuses.at(-1)).toBe("saved");
    expect(statuses).toContain("saving");
    expect(saver.hasPending()).toBe(false);
  });

  it("flush は待たずに今すぐ保存する", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const { saver, statuses } = setup(save);

    saver.schedule("本文");
    await expect(saver.flush()).resolves.toBe(true);

    expect(save).toHaveBeenCalledWith("本文");
    expect(statuses.at(-1)).toBe("saved");

    // タイマーが残っていて二重に保存されることはない
    await vi.advanceTimersByTimeAsync(2000);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("discard は未保存の内容を保存せずに捨て、失敗して残っていた分も消す", async () => {
    const save = vi
      .fn()
      .mockRejectedValueOnce(new Error("fail"))
      .mockResolvedValue(undefined);
    const { saver } = setup(save);

    saver.schedule("捨てる");
    saver.discard();
    await vi.advanceTimersByTimeAsync(2000);
    expect(save).not.toHaveBeenCalled();
    expect(saver.hasPending()).toBe(false);

    saver.schedule("失敗する");
    await vi.advanceTimersByTimeAsync(1000);
    expect(saver.hasPending()).toBe(true);
    saver.discard();
    expect(saver.hasPending()).toBe(false);
    expect(hasPendingAutosaves()).toBe(false);
  });

  it("保存する内容が無ければ何もせず true を返す", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    const { saver } = setup(save);
    await expect(saver.flush()).resolves.toBe(true);
    expect(save).not.toHaveBeenCalled();
  });

  it("保存に失敗したら error になり、内容を保持して次の flush で再保存する", async () => {
    const save = vi
      .fn()
      .mockRejectedValueOnce(new Error("disk full"))
      .mockResolvedValue(undefined);
    const { saver, statuses } = setup(save);

    saver.schedule("大事な本文");
    await vi.advanceTimersByTimeAsync(1000);
    expect(statuses.at(-1)).toBe("error");
    expect(saver.hasPending()).toBe(true);

    await expect(saver.flush()).resolves.toBe(true);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith("大事な本文");
    expect(statuses.at(-1)).toBe("saved");
    expect(saver.hasPending()).toBe(false);
  });

  it("保存中に入った新しい編集も取りこぼさない", async () => {
    let resolveFirst!: () => void;
    const save = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValue(undefined);
    const { saver, statuses } = setup(save);

    saver.schedule("v1");
    await vi.advanceTimersByTimeAsync(1000); // v1 の保存が始まり、完了待ち
    expect(save).toHaveBeenCalledWith("v1");

    saver.schedule("v2"); // 保存中に編集
    resolveFirst();
    await vi.advanceTimersByTimeAsync(1000);

    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith("v2");
    expect(statuses.at(-1)).toBe("saved");
  });

  it("flushAllAutosavers は未保存の Autosaver をまとめて保存し、失敗があれば false", async () => {
    const okSave = vi.fn().mockResolvedValue(undefined);
    const ngSave = vi.fn().mockRejectedValue(new Error("fail"));
    const a = setup(okSave);
    const b = setup(ngSave);

    a.saver.schedule("A");
    b.saver.schedule("B");
    expect(hasPendingAutosaves()).toBe(true);

    await expect(flushAllAutosavers()).resolves.toBe(false);
    expect(okSave).toHaveBeenCalledWith("A");
    expect(ngSave).toHaveBeenCalledWith("B");
    expect(a.saver.hasPending()).toBe(false);
    expect(b.saver.hasPending()).toBe(true);

    // 後始末: 失敗していた分を成功させて、他のテストに影響を残さない
    ngSave.mockResolvedValue(undefined);
    await expect(flushAllAutosavers()).resolves.toBe(true);
    expect(hasPendingAutosaves()).toBe(false);
  });
});
