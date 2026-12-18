あなたはローカルファーストの創作支援デスクトップアプリ「COMET」の開発を担当するシニアエンジニアです。
このセッションでは、COMET最大の差別化機能である **「Story Change Engine（変更影響分析エンジン）」を「2段階・オンデマンド型」として設計・実装** してください。

※本タスクは範囲が大きいため、実装を始める前に**まず現状コードの調査と設計方針（データ構造・2段階パイプライン・UI導線・DB変更の有無）を整理し、実装に無理がない形で進めてください。**

---

## 1. COMET の基本思想・仕様要件（厳守）

- **基本思想**:
  - 主役はAIではなく創作者。AIがユーザーの文章や設定を勝手に変更してはならない。
  - ローカルファースト。AIを利用しなくても基本機能・検索が使え、外部API送信前には同意（`remote_consent`）が必須。
- **Story Change Engine の必須要件**:
  1. ユーザーが既存の設定（例：主人公の出身地、キャラAとの関係、施設の設定など）を変更した際、影響を受ける可能性がある情報（他設定・関係・シーン）を特定し、変更・確認が必要な理由とともに提示する。
  2. **ユーザーの承認なしに情報を変更しない。**
  3. 提案ごとに**根拠**を提示する。
  4. **「確定した矛盾（または高確率の矛盾）」と「可能性にすぎない問題・要確認事項」を区別**し、不確実なAI判断を事実として扱わない。
  5. **承認済みの変更も取り消せるようにする**（既存の `before_restore` スナップショット等と連携）。

---

## 2. 設計上の重要方針（誤検出・コスト対策）

作品全体の本文を毎回すべてLLMに読み込ませる設計は、処理時間・API料金・偽陽性（アラート疲労）の観点で現実的ではありません。  
以下の **2段階・オンデマンド型パイプライン** として設計してください：

1. **第1段階：決定論的スキャン（Rust・オフライン動作・0円）**
   - 設定（Entity や Relation）の「変更前の内容／変更後の内容」を比較し、キーとなる語句（変更前後の名前・別名・概要/属性の差分語句）および `scene_entities`・`relations`・FTS5（`search_index`）を使って、影響がありそうな候補（シーン抜粋・関係・他Entity）を高速に抽出する。
   - **この段階の結果だけでも「影響候補一覧とヒット根拠」としてユーザーに提示でき、AI未接続でも使えること。**
2. **第2段階：対象絞り込み型 AI 意味分析（任意・オンデマンド実行）**
   - 第1段階で抽出した候補のうち、ユーザーが選択したもの（または件数上限内）に対してのみ、`Provider`（`OllamaProvider` / `OpenAiProvider` 共通抽象）経由で変更前後の差分とシーン抜粋を渡し、「矛盾の可能性」「修正検討理由」「確信区分（不確実性の明示）」を構造化出力で分析する。

---

## 3. 事前調査対象（実装前に必ず確認すること）

- `src-tauri/migrations/0002_knowledge_core.sql`
- `src-tauri/migrations/0005_scene_snapshots.sql`
- `src-tauri/migrations/0006_entity_snapshots.sql`
- `src-tauri/src/knowledge/entity.rs`（別名機能がある場合はそれも考慮）
- `src-tauri/src/knowledge/entity_history.rs`
- `src-tauri/src/knowledge/relation.rs`
- `src-tauri/src/knowledge/scene.rs`
- `src-tauri/src/knowledge/scene_entity.rs`
- `src-tauri/src/knowledge/scene_history.rs`
- `src-tauri/src/knowledge/search.rs`
- `src-tauri/src/ai/provider.rs`
- `src-tauri/src/ai/prompt.rs`
- `src-tauri/src/ai/context.rs`
- `src/features/world/EntityEditor.tsx`
- `src/features/ai/ApplyAnswer.tsx` / `DraftReview.tsx`（既存のAI提案適用UIがあれば参考にする）

---

## 4. 実装要件

1. **変更前後の比較基準の確保**:
   - Entity を編集・保存した直後、または直近の `entity_snapshots`（あるいは編集セッション上の変更前状態）と比較して「何が変わったか」を扱えるようにする。
2. **第1段階コマンド（決定論的影響検索）**:
   - 対象Entity（および変更前テキスト／変更後テキスト）を受け取り、関連シーン・関連Entity・Relation を「一致理由（直接紐付け / FTS5キーワード一致 / 関係接続）」付きで返す Rust モジュール・コマンドを実装する。
3. **第2段階コマンド（AI影響分析）**:
   - 選択した候補シーン・設定に対して `Provider` 経由で分析を実行し、「要確認レベル（例：`likely_conflict` / `needs_review` / `low_relevance` 等）」「理由」「根拠箇所」「修正方針の提案（参考案）」を返す。
   - AIの出力がJSONパースに失敗した場合でも安全にエラーまたは生テキストフォールバックを返し、パニック・無言失敗させないこと。
4. **UI・承認・取り消し導線**:
   - WORLD の Entity 編集画面（`EntityEditor.tsx` 等）から「変更の影響を確認」ボタンで結果パネル／モーダルを開けるようにする。
   - ユーザーは一覧から該当シーンへ直接ジャンプして編集できるほか、もし「このシーンの本文／メモへ反映する」操作を提供する場合は、**必ずプレビュー確認＋ユーザー承認** を経て、更新直前に `scene_snapshots`（`before_restore` 相当）へ退避して取り消し可能にすること。

---

## 5. スコープ外（このセッションではやらないこと）

- 文字入力や保存のたびに裏で自動的にAI分析を走らせる常時監視機能（コスト・集中阻害を防ぐため禁止）。
- 作品全体の自動一括書き換え。
- `DecisionEngine` 用の Ollama 固有 `logprobs` へ依存させること（OpenAI互換APIでも動く汎用 `Provider` を使うこと）。

---

## 6. テストと完了条件

1. Rust 単体テスト：
   - 第1段階の影響抽出が `scene_entities`・`relations`・FTS5（旧設定語の検索含む）で正しく候補と根拠を返し、他作品のデータを混ぜないこと。
   - 第2段階のAIレスポンスパーサ（正常JSON・不正JSON・空結果）および承認反映時の事前スナップショット保存のテスト。
   - DBマイグレーションを追加した場合は `migrations.rs` 規約に従いテストを通すこと。
2. フロントエンドテスト：
   - 影響分析UIの状態遷移（決定論結果表示 → AI分析実行 → エラー/承認/取り消し）に関するテスト。
3. 最終確認として以下をすべて実行し、全件パスを確認すること：
   - `npm run typecheck`
   - `npm test`
   - `cargo test --manifest-path src-tauri/Cargo.toml`
