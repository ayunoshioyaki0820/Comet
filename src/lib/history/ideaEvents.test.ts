import { describe, expect, it } from "vitest";
import type { IdeaEvent } from "../../types/history";
import { describeEvent, eventPeriod, FIELD_LABEL, PERIOD_MIN_MS } from "./ideaEvents";

function event(over: Partial<IdeaEvent> = {}): IdeaEvent {
  return {
    id: "ev1",
    ideaId: "i1",
    kind: "edited",
    fromStatus: null,
    toStatus: null,
    fields: [],
    title: "題",
    createdAt: 1000,
    updatedAt: 1000,
    ...over,
  };
}

describe("ideaEvents", () => {
  it("項目の表示名がすべてある", () => {
    expect(Object.keys(FIELD_LABEL).sort()).toEqual(["body", "category", "entity", "scene", "title"]);
  });

  describe("describeEvent", () => {
    it("作成", () => {
      expect(describeEvent(event({ kind: "created" }))).toBe("作成");
    });

    it("状態変更は、変更前→変更後を日本語で示す", () => {
      expect(describeEvent(event({ kind: "status_changed", fromStatus: "new", toStatus: "adopted" }))).toBe(
        "状態を変更：未判断 → 採用",
      );
      expect(describeEvent(event({ kind: "status_changed", fromStatus: "on_hold", toStatus: "rejected" }))).toBe(
        "状態を変更：保留 → 却下",
      );
    });

    it("編集は、変わった項目を並べる", () => {
      expect(describeEvent(event({ kind: "edited", fields: ["title"] }))).toBe("編集：タイトル");
      expect(
        describeEvent(event({ kind: "edited", fields: ["title", "body", "category", "scene", "entity"] })),
      ).toBe("編集：タイトル・本文・分類・対象のシーン・対象の人物・設定");
    });

    it("項目が空の編集は、項目なしで示す", () => {
      expect(describeEvent(event({ kind: "edited", fields: [] }))).toBe("編集");
    });

    it("状態が欠けていても落ちない", () => {
      expect(describeEvent(event({ kind: "status_changed" }))).toBe("状態を変更：不明 → 不明");
    });
  });

  describe("eventPeriod", () => {
    it("統合されていない（または短い）イベントは開始だけ", () => {
      expect(eventPeriod(event())).toEqual({ start: 1000, end: null });
      expect(eventPeriod(event({ updatedAt: 1000 + PERIOD_MIN_MS - 1 }))).toEqual({ start: 1000, end: null });
    });

    it("1分以上たって統合された編集は、開始と終了を返す", () => {
      expect(eventPeriod(event({ updatedAt: 1000 + PERIOD_MIN_MS }))).toEqual({
        start: 1000,
        end: 1000 + PERIOD_MIN_MS,
      });
    });
  });
});
