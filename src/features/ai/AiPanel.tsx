import { useEffect, useRef, useState } from "react";
import { Badge, type BadgeTone } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { buildDraftPrompt, displayProposals, type DraftKind } from "../../lib/ai/drafts";
import { API_PRESETS, hostOf, isLocalApiUrl } from "../../lib/ai/providers";
import { KIND_LABEL } from "../../lib/world/kinds";
import { openEntity, openScene } from "../../stores/navigation";
import { useAiStore, type ChatMessage } from "../../stores/aiStore";
import { useStoryStore } from "../../stores/storyStore";
import { useUiStore } from "../../stores/uiStore";
import { useWorldStore } from "../../stores/worldStore";
import type { AiProviderKind, AiRun, AiSettings, SourceRef } from "../../types/ai";
import { ApplyAnswer } from "./ApplyAnswer";
import { DecisionEval } from "./DecisionEval";
import { DecisionProbe } from "./DecisionProbe";
import { DecisionTry } from "./DecisionTry";

const SOURCE_KIND_LABEL: Record<string, string> = {
  scene: "シーン",
  entity: "人物・設定",
  relation: "関係",
  project: "構成",
};

/** 回答の下に出す「AIに渡した情報」。元データ（シーン・人物など）へ移動できる。 */
export function SourceList({ sources, truncated }: { sources: SourceRef[]; truncated?: boolean }) {
  if (sources.length === 0) return null;
  return (
    <details className="mt-2 text-caption">
      <summary className="cursor-pointer select-none text-ink-muted">
        参照した情報（{sources.length}件）{truncated ? "・一部は文字数の都合で省略" : ""}
      </summary>
      <ul className="mt-1 space-y-1">
        {sources.map((s) => {
          const label = SOURCE_KIND_LABEL[s.kind] ?? s.kind;
          const open =
            s.kind === "scene" ? () => openScene(s.id) : s.kind === "entity" ? () => openEntity(s.id) : null;
          return (
            <li key={`${s.kind}-${s.id}`} className="flex items-center gap-1.5">
              <Badge>{label}</Badge>
              {open ? (
                <button type="button" onClick={open} className="min-w-0 truncate text-left text-accent hover:underline">
                  {s.title}
                </button>
              ) : (
                <span className="min-w-0 truncate">{s.title}</span>
              )}
            </li>
          );
        })}
      </ul>
    </details>
  );
}

const RUN_STATUS_LABEL: Record<AiRun["status"], string> = {
  running: "実行中",
  completed: "完了",
  cancelled: "中止",
  failed: "失敗",
};

const RUN_STATUS_TONE: Record<AiRun["status"], BadgeTone> = {
  running: "accent",
  completed: "neutral",
  cancelled: "neutral",
  failed: "danger",
};

/** AI実行履歴。過去の質問・回答・参照した情報を確認できる。 */
export function AiHistory() {
  const projectId = useStoryStore((s) => s.projectId);
  const runs = useAiStore((s) => s.runs);
  const loadRuns = useAiStore((s) => s.loadRuns);

  useEffect(() => {
    void loadRuns(projectId);
  }, [projectId, loadRuns]);

  return (
    <details className="text-small">
      <summary className="cursor-pointer select-none font-semibold text-ink-muted">実行履歴（{runs.length}件）</summary>
      {runs.length === 0 ? (
        <p className="mt-2 text-ink-muted">まだ履歴はありません。</p>
      ) : (
        <ul className="mt-2 space-y-1.5">
          {runs.map((run) => (
            <li key={run.id}>
              <details className="rounded-md border border-line bg-surface px-2 py-1.5">
                <summary className="cursor-pointer">
                  <Badge tone={RUN_STATUS_TONE[run.status]}>{RUN_STATUS_LABEL[run.status]}</Badge>
                  <span className="ml-1.5 text-caption text-ink-muted">
                    {new Date(run.startedAt).toLocaleString("ja-JP")}
                  </span>
                  <span className="mt-0.5 block truncate">{run.prompt}</span>
                </summary>
                <div className="mt-1.5 space-y-1.5 border-t border-line pt-1.5">
                  <p className="text-caption text-ink-muted">
                    モデル：{run.model}
                    {run.promptTokens != null && `　入力 ${run.promptTokens} / 出力 ${run.completionTokens ?? "-"} トークン`}
                  </p>
                  {run.error && <p className="text-danger">{run.error}</p>}
                  {run.response && <p className="whitespace-pre-wrap">{run.response}</p>}
                  <SourceList sources={run.contextRefs} />
                </div>
              </details>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}

const NUM_CTX_OPTIONS = [4096, 8192, 16384, 32768, 65536];

/** Ollamaの接続先とコンテキスト長の設定。`switching` は、保存すると接続先の種類が OpenAI互換API から Ollama に切り替わるとき。保存に成功したら `onSaved` を呼ぶ。 */
function OllamaSettings({ switching, onSaved }: { switching: boolean; onSaved: () => void }) {
  const settings = useAiStore((s) => s.settings);
  const saveSettings = useAiStore((s) => s.saveSettings);
  const saveProvider = useAiStore((s) => s.saveProvider);
  const [baseUrl, setBaseUrl] = useState(settings?.baseUrl ?? "");
  const [numCtx, setNumCtx] = useState(settings?.numCtx ?? 8192);
  const devToolsVisible = useUiStore((s) => s.devToolsVisible);
  const setDevToolsVisible = useUiStore((s) => s.setDevToolsVisible);

  useEffect(() => {
    if (settings) {
      setBaseUrl(settings.baseUrl);
      setNumCtx(settings.numCtx);
    }
  }, [settings]);

  if (!settings) return null;
  const options = NUM_CTX_OPTIONS.includes(numCtx) ? NUM_CTX_OPTIONS : [...NUM_CTX_OPTIONS, numCtx].sort((a, b) => a - b);

  return (
    <div className="c-card space-y-3 text-small">
      <label className="block">
        <span className="font-medium">Ollamaの接続先</span>
        <input
          value={baseUrl}
          onChange={(e) => {
            setBaseUrl(e.target.value);
          }}
          className="c-input c-input--sm mt-1"
        />
      </label>
      {!settings.isLocal && settings.provider === "ollama" && (
        <p role="alert" className="border-l-2 border-warning pl-3">
          現在の接続先はこのPCの外です。作品の内容（本文・設定）がネットワーク経由で送信されます。信頼できる接続先だけを指定してください。
        </p>
      )}
      <label className="block">
        <span className="font-medium">コンテキスト長（トークン）</span>
        <select
          value={numCtx}
          onChange={(e) => {
            setNumCtx(Number(e.target.value));
          }}
          className="c-input c-input--sm mt-1"
        >
          {options.map((n) => (
            <option key={n} value={n}>
              {n.toLocaleString("ja-JP")}
            </option>
          ))}
        </select>
        <span className="mt-1 block text-caption text-ink-muted">
          大きいほど作品情報を多く渡せますが、メモリと時間が増えます。作品情報には、このうち約半分の文字数を使います。
        </span>
      </label>
      <div className="flex items-center gap-2">
        <Button
          variant="primary"
          onClick={async () => {
            if (switching && !(await saveProvider("ollama", null, false))) return;
            if (await saveSettings(baseUrl, numCtx)) onSaved();
          }}
        >
          設定を保存
        </Button>
      </div>
      <label className="flex items-start gap-2 border-t border-line pt-3">
        <input
          type="checkbox"
          checked={devToolsVisible}
          onChange={(e) => setDevToolsVisible(e.target.checked)}
          className="mt-0.5 accent-[var(--color-accent)]"
        />
        <span>
          開発者向け機能（判定エンジンの診断・精度テスト）を表示する
          <span className="block text-caption text-ink-muted">通常は不要です。作品のデータは変更しません。</span>
        </span>
      </label>
    </div>
  );
}

/** OpenAI互換API（OpenAI・OpenRouter・Groq・LM Studioなど）の設定。このPCの外のサーバーを使うには、作品の内容を送ることへの同意が必要。 */
function OpenAiSettings({ settings, onSaved }: { settings: AiSettings; onSaved: () => void }) {
  const saveProvider = useAiStore((s) => s.saveProvider);
  const saveSettings = useAiStore((s) => s.saveSettings);
  const setApiKey = useAiStore((s) => s.setApiKey);
  const clearApiKey = useAiStore((s) => s.clearApiKey);
  const [url, setUrl] = useState(settings.openaiBaseUrl);
  const [consent, setConsent] = useState(settings.remoteConsent);
  const [apiKey, setApiKeyInput] = useState("");
  const [numCtx, setNumCtx] = useState(settings.numCtx);
  const [busy, setBusy] = useState(false);

  const remote = !isLocalApiUrl(url);
  const canSave = !busy && url.trim() !== "" && (!remote || consent);
  const options = NUM_CTX_OPTIONS.includes(numCtx) ? NUM_CTX_OPTIONS : [...NUM_CTX_OPTIONS, numCtx].sort((a, b) => a - b);

  /** 送信先を変えたら、以前の同意は引き継がず、もう一度確認してもらう。 */
  function changeUrl(next: string) {
    setUrl(next);
    setConsent(false);
  }

  async function onSave() {
    setBusy(true);
    try {
      if (!(await saveProvider("openai", url.trim(), remote && consent))) return;
      if (apiKey.trim() !== "") {
        if (!(await setApiKey(apiKey))) return;
        setApiKeyInput("");
      }
      if (numCtx !== settings.numCtx && !(await saveSettings(settings.baseUrl, numCtx))) return;
      onSaved();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="c-card space-y-3 text-small">
      <div>
        <span className="font-medium">よく使う接続先</span>
        <div className="mt-1 flex flex-wrap gap-1.5">
          {API_PRESETS.map((p) => (
            <button key={p.label} type="button" onClick={() => changeUrl(p.url)} className="c-chip border border-line">
              {p.label}
            </button>
          ))}
        </div>
      </div>

      <label className="block">
        <span className="font-medium">APIの接続先URL</span>
        <input
          value={url}
          onChange={(e) => changeUrl(e.target.value)}
          placeholder="https://api.openai.com/v1"
          spellCheck={false}
          className="c-input c-input--sm mt-1"
        />
        <span className="mt-1 block text-caption text-ink-muted">
          chat/completions の手前までのURLを入力します。このPCの外のサーバーには https:// で接続します。
        </span>
      </label>

      <label className="block">
        <span className="flex items-center gap-2 font-medium">
          APIキー
          {settings.hasApiKey && <Badge tone="success">保存済み</Badge>}
        </span>
        <input
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={apiKey}
          onChange={(e) => {
            setApiKeyInput(e.target.value);
          }}
          placeholder={settings.hasApiKey ? "保存済み（変更するときだけ入力）" : "sk-…（キー不要のサーバーは空欄です）"}
          className="c-input c-input--sm mt-1"
        />
        <span className="mt-1 block text-caption text-ink-muted">
          キーはこのPCのデータフォルダに、データベースとは別のファイルで保存します（バックアップには含まれません）。保存後は画面に表示されません。
        </span>
      </label>
      {settings.hasApiKey && (
        <Button variant="ghost" onClick={() => void clearApiKey()}>
          保存済みのキーを削除
        </Button>
      )}

      {remote && (
        <div role="alert" className="space-y-2 border-l-2 border-warning pl-3">
          <p>
            作品の本文・設定・アイデアなどの内容が、外部のサービス（{hostOf(url)}）に送信されます。送信先の利用規約・データの扱い（学習に使われるかどうかなど）を確認してください。料金が発生することもあります。
          </p>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => {
                setConsent(e.target.checked);
              }}
              className="mt-0.5 accent-[var(--color-accent)]"
            />
            <span>上記を理解し、この送信先に作品の内容を送ることに同意します</span>
          </label>
        </div>
      )}

      <label className="block">
        <span className="font-medium">渡す作品情報の量（コンテキスト長）</span>
        <select
          value={numCtx}
          onChange={(e) => {
            setNumCtx(Number(e.target.value));
          }}
          className="c-input c-input--sm mt-1"
        >
          {options.map((n) => (
            <option key={n} value={n}>
              {n.toLocaleString("ja-JP")}
            </option>
          ))}
        </select>
        <span className="mt-1 block text-caption text-ink-muted">
          大きいほど作品情報を多く渡せますが、通信量と（有料のAPIの場合は）料金が増えます。作品情報には、このうち約半分の文字数を使います。
        </span>
      </label>

      <div className="flex items-center gap-2">
        <Button variant="primary" onClick={() => void onSave()} disabled={!canSave}>
          {busy ? "保存中…" : "設定を保存"}
        </Button>
        {remote && !consent && <span className="text-caption text-ink-muted">同意にチェックすると保存できます</span>}
      </div>
    </div>
  );
}

/** 接続先の種類（Ollama／OpenAI互換API）の選択と、それぞれの設定。保存するまでは、接続先の種類は切り替わらない。保存に成功したら `onSaved` を呼ぶ。 */
function AiSettingsForm({ onSaved }: { onSaved: () => void }) {
  const settings = useAiStore((s) => s.settings);
  const savedProvider = settings?.provider;
  const [provider, setProvider] = useState<AiProviderKind>(savedProvider ?? "ollama");

  useEffect(() => {
    if (savedProvider) setProvider(savedProvider);
  }, [savedProvider]);

  if (!settings) return null;
  const changed = provider !== settings.provider;

  return (
    <div className="space-y-3">
      <label className="c-card block text-small">
        <span className="font-medium">接続先の種類</span>
        <select
          value={provider}
          onChange={(e) => setProvider(e.target.value as AiProviderKind)}
          className="c-input c-input--sm mt-1"
        >
          <option value="ollama">Ollama（このPC・自宅のサーバー）</option>
          <option value="openai">OpenAI互換API（OpenAI・OpenRouter・LM Studioなど）</option>
        </select>
        {changed && (
          <span className="mt-1 block text-caption text-ink-muted">
            下の「設定を保存」を押すと、接続先が切り替わります（選択中のモデルは解除されます）。
          </span>
        )}
      </label>
      {provider === "ollama" ? (
        <OllamaSettings switching={changed} onSaved={onSaved} />
      ) : (
        <OpenAiSettings settings={settings} onSaved={onSaved} />
      )}
    </div>
  );
}

/** 会話の末尾に近いか（近いときだけ、新しい文字が届いたら自動でスクロールする）。 */
const STICK_TO_BOTTOM_PX = 80;

/** 会話に出す回答の文章。人物の提案のJSONは、読みやすい文章にして出す（「回答をコピー」と反映には元の回答を使う）。 */
function bubbleText(m: ChatMessage): string {
  return m.role === "assistant" && m.status === "done" ? displayProposals(m.content) : m.content;
}

/** 右カラムの「AI」タブ。接続状態・モデル選択・チャット・実行履歴。 */
export function AiPanel({ sceneId, entityId }: { sceneId: string | null; entityId: string | null }) {
  const projectId = useStoryStore((s) => s.projectId);
  const sceneTitle = useStoryStore((s) => {
    if (!sceneId) return null;
    for (const list of Object.values(s.scenes)) {
      const found = list.find((sc) => sc.id === sceneId);
      if (found) return found.title;
    }
    return null;
  });
  const entityName = useWorldStore((s) =>
    entityId ? (s.entities.find((e) => e.id === entityId)?.name ?? null) : null,
  );

  const status = useAiStore((s) => s.status);
  const checking = useAiStore((s) => s.checking);
  const models = useAiStore((s) => s.models);
  const settings = useAiStore((s) => s.settings);
  const messages = useAiStore((s) => s.messages);
  const generating = useAiStore((s) => s.generating);
  const error = useAiStore((s) => s.error);
  const refresh = useAiStore((s) => s.refresh);
  const selectModel = useAiStore((s) => s.selectModel);
  const send = useAiStore((s) => s.send);
  const cancel = useAiStore((s) => s.cancel);
  const clearChat = useAiStore((s) => s.clearChat);

  const [question, setQuestion] = useState("");
  const [showSettings, setShowSettings] = useState(false);
  // 設定を保存した直後の「保存しました」。設定セクションは閉じるので、接続状態のセクションに数秒だけ出す（値は表示を始めた時刻）
  const [savedNoticeAt, setSavedNoticeAt] = useState<number | null>(null);
  const [copied, setCopied] = useState<{ id: string; ok: boolean } | null>(null);
  const devToolsVisible = useUiStore((s) => s.devToolsVisible);

  const listRef = useRef<HTMLElement>(null);
  const stickToBottom = useRef(true);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (savedNoticeAt === null) return;
    const timer = setTimeout(() => setSavedNoticeAt(null), 4000);
    return () => clearTimeout(timer);
  }, [savedNoticeAt]);

  /** 設定の保存に成功したとき：設定セクションを閉じ、「保存しました」を出す。 */
  function onSettingsSaved() {
    setShowSettings(false);
    setSavedNoticeAt(Date.now());
  }

  // 回答が届くたびに、会話の末尾へスクロールする（利用者が上へ戻って読んでいるときは動かさない）
  useEffect(() => {
    const el = listRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const connected = status?.connected === true;
  const provider = settings?.provider ?? "ollama";
  // 外部のサービスを使っているときの送信先（作品の内容が送られる先を、常に見えるようにする）
  const remoteHost = settings && provider === "openai" && !settings.isLocal ? hostOf(settings.openaiBaseUrl) : null;
  const statusText = checking
    ? "確認中…"
    : connected
      ? provider === "openai" && settings
        ? `${hostOf(settings.openaiBaseUrl)} に接続中`
        : `Ollama ${status?.version ?? ""} に接続中`
      : provider === "openai"
        ? "APIに接続できません"
        : "Ollamaに接続できません";
  const selectedModel = settings?.model ?? "";
  const modelInstalled = models.some((m) => m.name === selectedModel);
  const canSend = connected && !!selectedModel && !!projectId && !generating && question.trim() !== "";

  async function submit() {
    if (!canSend || !projectId) return;
    const text = question;
    setQuestion("");
    stickToBottom.current = true; // 送信したら、回答が見えるように末尾へ
    await send({ projectId, sceneId, entityId, question: text });
  }

  async function copyAnswer(id: string, text: string) {
    let ok = true;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      ok = false;
    }
    setCopied({ id, ok });
    setTimeout(() => setCopied((cur) => (cur?.id === id ? null : cur)), 2000);
  }

  // ワンクリックの指示（開いているシーン・項目に合わせて切り替える）。回答は会話に残り、回答の下の「概要に反映」で作品へ反映できる
  const entityKindLabel = useWorldStore((s) => {
    const found = entityId ? s.entities.find((x) => x.id === entityId) : null;
    return found ? KIND_LABEL[found.kind] : null;
  });
  const quickActions: Array<{ kind: DraftKind; label: string }> = sceneId
    ? [
        { kind: "sceneSummary", label: "シーン概要を作成" },
        { kind: "sceneCharacters", label: "登場人物をまとめる" },
        { kind: "sceneEntities", label: "設定をまとめて抽出" },
      ]
    : entityId
      ? [{ kind: "entitySummary", label: "この設定の概要を作成" }]
      : [];
  const canQuick = connected && !!selectedModel && !!projectId && !generating;

  async function sendQuick(kind: DraftKind) {
    if (!canQuick || !projectId) return;
    stickToBottom.current = true;
    await send({
      projectId,
      sceneId,
      entityId,
      question: buildDraftPrompt(kind, { name: entityName ?? undefined, kindLabel: entityKindLabel ?? undefined }),
    });
  }

  const focusLabel = sceneTitle
    ? `シーン「${sceneTitle}」`
    : entityName
      ? `「${entityName}」`
      : "作品全体の構成";

  return (
    <div className="flex h-full min-w-0 flex-col gap-3 p-4 text-body [overflow-wrap:anywhere]">
      {/* 接続状態 */}
      <section aria-label="接続状態" className="space-y-2">
        {/* 接続先のホスト名など、途中で折り返せない長い文字があっても、ボタンが右へ押し出されないようにする */}
        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <span className="flex min-w-0 basis-32 flex-1 items-center gap-2 text-small">
            <span
              aria-hidden
              className={`inline-block size-2 shrink-0 rounded-full ${
                checking ? "bg-warning" : connected ? "bg-success" : "bg-danger"
              }`}
            />
            <span className="min-w-0">{statusText}</span>
          </span>
          <span className="ml-auto flex shrink-0 gap-1">
            <Button onClick={() => void refresh()}>再確認</Button>
            <Button aria-expanded={showSettings} onClick={() => setShowSettings((v) => !v)}>
              設定
            </Button>
          </span>
        </div>

        {savedNoticeAt !== null && (
          <p role="status" className="text-small text-ink-muted">
            保存しました
          </p>
        )}

        {!checking && !connected && (
          <p className="text-small leading-relaxed text-ink-muted">
            {status?.error ?? "接続状態を確認できませんでした。"}
            <br />
            {provider === "openai"
              ? "接続先のURL・APIキー・ネットワークを確認してから「再確認」を押してください。"
              : "Ollamaを起動してから「再確認」を押してください。"}
            執筆・設定管理など、AI以外の機能はそのまま使えます。
          </p>
        )}
        {showSettings && <AiSettingsForm onSaved={onSettingsSaved} />}
      </section>

      {/* モデル選択 */}
      {connected && (
        <section aria-label="モデル" className="space-y-1">
          {models.length === 0 ? (
            <p className="text-small leading-relaxed text-ink-muted">
              {provider === "openai" ? (
                <>利用できるモデルが見つかりません。接続先のURLとAPIキーを確認してください。</>
              ) : (
                <>
                  インストール済みのモデルがありません。Ollamaでモデルを取得してください（例：<code>ollama pull モデル名</code>）。取得後に「再確認」を押すと選べます。
                </>
              )}
            </p>
          ) : (
            <label className="block text-small">
              <span className="font-medium">使用するモデル</span>
              <select
                value={selectedModel}
                onChange={(e) => void selectModel(e.target.value)}
                className="c-input c-input--sm mt-1"
              >
                {!selectedModel && <option value="">モデルを選択…</option>}
                {selectedModel && !modelInstalled && <option value={selectedModel}>{selectedModel}（見つかりません）</option>}
                {models.map((m) => (
                  <option key={m.name} value={m.name}>
                    {m.name}
                    {m.parameterSize ? `（${m.parameterSize}）` : ""}
                  </option>
                ))}
              </select>
              {selectedModel && !modelInstalled && (
                <span className="mt-1 block border-l-2 border-warning pl-3">
                  選択中のモデルがインストールされていません。別のモデルを選んでください。
                </span>
              )}
            </label>
          )}
        </section>
      )}

      {error && (
        <p role="alert" className="text-small text-danger">
          {error}
        </p>
      )}

      {/* 会話 */}
      <section
        ref={listRef}
        aria-label="会話"
        onScroll={(e) => {
          const el = e.currentTarget;
          stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_TO_BOTTOM_PX;
        }}
        className="min-h-[8rem] flex-1 space-y-3 overflow-y-auto"
      >
        {messages.length === 0 ? (
          <p className="text-small leading-relaxed text-ink-muted">
            作品の内容について質問できます。例：「この場面の主人公の気持ちを整理して」「この設定と矛盾しそうな点はある？」
            <br />
            回答はあくまで提案です。作品のデータは、あなたが操作しない限り変更されません。
            <br />
            「このシーンの概要を作って」のように頼むこともできます。回答の下の「概要に反映」から、概要へ反映できます。
          </p>
        ) : (
          messages.map((m) => (
            <div key={m.id} className={m.role === "user" ? "text-right" : ""}>
              <div
                className={`inline-block max-w-full whitespace-pre-wrap rounded-lg px-3 py-2 text-left ${
                  m.role === "user" ? "bg-accent-soft" : "border border-line border-l-2 border-l-accent bg-surface"
                }`}
              >
                {bubbleText(m) || (m.status === "streaming" ? <span className="text-ink-muted">考え中…</span> : null)}
                {m.status === "streaming" && m.content && <span className="text-ink-muted">▍</span>}
              </div>
              {m.status === "cancelled" && <p className="mt-0.5 text-caption text-ink-muted">（中止しました）</p>}
              {m.status === "error" && <p className="mt-0.5 text-caption text-danger">{m.error}</p>}
              {m.role === "assistant" && m.status === "done" && m.content.trim() !== "" && (
                <div className="mt-1 text-caption">
                  <button
                    type="button"
                    onClick={() => void copyAnswer(m.id, m.content)}
                    className="rounded px-1 text-ink-muted underline-offset-2 hover:text-ink hover:underline"
                  >
                    {copied?.id === m.id ? (copied.ok ? "コピーしました" : "コピーできませんでした") : "回答をコピー"}
                  </button>
                </div>
              )}
              {m.role === "assistant" && m.sources && <SourceList sources={m.sources} truncated={m.truncated} />}
              {m.role === "assistant" && <ApplyAnswer message={m} />}
            </div>
          ))
        )}
      </section>

      {/* 入力 */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="space-y-2"
      >
        <p className="text-caption text-ink-muted">
          参照する範囲：{focusLabel}に関する情報
          {remoteHost && <>　送信先：{remoteHost}（外部）</>}
        </p>
        {quickActions.length > 0 && (
          <div role="group" aria-label="よく使う指示" className="flex flex-wrap gap-1.5">
            {quickActions.map((a) => (
              <button
                key={a.kind}
                type="button"
                disabled={!canQuick}
                onClick={() => void sendQuick(a.kind)}
                className="c-chip border border-line disabled:cursor-default disabled:opacity-40"
              >
                {a.label}
              </button>
            ))}
          </div>
        )}
        <textarea
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submit();
            }
          }}
          rows={3}
          aria-label="AIへの質問"
          placeholder={connected ? "質問を入力（Ctrl+Enterで送信）" : "Ollamaに接続すると質問できます"}
          disabled={!connected}
          className="c-input resize-y"
        />
        <div className="flex items-center gap-2">
          {generating ? (
            <Button onClick={() => void cancel()}>停止</Button>
          ) : (
            <Button type="submit" variant="primary" disabled={!canSend}>
              送信
            </Button>
          )}
          <Button variant="ghost" onClick={clearChat} disabled={generating || messages.length === 0}>
            会話をクリア
          </Button>
          {connected && !selectedModel && models.length > 0 && (
            <span className="text-caption text-ink-muted">モデルを選んでください</span>
          )}
        </div>
      </form>

      <AiHistory />
      {devToolsVisible && (
        <section aria-label="開発者向け" className="space-y-3 border-t border-line pt-3">
          <h3 className="text-caption font-semibold text-ink-muted">開発者向け</h3>
          <DecisionProbe />
          <DecisionTry />
          <DecisionEval />
        </section>
      )}
    </div>
  );
}
