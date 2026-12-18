//! セキュリティ設定（CSP・権限）が緩まないことを確認するテスト。
//! 設定ファイルをそのまま読み込んで検査する。意図して変えるときは、このテストも合わせて更新する。

use serde_json::Value;

const TAURI_CONF: &str = include_str!("../tauri.conf.json");
const CAPABILITY: &str = include_str!("../capabilities/default.json");
const PACKAGE_JSON: &str = include_str!("../../package.json");
const TAURI_WINDOWS_CONF: &str = include_str!("../tauri.windows.conf.json");

/// 使ってよい権限。ウィンドウ・ダイアログ・イベントのうち、実際に使うものだけ。
const ALLOWED_PERMISSIONS: &[&str] = &[
    "core:event:allow-listen",
    "core:event:allow-unlisten",
    "core:window:allow-destroy",
    // カスタムタイトルバー（src/app/WindowControls.tsx）の操作と、ドラッグ移動・ダブルクリックでの最大化
    "core:window:allow-minimize",
    "core:window:allow-toggle-maximize",
    "core:window:allow-internal-toggle-maximize",
    "core:window:allow-is-maximized",
    "core:window:allow-close",
    "core:window:allow-start-dragging",
    // 集中モードの全画面表示（src/app/useFocusFullscreen.ts）
    "core:window:allow-set-fullscreen",
    "core:window:allow-is-fullscreen",
    "core:window:allow-maximize",
    "core:window:allow-unmaximize",
    "dialog:allow-open",
    "dialog:allow-save",
    "dialog:allow-ask",
    // plugin-dialog の ask() は、内部で `message` コマンドを呼ぶ（ボタンのラベルで判定する）。確認ダイアログに必要。
    "dialog:allow-message",
];

/// CSPで許す、外部（http / ws）の接続先。本番はIPCだけ。開発用はViteの開発サーバーも。
const PROD_REMOTE_SOURCES: &[&str] = &["http://ipc.localhost"];
const DEV_REMOTE_SOURCES: &[&str] = &["http://ipc.localhost", "ws://localhost:1420", "http://localhost:1420"];

fn conf() -> Value {
    serde_json::from_str(TAURI_CONF).expect("tauri.conf.json はJSONとして読める")
}

fn security_string(key: &str) -> String {
    conf()["app"]["security"][key]
        .as_str()
        .unwrap_or_else(|| panic!("app.security.{key} は文字列で設定されている（null や未設定ではない）"))
        .to_string()
}

/// ディレクティブ（例：script-src）の値を並べたもの。
fn directive(csp: &str, name: &str) -> Vec<String> {
    csp.split(';')
        .map(str::trim)
        .find_map(|d| {
            let mut parts = d.split_whitespace();
            (parts.next() == Some(name)).then(|| parts.map(str::to_string).collect())
        })
        .unwrap_or_default()
}

fn all_tokens(csp: &str) -> Vec<&str> {
    csp.split(|c: char| c == ';' || c.is_whitespace())
        .filter(|t| !t.is_empty())
        .collect()
}

fn remote_sources(csp: &str) -> Vec<&str> {
    all_tokens(csp)
        .into_iter()
        .filter(|t| ["http:", "https:", "ws:", "wss:"].iter().any(|p| t.starts_with(p)))
        .collect()
}

fn assert_common_restrictions(csp: &str, allowed_remote: &[&str]) {
    assert!(directive(csp, "default-src").contains(&"'self'".to_string()), "default-src は 'self'");
    assert_eq!(directive(csp, "object-src"), ["'none'"], "object-src は 'none'");
    assert_eq!(directive(csp, "base-uri"), ["'none'"], "base-uri は 'none'");
    assert_eq!(directive(csp, "frame-ancestors"), ["'none'"], "frame-ancestors は 'none'");
    assert!(!csp.contains("unsafe-eval"), "unsafe-eval は使わない");
    assert!(!all_tokens(csp).contains(&"*"), "ワイルドカード（*）は使わない");
    for source in remote_sources(csp) {
        assert!(allowed_remote.contains(&source), "許可していない接続先: {source}");
    }
}

#[test]
fn production_csp_is_set_and_restrictive() {
    let csp = security_string("csp");
    assert_common_restrictions(&csp, PROD_REMOTE_SOURCES);
    assert_eq!(directive(&csp, "script-src"), ["'self'"], "本番のスクリプトは自分自身のファイルだけ");
    assert!(directive(&csp, "connect-src").contains(&"ipc:".to_string()), "Tauri の IPC は許可する");
}

#[test]
fn dev_csp_only_adds_the_dev_server_and_inline_scripts() {
    let csp = security_string("devCsp");
    assert_common_restrictions(&csp, DEV_REMOTE_SOURCES);
}

#[test]
fn inline_styles_stay_allowed_without_tauri_adding_a_nonce() {
    // style-src の 'unsafe-inline' は、Tauri が nonce を足すと無効になる。足さない設定とセットで保つ。
    let csp = security_string("csp");
    let style = directive(&csp, "style-src");
    assert!(style.contains(&"'unsafe-inline'".to_string()), "Tiptap が <style> を差し込むために必要");

    let disabled = conf()["app"]["security"]["dangerousDisableAssetCspModification"].clone();
    let list: Vec<&str> = disabled.as_array().map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
    assert!(list.contains(&"style-src"), "style-src への nonce 追加を止めている");
}

#[test]
fn no_global_tauri_object_and_no_remote_ipc() {
    let conf = conf();
    let app = &conf["app"];
    assert!(
        app["withGlobalTauri"].is_null() || app["withGlobalTauri"] == Value::Bool(false),
        "window.__TAURI__ を公開しない"
    );
    assert!(app["security"]["dangerousRemoteDomainIpcAccess"].is_null(), "外部ドメインにIPCを許可しない");
}

#[test]
fn capabilities_stay_within_the_allowlist() {
    let capability: Value = serde_json::from_str(CAPABILITY).expect("capabilities/default.json はJSONとして読める");

    let windows: Vec<&str> = capability["windows"]
        .as_array()
        .expect("windows がある")
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert_eq!(windows, ["main"], "対象はメインウィンドウだけ");

    let permissions: Vec<&str> = capability["permissions"]
        .as_array()
        .expect("permissions がある")
        .iter()
        .map(|p| p.as_str().expect("権限は文字列"))
        .collect();
    assert!(!permissions.is_empty());
    for permission in permissions {
        assert!(!permission.ends_with(":default"), "{permission}: 広い権限（:default）は使わない");
        assert!(
            ALLOWED_PERMISSIONS.contains(&permission),
            "{permission}: 許可リストにない。必要なら config_tests.rs の ALLOWED_PERMISSIONS に理由つきで追加する"
        );
    }
}

/// Windows用の設定は配列ごと置き換わるので、本体の設定とずれないことを確認する。
#[test]
fn windows_override_only_removes_the_native_decorations() {
    let windows: Value = serde_json::from_str(TAURI_WINDOWS_CONF).expect("tauri.windows.conf.json はJSONとして読める");
    let mut expected = conf()["app"]["windows"].clone();
    expected[0]["decorations"] = Value::Bool(false);
    assert_eq!(windows["app"]["windows"], expected, "tauri.conf.json の windows を変えたら、こちらも揃える");
}

#[test]
fn versions_match_across_package_json_cargo_and_tauri_conf() {
    let package: Value = serde_json::from_str(PACKAGE_JSON).expect("package.json はJSONとして読める");
    let cargo = env!("CARGO_PKG_VERSION");
    assert_eq!(
        package["version"].as_str(),
        Some(cargo),
        "package.json と Cargo.toml のバージョンが違う（リリース時は3か所を揃える）"
    );
    assert_eq!(
        conf()["version"].as_str(),
        Some(cargo),
        "tauri.conf.json と Cargo.toml のバージョンが違う（リリース時は3か所を揃える）"
    );
}

#[test]
fn bundle_metadata_is_filled_in_and_installs_per_user() {
    let conf = conf();
    let bundle = &conf["bundle"];
    for key in ["publisher", "copyright", "category", "shortDescription", "longDescription"] {
        assert!(
            bundle[key].as_str().map(|s| !s.trim().is_empty()).unwrap_or(false),
            "bundle.{key} が設定されている"
        );
    }
    assert_eq!(
        bundle["windows"]["nsis"]["installMode"].as_str(),
        Some("currentUser"),
        "管理者権限なしでインストールできる"
    );
}
