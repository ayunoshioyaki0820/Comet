import { describe, expect, it } from "vitest";
import type { HistoryEntry } from "../../types/history";
import {
  dayKey,
  dayLabel,
  describeEntry,
  entryNotes,
  entryTimeText,
  groupByDay,
  SOURCE_LABEL,
  timeOfDay,
} from "./log";

/** 端末の時刻（ローカル）で作る。タイムゾーンに左右されないようにするため。 */
const local = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime();

function entry(over: Partial<HistoryEntry> = {}): HistoryEntry {
  const at = over.at ?? local(2026, 6, 15, 21, 30);
  return {
    id: "h1",
    source: "scene",
    refId: "s1",
    kind: "manual",
    label: "",
    title: "出発",
    charCount: null,
    fromStatus: null,
    toStatus: null,
    fields: [],
    startedAt: at,
    at,
    ...over,
  };
}

describe("log", () => {
  it("出どころの表示名がすべてある", () => {
    expect(SOURCE_LABEL).toEqual({ scene: "シーン", entity: "設定", idea: "アイデア" });
  });

  describe("describeEntry", () => {
    it("シーン・設定は、対象と種類を示す", () => {
      expect(describeEntry(entry({ source: "scene", kind: "auto" }))).toBe("本文の履歴（自動）");
      expect(describeEntry(entry({ source: "scene", kind: "manual" }))).toBe("本文の履歴（手動）");
      expect(describeEntry(entry({ source: "scene", kind: "before_restore" }))).toBe("本文の履歴（復元前）");
      expect(describeEntry(entry({ source: "entity", kind: "manual" }))).toBe("設定の履歴（手動）");
      expect(describeEntry(entry({ source: "entity", kind: "before_restore" }))).toBe("設定の履歴（復元前）");
    });

    it("アイデアは、アイデアの履歴タブと同じ文言", () => {
      expect(describeEntry(entry({ source: "idea", kind: "created" }))).toBe("作成");
      expect(
        describeEntry(entry({ source: "idea", kind: "status_changed", fromStatus: "new", toStatus: "adopted" })),
      ).toBe("状態を変更：未判断 → 採用");
      expect(describeEntry(entry({ source: "idea", kind: "edited", fields: ["title", "body"] }))).toBe(
        "編集：タイトル・本文",
      );
    });
  });

  describe("entryNotes", () => {
    it("メモと、シーンの文字数を返す", () => {
      expect(entryNotes(entry({ label: "初稿", charCount: 1234 }))).toEqual(["メモ：初稿", "1,234 文字"]);
    });

    it("メモ・文字数が無ければ空", () => {
      expect(entryNotes(entry())).toEqual([]);
      expect(entryNotes(entry({ source: "entity", charCount: null }))).toEqual([]);
    });

    it("シーン以外では、文字数は出さない", () => {
      expect(entryNotes(entry({ source: "idea", charCount: 10 }))).toEqual([]);
    });
  });

  describe("時刻", () => {
    it("時刻は24時間表記（時:分）", () => {
      expect(timeOfDay(local(2026, 6, 15, 9, 5))).toMatch(/^0?9:05$/);
      expect(timeOfDay(local(2026, 6, 15, 21, 30))).toBe("21:30");
    });

    it("1分未満の編集は開始だけ、1分以上は開始〜終了", () => {
      const start = local(2026, 6, 15, 21, 30);
      expect(entryTimeText(entry({ startedAt: start, at: start + 59_000 }))).toBe("21:30");
      expect(entryTimeText(entry({ startedAt: start, at: local(2026, 6, 15, 21, 45) }))).toBe("21:30〜21:45");
    });
  });

  describe("日付", () => {
    const now = local(2026, 6, 15, 12, 0);

    it("dayKey は端末の日付", () => {
      expect(dayKey(local(2026, 1, 5, 0, 0))).toBe("2026-01-05");
      expect(dayKey(local(2026, 12, 31, 23, 59))).toBe("2026-12-31");
    });

    it("今日・昨日・それ以外", () => {
      expect(dayLabel(local(2026, 6, 15, 0, 1), now)).toBe("今日");
      expect(dayLabel(local(2026, 6, 14, 23, 59), now)).toBe("昨日");
      const older = dayLabel(local(2026, 6, 10, 9, 0), now);
      expect(older).toContain("2026");
      expect(older).toContain("6月");
      expect(older).toContain("10日");
    });

    it("月をまたぐ「昨日」も正しい", () => {
      const firstOfMonth = local(2026, 7, 1, 8, 0);
      expect(dayLabel(local(2026, 6, 30, 22, 0), firstOfMonth)).toBe("昨日");
    });
  });

  describe("groupByDay", () => {
    const now = local(2026, 6, 15, 12, 0);

    it("新しい順のまま、日付ごとにまとめる", () => {
      const a = entry({ id: "a", at: local(2026, 6, 15, 11, 0) });
      const b = entry({ id: "b", at: local(2026, 6, 15, 9, 0) });
      const c = entry({ id: "c", at: local(2026, 6, 14, 23, 0) });
      const d = entry({ id: "d", at: local(2026, 6, 1, 8, 0) });

      const groups = groupByDay([a, b, c, d], now);

      expect(groups.map((g) => [g.label, g.entries.map((e) => e.id)])).toEqual([
        ["今日", ["a", "b"]],
        ["昨日", ["c"]],
        [expect.stringContaining("6月"), ["d"]],
      ]);
    });

    it("空なら空配列", () => {
      expect(groupByDay([], now)).toEqual([]);
    });

    it("日付が離れていても、隣り合う同じ日だけをまとめる（順序を崩さない）", () => {
      const a = entry({ id: "a", at: local(2026, 6, 15, 11, 0) });
      const b = entry({ id: "b", at: local(2026, 6, 14, 11, 0) });
      const c = entry({ id: "c", at: local(2026, 6, 14, 10, 0) });
      const groups = groupByDay([a, b, c], now);
      expect(groups.map((g) => g.key)).toEqual(["2026-06-15", "2026-06-14"]);
      expect(groups[1].entries.map((e) => e.id)).toEqual(["b", "c"]);
    });

    it("並び順に使う at の日付で分ける（統合された編集は最後の編集の日）", () => {
      const e = entry({ id: "e", startedAt: local(2026, 6, 14, 23, 50), at: local(2026, 6, 15, 0, 10) });
      expect(groupByDay([e], now)[0].label).toBe("今日");
    });
  });
});
