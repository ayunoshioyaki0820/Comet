/**
 * Reactコンポーネントのテスト用の小さな道具。jsdom 環境（テストファイルの先頭に
 * `// @vitest-environment jsdom` を書く）で使う。追加の依存は jsdom だけにするため、
 * Testing Library は使わず、React の `act` と DOM を直接扱う。
 */
import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";

// React に「テスト中（act で更新を待てる）」と伝える
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const unmounts: Array<() => void> = [];

export interface Rendered {
  container: HTMLElement;
  unmount: () => void;
}

/** コンポーネントを画面（jsdom）に描画する。後始末は `cleanup()` で行う。 */
export async function render(ui: ReactElement): Promise<Rendered> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(ui);
  });
  let done = false;
  const unmount = () => {
    if (done) return;
    done = true;
    act(() => root.unmount());
    container.remove();
  };
  unmounts.push(unmount);
  return { container, unmount };
}

/** 描画したものをすべて片付ける。各テストの afterEach で呼ぶ。 */
export function cleanup(): void {
  while (unmounts.length > 0) unmounts.pop()?.();
}

/** 非同期の処理（モックのPromise・ストアの更新）が落ち着くまで待つ。 */
export async function settle(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    });
  }
}

export async function click(element: Element | null | undefined): Promise<void> {
  if (!element) throw new Error("クリックする要素が見つかりません");
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

/** 選択肢（<select>）を選ぶ。 */
export async function selectOption(element: HTMLSelectElement | null | undefined, value: string): Promise<void> {
  if (!element) throw new Error("選ぶ要素が見つかりません");
  await act(async () => {
    element.value = value;
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

export async function pressKey(key: string): Promise<void> {
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}

/** 表示文字に text を含むボタンを探す（最初の1つ）。 */
export function buttonByText(container: HTMLElement, text: string): HTMLButtonElement | undefined {
  return buttonsByText(container, text)[0];
}

export function buttonsByText(container: HTMLElement, text: string): HTMLButtonElement[] {
  return Array.from(container.querySelectorAll("button")).filter((b) => b.textContent?.includes(text));
}
