あなたはローカルファーストの創作支援デスクトップアプリ「COMET」の開発を担当するシニアエンジニアです。
このセッションでは、**AIの Context Builder が「どの情報を渡し、どの情報を予算・上限の都合で省略したか」をユーザーに透明に伝える機能（Context Inspector 強化）** を実装してください。

---

## 1. COMET の基本思想・アーキテクチャ前提（厳守）

- **基本思想**:
  - 主役はAIではなく創作者。AIの提案・回答はユーザーが判断して採用する。
  - AIの不確実性や前提の不足を隠さない。どの情報をもとに回答し、何が文脈から漏れたかを明示する。
- **技術構成**:
  - フロントエンド: React 19 + TypeScript + Vite + Tailwind CSS + Zustand
  - バックエンド: Tauri 2 + Rust + SQLite（`rusqlite` bundled）

---

## 2. 背景と解決したい課題

- 現在 `src-tauri/src/ai/context.rs` は `budget_chars` の範囲内で優先順位に従って文脈を組み立て、`BuiltContext { text, sources, truncated, chars }` を返しています。
- また、`src/features/ai/AiPanel.tsx` の `SourceList` では `参照した情報（N件）` と `truncated` のときに「一部は文字数の都合で省略」とだけ表示しています。
- しかし、**「具体的にどの関連シーンやどの人物設定が省略されたのか」「文脈文字数予算をどれだけ使ったのか」** がユーザーに見えないため、「AIがその設定を知っている前提」で会話を続けてしまい、誤解や手戻りが起きるリスクがあります。

---

## 3. 事前調査対象（実装前に必ず確認すること）

実装前に以下のファイルを読み込み、既存の型定義・DB保存形式・UI実装を把握してください。

- `src-tauri/migrations/0003_ai.sql`
- `src-tauri/src/ai/types.rs`
- `src-tauri/src/ai/context.rs`
- `src-tauri/src/ai/chat.rs`
- `src-tauri/src/ai/runs.rs`
- `src-tauri/src/commands/ai.rs`
- `src/types/ai.ts`
- `src/stores/aiStore.ts`
- `src/features/ai/AiPanel.tsx`

---

## 4. 実装要件

### 4.1. Context Builder の省略情報・内訳追跡（Rust側）
- `src-tauri/src/ai/context.rs` の `Builder` / `BuiltContext` を拡張し、以下を追跡して返却できるようにする：
  1. **省略・切り詰め情報**:
     - `MIN_PARTIAL_CHARS` 未満で丸ごと入れられなかった項目、および `MAX_SELECTED_ENTITIES` / `MAX_RELATIONS` / `MAX_RELATED_SCENES` / `MAX_OUTLINE_LINES` の上限に達して落とされた項目を、省略された項目リスト（例：`omitted_sources` 相当：種類・ID・タイトル・省略理由など）として記録する。
     - 途中まで入れて切り詰められた項目がある場合も、それが一部省略（truncated）であることが分かるようにする。
  2. **文脈予算メタ情報**:
     - 使用文字数（`chars`）だけでなく上限予算（`budget_chars`）もフロントエンドで参照できるようにする（または適切なメタ構造体を返す）。
- **後方互換性**:
  - `ai_runs` の過去データ（`runs.rs` で保存・読み込みしているJSON等）のデシリアライズが古いデータで失敗しないよう、`#[serde(default)]` 等で安全に後方互換を保つこと。

### 4.2. AIパネルの可視化強化（React側）
- `src/features/ai/AiPanel.tsx`（`SourceList` および `AiHistory` 等）を拡張し、既存の折りたたみUI（`<details>` 等）の中で以下を確認できるようにする：
  - **参照した情報**: 従来通りクリックで該当のシーン・人物設定へ移動できる（`openScene` / `openEntity`）。一部切り詰められた場合はその旨のバッジや注記を表示する。
  - **予算・上限で省略された情報**: 省略件数がある場合、どのシーンや設定が文脈に入らなかったかを一覧表示し、こちらも `scene` / `entity` ならクリックで開けるようにする（「この設定を含めて聞き直したい」ときにユーザーがすぐ気づけるようにする）。
  - **文脈使用量**: 使用文字数 / 上限文字数（例：`4,200 / 6,000 文字` 等）を控えめに表示する。

---

## 5. スコープ外（このセッションではやらないこと）

- **DBマイグレーションの追加は行わない**（既存のテーブル構造・JSON互換の範囲で設計すること。やむを得ず必要な場合は根拠を明示）。
- AIの回答生成プロンプト自体の大幅改変や、AIによる自動編集機能は追加しない。
- チャット欄の常時表示面積を増やしすぎて、執筆・対話の視認性を悪化させないこと（詳細は折りたたみ内に収める）。

---

## 6. テストと完了条件

1. Rust 単体テスト：
   - `budget_chars` が小さいケースで `omitted_sources` 等に漏れた項目と理由が正しく記録されること。
   - 上限件数（例：`MAX_RELATED_SCENES` 等）を超えた分も追跡されること。
   - 過去の `ai_runs` JSON（新フィールドなし）を読み込んでもエラーにならない後方互換テスト。
2. フロントエンドテスト：
   - 省略情報がある場合／ない場合の表示、および型チェックが通ること。
3. 最終確認として以下をすべて実行し、全件パスを確認すること：
   - `npm run typecheck`
   - `npm test`
   - `cargo test --manifest-path src-tauri/Cargo.toml`
