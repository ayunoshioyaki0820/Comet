import { useState, type FormEvent } from "react";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { PlusIcon } from "../../components/ui/icons";
import { Menu, type MenuItem } from "../../components/ui/Menu";
import { useStoryStore } from "../../stores/storyStore";
import { confirmDanger, IconButton, InlineEdit } from "./ui";

/** 行の三点リーダーは、行にホバー・フォーカスしたときと、メニューを開いているときだけ表示する（通常時は目立たせない）。 */
const REVEAL_ON_ROW =
  "opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 has-[[aria-expanded=true]]:opacity-100";

/** 左カラム：章・シーン一覧。追加・名前変更（ダブルクリックまたはメニュー）・並べ替え・削除（メニュー）。 */
export function SceneTree() {
  const {
    chapters,
    scenes,
    selectedSceneId,
    selectScene,
    addChapter,
    renameChapter,
    removeChapter,
    moveChapter,
    addScene,
    renameScene,
    removeScene,
    moveScene,
  } = useStoryStore();
  const [newChapter, setNewChapter] = useState("");
  const [addingChapter, setAddingChapter] = useState(false);
  /** 名前を編集中の行（"chapter:ID" または "scene:ID"）。メニューの「名前を変更」から開始する。 */
  const [editingKey, setEditingKey] = useState<string | null>(null);

  function editingProps(key: string) {
    return {
      editing: editingKey === key,
      onEditingChange: (next: boolean) => setEditingKey((cur) => (next ? key : cur === key ? null : cur)),
    };
  }

  async function submitChapter(e: FormEvent) {
    e.preventDefault();
    const title = newChapter.trim();
    if (!title) return;
    setNewChapter("");
    setAddingChapter(false);
    await addChapter(title);
  }

  async function onRemoveChapter(id: string, title: string, sceneCount: number) {
    const detail = sceneCount > 0 ? `\n章内の${sceneCount}件のシーンも削除されます。` : "";
    if (await confirmDanger(`章「${title}」を削除しますか？${detail}`)) await removeChapter(id);
  }

  async function onRemoveScene(id: string, title: string) {
    if (await confirmDanger(`シーン「${title}」を削除しますか？本文も削除されます。`)) {
      await removeScene(id);
    }
  }

  return (
    <nav aria-label="章・シーン一覧" className="px-2 py-3">
      {chapters.length === 0 && (
        <EmptyState
          className="py-8"
          title="まだ章がありません"
          description="下の「章を追加」から章を作り、＋でシーンを作ると、ここに一覧が表示されます。"
        />
      )}

      {chapters.map((chapter, ci) => {
        const list = scenes[chapter.id] ?? [];
        const chapterKey = `chapter:${chapter.id}`;
        const chapterMenu: MenuItem[] = [
          { label: "章名を変更", onSelect: () => setEditingKey(chapterKey) },
          { label: "章を上へ移動", onSelect: () => void moveChapter(chapter.id, "up"), disabled: ci === 0 },
          {
            label: "章を下へ移動",
            onSelect: () => void moveChapter(chapter.id, "down"),
            disabled: ci === chapters.length - 1,
          },
          {
            label: "章を削除",
            onSelect: () => void onRemoveChapter(chapter.id, chapter.title, list.length),
            danger: true,
            separatorBefore: true,
          },
        ];
        return (
          <section key={chapter.id} className="mb-4">
            {/* 章：太字の見出し。シーンの追加は常に出し、そのほかの操作は三点リーダーにまとめる */}
            <div className="group flex items-center gap-1 rounded-md pl-2 pr-1 hover:bg-surface-sub">
              <InlineEdit
                label="章タイトル"
                value={chapter.title}
                onCommit={(t) => void renameChapter(chapter.id, t)}
                className="flex-1 py-1 text-small font-semibold text-ink"
                {...editingProps(chapterKey)}
              />
              <IconButton label="シーンを追加" onClick={() => void addScene(chapter.id, "新しいシーン")}>
                <PlusIcon />
              </IconButton>
              <div className={REVEAL_ON_ROW}>
                <Menu label="章メニュー" items={chapterMenu} />
              </div>
            </div>

            {/* シーン：章より一段下げて表示する */}
            <ul className="mt-0.5 space-y-0.5">
              {list.map((scene, si) => {
                const selected = scene.id === selectedSceneId;
                const sceneKey = `scene:${scene.id}`;
                const sceneMenu: MenuItem[] = [
                  { label: "シーン名を変更", onSelect: () => setEditingKey(sceneKey) },
                  { label: "上へ移動", onSelect: () => void moveScene(scene.id, "up"), disabled: si === 0 },
                  {
                    label: "下へ移動",
                    onSelect: () => void moveScene(scene.id, "down"),
                    disabled: si === list.length - 1,
                  },
                  {
                    label: "シーンを削除",
                    onSelect: () => void onRemoveScene(scene.id, scene.title),
                    danger: true,
                    separatorBefore: true,
                  },
                ];
                return (
                  <li
                    key={scene.id}
                    className={`group flex items-center rounded-md pr-1 ${
                      selected
                        ? "bg-accent-soft shadow-[inset_2px_0_0_var(--color-accent)]"
                        : "hover:bg-surface-sub"
                    }`}
                  >
                    <InlineEdit
                      label="シーンタイトル"
                      value={scene.title}
                      current={selected}
                      onClick={() => selectScene(scene.id)}
                      onCommit={(t) => void renameScene(scene.id, t)}
                      className={`min-w-0 flex-1 py-1.5 pl-6 pr-2 text-small text-ink ${selected ? "font-medium" : ""}`}
                      {...editingProps(sceneKey)}
                    />
                    <span className="shrink-0 pr-1 text-caption tabular-nums text-ink-muted">
                      {scene.charCount.toLocaleString("ja-JP")}字
                    </span>
                    <div className={REVEAL_ON_ROW}>
                      <Menu label="シーンメニュー" items={sceneMenu} />
                    </div>
                  </li>
                );
              })}
              {list.length === 0 && <li className="py-1 pl-6 text-caption text-ink-muted">シーンなし</li>}
            </ul>
          </section>
        );
      })}

      {addingChapter ? (
        <form onSubmit={submitChapter} className="mt-2 space-y-2 px-1">
          <input
            autoFocus
            value={newChapter}
            onChange={(e) => setNewChapter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setAddingChapter(false);
                setNewChapter("");
              }
            }}
            placeholder="新しい章のタイトル"
            aria-label="新しい章のタイトル"
            className="c-input c-input--sm"
          />
          <div className="flex justify-end gap-2">
            <Button
              variant="ghost"
              onClick={() => {
                setAddingChapter(false);
                setNewChapter("");
              }}
            >
              キャンセル
            </Button>
            <Button type="submit" variant="primary" disabled={newChapter.trim() === ""}>
              追加
            </Button>
          </div>
        </form>
      ) : (
        <div className="mt-2 px-1">
          <Button variant="ghost" className="w-full justify-start" onClick={() => setAddingChapter(true)}>
            <PlusIcon />
            章を追加
          </Button>
        </div>
      )}
    </nav>
  );
}
