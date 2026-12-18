import type { EntityKind } from "../../types/knowledge";

export const ENTITY_KINDS: ReadonlyArray<{ kind: EntityKind; label: string }> = [
  { kind: "character", label: "人物" },
  { kind: "location", label: "場所" },
  { kind: "organization", label: "組織" },
  { kind: "world_setting", label: "世界設定" },
];

export const KIND_LABEL: Record<EntityKind, string> = {
  character: "人物",
  location: "場所",
  organization: "組織",
  world_setting: "世界設定",
};

/** 種類ごとの「よく使う項目」。ボタンで追加でき、値を入れて初めて保存される。 */
export const ATTRIBUTE_PRESETS: Record<EntityKind, readonly string[]> = {
  character: ["年齢", "性別", "外見", "性格", "口調", "目的", "弱点", "経歴"],
  location: ["種類", "所在地", "気候", "特徴", "歴史"],
  organization: ["目的", "規模", "拠点", "代表者", "歴史"],
  world_setting: ["カテゴリ", "ルール", "例外", "由来"],
};

/** 関係の種類の候補（自由入力も可能）。 */
export const RELATION_TYPE_SUGGESTIONS: readonly string[] = [
  "家族",
  "友人",
  "恋人",
  "師弟",
  "敵対",
  "ライバル",
  "所属",
  "出身地",
  "居住地",
  "所有",
  "支配",
];
