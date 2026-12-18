//! AI層。
//!
//! - `types`    … 特定のAI実行環境に依存しない型
//! - `ollama`   … Ollama固有の通信（ここだけが Ollama のURL・JSONの形を知っている）
//! - `openai`   … OpenAI互換API固有の通信（OpenAI・OpenRouter・LM Studio など。ここだけがその形を知っている）
//! - `provider` … 接続先の種類（Ollama / OpenAI互換）を切り替える層。チャットと展開はここを通す
//! - `secrets`  … APIキーの保存（DBとは別ファイル。バックアップに混ざらないように）
//! - `settings` … 接続先の種類・接続先・モデル・コンテキスト長・外部送信の同意の設定
//! - `context`  … Context Builder（質問に必要な作品情報を集める）
//! - `decision` … Decision Engine（高速な判定。確率・構造化出力を使う）
//! - `prompt`   … AIへ渡すメッセージの組み立て
//! - `runs`     … AI実行履歴
//! - `chat`     … チャット1回分の処理の流れ
//! - `expand`   … アイデアのAI展開（LAB。複数の候補を生成する。保存はしない）
//!
//! AIの出力は画面に表示して履歴に残すだけで、作品データを書き換えることはない。

pub mod chat;
pub mod context;
pub mod decision;
pub mod expand;
pub mod ollama;
pub mod openai;
pub mod prompt;
pub mod provider;
pub mod runs;
pub mod secrets;
pub mod settings;
pub mod types;
