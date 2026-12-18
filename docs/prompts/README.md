# COMET 改善セッション用プロンプト集

このディレクトリには、COMET の設計レビューをもとに作成した **別セッション実行用の自己完結型プロンプト** をまとめています。  
各 `.md` ファイルは、中身をそのまま新しい AI セッションへ貼り付ける（またはファイルを参照させる）だけで、背景・設計思想・技術制約・調査対象・完了条件まで伝わるように構成しています。

---

## 収録ファイル一覧と実行順序

| ファイル | テーマ | DB変更 | 推奨順・並列実行 |
|---|---|---|---|
| [01-entity-aliases.md](./01-entity-aliases.md) | Entity の別名・呼称（aliases）対応と検索・文脈強化 | あり | **最初（推奨）**。02・04の精度向上の土台 |
| [02-deterministic-checker.md](./02-deterministic-checker.md) | 非AI（決定論的）チェッカーとワンクリック紐付け | なし | 01の後（または他と並列可） |
| [03-context-inspector.md](./03-context-inspector.md) | AI文脈の透明性（省略された情報の可視化） | なし | **他と並列実行可** |
| [04-story-change-engine.md](./04-story-change-engine.md) | Story Change Engine（2段階・オンデマンド型） | 必要時検討 | 01の後（並列時はマイグレーション番号注意） |
| [05-creative-branching-variants.md](./05-creative-branching-variants.md) | Creative Branching 初期版（シーン別案 Variant） | あり | 単独実行推奨（01・04とDB番号が競合するため） |
| [06-history-diff-efficiency.md](./06-history-diff-efficiency.md) | HISTORY改善（差分ハイライト・履歴間比較・保存効率） | なし | **他と並列実行可** |
| [07-ui-ux-export-polish.md](./07-ui-ux-export-polish.md) | 執筆動線の摩擦解消とエクスポート強化（UI見直し） | なし | **最後（01〜06が落ち着いた段階）** |

---

## 並列セッションで進める際の注意点

1. **DBマイグレーション番号の衝突を避ける**
   - `01`・`05`（および設計次第で `04`）は `src-tauri/migrations/` 末尾への SQL 追加と `src-tauri/src/db/migrations.rs` の更新を伴います。
   - **マイグレーションを追加するセッション同士は並列実行せず、1つずつ完了・マージしてから次へ進んでください。**
   - `02`・`03`・`06`・`07` は DB スキーマ変更なしで完結するため、他と並列で進めやすい構成です。

2. **設計確認から入るのが有効なタスク**
   - `04`（Story Change Engine）と `05`（Creative Branching）は変更範囲が大きいため、最初のターンで「現状コードの確認結果と設計案（テーブル・コマンド・UI構成）」を出させて確認してから実装に進めると手戻りを防げます。
