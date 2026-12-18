//! Decision Engine（System 1）。高速な判定・分類・評価を担当する。
//! Generative AI（System 2、`ai::chat`）とは別系統で、判定結果は「提案」として返すだけ。
//! 作品データを直接変更することはない。
//!
//! - `tokens` … トークンの表記ゆれを吸収し、Yes/Noや選択肢の確率にまとめる
//! - `probe`  … モデルが判定に使えるかを実測する技術検証
//! - `capability` … 診断の結果から作る、モデルごとの対応状況の記録（設定テーブルに保存）
//! - `config`  … 判定の閾値（設定として保存・調整できる）
//! - `prompts` … モデルに渡す指示文
//! - `engine`  … 判定エンジン本体（Noul・Choice・Score。方式の選択・確信度の管理・フォールバック）
//! - `eval`    … 判定精度テスト（正解つきのデータで正答率と閾値の目安を測る）

pub mod capability;
pub mod config;
pub mod engine;
pub mod eval;
pub mod probe;
pub mod prompts;
pub mod tokens;
