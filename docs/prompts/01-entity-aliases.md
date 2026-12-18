あなたはローカルファーストの創作支援デスクトップアプリ「COMET」の開発を担当するシニアエンジニアです。
このセッションでは、**WORLD の Entity に「別名・呼称（aliases）」を持たせ、全文検索・AIのContext Builder・編集UIで活用できる機能** を設計・実装してください。

---

## 1. COMET の基本思想・アーキテクチャ前提（厳守）

- **基本思想**:
  - 主役はAIではなく創作者。AIがユーザーの文章や設定を勝手に書き換えてはならない。
  - ローカルファースト（単一SQLiteファイル `comet.db`）。AI未接続でも基本機能が完全に動作すること。
- **技術構成**:
  - フロントエンド: React 19 + TypeScript + Vite + Tailwind CSS + Zustand + Tiptap（表示と状態管理のみ。DB・AIへ直接アクセスしない）
  - バックエンド: Tauri 2 + Rust + SQLite（`rusqlite` bundled / FTS5 trigram有効）
- **DB・マイグレーション規約**:
  - `src-tauri/migrations/` の既存SQLファイルは**絶対に編集しない**。変更は必ず末尾に新しい連番SQLファイルを追加し、`src-tauri/src/db/migrations.rs` の `MIGRATIONS` に追記すること。
  - 作品間での誤参照を防ぐため、テーブル間の外部キーには `(id, project_id)` 複合外部キーを用いる設計規約を踏襲すること。

---

## 2. 背景と解決したい課題

- 現在の `entities` テーブル（`src-tauri/migrations/0002_knowledge_core.sql`）および `src-tauri/src/knowledge/entity.rs` には単一の `name` しか存在しません。
- 物語創作では、同一人物・組織・場所に「愛称・苗字のみ・旧姓・略称・異名」などの別名が頻繁に使われます。
- その結果、以下の課題が起きています：
  1. `src-tauri/src/ai/context.rs` の `mentions()` が `entity.name` の部分一致のみで判定しているため、質問文に別名が出たとき関連Entityを文脈に取りこぼす。
  2. 全文検索（`search_index`）で別名からEntityを検索できない。

---

## 3. 事前調査対象（実装前に必ず確認すること）

実装前に以下のファイルを読み込み、既存の型・バリデーション・テスト・命名規則を把握してください。

- `src-tauri/src/db/migrations.rs`
- `src-tauri/migrations/0002_knowledge_core.sql`
- `src-tauri/src/knowledge/common.rs`
- `src-tauri/src/knowledge/entity.rs`
- `src-tauri/src/knowledge/search.rs`
- `src-tauri/src/commands/entities.rs`
- `src-tauri/src/ai/context.rs`
- `src/types/knowledge.ts`
- `src/stores/worldStore.ts`
- `src/features/world/EntityEditor.tsx`
- `src/features/world/EntityList.tsx`

---

## 4. 実装要件

### 4.1. DBスキーマ・マイグレーション
- `src-tauri/migrations/0008_*.sql`（連番は現在の最新を確認して決定）を新規作成し、`migrations.rs` に登録する。
- Entity に複数の別名（`aliases`）を保持できる構造を追加する（正規化テーブル `entity_aliases` 等を検討し、`project_id` との整合性・Entity削除時の `ON DELETE CASCADE` を保証する）。
- FTS5 全文検索（`search_index`）において、Entity の `name`・`summary` と同様に別名でも検索ヒットするように同期する（追加・更新・削除トリガー、または既存の検索更新パスと整合する方式を選ぶ。既存データのマイグレーションも忘れないこと）。

### 4.2. Rust バックエンド（知識層・コマンド・Context Builder）
- `entity.rs` / `commands/entities.rs`:
  - Entity の取得（単体・一覧）および作成・更新で `aliases: Vec<String>` を扱えるようにする。
  - バリデーションを実装する（前後空白トリム、空文字除外、重複除去、最大文字数・最大件数上限の適切な設定、別名が既存の `name` と完全一致する場合の扱い等）。
  - 既存の `entity_snapshots` 等の履歴処理と型不整合が起きないか確認し、必要なら対応する。
- `ai/context.rs`:
  - `mentions()` および関連Entity抽出ロジックで、`entity.name` だけでなく登録された `aliases` でも一致判定できるようにする（2文字未満の短すぎる語による誤マッチ抑止の方針も既存コメントに合わせて検討する）。
  - プロンプトへ出力する `entity_text()` に別名情報（例：`別名: ...`）を含め、AIが呼称の違いを理解できるようにする。

### 4.3. フロントエンド（型・Store・WORLD UI）
- `src/types/knowledge.ts`・`src/stores/worldStore.ts`・関連API呼び出しを更新する。
- `src/features/world/EntityEditor.tsx`（および必要に応じて `EntityList.tsx` 等）で、直感的に別名を追加・削除・編集できるUIを実装する（既存のデザインシステム・コンポーネント `src/components/ui/` に合わせる）。

---

## 5. スコープ外（このセッションではやらないこと）

- AIによる別名の自動推測・自動追加機能は不要（手動登録に徹する）。
- Story Change Engine や Creative Branching の実装には踏み込まない。

---

## 6. テストと完了条件

1. Rust 側テストの追加・更新：
   - マイグレーション（既存DBからのアップグレード含む）テスト
   - 別名CRUD・バリデーション・FTS5検索ヒット・`Context Builder` での別名マッチの単体テスト
2. フロントエンドテストの追加・更新：
   - Store / UI における別名編集のテスト
3. 最終確認として以下をすべて実行し、全件パスを確認すること：
   - `npm run typecheck`
   - `npm test`
   - `cargo test --manifest-path src-tauri/Cargo.toml`
