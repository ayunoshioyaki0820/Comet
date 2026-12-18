# Comet

物語を、考えるところから完成させるまで。

ローカルファーストの統合型クリエイティブワークスペース（Tauri 2 + React + TypeScript + SQLite）。

## 開発

```powershell
npm install
cargo tauri icon app-icon.svg   # 初回のみ。src-tauri/icons を生成
npm test                        # フロントエンドのテスト
cargo test --manifest-path src-tauri/Cargo.toml   # Rust側のテスト
cargo tauri dev                 # 起動
```

## 構成

- `src/` … React（表示と操作のみ。DB・AIへ直接アクセスしない）
  - `app/` … アプリ全体の3カラムレイアウト
  - `components/` … 共通UI（`ui/`：Button・Menu・EmptyState・アイコン、`layout/`：サイドバーのリサイズ境界線）。色・文字サイズなどのDesign Tokensと共通スタイルは `index.css`
  - `lib/layout.ts` … サイドバー幅・開閉・本文幅・書体の設定（範囲の制限・保存・復元。画面非依存でテスト可能）
  - `features/story/` … STORYワークスペース（作品・章・シーン一覧、エディタ、右パネル）
  - `lib/editor/` … 自動保存・Markdown変換・文字数（画面非依存でテスト可能）
  - `stores/` … Zustand
- `src-tauri/src/knowledge/` … Creative Knowledge Core（作品データ）
- `src-tauri/src/db/` … SQLite接続・マイグレーション
- `src-tauri/src/ai/` … AI層（Ollama通信・Context Builder・実行履歴。Ollama固有の処理は `ollama.rs` に集約）
- `src-tauri/src/commands/` … フロントエンドへ公開するコマンド
- `src-tauri/migrations/` … マイグレーションSQL（追記のみ。既存ファイルは編集しない）

データベースは OS のアプリデータフォルダ内の `comet.db` に保存されます。

## 自動テスト

| コマンド | 内容 |
| --- | --- |
| `npm run typecheck` | TypeScriptの型チェック |
| `npm test` | フロントのロジック・ Reactコンポーネントのテスト（Vitest。コンポーネントは jsdom） |
| `cargo test --manifest-path src-tauri/Cargo.toml` | Rust側（DB・AI通信・バックアップ・設定の検査） |
| `npm run e2e:build` → `npm run e2e` | 本物のCometを起動して操作するE2Eテスト（**Windowsのみ**） |

- E2Eは、デバッグ版（製品版と同じCSP・権限）を `COMET_DATA_DIR`（一時フォルダ）つきで起動し、WebView2のデバッグポートにPlaywrightでつなぎます。本物の作品データには触れません（`COMET_DATA_DIR` は製品版では無視されます）。
- 初回のみ、`npm install -D @playwright/test @types/node jsdom` が必要です。E2Eの型チェックは `npm run typecheck:e2e`。
- E2Eの内容（`e2e/smoke.spec.ts`）：作成→本文→再起動後も残る／バックアップからの復元（予約→再起動→本文が戻り、「復元前」が保管される）／入力直後にウィンドウを閉じても保存される／AIチャット（疑似Ollamaのストリーム表示・停止、AIが本文を書き換えない）／Ollamaに接続できなくても執筆できる。
- OSのダイアログ（確認・保存・開く）は自動操作できないため、E2Eではダイアログの呼び出しだけを差し替えています（それ以外は本物のまま）。AIは、Node の小さな疑似Ollamaサーバーに接続します（本物のOllamaは使いません）。

## データの場所とバックアップ

| OS | データフォルダ |
| --- | --- |
| Windows | `%APPDATA%\dev.comet.app\` |
| macOS | `~/Library/Application Support/dev.comet.app/` |
| Linux | `~/.local/share/dev.comet.app/` |

- 作品のデータは、このフォルダの `comet.db` にあります。`backups/` には自動バックアップが作られます（起動時は24時間に1回・7件、データ形式の更新前・3件、復元前・5件）。
- 画面上部の「データ」から、バックアップの作成（`.cometbak`）と復元ができます。復元は、Cometを終了して次に起動したときに行われ、復元前のデータは自動で保管されます。
- バックアップは暗号化されません。保管場所に注意してください。
- **履歴の容量と整理**：「データ」の下部の「履歴の容量」に、シーン・設定の履歴（自動・手動・復元前）の件数と容量、データファイル全体のサイズが表示されます。古い自動履歴は、期間（30／90／180／365日）を選んで「対象を確認…」で件数と容量を見てから、確認のうえ整理できます。
  - 消えるのは**自動履歴だけ**です。手動の履歴と復元前の履歴は消えません。各シーン・設定の「最新の自動履歴」1件は、古くても残ります。
  - 削除した履歴は元に戻せません。整理の前に、「データ」からバックアップを取っておくと安心です。
  - 整理のあと、データファイルを縮めます（データが大きいと数十秒かかることがあります）。縮小に失敗しても、削除は完了しています。
  - 履歴の自動整理（勝手に消える機能）はありません。整理は、利用者が操作したときだけ行われます。
- **アンインストール**：アンインストーラーに、アプリのデータも削除する選択肢があります（表記は版によって異なります）。オンにすると作品のデータが消えるので、事前にバックアップを取ってください。
- **更新**：新しい版のインストーラーを上から実行すれば、データはそのまま引き継がれます。古い形式のデータは、起動時に自動で最新へ更新されます（更新前の状態は自動で保管されます）。新しい版で作ったデータは、古い版では開けません。

## 配布（インストーラーのビルド）

いずれも署名はしていません。

### Windows

```powershell
npm ci
cargo tauri build --bundles nsis
```

`src-tauri/target/release/bundle/nsis/Comet_<バージョン>_x64-setup.exe` ができます。管理者権限なしで、ユーザー単位にインストールされます。署名がないため、実行時にSmartScreenの警告が出ます（「詳細情報」→「実行」）。

### macOS / Linux

Windows上ではビルドできません。次のどちらかで作ります。

- **GitHub Actions**（`.github/workflows/build.yml`）：Actionsタブの「Run workflow」か、`v*` のタグをpushすると、テストのあとに4種類（Windows、macOS Apple Silicon、macOS Intel、Linux）をビルドして、成果物として保存します。
- **それぞれのPCで**：`npm ci` のあと、macOSは `npx tauri build --target aarch64-apple-darwin`（Intelは `x86_64-apple-darwin`）、Linuxは `npx tauri build` を実行します。Linuxでは事前に、Tauri 2 の依存ライブラリ（`libwebkit2gtk-4.1-dev`、`libayatana-appindicator3-dev`、`librsvg2-dev`、`patchelf` など）が必要です。

macOSの署名なしのアプリは、ダウンロードするとブロックされます。「右クリック → 開く」か、ターミナルで `xattr -cr /Applications/Comet.app` を実行してください。

### リリースの手順

1. バージョンを `package.json` / `src-tauri/Cargo.toml` / `src-tauri/tauri.conf.json` の3か所で揃える（ずれると `cargo test` が失敗します）。
2. `npm run typecheck` / `npm test` / `cargo test --manifest-path src-tauri/Cargo.toml` を通す。
3. ビルドして、インストーラーで新規インストール・上書き更新・アンインストールを試す。
4. 製品版で、AIチャット（ストリーム表示）、保存確認つきの終了、ダイアログ（保存・開く・確認）、データのバックアップと復元を一通り操作する（CSPと権限は、製品版でも確認する）。

製品版のビルドは、`lto` などの最適化を有効にしているため、数分かかります。
