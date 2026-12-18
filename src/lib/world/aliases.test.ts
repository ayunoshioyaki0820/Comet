import { describe, expect, it } from "vitest";
import { cleanAliases, MAX_ALIAS_CHARS, MAX_ALIASES, redundantAliases } from "./aliases";

describe("cleanAliases", () => {
  it("前後の空白を除き、空のもの・重複・名前と同じものを除く（順番は入力のまま）", () => {
    expect(
      cleanAliases("アキラ", ["  あっくん ", "", "   ", "あっくん", "アキラ", "剣士様", "Akira", "AKIRA", "akira"]),
    ).toEqual(["あっくん", "剣士様", "Akira"]);
  });

  it("名前との比較は大文字小文字を区別しない", () => {
    expect(cleanAliases("Akira", ["akira", " AKIRA "])).toEqual([]);
  });

  it("改行・タブなどの制御文字は空白にする（Rust側で拒否されないように）", () => {
    expect(cleanAliases("名", ["1行目\n2行目", "タブ\tで区切り", "\n"])).toEqual(["1行目 2行目", "タブ で区切り"]);
  });

  it("何も無ければ空配列", () => {
    expect(cleanAliases("名", [])).toEqual([]);
  });

  it("上限の定数はRust側（20件・50文字）と同じ", () => {
    expect(MAX_ALIASES).toBe(20);
    expect(MAX_ALIAS_CHARS).toBe(50);
  });
});

describe("redundantAliases", () => {
  it("名前と同じ別名・重複した別名を、重複なく返す", () => {
    expect(redundantAliases("アキラ", ["あっくん", "アキラ", "あっくん", "剣士様", "AKIRA", "akira"])).toEqual([
      "アキラ",
      "あっくん",
      "akira",
    ]);
  });

  it("問題が無ければ空。空の行は無視する", () => {
    expect(redundantAliases("アキラ", ["あっくん", "", "  ", "剣士様"])).toEqual([]);
  });
});
