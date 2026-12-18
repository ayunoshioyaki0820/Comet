import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Idea } from "../types/knowledge";

vi.mock("../lib/api/knowledge", () => ({
  listIdeas: vi.fn(),
  createIdea: vi.fn(),
  setIdeaStatus: vi.fn(),
  deleteIdea: vi.fn(),
}));

import * as api from "../lib/api/knowledge";
import { createIdeaFromTitle, useIdeaStore } from "./ideaStore";

const mocked = vi.mocked(api);

function idea(over: Partial<Idea> & { id: string }): Idea {
  return {
    projectId: "p1",
    title: over.id,
    body: "",
    category: "",
    status: "new",
    origin: "manual",
    parentIdeaId: null,
    sceneId: null,
    entityId: null,
    aiRunId: null,
    createdAt: 0,
    updatedAt: 0,
    ...over,
  };
}

const reset = () =>
  useIdeaStore.setState({
    projectId: null,
    ideas: [],
    selectedIdeaId: null,
    statusFilter: "all",
    categoryFilter: null,
    error: null,
  });

describe("ideaStore", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    reset();
  });

  describe("load / refresh", () => {
    it("作品のアイデアを読み込み、選択と絞り込みを初期化する", async () => {
      useIdeaStore.setState({ selectedIdeaId: "old", statusFilter: "adopted", categoryFilter: "伏線" });
      mocked.listIdeas.mockResolvedValue([idea({ id: "a" })]);

      await useIdeaStore.getState().load("p1");

      const s = useIdeaStore.getState();
      expect(mocked.listIdeas).toHaveBeenCalledWith("p1");
      expect(s.ideas.map((i) => i.id)).toEqual(["a"]);
      expect(s.selectedIdeaId).toBeNull();
      expect(s.statusFilter).toBe("all");
      expect(s.categoryFilter).toBeNull();
    });

    it("作品が無ければ空にして、APIを呼ばない", async () => {
      await useIdeaStore.getState().load(null);
      expect(mocked.listIdeas).not.toHaveBeenCalled();
      expect(useIdeaStore.getState().ideas).toEqual([]);
    });

    it("読み込み中に別の作品へ切り替わったら、古い結果を捨てる", async () => {
      let resolveFirst: (v: Idea[]) => void = () => {};
      mocked.listIdeas.mockReturnValueOnce(new Promise((r) => (resolveFirst = r)));
      mocked.listIdeas.mockResolvedValueOnce([idea({ id: "new-project" })]);

      const first = useIdeaStore.getState().load("p1");
      await useIdeaStore.getState().load("p2");
      resolveFirst([idea({ id: "stale" })]);
      await first;

      expect(useIdeaStore.getState().projectId).toBe("p2");
      expect(useIdeaStore.getState().ideas.map((i) => i.id)).toEqual(["new-project"]);
    });

    it("読み込みに失敗したらエラーを保持する", async () => {
      mocked.listIdeas.mockRejectedValue("読み込みに失敗しました");
      await useIdeaStore.getState().load("p1");
      expect(useIdeaStore.getState().error).toBe("読み込みに失敗しました");
      useIdeaStore.getState().clearError();
      expect(useIdeaStore.getState().error).toBeNull();
    });

    it("refresh は選択と絞り込みを保つ", async () => {
      useIdeaStore.setState({
        projectId: "p1",
        ideas: [idea({ id: "a", sceneId: "s1" })],
        selectedIdeaId: "a",
        statusFilter: "adopted",
        categoryFilter: "伏線",
      });
      mocked.listIdeas.mockResolvedValue([idea({ id: "a", sceneId: null })]);

      await useIdeaStore.getState().refresh();

      const s = useIdeaStore.getState();
      expect(s.ideas[0].sceneId).toBeNull();
      expect(s.selectedIdeaId).toBe("a");
      expect(s.statusFilter).toBe("adopted");
      expect(s.categoryFilter).toBe("伏線");
    });

    it("refresh で選択中のアイデアが無くなっていたら、選択を外す", async () => {
      useIdeaStore.setState({ projectId: "p1", ideas: [idea({ id: "a" })], selectedIdeaId: "a" });
      mocked.listIdeas.mockResolvedValue([]);
      await useIdeaStore.getState().refresh();
      expect(useIdeaStore.getState().selectedIdeaId).toBeNull();
    });

    it("作品が未選択なら refresh は何もしない", async () => {
      await useIdeaStore.getState().refresh();
      expect(mocked.listIdeas).not.toHaveBeenCalled();
    });
  });

  describe("createIdea", () => {
    it("作成したアイデアを先頭に追加して選択する", async () => {
      useIdeaStore.setState({ projectId: "p1", ideas: [idea({ id: "old" })] });
      const created = idea({ id: "new" });
      mocked.createIdea.mockResolvedValue(created);

      const result = await useIdeaStore
        .getState()
        .createIdea({ title: "new", body: "", category: "", sceneId: null, entityId: null });

      expect(result).toEqual(created);
      expect(mocked.createIdea).toHaveBeenCalledWith("p1", {
        title: "new",
        body: "",
        category: "",
        sceneId: null,
        entityId: null,
      });
      const s = useIdeaStore.getState();
      expect(s.ideas.map((i) => i.id)).toEqual(["new", "old"]);
      expect(s.selectedIdeaId).toBe("new");
    });

    it("今の絞り込みに合うなら、絞り込みを保つ", async () => {
      useIdeaStore.setState({ projectId: "p1", categoryFilter: "伏線", statusFilter: "new" });
      mocked.createIdea.mockResolvedValue(idea({ id: "n", category: "伏線" }));
      await createIdeaFromTitle("n");
      expect(useIdeaStore.getState().categoryFilter).toBe("伏線");
      expect(useIdeaStore.getState().statusFilter).toBe("new");
    });

    it("今の絞り込みに合わなければ、見えなくならないよう絞り込みを解除する", async () => {
      useIdeaStore.setState({ projectId: "p1", statusFilter: "adopted", categoryFilter: "伏線" });
      // 新規作成は常に「未判断」なので、「採用」の絞り込みには合わない
      mocked.createIdea.mockResolvedValue(idea({ id: "n", category: "伏線", status: "new" }));
      await createIdeaFromTitle("n");
      const s = useIdeaStore.getState();
      expect(s.statusFilter).toBe("all");
      expect(s.categoryFilter).toBeNull();
      expect(s.selectedIdeaId).toBe("n");
    });

    it("タイトルだけの作成は、現在の分類の絞り込みを引き継ぐ（未分類・すべては空の分類）", async () => {
      useIdeaStore.setState({ projectId: "p1", categoryFilter: "結末" });
      mocked.createIdea.mockResolvedValue(idea({ id: "n", category: "結末" }));
      await createIdeaFromTitle("n");
      expect(mocked.createIdea).toHaveBeenLastCalledWith(
        "p1",
        { title: "n", body: "", category: "結末", sceneId: null, entityId: null },
      );

      useIdeaStore.setState({ categoryFilter: null });
      mocked.createIdea.mockResolvedValue(idea({ id: "m" }));
      await createIdeaFromTitle("m");
      expect(mocked.createIdea).toHaveBeenLastCalledWith(
        "p1",
        { title: "m", body: "", category: "", sceneId: null, entityId: null },
      );
    });

    it("出どころ（AI・展開元）を指定して作成できる", async () => {
      useIdeaStore.setState({ projectId: "p1" });
      mocked.createIdea.mockResolvedValue(idea({ id: "n", origin: "ai", parentIdeaId: "i1", aiRunId: "run1" }));
      const input = { title: "n", body: "b", category: "", sceneId: null, entityId: null };
      const source = { origin: "ai" as const, parentIdeaId: "i1", aiRunId: "run1" };

      await useIdeaStore.getState().createIdea(input, source);

      expect(mocked.createIdea).toHaveBeenCalledWith("p1", input, source);
      expect(useIdeaStore.getState().ideas[0].origin).toBe("ai");
    });

    it("select: false のときは、一覧に追加するだけで、選択も絞り込みも変えない", async () => {
      useIdeaStore.setState({
        projectId: "p1",
        ideas: [idea({ id: "old" })],
        selectedIdeaId: "old",
        statusFilter: "adopted",
        categoryFilter: "伏線",
      });
      mocked.createIdea.mockResolvedValue(idea({ id: "n", origin: "ai" }));

      const result = await useIdeaStore
        .getState()
        .createIdea({ title: "n", body: "b", category: "", sceneId: null, entityId: null }, { origin: "ai" }, { select: false });

      expect(result?.id).toBe("n");
      const s = useIdeaStore.getState();
      expect(s.ideas.map((i) => i.id)).toEqual(["n", "old"]);
      expect(s.selectedIdeaId).toBe("old");
      expect(s.statusFilter).toBe("adopted");
      expect(s.categoryFilter).toBe("伏線");
    });

    it("作品が未選択なら作らない", async () => {
      const result = await useIdeaStore
        .getState()
        .createIdea({ title: "x", body: "", category: "", sceneId: null, entityId: null });
      expect(result).toBeNull();
      expect(mocked.createIdea).not.toHaveBeenCalled();
    });

    it("失敗したらエラーを保持し、一覧は変えない", async () => {
      useIdeaStore.setState({ projectId: "p1", ideas: [idea({ id: "old" })] });
      mocked.createIdea.mockRejectedValue("タイトルを入力してください。");
      const result = await useIdeaStore
        .getState()
        .createIdea({ title: "", body: "", category: "", sceneId: null, entityId: null });
      expect(result).toBeNull();
      expect(useIdeaStore.getState().error).toBe("タイトルを入力してください。");
      expect(useIdeaStore.getState().ideas.map((i) => i.id)).toEqual(["old"]);
    });
  });

  describe("applyIdea / changeStatus", () => {
    it("保存済みのアイデアで置き換える", () => {
      useIdeaStore.setState({ ideas: [idea({ id: "a", title: "旧" }), idea({ id: "b" })] });
      useIdeaStore.getState().applyIdea(idea({ id: "a", title: "新" }));
      expect(useIdeaStore.getState().ideas.map((i) => i.title)).toEqual(["新", "b"]);
    });

    it("状態を変更して、結果を反映する", async () => {
      useIdeaStore.setState({ ideas: [idea({ id: "a" })] });
      mocked.setIdeaStatus.mockResolvedValue(idea({ id: "a", status: "adopted" }));
      await useIdeaStore.getState().changeStatus("a", "adopted");
      expect(mocked.setIdeaStatus).toHaveBeenCalledWith("a", "adopted");
      expect(useIdeaStore.getState().ideas[0].status).toBe("adopted");
    });

    it("状態の変更に失敗したら、表示は変えずエラーを保持する", async () => {
      useIdeaStore.setState({ ideas: [idea({ id: "a" })] });
      mocked.setIdeaStatus.mockRejectedValue("アイデアが見つかりません。");
      await useIdeaStore.getState().changeStatus("a", "adopted");
      expect(useIdeaStore.getState().ideas[0].status).toBe("new");
      expect(useIdeaStore.getState().error).toBe("アイデアが見つかりません。");
    });
  });

  describe("removeIdea", () => {
    it("削除して、選択を外し、展開元の参照を外す", async () => {
      useIdeaStore.setState({
        ideas: [idea({ id: "parent" }), idea({ id: "child", parentIdeaId: "parent" }), idea({ id: "other" })],
        selectedIdeaId: "parent",
      });
      mocked.deleteIdea.mockResolvedValue(undefined);

      await useIdeaStore.getState().removeIdea("parent");

      const s = useIdeaStore.getState();
      expect(mocked.deleteIdea).toHaveBeenCalledWith("parent");
      expect(s.ideas.map((i) => i.id)).toEqual(["child", "other"]);
      expect(s.ideas[0].parentIdeaId).toBeNull();
      expect(s.selectedIdeaId).toBeNull();
    });

    it("別のアイデアを選択中なら、選択は変えない", async () => {
      useIdeaStore.setState({ ideas: [idea({ id: "a" }), idea({ id: "b" })], selectedIdeaId: "b" });
      mocked.deleteIdea.mockResolvedValue(undefined);
      await useIdeaStore.getState().removeIdea("a");
      expect(useIdeaStore.getState().selectedIdeaId).toBe("b");
    });

    it("削除に失敗したら、一覧は変えずエラーを保持する", async () => {
      useIdeaStore.setState({ ideas: [idea({ id: "a" })], selectedIdeaId: "a" });
      mocked.deleteIdea.mockRejectedValue("削除に失敗しました");
      await useIdeaStore.getState().removeIdea("a");
      expect(useIdeaStore.getState().ideas).toHaveLength(1);
      expect(useIdeaStore.getState().selectedIdeaId).toBe("a");
      expect(useIdeaStore.getState().error).toBe("削除に失敗しました");
    });
  });

  it("選択と絞り込みを変更できる", () => {
    useIdeaStore.getState().select("a");
    useIdeaStore.getState().setStatusFilter("on_hold");
    useIdeaStore.getState().setCategoryFilter("");
    const s = useIdeaStore.getState();
    expect([s.selectedIdeaId, s.statusFilter, s.categoryFilter]).toEqual(["a", "on_hold", ""]);
  });
});
