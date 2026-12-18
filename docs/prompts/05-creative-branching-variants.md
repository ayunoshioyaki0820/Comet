あなたはローカルファーストの創作支援デスクトップアプリ「COMET」の開発を担当するシニアエンジニアです。
このセッションでは、仕様書の差別化機能である **「Creative Branching（創作分岐機能）」の初期実用版を、データ整合性が破綻しない「シーン単位の別案（Variant）管理」として実装** してください。

---

## 1. COMET の基本思想・アーキテクチャ前提（厳守）

- **基本思想**:
  - 複数の創作上の選択肢を、元の状態を失わずに試せるようにする（失敗を恐れず実験できる環境）。
  - 一つの案を採用しても、他の案が自動的に消えることはない。
  - ローカルファースト。AI未接続でも完全に動作すること。
- **技術構成**:
  - フロントエンド: React 19 + TypeScript + Vite + Tailwind CSS + Zustand + Tiptap（表示と状態管理のみ。DB・AIへ直接アクセスしない）
  - バックエンド: Tauri 2 + Rust + SQLite（`rusqlite` bundled）
- **DB・マイグレーション規約**:
  - `src-tauri/migrations/` の既存ファイルは編集せず、末尾に連番SQLを追加し `src-tauri/src/db/migrations.rs` に登録する。
  - `(id, project_id)` 複合外部キーによる作品間参照防止ルールを守る。

---

## 2. 設計上のスコープ方針（重要）

プロジェクト全体（章・シーン構成・WORLD設定・関係グラフ）を丸ごとGit的にブランチ／マージする方式は、外部キー整合性とマージ競合UIが極端に複雑化し破綻リスクが高いため、本セッションでは実装しません。  
代わりに仕様書第4.2章の具体例（「あるシーンについて、展開A・B・Cを作って比較し、1つを採用しても他案が消えず、過去状態も復元できる」）を最も安全かつ実用的に満たす **「シーン単位の別案（`scene_variants`）」モデル** として実装してください。

---

## 3. 事前調査対象（実装前に必ず確認すること）

実装前に以下のファイルを読み込み、既存のシーン・Tiptapエディタ・比較UI・履歴保護のパターンを把握してください。

- `src-tauri/src/db/migrations.rs`
- `src-tauri/migrations/0002_knowledge_core.sql`
- `src-tauri/migrations/0005_scene_snapshots.sql`
- `src-tauri/src/knowledge/scene.rs`
- `src-tauri/src/knowledge/scene_history.rs`
- `src-tauri/src/commands/scenes.rs`
- `src/types/knowledge.ts`
- `src/stores/storyStore.ts`
- `src/features/story/SceneEditor.tsx`
- `src/features/story/RightPanel.tsx`
- `src/features/lab/CompareView.tsx`
- `src/features/history/SnapshotViewer.tsx`

---

## 4. 実装要件

### 4.1. DBスキーマ・マイグレーション
- 新規マイグレーション SQL を末尾に追加し、`scene_variants` テーブルを作成する。
  - 推奨カラム：`id`, `project_id`, `scene_id`, `title`（案の名前：例「案A：告白する」）, `content`（Tiptap JSON）, `content_text`（プレーンテキスト）, `char_count`, `created_at`, `updated_at`
  - 制約：`(scene_id, project_id)` の複合外部キー（`ON DELETE CASCADE`）、適切なインデックス、空タイトル禁止 `CHECK`。
  - **注意**: `search_index`（FTS5）は正本である `scenes` のみを対象とし、未採用の別案で本編検索を汚さないこと。

### 4.2. Rust バックエンド
- `src-tauri/src/knowledge/`（例：`scene_variant.rs`）と `commands/` に以下を実装する：
  1. **別案の作成**: 指定シーンの現在の正本本文（または既存の別案）を複製して、名前付きの別案を作成する。
  2. **別案の一覧取得・単体取得・名称変更・本文保存・削除**: 別案の編集保存は正本（`scenes`）を一切変更しないこと。
  3. **別案の「本編（正本）へ採用（昇格）」**:
     - 単一トランザクションで以下を安全に行う：
       1. 採用する直前の現在の正本（`scenes`）の内容を、**`scene_snapshots`（`before_restore` 相当）として必ず保存**し、かつ（またはオプションで）「採用前の本編」という別案としても残せるようにして、元の状態・不採用の他案どちらも消えないことを保証する。
       2. 選択した別案の `content` / `content_text` を `scenes` へ反映する。

### 4.3. フロントエンドUI（STORY 統合）
- STORY画面のシーン操作周辺（エディタ上部バーまたは右パネル等）から、現在のシーンに紐づく別案を迷わず操作できるようにする：
  - 現在編集中なのが「正本（本編）」なのか「別案（例：案A）」なのかを明確に表示し、誤って別案を書いているつもりで正本を書き換える事故を防ぐ。
  - **比較ビュー**: 正本と別案、または別案同士を並べて読み比べられるモーダル／ビュー（`CompareView.tsx` や `SnapshotViewer.tsx` のUIパターンに合わせる）と、そこから「この案を本編に採用」できる確認付きボタンを用意する。

---

## 5. スコープ外（このセッションではやらないこと）

- プロジェクト全体のブランチ機能、複数シーンを跨ぐブランチ、自動テキスト3-wayマージ。
- LAB（`ideas`）のデータ構造変更。

---

## 6. テストと完了条件

1. Rust 単体テスト：
   - マイグレーションテスト
   - 別案のCRUD、正本との独立性（別案編集で `scenes` が変わらないこと）
   - 正本への採用時、採用前正本が履歴（および他別案）として失われないこと、別プロジェクトのシーンを参照できないこと
2. フロントエンドテスト：
   - 正本／別案の切替状態管理、比較・採用操作周りのテスト
3. 最終確認として以下をすべて実行し、全件パスを確認すること：
   - `npm run typecheck`
   - `npm test`
   - `cargo test --manifest-path src-tauri/Cargo.toml`
