// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/api/knowledge", () => ({
  updateEntity: vi.fn(),
}));
vi.mock("../../lib/api/history", () => ({}));
vi.mock("../ai/useAiDraft", () => ({
  useAiDraft: () => ({ generate: vi.fn() }),
}));
vi.mock("../ai/DraftReview", () => ({
  AiDraftButton: () => null,
  DraftReview: () => null,
}));
vi.mock("../story/ui", () => ({
  confirmDanger: vi.fn(),
}));

import { updateEntity } from "../../lib/api/knowledge";
import { flushAllAutosavers } from "../../lib/editor/autosave";
import { useWorldStore } from "../../stores/worldStore";
import type { Entity } from "../../types/knowledge";
import { buttonByText, cleanup, click, render, settle } from "../../test/dom";
import { EntityEditor } from "./EntityEditor";

const update = vi.mocked(updateEntity);

const entity = (over: Partial<Entity> = {}): Entity => ({
  id: "e1",
  projectId: "p1",
  kind: "character",
  name: "アキラ",
  aliases: ["あっくん"],
  summary: "",
  attributes: {},
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

/** 入力欄に文字を打ち込んだことにする（React の onChange を呼ぶ）。 */
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const aliasInput = (container: HTMLElement, n: number) =>
  container.querySelector<HTMLInputElement>(`input[aria-label="別名 ${n}"]`);

const aliasInputs = (container: HTMLElement) =>
  Array.from(container.querySelectorAll<HTMLInputElement>('input[aria-label^="別名 "]')).map((i) => i.value);

describe("EntityEditor の別名の編集", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    update.mockImplementation(async (id, name, summary, attributes, aliases) =>
      entity({ id, name, summary, attributes, aliases: aliases ?? [] }),
    );
    useWorldStore.setState({
      projectId: "p1",
      entities: [entity()],
      relations: [],
      selectedEntityId: "e1",
      kindFilter: "all",
      error: null,
      pendingSummary: null,
    });
  });

  afterEach(async () => {
    await flushAllAutosavers();
    cleanup();
  });

  it("登録済みの別名が入力欄に並ぶ。別名が無ければ案内を出す", async () => {
    const { container, unmount } = await render(<EntityEditor />);
    expect(aliasInputs(container)).toEqual(["あっくん"]);
    unmount();

    useWorldStore.setState({ entities: [entity({ aliases: [] })] });
    const empty = await render(<EntityEditor />);
    expect(aliasInputs(empty.container)).toEqual([]);
    expect(empty.container.textContent).toContain("別名はまだありません");
  });

  it("別名を追加・編集すると、自動保存で aliases ごと保存され、一覧にも反映される", async () => {
    const { container } = await render(<EntityEditor />);

    await type(aliasInput(container, 1)!, "あっくん（愛称）");
    await click(buttonByText(container, "別名を追加"));
    expect(aliasInput(container, 2)).not.toBeNull();
    await type(aliasInput(container, 2)!, "  剣士様  ");

    expect(update).not.toHaveBeenCalled(); // 保存は編集が止まってから
    expect(await flushAllAutosavers()).toBe(true);

    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith("e1", "アキラ", "", {}, ["あっくん（愛称）", "剣士様"]);
    expect(useWorldStore.getState().entities[0].aliases).toEqual(["あっくん（愛称）", "剣士様"]);
  });

  it("別名を削除すると、残りだけが保存される。すべて消すと空配列で保存する（別名を消す）", async () => {
    useWorldStore.setState({ entities: [entity({ aliases: ["あっくん", "剣士様"] })] });
    const { container } = await render(<EntityEditor />);

    await click(container.querySelector('button[aria-label="別名 1 を削除"]'));
    expect(aliasInputs(container)).toEqual(["剣士様"]);
    await flushAllAutosavers();
    expect(update).toHaveBeenLastCalledWith("e1", "アキラ", "", {}, ["剣士様"]);

    await click(container.querySelector('button[aria-label="別名 1 を削除"]'));
    expect(aliasInputs(container)).toEqual([]);
    await flushAllAutosavers();
    expect(update).toHaveBeenLastCalledWith("e1", "アキラ", "", {}, []);
    expect(useWorldStore.getState().entities[0].aliases).toEqual([]);
  });

  it("空の行・重複・名前と同じ別名は、保存時に取り除く（画面には注意を出す）", async () => {
    const { container } = await render(<EntityEditor />);

    await click(buttonByText(container, "別名を追加")); // 空の行
    await click(buttonByText(container, "別名を追加"));
    await type(aliasInput(container, 3)!, "アキラ"); // 名前と同じ
    await click(buttonByText(container, "別名を追加"));
    await type(aliasInput(container, 4)!, "あっくん"); // 重複

    expect(container.textContent).toContain("名前と同じ、または重複している別名があります");

    await flushAllAutosavers();
    expect(update).toHaveBeenLastCalledWith("e1", "アキラ", "", {}, ["あっくん"]);
  });

  it("名前を変えた直後でも、別名は保たれたまま保存される", async () => {
    const { container } = await render(<EntityEditor />);
    const nameInput = container.querySelector<HTMLInputElement>('input[aria-label="名前"]')!;
    await type(nameInput, "アキラ・改");

    await flushAllAutosavers();
    expect(update).toHaveBeenLastCalledWith("e1", "アキラ・改", "", {}, ["あっくん"]);
    await settle();
  });

  it("別名は最大件数までしか増やせない", async () => {
    const many = Array.from({ length: 20 }, (_, i) => `別名${i + 1}`);
    useWorldStore.setState({ entities: [entity({ aliases: many })] });
    const { container } = await render(<EntityEditor />);

    const add = buttonByText(container, "別名を追加");
    expect(add?.disabled).toBe(true);
    expect(container.textContent).toContain("別名は20件までです");
  });

  it("保存に失敗しても、入力した別名は画面に残る", async () => {
    update.mockRejectedValue("保存できませんでした");
    const { container } = await render(<EntityEditor />);
    await type(aliasInput(container, 1)!, "あっくん2");

    expect(await flushAllAutosavers()).toBe(false);
    expect(aliasInputs(container)).toEqual(["あっくん2"]);
    expect(useWorldStore.getState().entities[0].aliases).toEqual(["あっくん"]);
  });
});
