import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { MoreIcon } from "./icons";

export interface MenuItem {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  /** 削除などの危険な操作。文字を警告色にする。 */
  danger?: boolean;
  /** この項目の前に区切り線を入れる */
  separatorBefore?: boolean;
}

/** メニューと画面の端の間に空ける余白（px）。 */
const EDGE = 8;
/** ボタンとメニューの間（px）。 */
const GAP = 4;

/**
 * 「その他の操作」をまとめるメニュー。使用頻度の低い操作や、削除などの危険な操作を、通常時は目立たせないために使う。
 * 外側のクリック・Escで閉じる。開いているときは↑↓で項目を移動できる。
 */
export function Menu(props: { label: string; items: MenuItem[]; icon?: ReactNode; align?: "left" | "right" }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  // 外側をクリックしたら閉じる
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  // 画面内に収まる位置に置く。position: fixed なので、スクロールする一覧やサイドバーの中でも切れない
  useLayoutEffect(() => {
    const panel = panelRef.current;
    const trigger = triggerRef.current;
    if (!open || !panel || !trigger) return;

    const anchor = trigger.getBoundingClientRect();
    panel.style.maxHeight = `${window.innerHeight - EDGE * 2}px`;
    const width = panel.offsetWidth;
    const height = panel.offsetHeight;

    // 指定の側に揃え、はみ出すときは内側へ寄せる
    const preferredLeft = props.align === "left" ? anchor.left : anchor.right - width;
    const left = Math.max(EDGE, Math.min(preferredLeft, window.innerWidth - width - EDGE));
    // 下に入りきらなければ上に開く
    const below = anchor.bottom + GAP;
    const above = anchor.top - GAP - height;
    const fitsBelow = below + height <= window.innerHeight - EDGE;
    const top = fitsBelow ? below : above >= EDGE ? above : Math.max(EDGE, window.innerHeight - height - EDGE);

    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
  }, [open, props.align, props.items.length]);

  // 位置は開いたときに決めるので、ボタンが動く操作（スクロール・サイズ変更）があれば閉じる
  useEffect(() => {
    if (!open) return;
    const onScroll = (e: Event) => {
      if ((e.target as Node).contains(rootRef.current)) setOpen(false);
    };
    const onResize = () => setOpen(false);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  // 開いたら、最初の項目にフォーカスを移す
  useEffect(() => {
    if (open) panelRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [open]);

  function onKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    if (!open) return;
    if (e.key === "Escape") {
      e.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    const buttons = Array.from(panelRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
    if (buttons.length === 0) return;
    e.preventDefault();
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    let next: number;
    if (index < 0) next = e.key === "ArrowDown" ? 0 : buttons.length - 1;
    else next = e.key === "ArrowDown" ? (index + 1) % buttons.length : (index - 1 + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }

  return (
    <div ref={rootRef} className="relative" onKeyDown={onKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        className="c-icon-btn"
        aria-label={props.label}
        title={props.label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {props.icon ?? <MoreIcon size={18} />}
      </button>
      {open && (
        <div
          ref={panelRef}
          role="menu"
          aria-label={props.label}
          className="c-menu fixed overflow-y-auto"
        >
          {props.items.map((item) => (
            <div key={item.label}>
              {item.separatorBefore && <div role="separator" className="my-1 h-px bg-line" />}
              <button
                type="button"
                role="menuitem"
                disabled={item.disabled}
                className={`c-menu-item ${item.danger ? "c-menu-item--danger" : ""}`}
                onClick={() => {
                  setOpen(false);
                  item.onSelect();
                }}
              >
                {item.label}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
