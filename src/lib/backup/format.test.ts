import { describe, expect, it } from "vitest";
import { backupKindLabel, defaultBackupFileName, describeCleanupOutcome, formatBytes, formatDateTime, historyKindLabel } from "./format";
import type { CleanupOutcome } from "../../types/storage";

describe("backupKindLabel", () => {
  it("種類を日本語の表示名にし、知らない種類はそのまま返す", () => {
    expect(backupKindLabel("startup")).toBe("起動時");
    expect(backupKindLabel("before-migration")).toBe("更新前");
    expect(backupKindLabel("before-restore")).toBe("復元前");
    expect(backupKindLabel("something-new")).toBe("something-new");
  });
});

describe("formatBytes", () => {
  it("1024進で、単位を切り替える", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(formatBytes(3 * 1024 * 1024 * 1024)).toBe("3.0 GB");
    expect(formatBytes(2048 * 1024 * 1024 * 1024)).toBe("2048.0 GB");
  });

  it("不正な値は「-」にする", () => {
    expect(formatBytes(-1)).toBe("-");
    expect(formatBytes(Number.NaN)).toBe("-");
  });
});

describe("日時の表示（現地時刻）", () => {
  const local = new Date(2026, 11, 8, 3, 5, 9).getTime(); // 2026-12-08 03:05:09（現地）

  it("formatDateTime は YYYY/MM/DD HH:mm", () => {
    expect(formatDateTime(local)).toBe("2026/12/08 03:05");
  });

  it("defaultBackupFileName は comet-YYYYMMDD-HHMMSS.cometbak", () => {
    expect(defaultBackupFileName(local)).toBe("comet-20261208-030509.cometbak");
  });
});

describe("historyKindLabel", () => {
  it("履歴の種類を日本語の表示名にし、知らない種類はそのまま返す", () => {
    expect(historyKindLabel("auto")).toBe("自動");
    expect(historyKindLabel("manual")).toBe("手動");
    expect(historyKindLabel("before_restore")).toBe("復元前");
    expect(historyKindLabel("other")).toBe("other");
  });
});

describe("describeCleanupOutcome", () => {
  const outcome = (over: Partial<CleanupOutcome> = {}): CleanupOutcome => ({
    deleted: { sceneCount: 3, entityCount: 1, bytes: 5 * 1024 * 1024 },
    compacted: true,
    dbFileBytesBefore: 20 * 1024 * 1024,
    dbFileBytesAfter: 10 * 1024 * 1024,
    ...over,
  });

  it("削除した件数と容量、ファイルが縮んだことを伝える", () => {
    expect(describeCleanupOutcome(outcome())).toBe(
      "自動履歴 4件（約5.0 MB）を削除しました。データファイルを 20.0 MB → 10.0 MB に縮めました。",
    );
  });

  it("縮小に失敗した場合も、削除は完了していることを伝える", () => {
    const text = describeCleanupOutcome(outcome({ compacted: false }));
    expect(text).toContain("4件");
    expect(text).toContain("縮小はできませんでした");
    expect(text).toContain("削除は完了");
  });

  it("何も消えなかったときは、その旨を伝える", () => {
    const text = describeCleanupOutcome(
      outcome({ deleted: { sceneCount: 0, entityCount: 0, bytes: 0 }, compacted: false }),
    );
    expect(text).toBe("整理の対象になる自動履歴はありませんでした。");
  });
});
