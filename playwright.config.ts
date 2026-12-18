import { defineConfig } from "@playwright/test";

/**
 * E2Eテスト（本物のCometを起動して操作する）。Windows（WebView2）のみ。
 * 事前に `npm run e2e:build` でデバッグ版を作り、`npm run e2e` で実行する。
 * ブラウザは使わず、起動したCometのWebViewにCDPでつなぐ（e2e/smoke.spec.ts を参照）。
 */
export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.spec.ts",
  timeout: 120_000,
  expect: { timeout: 15_000 },
  // アプリは1つずつ起動する（データフォルダとポートを分けているが、画面の負荷を避ける）
  workers: 1,
  fullyParallel: false,
  retries: 0,
  reporter: [["list"]],
});
