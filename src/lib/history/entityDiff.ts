import { stringifyValue } from "../world/attributes";

export interface EntityContent {
  name: string;
  summary: string;
  attributes: Record<string, unknown>;
}

/** 表示用の属性の行（値は文字列化する）。登録した順のまま。 */
export function attributeLines(attributes: Record<string, unknown>): Array<{ key: string; value: string }> {
  return Object.entries(attributes).map(([key, value]) => ({ key, value: stringifyValue(value) }));
}

/** 項目の並びは無視して、属性の内容が同じかどうか。 */
function sameAttributes(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const normalize = (attrs: Record<string, unknown>) =>
    JSON.stringify(
      attributeLines(attrs)
        .map(({ key, value }) => [key, value] as const)
        .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)),
    );
  return normalize(a) === normalize(b);
}

/** 2つの内容のどこが違うか（名前・概要・属性）。確認画面で「異なる」と示すために使う。 */
export function changedFields(
  a: EntityContent,
  b: EntityContent,
): { name: boolean; summary: boolean; attributes: boolean } {
  return {
    name: a.name !== b.name,
    summary: a.summary !== b.summary,
    attributes: !sameAttributes(a.attributes, b.attributes),
  };
}
