あなたはローカルファーストの創作支援デスクトップアプリ「COMET」の開発を担当するシニアエンジニアです。
このセッションでは、**HISTORY 機能における「バージョン間の差分（Diff）ハイライト表示」「任意のスナップショット同士の比較」「スナップショット保存効率の点検・改善」** を実装してください。

---

## 1. COMET の基本思想・アーキテクチャ前提（厳守）

- **基本思想**:
  - 創作では試行錯誤・修正・没案が頻繁に起きるため、過去の状態を安心して振り返り・復元できること。
  - 復元操作そのものも `before_restore` によって取り消せる安全性を維持すること。
- **技術構成**:
  - フロントエンド: React 19 + TypeScript + Vite + Tailwind CSS + Zustand
  - バックエンド: Tauri 2 + Rust + SQLite（`rusqlite` bundled）

---

## 2. 背景と解決したい課題

- 現在の `src/features/history/SnapshotViewer.tsx` は、選んだ履歴の本文と現在の本文を2カラムでそのまま表示するだけのため、「長いシーンの中でどこが書き換わったのか」を瞬時に見分けるのが困難です。
- また、現在は「履歴 vs 現在の本文」のみ比較可能であり、「過去の履歴A vs 履歴B」の比較ができません。
- さらに、`src-tauri/src/knowledge/scene_history.rs` のスナップショット保存処理について、重複や無意味な保存・読み込みコストを最小化する余地を点検する必要があります。

---

## 3. 事前調査対象（実装前に必ず確認すること）

実装前に以下のファイルを読み込み、既存の履歴データ構造・比較モーダル・テストを確認してください。

- `src-tauri/migrations/0005_scene_snapshots.sql`
- `src-tauri/migrations/0006_entity_snapshots.sql`
- `src-tauri/src/knowledge/scene_history.rs`
- `src-tauri/src/knowledge/entity_history.rs`
- `src-tauri/src/commands/history.rs`
- `src/types/history.ts`
- `src/stores/historyStore.ts`
- `src/features/history/SnapshotViewer.tsx`
- `src/features/history/EntitySnapshotViewer.tsx`
- `src/features/history/SceneHistoryPanel.tsx`
- `src/features/history/HistoryView.tsx`

---

## 4. 実装要件

### 4.1. 差分（Diff）比較アルゴリズムと表示モード（フロントエンド）
- 既存の軽量なライブラリ有無（`package.json`）を確認し、重い依存を増やさず TypeScript の純粋関数（例：段落／行単位＋必要に応じて文字／トークン単位のLCS差分等）としてテスト可能な Diff ユーティリティを `src/lib/history/` 配下に実装する。
- `SnapshotViewer.tsx` に表示切替（例：「並べて表示」／「差分をハイライト表示」）を追加し、追加箇所・削除箇所を視認しやすいスタイル（`index.css` の Design Tokens に馴染む色・アクセシブルなマークアップ）で表示する。
- 選択中のスナップショットと「現在の本文」だけでなく、**同じシーン内の別のスナップショットを比較対象として切り替えて比較**（履歴A vs 履歴B）できるようにする。
- 余裕があれば `EntitySnapshotViewer.tsx` にも同様の差分表示を適用する（共通Diffコンポーネント／ヘルパーを共有してロジックを重複させないこと）。

### 4.2. スナップショット保存効率の点検・改善（Rust側）
- `src-tauri/src/knowledge/scene_history.rs`（および `entity_history.rs`）を確認し、以下の点を点検・改善する：
  - 自動スナップショット判定において、不要な全量データ比較や同一内容の重複保存が発生するエッジケース（例：空白や末尾状態の違い、復元直後の保存など）がないか確認し改善する。
  - 一覧取得や容量集計クエリで本文（`content` / `content_text`）を不必要にメモリへ読み込んでいないか点検する。

---

## 5. スコープ外（このセッションではやらないこと）

- **DBスキーマの変更（マイグレーション追加）は行わないこと。** 既存の `scene_snapshots` / `entity_snapshots` テーブルで完結させる。
- スナップショットの一部だけの部分復元（ブロック単位マージ等）は行わず、既存の復元安全性（丸ごと復元＋`before_restore` 退避）を保つ。

---

## 6. テストと完了条件

1. フロントエンド単体テスト：
   - Diff ロジック（同一テキスト、追記、削除、置換、空文字、日本語長文・改行を含むケース）の Vitest テスト。
   - `SnapshotViewer` の表示切替・比較対象切替のテスト。
2. Rust 単体テスト：
   - `scene_history` の重複抑止・保持上限・復元時 `before_restore` 維持のテスト。
3. 最終確認として以下をすべて実行し、全件パスを確認すること：
   - `npm run typecheck`
   - `npm test`
   - `cargo test --manifest-path src-tauri/Cargo.toml`
