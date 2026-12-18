import { beforeEach, describe, expect, it } from "vitest";
import { useCompareStore } from "./compareStore";
import { useIdeaStore } from "./ideaStore";
import { openEntity, openHistoryTarget, openIdea, openScene } from "./navigation";
import { useStoryStore } from "./storyStore";
import { useUiStore } from "./uiStore";
import { useWorldStore } from "./worldStore";

describe("navigation", () => {
  beforeEach(() => {
    useUiStore.setState({ workspace: "world", rightOpen: false, rightTab: "info" });
    useStoryStore.setState({ selectedSceneId: null });
    useWorldStore.setState({ selectedEntityId: null, kindFilter: "location" });
    useIdeaStore.setState({ selectedIdeaId: null, statusFilter: "adopted", categoryFilter: "伏線" });
    useCompareStore.setState({ ids: [], viewing: false, notice: null });
  });

  it("openScene: STORYに切り替えて、そのシーンを選択する", () => {
    openScene("s1");
    expect(useUiStore.getState().workspace).toBe("story");
    expect(useStoryStore.getState().selectedSceneId).toBe("s1");
  });

  it("openEntity: WORLDに切り替えて、絞り込みを解除してから選択する", () => {
    useUiStore.setState({ workspace: "story" });
    openEntity("e1");
    expect(useUiStore.getState().workspace).toBe("world");
    expect(useWorldStore.getState().selectedEntityId).toBe("e1");
    expect(useWorldStore.getState().kindFilter).toBe("all");
  });

  it("openIdea: LABに切り替えて、絞り込みを解除してから選択する", () => {
    openIdea("i1");
    expect(useUiStore.getState().workspace).toBe("lab");
    const ideas = useIdeaStore.getState();
    expect(ideas.selectedIdeaId).toBe("i1");
    expect(ideas.statusFilter).toBe("all");
    expect(ideas.categoryFilter).toBeNull();
  });

  it("openIdea: 比較ビューを開いていたら閉じる（選択は残す）", () => {
    useCompareStore.setState({ ids: ["a", "b"], viewing: true });
    openIdea("i1");
    expect(useCompareStore.getState().viewing).toBe(false);
    expect(useCompareStore.getState().ids).toEqual(["a", "b"]);
  });

  describe("openHistoryTarget", () => {
    it("シーン：STORYで開き、右カラムを開いて「履歴」タブにする", () => {
      useUiStore.setState({ workspace: "history" });
      openHistoryTarget("scene", "s1");
      expect(useUiStore.getState().workspace).toBe("story");
      expect(useStoryStore.getState().selectedSceneId).toBe("s1");
      expect(useUiStore.getState().rightOpen).toBe(true);
      expect(useUiStore.getState().rightTab).toBe("history");
    });

    it("設定：WORLDで開き、右カラムを開いて「履歴」タブにする", () => {
      useUiStore.setState({ workspace: "history" });
      openHistoryTarget("entity", "e1");
      expect(useUiStore.getState().workspace).toBe("world");
      expect(useWorldStore.getState().selectedEntityId).toBe("e1");
      expect(useUiStore.getState().rightOpen).toBe(true);
      expect(useUiStore.getState().rightTab).toBe("history");
    });

    it("アイデア：LABで開き、右カラムを開いて「履歴」タブにする", () => {
      useUiStore.setState({ workspace: "history" });
      openHistoryTarget("idea", "i1");
      expect(useUiStore.getState().workspace).toBe("lab");
      expect(useIdeaStore.getState().selectedIdeaId).toBe("i1");
      expect(useUiStore.getState().rightOpen).toBe(true);
      expect(useUiStore.getState().rightTab).toBe("history");
    });

    it("右カラムで別のタブを選んでいても、「履歴」タブに切り替える", () => {
      useUiStore.setState({ rightOpen: true, rightTab: "ai" });
      openHistoryTarget("scene", "s1");
      expect(useUiStore.getState().rightTab).toBe("history");
    });
  });
});
