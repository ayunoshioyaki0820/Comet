import { EditorContent, useEditor, useEditorState, type Editor, type JSONContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Menu, type MenuItem } from "../../components/ui/Menu";
import { QuoteIcon, RedoIcon, UndoIcon } from "../../components/ui/icons";
import { toErrorMessage } from "../../lib/api/errors";
import { getScene, saveSceneContent } from "../../lib/api/knowledge";
import { Autosaver, flushAllAutosavers, type SaveStatus } from "../../lib/editor/autosave";
import { countChars } from "../../lib/editor/text";
import { useHistoryStore } from "../../stores/historyStore";
import { useStoryStore } from "../../stores/storyStore";
import { useUiStore } from "../../stores/uiStore";
import type { Scene } from "../../types/knowledge";
import { SaveIndicator } from "./SaveIndicator";
import { confirmDanger } from "./ui";
import { ViewSettings } from "./ViewSettings";

/** 本文の左右の余白（px）。本文の最大幅にこの分を足したものが、本文の領域の最大幅になる。 */
const TEXT_SIDE_PADDING = 32;

interface SavePayload {
  content: string;
  contentText: string;
}

function parseContent(content: string): JSONContent | string {
  if (!content) return "";
  try {
    return JSON.parse(content) as JSONContent;
  } catch {
    return "";
  }
}

// ---------------------------------------------------------------------------
// ツールバー
// ---------------------------------------------------------------------------

const NO_STATE = {
  h1: false,
  h2: false,
  h3: false,
  bold: false,
  italic: false,
  quote: false,
  canUndo: false,
  canRedo: false,
};

function ToolButton(props: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={props.label}
      aria-label={props.label}
      aria-pressed={props.active}
      disabled={props.disabled}
      // クリックでエディタのフォーカス（選択範囲）を失わないようにする
      onMouseDown={(e) => e.preventDefault()}
      onClick={props.onClick}
      className="c-icon-btn"
    >
      {props.children}
    </button>
  );
}

function Toolbar({ editor }: { editor: Editor | null }) {
  const state =
    useEditorState({
      editor,
      selector: ({ editor }) => ({
        h1: editor?.isActive("heading", { level: 1 }) ?? false,
        h2: editor?.isActive("heading", { level: 2 }) ?? false,
        h3: editor?.isActive("heading", { level: 3 }) ?? false,
        bold: editor?.isActive("bold") ?? false,
        italic: editor?.isActive("italic") ?? false,
        quote: editor?.isActive("blockquote") ?? false,
        canUndo: editor?.can().undo() ?? false,
        canRedo: editor?.can().redo() ?? false,
      }),
    }) ?? NO_STATE;

  const chain = () => editor?.chain().focus();

  return (
    <div role="toolbar" aria-label="書式" className="flex flex-wrap items-center gap-1">
      <ToolButton label="見出し1" active={state.h1} onClick={() => chain()?.toggleHeading({ level: 1 }).run()}>
        H1
      </ToolButton>
      <ToolButton label="見出し2" active={state.h2} onClick={() => chain()?.toggleHeading({ level: 2 }).run()}>
        H2
      </ToolButton>
      <ToolButton label="見出し3" active={state.h3} onClick={() => chain()?.toggleHeading({ level: 3 }).run()}>
        H3
      </ToolButton>
      <span className="mx-1 h-4 w-px bg-line" aria-hidden="true" />
      <ToolButton label="太字" active={state.bold} onClick={() => chain()?.toggleBold().run()}>
        <b>B</b>
      </ToolButton>
      <ToolButton label="斜体" active={state.italic} onClick={() => chain()?.toggleItalic().run()}>
        <i>I</i>
      </ToolButton>
      <ToolButton label="引用" active={state.quote} onClick={() => chain()?.toggleBlockquote().run()}>
        <QuoteIcon />
      </ToolButton>
      <span className="mx-1 h-4 w-px bg-line" aria-hidden="true" />
      <ToolButton label="元に戻す" disabled={!state.canUndo} onClick={() => chain()?.undo().run()}>
        <UndoIcon />
      </ToolButton>
      <ToolButton label="やり直す" disabled={!state.canRedo} onClick={() => chain()?.redo().run()}>
        <RedoIcon />
      </ToolButton>
    </div>
  );
}

// ---------------------------------------------------------------------------
// シーン名とメニュー（中央カラムの一番上）
// ---------------------------------------------------------------------------

/** シーン名を表示し、三点リーダーのメニューから名前の変更と削除ができる。 */
function SceneHeader({ sceneId, title }: { sceneId: string; title: string }) {
  const renameScene = useStoryStore((s) => s.renameScene);
  const removeScene = useStoryStore((s) => s.removeScene);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const cancelled = useRef(false);

  function startEdit() {
    cancelled.current = false;
    setDraft(title);
    setEditing(true);
  }

  /** Enterまたはフォーカスが外れたら確定。Escで取り消し。 */
  function commit() {
    if (cancelled.current) {
      cancelled.current = false;
      setEditing(false);
      return;
    }
    setEditing(false);
    const next = draft.trim();
    if (next !== "" && next !== title) void renameScene(sceneId, next);
  }

  async function onDelete() {
    if (await confirmDanger(`シーン「${title}」を削除しますか？本文も削除されます。`)) await removeScene(sceneId);
  }

  const items: MenuItem[] = [
    { label: "シーン名を変更", onSelect: startEdit },
    { label: "シーンを削除", onSelect: () => void onDelete(), danger: true, separatorBefore: true },
  ];

  return (
    <div className="flex items-center gap-2">
      {editing ? (
        <input
          autoFocus
          aria-label="シーン名"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") {
              cancelled.current = true;
              e.currentTarget.blur();
            }
          }}
          className="c-input min-w-0 flex-1 text-h3"
        />
      ) : (
        <h2 className="min-w-0 flex-1 truncate text-h3 font-semibold">{title}</h2>
      )}
      <Menu label="このシーンのメニュー" items={items} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// エディタ本体
// ---------------------------------------------------------------------------

/**
 * 1シーン分のエディタ。`key={scene.id}` で使い、シーンが変わるたびに作り直す。
 * 編集内容は停止後約1秒で自動保存し、別のシーンへ移るとき・アプリ終了時にも保存する。
 */
function SceneEditor({ scene }: { scene: Scene }) {
  const [status, setStatus] = useState<SaveStatus>("idle");
  const [count, setCount] = useState(() => countChars(scene.contentText));
  // 直近の保存失敗の理由（成功すると消える）。「本文が大きすぎます」など、再保存では直らない原因を伝えるため
  const [saveError, setSaveError] = useState<string | null>(null);
  const editorTextWidth = useUiStore((s) => s.editorTextWidth);
  const editorFont = useUiStore((s) => s.editorFont);

  const saverRef = useRef<Autosaver<SavePayload> | null>(null);
  if (saverRef.current === null) {
    saverRef.current = new Autosaver<SavePayload>(async ({ content, contentText }) => {
      try {
        await saveSceneContent(scene.id, content, contentText);
      } catch (e) {
        setSaveError(toErrorMessage(e));
        throw e; // Autosaver に失敗を伝え、内容を保持させる
      }
      setSaveError(null);
      useStoryStore.getState().setCharCount(scene.id, countChars(contentText));
    }, setStatus);
  }
  const saver = saverRef.current;

  // タイトルは左の一覧で変更されうるので、ストアの最新値を表示する
  const title = useStoryStore((s) => {
    for (const list of Object.values(s.scenes)) {
      const found = list.find((sc) => sc.id === scene.id);
      if (found) return found.title;
    }
    return scene.title;
  });

  const editor = useEditor({
    extensions: [StarterKit],
    content: parseContent(scene.content),
    editorProps: { attributes: { class: "comet-prose", "aria-label": "本文" } },
    onUpdate: ({ editor }) => {
      const text = editor.getText({ blockSeparator: "\n" });
      setCount(countChars(text));
      saver.schedule({ content: JSON.stringify(editor.getJSON()), contentText: text });
    },
  });

  // 別のシーンへ移る（アンマウントされる）ときに、未保存の内容を保存する
  useEffect(() => {
    return () => {
      void saver.flush();
    };
  }, [saver]);

  // 本文の最大幅（設定）に左右の余白を足した、本文の領域の幅。ツールバーも同じ幅に揃える
  const columnMaxWidth = editorTextWidth + TEXT_SIDE_PADDING * 2;

  return (
    <div data-editor-font={editorFont} className="flex h-full flex-col bg-surface">
      <div className="shrink-0 border-b border-line">
        <div className="mx-auto w-full px-8 pb-1 pt-3" style={{ maxWidth: columnMaxWidth }}>
          <SceneHeader sceneId={scene.id} title={title} />
        </div>
        <div className="mx-auto w-full px-8 py-2" style={{ maxWidth: columnMaxWidth }}>
          <Toolbar editor={editor} />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full px-8 pb-16 pt-8" style={{ maxWidth: columnMaxWidth }}>
          <EditorContent editor={editor} />
        </div>
      </div>

      <footer className="flex shrink-0 items-center justify-between gap-4 border-t border-line bg-surface px-4 py-1.5">
        <span className="text-caption tabular-nums text-ink-muted">{count.toLocaleString("ja-JP")} 文字</span>
        <div className="flex items-center gap-3">
          <ViewSettings />
          <SaveIndicator status={status} error={saveError} onRetry={() => void saver.flush()} />
        </div>
      </footer>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 読み込み
// ---------------------------------------------------------------------------

/** シーンを読み込んでエディタを表示する。切り替え前の編集内容の保存が終わってから読み込む。 */
export function SceneEditorHost({ sceneId }: { sceneId: string }) {
  const [scene, setScene] = useState<Scene | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 履歴からの復元に成功したら増える。同じシーンでも本文を読み込み直す（古い本文を表示・自動保存しないように）
  const reloadToken = useHistoryStore((s) => s.reloadToken);

  useEffect(() => {
    let cancelled = false;
    setScene(null);
    setError(null);

    // 直前に編集していたシーンの保存が終わる前に読み込むと、古い本文を表示してしまうため
    flushAllAutosavers()
      .then(() => getScene(sceneId))
      .then((loaded) => {
        if (!cancelled) setScene(loaded);
      })
      .catch((e) => {
        if (!cancelled) setError(toErrorMessage(e));
      });

    return () => {
      cancelled = true;
    };
  }, [sceneId, reloadToken]);

  if (error) {
    return (
      <p role="alert" className="p-6 text-small text-danger">
        シーンを読み込めませんでした：{error}
      </p>
    );
  }
  if (!scene) return <p className="p-6 text-small text-ink-muted">読み込み中…</p>;
  return <SceneEditor key={scene.id} scene={scene} />;
}
