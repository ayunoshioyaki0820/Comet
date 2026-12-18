import { useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "../../components/ui/Button";
import { Menu, type MenuItem } from "../../components/ui/Menu";
import { toErrorMessage } from "../../lib/api/errors";
import { useProjectStore } from "../../stores/projectStore";
import { useStoryStore } from "../../stores/storyStore";
import { exportProjectMarkdown, exportSceneMarkdown } from "./exportMarkdown";
import { confirmDanger } from "./ui";

/** 作品セレクトの末尾に置く「新しい作品を作成」の項目。作品IDとは重ならない値にする。 */
const NEW_PROJECT_VALUE = "__new_project__";

/**
 * 左カラム上部：作品の切り替え。
 * 新規作成は、作品セレクトの末尾の項目か「作品メニュー」から行い、入力欄は必要なときだけ表示する
 * （作品が1つもないときは、最初から表示する）。
 * 使用頻度の低い操作（名前変更・Markdown書き出し・削除）も作品メニューにまとめ、削除は通常時に目立たせない。
 */
export function ProjectBar() {
  const { projects, load, add, rename, remove } = useProjectStore();
  const projectId = useStoryStore((s) => s.projectId);
  const selectedSceneId = useStoryStore((s) => s.selectedSceneId);
  const sceneTitle = useStoryStore((s) => {
    if (!s.selectedSceneId) return null;
    for (const list of Object.values(s.scenes)) {
      const found = list.find((sc) => sc.id === s.selectedSceneId);
      if (found) return found.title;
    }
    return null;
  });
  const openProject = useStoryStore((s) => s.openProject);
  const closeProject = useStoryStore((s) => s.closeProject);

  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const renameCancelled = useRef(false);

  useEffect(() => {
    void load();
  }, [load]);

  // 起動時（または作品を削除した後）は、いちばん新しい作品を開く
  useEffect(() => {
    if (!projectId && projects.length > 0) void openProject(projects[0].id);
  }, [projectId, projects, openProject]);

  const current = projects.find((p) => p.id === projectId) ?? null;
  // 作品が1つもないときは、作成欄を最初から出す（次に何をすればよいかが分かるように）
  const showCreate = creating || projects.length === 0;

  function startCreate() {
    setRenaming(false);
    setNewName("");
    setCreating(true);
  }

  function cancelCreate() {
    setCreating(false);
    setNewName("");
  }

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    const created = await add(name);
    if (created) {
      setNewName("");
      setCreating(false);
      await openProject(created.id);
    }
  }

  async function onDelete() {
    if (!current) return;
    const ok = await confirmDanger(
      `作品「${current.name}」を削除しますか？\n章・シーン・人物などもすべて削除され、元に戻せません。`,
    );
    if (!ok) return;
    if (await remove(current.id)) closeProject();
  }

  async function runExport(task: () => Promise<string | null>) {
    setBusy(true);
    setNotice(null);
    try {
      const path = await task();
      if (path) setNotice(`書き出しました：${path}`);
    } catch (e) {
      setNotice(`書き出しに失敗しました：${toErrorMessage(e)}`);
    } finally {
      setBusy(false);
    }
  }

  function startRename() {
    if (!current) return;
    setCreating(false);
    renameCancelled.current = false;
    setRenameDraft(current.name);
    setRenaming(true);
  }

  /** Enterまたはフォーカスが外れたら確定。Escで取り消し。 */
  function commitRename() {
    if (renameCancelled.current) {
      renameCancelled.current = false;
      setRenaming(false);
      return;
    }
    setRenaming(false);
    const next = renameDraft.trim();
    if (current && next !== "" && next !== current.name) void rename(current.id, next);
  }

  const menuItems: MenuItem[] = [
    { label: "新しい作品を作成", onSelect: startCreate },
    { label: "作品名を変更", onSelect: startRename, disabled: !current, separatorBefore: true },
    {
      label: "シーンをMarkdownで書き出し",
      onSelect: () => {
        if (selectedSceneId && sceneTitle) void runExport(() => exportSceneMarkdown(selectedSceneId, sceneTitle));
      },
      disabled: busy || !selectedSceneId || !sceneTitle,
    },
    {
      label: "作品全体を書き出し",
      onSelect: () => {
        if (current) void runExport(() => exportProjectMarkdown(current.id, current.name));
      },
      disabled: busy || !current,
    },
    { label: "作品を削除", onSelect: () => void onDelete(), disabled: !current, danger: true, separatorBefore: true },
  ];

  return (
    <div className="shrink-0 space-y-2 border-b border-line p-3">
      {showCreate ? (
        <form onSubmit={onCreate} className="space-y-2">
          <input
            autoFocus
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && projects.length > 0) cancelCreate();
            }}
            placeholder="新しい作品名"
            aria-label="新しい作品名"
            className="c-input c-input--sm"
          />
          <div className="flex justify-end gap-2">
            {projects.length > 0 && (
              <Button variant="ghost" onClick={cancelCreate}>
                キャンセル
              </Button>
            )}
            <Button type="submit" variant="primary" disabled={newName.trim() === ""}>
              作成
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex items-center gap-1">
          {renaming ? (
            <input
              autoFocus
              aria-label="作品名"
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
                if (e.key === "Escape") {
                  renameCancelled.current = true;
                  e.currentTarget.blur();
                }
              }}
              className="c-input c-input--sm min-w-0 flex-1"
            />
          ) : (
            <select
              aria-label="作品を選択"
              value={projectId ?? ""}
              onChange={(e) => {
                if (e.target.value === NEW_PROJECT_VALUE) startCreate();
                else if (e.target.value) void openProject(e.target.value);
              }}
              className="c-input c-input--sm min-w-0 flex-1"
            >
              {!projectId && <option value="">作品を選択…</option>}
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
              <option value={NEW_PROJECT_VALUE}>＋ 新しい作品を作成…</option>
            </select>
          )}
          <Menu label="作品メニュー" items={menuItems} />
        </div>
      )}

      {notice && (
        <p role="status" className="break-all text-caption text-ink-muted">
          {notice}
        </p>
      )}
    </div>
  );
}
