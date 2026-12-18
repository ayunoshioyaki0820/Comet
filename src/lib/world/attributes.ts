/**
 * Entityの属性（項目名と値の組）と、編集画面の行（AttributeRow）の相互変換。
 * 画面では値を文字列として扱う。文字列以外で保存されている値は、表示のために文字列化する。
 */

export interface AttributeRow {
  /** 画面内で行を区別するためだけのID（保存されない） */
  id: number;
  key: string;
  value: string;
}

let nextRowId = 1;

export function newRow(key = "", value = ""): AttributeRow {
  return { id: nextRowId++, key, value };
}

export function stringifyValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

export function toRows(attributes: Record<string, unknown>): AttributeRow[] {
  return Object.entries(attributes).map(([key, value]) => newRow(key, stringifyValue(value)));
}

/** 項目名が空の行は捨てる。同じ項目名が複数ある場合は、後の行の値が使われる。 */
export function fromRows(rows: readonly AttributeRow[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const row of rows) {
    const key = row.key.trim();
    if (key !== "") result[key] = row.value;
  }
  return result;
}

/** 重複している項目名の一覧。 */
export function duplicateKeys(rows: readonly AttributeRow[]): string[] {
  const seen = new Set<string>();
  const duplicated = new Set<string>();
  for (const row of rows) {
    const key = row.key.trim();
    if (key === "") continue;
    if (seen.has(key)) duplicated.add(key);
    seen.add(key);
  }
  return [...duplicated];
}
