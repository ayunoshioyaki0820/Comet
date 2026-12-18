import type { ButtonHTMLAttributes } from "react";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /**
   * primary：主要操作（Accent背景）／secondary：通常操作（白背景＋枠線）／
   * ghost：補助操作（Hover時のみ背景）／danger：削除などの危険操作（通常時は控えめ）
   */
  variant?: ButtonVariant;
  /** md：高さ32px（標準）／lg：高さ36px */
  size?: "md" | "lg";
}

/** 共通のボタン。見た目は index.css の `.c-btn` 系で管理する（画面ごとに独自の見た目を作らない）。 */
export function Button({ variant = "secondary", size = "md", type = "button", className, ...rest }: ButtonProps) {
  const classes = ["c-btn", `c-btn--${variant}`, size === "lg" ? "c-btn--lg" : "", className ?? ""]
    .filter(Boolean)
    .join(" ");
  return <button type={type} className={classes} {...rest} />;
}
