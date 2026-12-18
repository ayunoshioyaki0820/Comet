import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, expect, test, type Browser, type Page } from "@playwright/test";

/**
 * 本物のCometを起動して操作するE2Eテスト（Windows / WebView2 のみ）。
 *
 * 仕組み：デバッグ版の comet.exe を、次の環境変数つきで起動する。
 *  - COMET_DATA_DIR：データの保存先を一時フォルダにする（本物の作品データに触れない。デバッグ版でのみ有効）
 *  - WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS：WebViewのデバッグポートを開く
 * そのポートに Playwright の connectOverCDP でつなぎ、画面を操作する。
 * 事前に `npm run e2e:build` が必要（製品版と同じCSP・権限で動くデバッグ版を作る）。
 *
 * ヘルパーは、ESMでの import 解決を避けるため、このファイルの中に置いている。
 *  - stubDialogs：OSのダイアログ（確認・保存・開く）はCDPから操作できないので、ページ側で
 *    `plugin:dialog|…` の呼び出しだけを差し替えて答えを返す（それ以外のコマンドは本物のまま）。
 *  - startFakeOllama：Node の小さなサーバーで、Ollama の API（version / tags / chat のストリーム）を真似る。
 *  - armClose：ウィンドウを閉じる操作（WM_CLOSE）を、合図ですぐ送れるように準備する。
 */

const EXE = resolve(process.cwd(), "src-tauri", "target", "debug", "comet.exe");

/** 無視してよいコンソールのエラー（アプリの不具合ではないもの）。 */
const IGNORED_ERRORS = [/favicon/i];

const sleep = (ms: number) => new Promise<void>((resolveSleep) => setTimeout(resolveSleep, ms));

async function freePort(): Promise<number> {
  return new Promise<number>((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolvePort(port));
    });
  });
}

interface RunningApp {
  page: Page;
  /** 起動してからコンソールに出たエラー（CSP違反・権限エラーなど） */
  errors: string[];
  /**
   * 「ウィンドウを閉じる」操作を準備する。返った関数を呼ぶと、すぐに閉じる操作（WM_CLOSE）が送られ、
   * アプリが終了するまで待つ（終了したら true、20秒たっても終了しなければ false）。
   */
  armClose: () => Promise<() => Promise<boolean>>;
  stop: () => Promise<void>;
}

async function launchApp(dataDir: string): Promise<RunningApp> {
  if (!existsSync(EXE)) {
    throw new Error(`${EXE} がありません。先に npm run e2e:build を実行してください。`);
  }
  const port = await freePort();
  const child: ChildProcess = spawn(EXE, [], {
    env: {
      ...process.env,
      COMET_DATA_DIR: dataDir,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
      WEBVIEW2_USER_DATA_FOLDER: join(dataDir, "webview"),
    },
    stdio: "ignore",
  });
  let exited = false;
  child.once("exit", () => {
    exited = true;
  });
  const helpers: ChildProcess[] = [];
  const kill = () => {
    if (child.pid) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    for (const helper of helpers) helper.kill();
  };

  let browser: Browser | undefined;
  // 途中で失敗しても、起動したアプリを残さない（残ると一時フォルダのファイルがロックされたままになる）
  const stop = async () => {
    await browser?.close().catch(() => {});
    kill();
    await sleep(1500); // ファイルのロックが解けるのを待つ
  };

  const armClose = async () => {
    // PowerShell の起動には時間がかかるので、先に起動して「Enter が来るまで待つ」状態にしておく
    const helper = spawn(
      "powershell",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `[Console]::In.ReadLine() | Out-Null; (Get-Process -Id ${child.pid}).CloseMainWindow() | Out-Null`,
      ],
      { stdio: ["pipe", "ignore", "ignore"] },
    );
    helpers.push(helper);
    await sleep(3000);
    return async () => {
      helper.stdin?.write("\n");
      const deadline = Date.now() + 20_000;
      while (!exited && Date.now() < deadline) await sleep(200);
      return exited;
    };
  };

  try {
    const deadline = Date.now() + 60_000;
    while (!browser) {
      try {
        browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
      } catch (e) {
        if (Date.now() > deadline) throw new Error(`Cometの画面に接続できませんでした：${String(e)}`);
        await sleep(500);
      }
    }

    const context = browser.contexts()[0];
    const page = context.pages()[0] ?? (await context.waitForEvent("page"));
    await page.waitForLoadState("load");

    const errors: string[] = [];
    const record = (text: string) => {
      if (!IGNORED_ERRORS.some((pattern) => pattern.test(text))) errors.push(text);
    };
    page.on("console", (message) => {
      if (message.type() === "error") record(message.text());
    });
    page.on("pageerror", (error) => record(String(error)));

    // つないだ後にページ側から読み込み直して、起動時のエラーも記録する
    // （page.reload() は、WebView2では読み込みが重なって中断されることがあるため使わない）
    const reloaded = page.waitForEvent("load", { timeout: 30_000 });
    await page.evaluate(() => {
      location.reload();
    }).catch(() => {}); // 読み込み直しで実行環境が破棄されるため、ここでの失敗は無視する
    await reloaded;
    // 読み込み直しの途中で evaluate を実行すると「実行環境が破棄された」となることがあるので、
    // アプリの画面（ヘッダーの「データ」ボタン）が出るまで待ってから返す
    await page.getByRole("button", { name: "データ", exact: true }).waitFor({ timeout: 30_000 });
    return { page, errors, armClose, stop };
  } catch (e) {
    await stop();
    throw e;
  }
}

// ---- 画面操作の共通部分 --------------------------------------------------

/** 作品・章・シーンを作って、そのシーンを開く（最初の起動用）。 */
async function createWorkWithScene(page: Page, workTitle: string): Promise<void> {
  await page.getByLabel("新しい作品名").fill(workTitle);
  await page.getByRole("button", { name: "作成", exact: true }).click();
  await page.getByRole("button", { name: "章を追加" }).click();
  await page.getByLabel("新しい章のタイトル").fill("第一章");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "シーンを追加" }).click();
  await page.getByRole("button", { name: "新しいシーン" }).click();
}

/** 本文に入力する（replace なら、今の本文を置き換える）。保存が済むまで待たない。 */
async function typeText(page: Page, text: string, replace = false): Promise<void> {
  await page.locator(".comet-prose").click();
  if (replace) await page.keyboard.press("Control+A");
  await page.keyboard.insertText(text);
}

/** 入力から、自動保存（約1秒後）が終わるまで待つ。 */
async function waitSaved(page: Page): Promise<void> {
  const status = page.locator("footer").getByRole("status");
  await expect(status).toContainText("未保存の変更あり");
  await expect(status).toContainText("保存済み");
}

/**
 * OSのダイアログ（plugin-dialog）の呼び出しを差し替える。ask / confirm には answers を順に返し、
 * 足りなくなったり、想定外のダイアログ（open・save など）が出たりしたらエラーにする。
 * 呼ばれた内容は dialogLog で読める。ページを読み込み直すと元に戻る。
 *
 * 差し替えの方式（戻り値）：Tauri の `__TAURI_INTERNALS__.invoke` が書き換えられればそれ（"invoke"）。
 * 書き換えられない（読み取り専用）場合は、Tauri の通信（fetch）の層で `plugin:dialog|…` だけを横取りする（"fetch"）。
 */
async function stubDialogs(page: Page, answers: boolean[]): Promise<string> {
  return page.evaluate((queue) => {
    type Invoke = (cmd: string, args?: unknown, options?: unknown) => Promise<unknown>;
    const w = window as unknown as { __TAURI_INTERNALS__: { invoke: Invoke }; __e2eDialogs?: string[] };
    const log: string[] = [];
    const left = [...queue];
    w.__e2eDialogs = log;

    // plugin-dialog の ask / confirm は、`plugin:dialog|message` を呼び、押されたボタンのラベルを受け取って判定する。
    // （yes なら「OKのラベル」、no なら「キャンセルのラベル」を返す）
    const buttonLabel = (buttons: unknown, yes: boolean): string => {
      if (typeof buttons === "string") {
        if (buttons === "YesNo") return yes ? "Yes" : "No";
        if (buttons === "OkCancel") return yes ? "Ok" : "Cancel";
        return buttons;
      }
      if (buttons && typeof buttons === "object") {
        const b = buttons as Record<string, unknown>;
        if (Array.isArray(b.OkCancelCustom)) return String(b.OkCancelCustom[yes ? 0 : 1]);
        if (Array.isArray(b.YesNoCancelCustom)) return String(b.YesNoCancelCustom[yes ? 0 : 1]);
        if (typeof b.OkCustom === "string") return b.OkCustom;
      }
      return "Ok";
    };
    /** ダイアログの呼び出しへの答え。失敗は例外にする。 */
    const handle = (cmd: string, args: unknown): unknown => {
      log.push(`${cmd} ${JSON.stringify(args)}`);
      if (cmd === "plugin:dialog|message" || cmd === "plugin:dialog|ask" || cmd === "plugin:dialog|confirm") {
        if (left.length === 0) throw new Error(`想定より多くの確認ダイアログが出ました：${cmd}`);
        const yes = left.shift() === true;
        if (cmd === "plugin:dialog|message") {
          return buttonLabel((args as { buttons?: unknown } | undefined)?.buttons, yes);
        }
        return yes;
      }
      throw new Error(`想定外のダイアログです：${cmd}`);
    };

    // 方式1：invoke の差し替え（読み取り専用だと、代入は黙って無視されるので、差し替わったか確かめる）
    const internals = w.__TAURI_INTERNALS__;
    const original = internals.invoke.bind(internals);
    const stub: Invoke = (cmd, args, options) => {
      if (!cmd.startsWith("plugin:dialog|")) return original(cmd, args, options);
      try {
        return Promise.resolve(handle(cmd, args));
      } catch (e) {
        return Promise.reject(e);
      }
    };
    try {
      internals.invoke = stub;
    } catch {
      // 読み取り専用のとき
    }
    if (internals.invoke !== stub) {
      try {
        Object.defineProperty(internals, "invoke", { value: stub, configurable: true, writable: true });
      } catch {
        // 変更できないとき
      }
    }
    if (internals.invoke === stub) return "invoke";

    // 方式2：Tauri の通信（fetch）の層で、`plugin:dialog|…` のリクエストだけに答える
    const realFetch = window.fetch.bind(window);
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const match = /plugin(?:%3A|:)dialog(?:%7C|\|)(\w+)/i.exec(url);
      if (!match) return realFetch(input, init);

      let args: unknown = {};
      try {
        const body = init?.body;
        const text =
          typeof body === "string"
            ? body
            : body instanceof ArrayBuffer
              ? new TextDecoder().decode(body)
              : ArrayBuffer.isView(body)
                ? new TextDecoder().decode(body)
                : "{}";
        args = JSON.parse(text || "{}");
      } catch {
        // 本文を読めなくても、答えは返す
      }
      try {
        const result = handle(`plugin:dialog|${match[1]}`, args);
        return new Response(JSON.stringify(result), {
          status: 200,
          headers: { "Content-Type": "application/json", "Tauri-Response": "ok" },
        });
      } catch (e) {
        return new Response(JSON.stringify(String(e)), {
          status: 200,
          headers: { "Content-Type": "application/json", "Tauri-Response": "error" },
        });
      }
    };
    return "fetch";
  }, answers);
}

async function dialogLog(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as unknown as { __e2eDialogs?: string[] }).__e2eDialogs ?? []);
}

// ---- 疑似Ollama --------------------------------------------------------

const FAKE_MODEL = "fake-model:1b";

interface FakeOllama {
  url: string;
  /** /api/chat に届いたリクエストの本文 */
  chatBodies: Array<Record<string, unknown>>;
  close: () => Promise<void>;
}

/** Ollama の API を真似る。tokens を delayMs ごとに1つずつ、NDJSON のストリームで返す。 */
async function startFakeOllama(tokens: string[], delayMs: number): Promise<FakeOllama> {
  const chatBodies: Array<Record<string, unknown>> = [];

  const server = createHttpServer((req, res) => {
    const sendJson = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };

    if (req.method === "GET" && req.url === "/api/version") {
      sendJson(200, { version: "0.0.0-e2e" });
    } else if (req.method === "GET" && req.url === "/api/tags") {
      sendJson(200, {
        models: [
          {
            name: FAKE_MODEL,
            size: 1000,
            modified_at: "2026-01-01T00:00:00Z",
            details: { parameter_size: "1B", family: "fake", quantization_level: "Q4" },
          },
        ],
      });
    } else if (req.method === "POST" && req.url === "/api/chat") {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        try {
          chatBodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
        } catch {
          chatBodies.push({});
        }
        let closed = false;
        res.on("close", () => {
          closed = true;
        });
        res.writeHead(200, { "content-type": "application/x-ndjson" });
        void (async () => {
          for (const token of tokens) {
            if (closed) return;
            res.write(`${JSON.stringify({ model: FAKE_MODEL, message: { role: "assistant", content: token }, done: false })}\n`);
            await sleep(delayMs);
          }
          if (closed) return;
          res.write(
            `${JSON.stringify({
              model: FAKE_MODEL,
              message: { role: "assistant", content: "" },
              done: true,
              prompt_eval_count: 12,
              eval_count: tokens.length,
            })}\n`,
          );
          res.end();
        })();
      });
    } else {
      sendJson(404, { error: "not found" });
    }
  });

  const port = await new Promise<number>((resolvePort, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolvePort(typeof address === "object" && address ? address.port : 0);
    });
  });

  return {
    url: `http://127.0.0.1:${port}`,
    chatBodies,
    close: () =>
      new Promise<void>((resolveClose) => {
        server.closeAllConnections();
        server.close(() => resolveClose());
      }),
  };
}

/** 右パネルの「AI」タブを開き、接続先を疑似Ollamaにして、モデルを選ぶ。 */
async function connectFakeAi(page: Page, baseUrl: string): Promise<void> {
  const openPanel = page.getByRole("button", { name: "右パネルを開く" });
  if (await openPanel.isVisible()) await openPanel.click();
  await page.getByRole("tab", { name: "AI", exact: true }).click();

  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page.getByLabel("Ollamaの接続先").fill(baseUrl);
  await page.getByRole("button", { name: "設定を保存" }).click();
  // 保存すると設定セクションは閉じ、接続状態のセクションに role=status の「保存しました」が数秒だけ出る
  await expect(page.getByRole("status").filter({ hasText: "保存しました" })).toBeVisible();

  await page.getByRole("button", { name: "再確認", exact: true }).click();
  await expect(page.getByText("に接続中")).toBeVisible();
  await page.getByLabel("使用するモデル").selectOption(FAKE_MODEL);
}

async function askAi(page: Page, question: string): Promise<void> {
  await page.getByLabel("AIへの質問").fill(question);
  await page.getByRole("button", { name: "送信", exact: true }).click();
}

// ---- テスト --------------------------------------------------------------

test.describe("Comet（本物のアプリ）", () => {
  test.skip(process.platform !== "win32", "WebView2（Windows）でのみ動く");

  let dataDir = "";

  test.beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "comet-e2e-"));
  });

  test.afterEach(() => {
    // アプリのプロセスが終了した直後は、ファイルが一瞬ロックされたままのことがあるので、再試行する。
    // 片付けに失敗しても、テストの成否には影響させない。
    try {
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    } catch {
      // 一時フォルダに残るだけ
    }
  });

  test("作品・章・シーンを作って本文を書くと、再起動しても残り、画面にエラーが出ない", async () => {
    test.setTimeout(240_000);
    const text = "朝の光が、静かな町に差し込んだ。";

    // 1回目の起動：作って、書く
    const first = await launchApp(dataDir);
    try {
      const { page } = first;
      await createWorkWithScene(page, "E2Eの作品");
      await typeText(page, text);
      await waitSaved(page);
      expect(first.errors, "1回目の起動中にコンソールのエラーが出ていない").toEqual([]);
    } finally {
      await first.stop();
    }

    // 2回目の起動：残っている
    const second = await launchApp(dataDir);
    try {
      const { page } = second;
      await page.getByRole("button", { name: "新しいシーン" }).click();
      await expect(page.locator(".comet-prose")).toContainText(text);

      // 起動時のバックアップが作られ、「データ」から見られる
      await page.getByRole("button", { name: "データ", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText("起動時");
      await dialog.getByRole("button", { name: "閉じる", exact: true }).click();
      await expect(dialog).toBeHidden();

      expect(second.errors, "2回目の起動中にコンソールのエラーが出ていない").toEqual([]);
    } finally {
      await second.stop();
    }
  });

  test("バックアップからの復元を予約して再起動すると、その時点の本文に戻り、復元前のデータも保管される", async () => {
    test.setTimeout(300_000);
    const before = "復元の前の本文（A）。";
    const after = "あとから書き換えた本文（B）。";

    // 1回目：本文Aを書く
    const first = await launchApp(dataDir);
    try {
      await createWorkWithScene(first.page, "復元のテスト");
      await typeText(first.page, before);
      await waitSaved(first.page);
    } finally {
      await first.stop();
    }

    // 2回目：起動時のバックアップ（本文A）ができる。本文をBに書き換えてから、そのバックアップで復元を予約する
    const second = await launchApp(dataDir);
    try {
      const { page } = second;
      await page.getByRole("button", { name: "新しいシーン" }).click();
      await expect(page.locator(".comet-prose")).toContainText(before);
      await typeText(page, after, true);
      await waitSaved(page);

      const stubMode = await stubDialogs(page, [true, false]); // 復元の確認 → 予約する／「あとで」（終了しない）
      await page.getByRole("button", { name: "データ", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText("起動時");
      await dialog.getByRole("button", { name: "ここから復元" }).first().click();
      await expect(dialog).toContainText("復元が予約されています");

      // 予約の帯が出た直後は、終了の確認がまだ呼ばれていないこともあるので、件数は待ってから確かめる
      await expect
        .poll(async () => (await dialogLog(page)).length, { message: `確認と、終了の確認の2回（差し替え方式：${stubMode}）` })
        .toBe(2);
      const log = await dialogLog(page);
      expect(log[0]).toContain("このバックアップから復元しますか？");
      expect(log[1]).toContain("復元を予約しました");
      expect(second.errors, "2回目の起動中にコンソールのエラーが出ていない").toEqual([]);
    } finally {
      await second.stop();
    }

    // 3回目：起動時に復元が適用され、本文はAに戻る。復元前のデータが「復元前」として保管される
    const third = await launchApp(dataDir);
    try {
      const { page } = third;
      await page.getByRole("button", { name: "新しいシーン" }).click();
      await expect(page.locator(".comet-prose")).toContainText(before);
      await expect(page.locator(".comet-prose")).not.toContainText(after);

      await page.getByRole("button", { name: "データ", exact: true }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toContainText("復元前");
      await expect(dialog).not.toContainText("復元が予約されています");
      expect(third.errors, "3回目の起動中にコンソールのエラーが出ていない").toEqual([]);
    } finally {
      await third.stop();
    }
  });

  test("入力の直後にウィンドウを閉じても、未保存の本文は保存されてから終了する", async () => {
    test.setTimeout(240_000);
    const text = "閉じる直前に書いた本文。";

    const first = await launchApp(dataDir);
    try {
      const { page } = first;
      await createWorkWithScene(page, "終了時の保存");
      await typeText(page, "最初の本文。");
      await waitSaved(page);

      // 入力の直後（自動保存の約1秒後より前）に、ウィンドウを閉じる操作を送る
      const close = await first.armClose();
      await typeText(page, text, true);
      const exited = await close();
      expect(exited, "ウィンドウを閉じると、アプリが終了する").toBe(true);
    } finally {
      await first.stop();
    }

    const second = await launchApp(dataDir);
    try {
      const { page } = second;
      await page.getByRole("button", { name: "新しいシーン" }).click();
      await expect(page.locator(".comet-prose")).toContainText(text);
      expect(second.errors, "再起動後にコンソールのエラーが出ていない").toEqual([]);
    } finally {
      await second.stop();
    }
  });

  test("AIチャット：疑似Ollamaの回答がストリームで表示され、本文は変更されない", async () => {
    test.setTimeout(240_000);
    const text = "AIに質問する前の本文。";
    const answer = "これは疑似AIの回答です。";
    const fake = await startFakeOllama(["これは", "疑似AIの", "回答です。"], 150);

    const app = await launchApp(dataDir);
    try {
      const { page } = app;
      await createWorkWithScene(page, "AIのテスト");
      await typeText(page, text);
      await waitSaved(page);

      await connectFakeAi(page, fake.url);
      await askAi(page, "この場面の主人公の気持ちを整理して");

      const conversation = page.getByRole("region", { name: "会話" });
      await expect(conversation).toContainText("この場面の主人公の気持ちを整理して");
      await expect(conversation).toContainText(answer);

      expect(fake.chatBodies).toHaveLength(1);
      expect(fake.chatBodies[0].model).toBe(FAKE_MODEL);
      expect(fake.chatBodies[0].stream).toBe(true);

      // AIの回答は提案にすぎず、本文は書き換わらない
      await expect(page.locator(".comet-prose")).toContainText(text);
      await expect(page.locator(".comet-prose")).not.toContainText("疑似AI");
      expect(app.errors, "コンソールのエラーが出ていない").toEqual([]);
    } finally {
      await app.stop();
      await fake.close();
    }
  });

  test("AIチャット：生成中に「停止」すると、中止として表示される", async () => {
    test.setTimeout(240_000);
    const fake = await startFakeOllama(Array.from({ length: 40 }, () => "あ"), 300);

    const app = await launchApp(dataDir);
    try {
      const { page } = app;
      await createWorkWithScene(page, "AI中止のテスト");
      await connectFakeAi(page, fake.url);
      await askAi(page, "長めに答えて");

      const conversation = page.getByRole("region", { name: "会話" });
      await expect(conversation).toContainText("あ"); // 最初のトークンが届いた
      await page.getByRole("button", { name: "停止", exact: true }).click();

      await expect(conversation).toContainText("（中止しました）");
      await expect(page.getByRole("button", { name: "送信", exact: true })).toBeVisible();
    } finally {
      await app.stop();
      await fake.close();
    }
  });

  test("Ollamaに接続できなくても、本文の執筆と保存は通常どおり使える", async () => {
    test.setTimeout(240_000);
    // 何も待ち受けていないポートを接続先にする
    const deadPort = await freePort();
    const text = "Ollamaが無くても書ける。";

    const app = await launchApp(dataDir);
    try {
      const { page } = app;
      await createWorkWithScene(page, "AIなしのテスト");

      const openPanel = page.getByRole("button", { name: "右パネルを開く" });
      if (await openPanel.isVisible()) await openPanel.click();
      await page.getByRole("tab", { name: "AI", exact: true }).click();
      await page.getByRole("button", { name: "設定", exact: true }).click();
      await page.getByLabel("Ollamaの接続先").fill(`http://127.0.0.1:${deadPort}`);
      await page.getByRole("button", { name: "設定を保存" }).click();
      await page.getByRole("button", { name: "再確認", exact: true }).click();
      await expect(page.getByText("Ollamaに接続できません", { exact: false }).first()).toBeVisible();

      await typeText(page, text);
      await waitSaved(page);
      await expect(page.locator(".comet-prose")).toContainText(text);
    } finally {
      await app.stop();
    }
  });

  test("確認ダイアログ（plugin-dialog の ask）が、アプリの権限設定で拒否されない", async () => {
    test.setTimeout(120_000);
    // スタブを使わず、本物の invoke で `plugin:dialog|message`（ask が内部で呼ぶコマンド）を呼ぶ。
    // 許可されていれば、OSのダイアログが開いて応答を待つ（＝3秒たっても結果が返らない）。
    // 許可されていなければ、すぐに "not allowed" で拒否される。開いたダイアログは、アプリを終了するときに閉じる。
    const app = await launchApp(dataDir);
    try {
      const outcome = await app.page.evaluate(async () => {
        type Invoke = (cmd: string, args?: unknown) => Promise<unknown>;
        const internals = (window as unknown as { __TAURI_INTERNALS__: { invoke: Invoke } }).__TAURI_INTERNALS__;
        const pending = internals
          .invoke("plugin:dialog|message", {
            message: "権限の確認（テスト用・閉じてください）",
            title: "Comet",
            kind: "warning",
            buttons: { OkCancelCustom: ["はい", "いいえ"] },
          })
          .then(
            () => "answered",
            (e: unknown) => `rejected: ${String(e)}`,
          );
        const timeout = new Promise<string>((resolveTimeout) => setTimeout(() => resolveTimeout("open"), 3000));
        return Promise.race([pending, timeout]);
      });
      expect(outcome, "確認ダイアログが開いた状態（open）になる：capabilities に dialog:allow-message が必要かもしれません").toBe("open");
    } finally {
      await app.stop();
    }
  });
});
