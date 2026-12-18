import { useEffect, useState } from "react";
import { SidebarResizer } from "../components/layout/SidebarResizer";
import { Button } from "../components/ui/Button";
import { EmptyState } from "../components/ui/EmptyState";
import { DatabaseIcon, FocusIcon, PanelLeftIcon, PanelRightIcon } from "../components/ui/icons";
import { AiPanel } from "../features/ai/AiPanel";
import { DataDialog } from "../features/data/DataDialog";
import { EntityHistoryPanel } from "../features/history/EntityHistoryPanel";
import { HistoryView } from "../features/history/HistoryView";
import { IdeaHistoryPanel } from "../features/history/IdeaHistoryPanel";
import { SceneHistoryPanel } from "../features/history/SceneHistoryPanel";
import { LabCenter } from "../features/lab/LabCenter";
import { IdeaList } from "../features/lab/IdeaList";
import { IdeaPanel } from "../features/lab/IdeaPanel";
import { GlobalSearch } from "../features/search/GlobalSearch";
import { ProjectBar } from "../features/story/ProjectBar";
import { RightPanel } from "../features/story/RightPanel";
import { SceneEditorHost } from "../features/story/SceneEditor";
import { SceneTree } from "../features/story/SceneTree";
import { EntityEditor } from "../features/world/EntityEditor";
import { EntityList } from "../features/world/EntityList";
import { EntityPanel } from "../features/world/EntityPanel";
import { fitSidebarWidths, maxSidebarWidth, SIDEBAR_LIMITS } from "../lib/layout";
import logoWithTitle from "../../logo-with-title.png";
import { useAiStore } from "../stores/aiStore";
import { useCompareStore } from "../stores/compareStore";
import { useExpandStore } from "../stores/expandStore";
import { useIdeaStore } from "../stores/ideaStore";
import { useProjectStore } from "../stores/projectStore";
import { useStoryStore } from "../stores/storyStore";
import { RIGHT_PANEL_MIN_WIDTH, useUiStore, type RightTab, type Workspace } from "../stores/uiStore";
import { useWorldStore } from "../stores/worldStore";
import { useCloseGuard } from "./useCloseGuard";
import { useFocusFullscreen } from "./useFocusFullscreen";
import { WindowControls } from "./WindowControls";

const WORKSPACES: ReadonlyArray<{ id: Workspace; label: string; ready: boolean }> = [
  { id: "story", label: "STORY", ready: true },
  { id: "lab", label: "LAB", ready: true },
  { id: "world", label: "WORLD", ready: true },
  { id: "history", label: "HISTORY", ready: true },
];

/** ウィンドウの幅。サイドバーの幅を、エディターの最低幅が残るように調整するために使う。 */
function useViewportWidth(): number {
  const [width, setWidth] = useState(() => (typeof window === "undefined" ? 1280 : window.innerWidth));
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return width;
}

function ErrorBanner() {
  const storyError = useStoryStore((s) => s.error);
  const worldError = useWorldStore((s) => s.error);
  const projectError = useProjectStore((s) => s.error);
  const ideaError = useIdeaStore((s) => s.error);
  const message = storyError ?? worldError ?? ideaError ?? projectError;
  if (!message) return null;

  return (
    <div
      role="alert"
      className="flex items-center justify-between gap-3 border-b border-danger/30 bg-danger/10 px-4 py-2 text-small text-ink"
    >
      <span>
        <span className="mr-2 font-semibold text-danger">エラー</span>
        {message}
      </span>
      <button
        type="button"
        onClick={() => {
          useStoryStore.getState().clearError();
          useWorldStore.getState().clearError();
          useIdeaStore.getState().clearError();
          useProjectStore.setState({ error: null });
        }}
        className="shrink-0 rounded-md px-2 py-1 text-caption underline hover:bg-danger/10"
      >
        閉じる
      </button>
    </div>
  );
}

function StoryCenter() {
  const projectId = useStoryStore((s) => s.projectId);
  const selectedSceneId = useStoryStore((s) => s.selectedSceneId);
  const chapterCount = useStoryStore((s) => s.chapters.length);

  if (!projectId) {
    return (
      <EmptyState
        title="作品が選択されていません"
        description="左上の作品セレクタから作品を選ぶか、新しい作品名を入力して作成してください。"
      />
    );
  }
  if (!selectedSceneId) {
    return chapterCount === 0 ? (
      <EmptyState
        title="まだ章がありません"
        description="左の「章を追加」から章を作り、＋でシーンを追加すると、ここで本文を書けます。"
      />
    ) : (
      <EmptyState
        title="シーンを選んでください"
        description="左の一覧からシーンを選ぶと、ここで本文を書けます。＋ボタンで新しいシーンを追加できます。"
      />
    );
  }
  return <SceneEditorHost sceneId={selectedSceneId} />;
}

/** 右カラム。「情報」「AI」「履歴」のタブ。AIは現在のワークスペースで開いているシーン・項目を参照する。 */
function RightColumn({ workspace, width }: { workspace: Workspace; width: number }) {
  const tab = useUiStore((s) => s.rightTab);
  const setTab = useUiStore((s) => s.setRightTab);
  // 「履歴」タブは、STORYではシーンの履歴、WORLDでは設定の履歴、LABではアイデアの変遷を表示する
  const selectedSceneId = useStoryStore((s) => s.selectedSceneId);
  const selectedEntityId = useWorldStore((s) => s.selectedEntityId);

  const tabs: ReadonlyArray<{ id: RightTab; label: string }> = [
    { id: "info", label: "情報" },
    { id: "ai", label: "AI" },
    { id: "history", label: "履歴" },
  ];

  return (
    <aside aria-label="関連情報" style={{ width }} className="comet-panel-in flex shrink-0 flex-col bg-app">
      <div role="tablist" aria-label="パネルの種類" className="flex shrink-0 gap-1 border-b border-line bg-surface px-2">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className="c-tab"
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {tab === "history" ? (
          workspace === "story" ? (
            <SceneHistoryPanel sceneId={selectedSceneId} />
          ) : workspace === "world" ? (
            <EntityHistoryPanel />
          ) : (
            <IdeaHistoryPanel />
          )
        ) : tab === "ai" ? (
          <AiPanel
            sceneId={workspace === "story" ? selectedSceneId : null}
            entityId={workspace === "world" ? selectedEntityId : null}
          />
        ) : workspace === "story" ? (
          <RightPanel />
        ) : workspace === "lab" ? (
          <IdeaPanel />
        ) : (
          <EntityPanel />
        )}
      </div>
    </aside>
  );
}

/**
 * 3カラムのアプリ全体。左：作品とナビゲーション／中央：作業画面／右：関連情報とAI。
 * 左右のサイドバーは、独立して開閉・リサイズできる（幅と開閉は次回起動時にも復元する）。
 * 集中モードでは、左右を一括で隠してエディターを最大化する。
 */
export function AppShell() {
  useCloseGuard();

  const workspace = useUiStore((s) => s.workspace);
  const setWorkspace = useUiStore((s) => s.setWorkspace);
  const projectId = useStoryStore((s) => s.projectId);
  const leftOpen = useUiStore((s) => s.leftOpen);
  const setLeftOpen = useUiStore((s) => s.setLeftOpen);
  const leftWidth = useUiStore((s) => s.leftWidth);
  const rightOpen = useUiStore((s) => s.rightOpen);
  const setRightOpen = useUiStore((s) => s.setRightOpen);
  const rightWidth = useUiStore((s) => s.rightWidth);
  const focusMode = useUiStore((s) => s.focusMode);
  const toggleFocusMode = useUiStore((s) => s.toggleFocusMode);
  const setSidebarWidth = useUiStore((s) => s.setSidebarWidth);
  const resetSidebarWidth = useUiStore((s) => s.resetSidebarWidth);
  const [dataOpen, setDataOpen] = useState(false);
  const viewport = useViewportWidth();

  // 作品が切り替わったら、WORLD・LABのデータを読み込み直し、AIの会話と履歴を空にする
  useEffect(() => {
    void useWorldStore.getState().load(projectId);
    void useIdeaStore.getState().load(projectId);
    void useAiStore.getState().resetForProject();
    void useExpandStore.getState().reset();
    useCompareStore.getState().clear();
  }, [projectId]);

  // LABを開くたびにアイデアを取得し直す（シーン・設定の削除で外れた関連を反映するため。選択と絞り込みは保つ）
  useEffect(() => {
    if (workspace === "lab") void useIdeaStore.getState().refresh();
  }, [workspace]);

  // アイデアが削除・再読み込みで無くなったら、比較の選択からも外す（再描画せずに購読する）
  useEffect(
    () =>
      useIdeaStore.subscribe((state, prev) => {
        if (state.ideas !== prev.ideas) useCompareStore.getState().prune(state.ideas);
      }),
    [],
  );

  // 画面が狭くなったら右パネルを自動で閉じる（開くのは手動）。利用者が選んだ開閉の設定は書き換えない
  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth < RIGHT_PANEL_MIN_WIDTH) useUiStore.setState({ rightOpen: false });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // 集中モードのショートカット（Ctrl+Shift+F。STORYでのみ有効）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        if (useUiStore.getState().workspace === "story") useUiStore.getState().toggleFocusMode();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // 集中モードは、STORY（エディター）でだけ働く。解除すると、以前の開閉・幅のレイアウトに戻る
  const focused = focusMode && workspace === "story";
  useFocusFullscreen(focused);
  // 全画面の間は、ドラッグやダブルクリックでウィンドウが動かないようにする
  const dragRegion = focused ? {} : { "data-tauri-drag-region": true };
  const leftVisible = leftOpen && !focused;
  const rightVisible = rightOpen && workspace !== "history" && !focused;
  // ウィンドウが狭いときは、エディターの最低幅が残るようにサイドバーの表示幅を縮める
  const widths = fitSidebarWidths({
    left: leftWidth,
    right: rightWidth,
    leftOpen: leftVisible,
    rightOpen: rightVisible,
    viewport,
  });

  return (
    <div className="flex h-screen flex-col bg-app text-ink">
      {/*
        タイトルバーを兼ねるヘッダー。data-tauri-drag-region を付けた要素そのものをつかむとウィンドウが動く
        （子要素には引き継がれない）。余白を持つ入れ物とロゴにだけ付け、ボタンや検索欄には付けない。
      */}
      <header {...dragRegion} className="flex h-14 shrink-0 items-center gap-2 border-b border-line bg-surface">
        <div {...dragRegion} className="flex min-w-0 items-center gap-3 pl-3 min-[1050px]:gap-6 min-[1050px]:pl-4">
          <img
            {...dragRegion}
            src={logoWithTitle}
            alt="COMET"
            draggable={false}
            className="h-7 w-auto shrink-0 select-none"
          />
          <nav {...dragRegion} aria-label="ワークスペース" className="flex items-center gap-1">
            {WORKSPACES.map((w) => {
              const active = w.ready && w.id === workspace;
              return (
                <button
                  key={w.id}
                  type="button"
                  disabled={!w.ready}
                  aria-current={active ? "page" : undefined}
                  title={w.ready ? undefined : "準備中（未実装）"}
                  onClick={() => w.ready && setWorkspace(w.id)}
                  className={`h-8 rounded-md px-2 text-small font-medium transition-colors min-[1050px]:px-3 ${
                    active
                      ? "bg-accent-soft text-accent"
                      : w.ready
                        ? "text-ink-muted hover:bg-surface-sub hover:text-ink"
                        : "text-ink-faint"
                  }`}
                >
                  {w.label}
                  {!w.ready && <span className="ml-1 text-caption">準備中</span>}
                </button>
              );
            })}
          </nav>
        </div>

        <div {...dragRegion} className="ml-auto flex shrink-0 items-center gap-2 pr-2">
          <GlobalSearch />
          <Button
            variant="secondary"
            onClick={() => setDataOpen(true)}
            aria-label="データ"
            aria-haspopup="dialog"
            title="バックアップと復元"
          >
            <DatabaseIcon />
            <span className="hidden min-[1050px]:inline">データ</span>
          </Button>
          {workspace === "story" && (
            <Button
              variant="ghost"
              aria-label="集中モード"
              aria-pressed={focused}
              onClick={toggleFocusMode}
              title="左右のパネルを隠して執筆に集中します（Ctrl+Shift+F）"
            >
              <FocusIcon />
              <span className="hidden min-[1200px]:inline">集中モード</span>
            </Button>
          )}
          <div className="flex items-center gap-0.5 border-l border-line pl-2">
            <button
              type="button"
              className="c-icon-btn"
              aria-label={leftOpen ? "左パネルを閉じる" : "左パネルを開く"}
              title={leftOpen ? "左パネルを閉じる" : "左パネルを開く"}
              aria-expanded={leftOpen}
              disabled={focused}
              onClick={() => setLeftOpen(!leftOpen)}
            >
              <PanelLeftIcon size={18} />
            </button>
            <button
              type="button"
              className="c-icon-btn"
              aria-label={rightOpen ? "右パネルを閉じる" : "右パネルを開く"}
              title={rightOpen ? "右パネルを閉じる" : "右パネルを開く"}
              aria-expanded={rightOpen}
              hidden={workspace === "history"}
              disabled={focused}
              onClick={() => setRightOpen(!rightOpen)}
            >
              <PanelRightIcon size={18} />
            </button>
          </div>
        </div>

        <WindowControls fullscreen={focused} />
      </header>

      <ErrorBanner />

      <div className="flex min-h-0 flex-1">
        {leftVisible && (
          <>
            <aside
              aria-label="作品ナビゲーション"
              style={{ width: widths.left }}
              className="comet-panel-in flex shrink-0 flex-col bg-app"
            >
              <ProjectBar />
              <div className="min-h-0 flex-1 overflow-y-auto">
                {workspace === "history" ? (
                  <p className="px-4 py-3 text-small leading-relaxed text-ink-muted">
                    選んだ作品の履歴を、中央の一覧にまとめて表示します。作品はここで切り替えられます。
                  </p>
                ) : workspace === "story" ? (
                  <SceneTree />
                ) : workspace === "lab" ? (
                  <IdeaList />
                ) : (
                  <EntityList />
                )}
              </div>
            </aside>
            <SidebarResizer
              side="left"
              label="左パネルの幅"
              width={widths.left}
              min={SIDEBAR_LIMITS.left.min}
              max={maxSidebarWidth("left", viewport, widths.right)}
              onResize={(width, commit) => setSidebarWidth("left", width, commit)}
              onReset={() => resetSidebarWidth("left")}
            />
          </>
        )}

        <main className="min-w-0 flex-1 overflow-y-auto bg-surface">
          {workspace === "history" ? (
            <HistoryView />
          ) : workspace === "story" ? (
            <StoryCenter />
          ) : workspace === "lab" ? (
            <LabCenter />
          ) : (
            <EntityEditor />
          )}
        </main>

        {rightVisible && (
          <>
            <SidebarResizer
              side="right"
              label="右パネルの幅"
              width={widths.right}
              min={SIDEBAR_LIMITS.right.min}
              max={maxSidebarWidth("right", viewport, widths.left)}
              onResize={(width, commit) => setSidebarWidth("right", width, commit)}
              onReset={() => resetSidebarWidth("right")}
            />
            <RightColumn workspace={workspace} width={widths.right} />
          </>
        )}
      </div>

      {dataOpen && <DataDialog onClose={() => setDataOpen(false)} />}
    </div>
  );
}
