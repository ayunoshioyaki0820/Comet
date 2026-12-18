/**
 * 開発者向け機能（判定エンジンの診断・精度テスト）を表示するかの設定。
 * 画面の表示設定であって作品のデータではないので、DBではなくブラウザ側（localStorage）に保存する。
 * 保存先が使えない環境でも、エラーにはせず「表示しない」のままにする。
 */

const KEY = "comet.devToolsVisible";

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** 保存された設定を読む。何も保存されていない・読めないときは false（表示しない）。 */
export function loadDevToolsVisible(storage: StorageLike | null = defaultStorage()): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

/** 設定を保存する。false のときは保存を消す（初期状態に戻す）。保存できなくても例外にしない。 */
export function saveDevToolsVisible(visible: boolean, storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return;
  try {
    if (visible) storage.setItem(KEY, "1");
    else storage.removeItem(KEY);
  } catch {
    // 保存できない環境では、今回の起動中だけ有効になる
  }
}
