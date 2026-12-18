import { describe, expect, it } from "vitest";
import {
  PROPOSAL_LIMITS,
  appendToSummary,
  buildDraftPrompt,
  cleanDraft,
  displayProposals,
  formatProposals,
  parseCharacterLines,
  parseEntityProposals,
  withCharactersHeading,
} from "./drafts";

describe("buildDraftPrompt（AIへの指示文）", () => {
  it("シーン概要：本文だけを根拠に、文章だけを出力するよう指示する", () => {
    const p = buildDraftPrompt("sceneSummary");
    expect(p).toContain("シーンの「概要」");
    expect(p).toContain("書かれていないことは足さない");
    expect(p).toContain("概要の文章だけを出力");
  });

  it("登場人物のまとめ：JSONだけを出力させ、名前・種類・概要・属性の形を示す", () => {
    const p = buildDraftPrompt("sceneCharacters");
    expect(p).toContain("JSON");
    expect(p).toContain('{"entities":[{"name"');
    expect(p).toContain('"kind"');
    expect(p).toContain('"attributes"');
    expect(p).toContain("出力はJSONだけ");
    expect(p).toContain('{"entities":[]}');
  });

  it("登場人物のまとめ：属性の項目名は、人物の推奨の項目を示し、推測で埋めないよう指示する", () => {
    const p = buildDraftPrompt("sceneCharacters");
    for (const key of ["年齢", "性格", "口調"]) expect(p).toContain(key);
    expect(p).toContain("推測で埋めない");
  });

  it("設定の抽出：JSONだけを出力させ、すべての種類と、種類ごとの属性の項目名を示す", () => {
    const p = buildDraftPrompt("sceneEntities");
    expect(p).toContain('{"entities":[{"name"');
    expect(p).toContain("出力はJSONだけ");
    expect(p).toContain('{"entities":[]}');
    expect(p).toContain("推測で埋めない");
    for (const kind of ["character", "location", "organization", "world_setting"]) expect(p).toContain(kind);
    for (const key of ["年齢", "気候", "代表者", "ルール"]) expect(p).toContain(key);
    expect(p.length).toBeLessThan(1500);
  });

  it("設定の概要：名前と種類を入れる。名前が無ければ「この項目」", () => {
    expect(buildDraftPrompt("entitySummary", { name: "アキラ", kindLabel: "人物" })).toContain("「アキラ」（人物）の「概要」");
    expect(buildDraftPrompt("entitySummary", { name: "アキラ" })).toContain("「アキラ」の「概要」");
    expect(buildDraftPrompt("entitySummary")).toContain("この項目の「概要」");
  });

  it("質問の上限（8000文字）に十分収まる", () => {
    for (const kind of ["sceneSummary", "sceneCharacters", "entitySummary"] as const) {
      expect(buildDraftPrompt(kind, { name: "あ".repeat(100), kindLabel: "人物" }).length).toBeLessThan(1000);
    }
  });
});

describe("cleanDraft（AIの回答を欄に入れられる形に整える）", () => {
  it("そのままの文章は変えない", () => {
    expect(cleanDraft("彼は村を出て、旅に向かう。")).toBe("彼は村を出て、旅に向かう。");
  });

  it("思考の出力（<think>）を取り除く。閉じていない途中の思考は空にする", () => {
    expect(cleanDraft("<think>考え中</think>\n彼は旅に出る。")).toBe("彼は旅に出る。");
    expect(cleanDraft("<think>まだ考えている最中")).toBe("");
    expect(cleanDraft("<think>考え</think>本文<think>つづき")).toBe("本文");
  });

  it("「概要：」のような見出しと、全体を囲むコードフェンスを取り除く", () => {
    expect(cleanDraft("概要：彼は旅に出る。")).toBe("彼は旅に出る。");
    expect(cleanDraft("シーン概要:彼は旅に出る。")).toBe("彼は旅に出る。");
    expect(cleanDraft("```\n彼は旅に出る。\n```")).toBe("彼は旅に出る。");
    expect(cleanDraft("```text\n彼は旅に出る。\n```")).toBe("彼は旅に出る。");
  });

  it("全体を囲む引用符は外すが、途中にある会話の引用は残す", () => {
    expect(cleanDraft("「彼は旅に出る。」")).toBe("彼は旅に出る。");
    expect(cleanDraft("“彼は旅に出る。”")).toBe("彼は旅に出る。");
    expect(cleanDraft("「行こう」と彼は言った。")).toBe("「行こう」と彼は言った。");
    expect(cleanDraft("「彼は言った。」「行こう」")).toBe("「彼は言った。」「行こう」");
  });

  it("3つ以上続く改行は、空行1つにまとめる。前後の空白は取る", () => {
    expect(cleanDraft("\n\n  一行目\n\n\n\n二行目  \n")).toBe("一行目\n\n二行目");
    expect(cleanDraft("a\r\nb")).toBe("a\nb");
  });

  it("空の入力は空文字", () => {
    expect(cleanDraft("")).toBe("");
    expect(cleanDraft("  \n ")).toBe("");
  });
});

describe("withCharactersHeading / appendToSummary", () => {
  it("登場人物のまとめに見出しが無ければ付け、あれば付けない", () => {
    expect(withCharactersHeading("アキラ：村を出る")).toBe("【登場人物】\nアキラ：村を出る");
    expect(withCharactersHeading("【登場人物】\nアキラ：村を出る")).toBe("【登場人物】\nアキラ：村を出る");
  });

  it("概要が空なら、追記する文章だけになる。空の追記は何もしない", () => {
    expect(appendToSummary("", "追加")).toBe("追加");
    expect(appendToSummary("概要。", "   ")).toBe("概要。");
  });

  it("概要の末尾に、空行を1つはさんで追記する", () => {
    expect(appendToSummary("概要。\n", "追加")).toBe("概要。\n\n追加");
  });

  it("登場人物のまとめは、既存の同じ見出し以降を置き換える（作り直しても重複しない）", () => {
    const first = appendToSummary("概要。", "【登場人物】\nアキラ：旅立つ");
    expect(first).toBe("概要。\n\n【登場人物】\nアキラ：旅立つ");
    const second = appendToSummary(first, "【登場人物】\nアキラ：旅立つ\nユウト：見送る");
    expect(second).toBe("概要。\n\n【登場人物】\nアキラ：旅立つ\nユウト：見送る");
  });

  it("見出しで始まらない追記は、見出しがあっても置き換えない", () => {
    expect(appendToSummary("概要。\n\n【登場人物】\nアキラ", "補足")).toBe("概要。\n\n【登場人物】\nアキラ\n\n補足");
  });
});

describe("parseCharacterLines（登場人物のまとめを人物の行に分ける）", () => {
  it("見出しを除き、「名前：内容」の行を人物ごとに分ける", () => {
    expect(parseCharacterLines("【登場人物】\nアキラ：村を出る剣士\nユウト：見送る友人")).toEqual([
      { name: "アキラ", summary: "村を出る剣士" },
      { name: "ユウト", summary: "見送る友人" },
    ]);
  });

  it("見出しと同じ行に書かれていても読める。半角のコロンも使える", () => {
    expect(parseCharacterLines("【登場人物】アキラ：旅立つ")).toEqual([{ name: "アキラ", summary: "旅立つ" }]);
    expect(parseCharacterLines("アキラ: 旅立つ")).toEqual([{ name: "アキラ", summary: "旅立つ" }]);
  });

  it("「記載なし」のときは空", () => {
    expect(parseCharacterLines("【登場人物】\n記載なし")).toEqual([]);
    expect(parseCharacterLines("")).toEqual([]);
  });

  it("行頭の箇条書き・番号・太字の記号を取り除く", () => {
    const text = "- アキラ: 旅立つ\n* ユウト：見送る\n1. ミナ：待つ\n2）サキ：笑う\n- **リク**：走る\n**カイ**：見ている";
    expect(parseCharacterLines(text).map((c) => c.name)).toEqual(["アキラ", "ユウト", "ミナ", "サキ", "リク", "カイ"]);
  });

  it("名前の末尾の括弧書きは、内容の先頭に回す", () => {
    expect(parseCharacterLines("アキラ（主人公）：旅立つ")).toEqual([{ name: "アキラ", summary: "主人公。旅立つ" }]);
    expect(parseCharacterLines("アキラ（主人公）")).toEqual([{ name: "アキラ", summary: "主人公" }]);
  });

  it("内容の中のコロンは分割しない。コロンが無い行は名前だけの人物", () => {
    expect(parseCharacterLines("アキラ：言った：行く")).toEqual([{ name: "アキラ", summary: "言った：行く" }]);
    expect(parseCharacterLines("ミナ")).toEqual([{ name: "ミナ", summary: "" }]);
  });

  it("同じ名前は最初の1件だけ。名前として長すぎる行（文章）は除く", () => {
    expect(parseCharacterLines("アキラ：a\nアキラ：b")).toEqual([{ name: "アキラ", summary: "a" }]);
    expect(parseCharacterLines("あ".repeat(61))).toEqual([]);
  });
});

describe("parseEntityProposals（AIの回答をWORLDに追加する提案に読み取る）", () => {
  const AKIRA = {
    name: "アキラ",
    kind: "character",
    summary: "村を出る剣士",
    attributes: { 年齢: "17歳", 性格: "穏やか" },
  };

  it("JSONを読む：名前・種類・概要・属性", () => {
    const result = parseEntityProposals(JSON.stringify({ entities: [AKIRA] }));
    expect(result.format).toBe("json");
    expect(result.proposals).toEqual([AKIRA]);
  });

  it("コードフェンス・前置き・思考の出力があっても読める", () => {
    const json = JSON.stringify({ entities: [AKIRA] });
    expect(parseEntityProposals(`\`\`\`json\n${json}\n\`\`\``).proposals).toEqual([AKIRA]);
    expect(parseEntityProposals(`以下のとおりです。\n\`\`\`json\n${json}\n\`\`\`\n以上です。`).proposals).toEqual([AKIRA]);
    expect(parseEntityProposals(`<think>考え中</think>\n${json}`).proposals).toEqual([AKIRA]);
  });

  it("配列そのもの・ characters キーでも読める。空の配列は「いない」として読む", () => {
    expect(parseEntityProposals(JSON.stringify([AKIRA])).proposals).toEqual([AKIRA]);
    expect(parseEntityProposals(JSON.stringify({ characters: [AKIRA] })).proposals).toEqual([AKIRA]);
    expect(parseEntityProposals('{"entities":[]}')).toEqual({ format: "json", proposals: [] });
    expect(parseEntityProposals("[]")).toEqual({ format: "json", proposals: [] });
  });

  it("種類：英語名と日本語の表示名を受け付け、不明・省略は人物", () => {
    const text = JSON.stringify({
      entities: [
        { name: "ひだまり村", kind: "location" },
        { name: "黎明団", kind: "組織" },
        { name: "魔力の法則", kind: " World_Setting " },
        { name: "ユウト", kind: "monster" },
        { name: "ミナ" },
      ],
    });
    expect(parseEntityProposals(text).proposals.map((p) => [p.name, p.kind])).toEqual([
      ["ひだまり村", "location"],
      ["黎明団", "organization"],
      ["魔力の法則", "world_setting"],
      ["ユウト", "character"],
      ["ミナ", "character"],
    ]);
  });

  it("kinds を指定すると、その種類以外は除く", () => {
    const text = JSON.stringify({ entities: [AKIRA, { name: "ひだまり村", kind: "location" }] });
    expect(parseEntityProposals(text, { kinds: ["character"] }).proposals.map((p) => p.name)).toEqual(["アキラ"]);
    expect(parseEntityProposals(text, { kinds: ["location"] }).proposals.map((p) => p.name)).toEqual(["ひだまり村"]);
    expect(parseEntityProposals(text, { kinds: [] })).toEqual({ format: "none", proposals: [] });
  });

  it("名前：無い・空・文字列でない・長すぎる項目は除き、同じ名前は最初の1件だけ", () => {
    const text = JSON.stringify({
      entities: [
        { summary: "名前が無い" },
        { name: "  " },
        { name: 123 },
        "アキラ",
        null,
        { name: "あ".repeat(PROPOSAL_LIMITS.name + 1) },
        { name: " アキラ ", summary: "a" },
        { name: "アキラ", summary: "b" },
      ],
    });
    const { proposals } = parseEntityProposals(text);
    expect(proposals).toEqual([{ name: "アキラ", kind: "character", summary: "a", attributes: {} }]);
  });

  it("概要は上限で切り詰め、文字列でない概要は空にする", () => {
    const long = "あ".repeat(PROPOSAL_LIMITS.summary + 10);
    const text = JSON.stringify({ entities: [{ name: "A", summary: long }, { name: "B", summary: 5 }] });
    const { proposals } = parseEntityProposals(text);
    expect([...proposals[0].summary]).toHaveLength(PROPOSAL_LIMITS.summary);
    expect(proposals[1].summary).toBe("");
  });

  it("属性：数値・真偽値・文字列の配列は文字列にする。空・ null・オブジェクトの値と、空の項目名は除く", () => {
    const text = JSON.stringify({
      entities: [
        {
          name: "アキラ",
          attributes: {
            年齢: 17,
            利き手: true,
            経歴: ["村のこども", " 剣士見習い ", "", 3],
            弱点: "  ",
            口調: null,
            外見: { 體: "黒" },
            "  ": "項目名が空",
            目的: " 強くなる ",
          },
        },
      ],
    });
    expect(parseEntityProposals(text).proposals[0].attributes).toEqual({
      年齢: "17",
      利き手: "true",
      経歴: "村のこども、剣士見習い、3",
      目的: "強くなる",
    });
  });

  it("属性：属性がオブジェクトでないときは空。項目名と値は上限で切り詰め、項目数も上限で打ち切る", () => {
    for (const bad of ["年齢：17", ["a"], 5, null]) {
      const text = JSON.stringify({ entities: [{ name: "A", attributes: bad }] });
      expect(parseEntityProposals(text).proposals[0].attributes).toEqual({});
    }

    const longKey = "項".repeat(PROPOSAL_LIMITS.attributeKey + 5);
    const longValue = "値".repeat(PROPOSAL_LIMITS.attributeValue + 5);
    const clipped = parseEntityProposals(
      JSON.stringify({ entities: [{ name: "A", attributes: { [longKey]: longValue } }] }),
    ).proposals[0].attributes;
    expect(Object.keys(clipped)).toEqual(["項".repeat(PROPOSAL_LIMITS.attributeKey)]);
    expect([...Object.values(clipped)[0]]).toHaveLength(PROPOSAL_LIMITS.attributeValue);

    const many = Object.fromEntries(
      Array.from({ length: PROPOSAL_LIMITS.attributeCount + 10 }, (_, i): [string, string] => [`項目${i}`, "x"]),
    );
    const kept = parseEntityProposals(JSON.stringify({ entities: [{ name: "A", attributes: many }] })).proposals[0].attributes;
    expect(Object.keys(kept)).toHaveLength(PROPOSAL_LIMITS.attributeCount);
    expect(Object.keys(kept)[0]).toBe("項目0");
  });

  it("属性：切り詰めて同じ項目名になった分や __proto__ は最初の1つだけ・無視する", () => {
    const k = "項".repeat(PROPOSAL_LIMITS.attributeKey);
    const text = `{"entities":[{"name":"A","attributes":{"__proto__":"x","${k}1":"a","${k}2":"b","年齢":"17"}}]}`;
    const attributes = parseEntityProposals(text).proposals[0].attributes;
    expect(attributes).toEqual({ [k]: "a", 年齢: "17" });
    expect(Object.getPrototypeOf(attributes)).toBe(Object.prototype);
  });

  it("提案の件数に上限がある", () => {
    const entities = Array.from({ length: PROPOSAL_LIMITS.proposals + 10 }, (_, i) => ({ name: `人物${i}` }));
    expect(parseEntityProposals(JSON.stringify({ entities })).proposals).toHaveLength(PROPOSAL_LIMITS.proposals);
  });

  it("従来の「名前：内容」の行形式で書かれていたときは、行として読む（人物・属性は空）", () => {
    const result = parseEntityProposals("【登場人物】\nアキラ：村を出る剣士\n- ユウト: 見送る友人");
    expect(result).toEqual({
      format: "lines",
      proposals: [
        { name: "アキラ", kind: "character", summary: "村を出る剣士", attributes: {} },
        { name: "ユウト", kind: "character", summary: "見送る友人", attributes: {} },
      ],
    });
    // 人物を含まない kinds では、行形式は読まない
    expect(parseEntityProposals("アキラ：剣士", { kinds: ["location"] }).format).toBe("none");
  });

  it("壊れたJSON（途中で切れた・形式が違う）は、意味のない行にしないで「読み取れない」とする", () => {
    const truncated = '{"entities":[{"name":"アキラ","kind":"character","summary":"村を出る剣士","attributes":{"年齢":"17';
    expect(parseEntityProposals(truncated)).toEqual({ format: "none", proposals: [] });
    expect(parseEntityProposals('{"foo":1}')).toEqual({ format: "none", proposals: [] });
    expect(parseEntityProposals('["a","b"]')).toEqual({ format: "none", proposals: [] });
    // 前置きのあとに壊れたJSONが続く場合も、JSONの断片を人物として読まない
    expect(parseEntityProposals(`以下です。\n${truncated}`)).toEqual({ format: "none", proposals: [] });
  });

  it("「記載なし」・空の回答は読み取れないものとして扱う", () => {
    expect(parseEntityProposals("【登場人物】\n記載なし")).toEqual({ format: "none", proposals: [] });
    expect(parseEntityProposals("")).toEqual({ format: "none", proposals: [] });
  });
});

describe("formatProposals / displayProposals（提案の表示用の文章）", () => {
  const json = JSON.stringify({
    entities: [
      { name: "アキラ", summary: "村を出る剣士", attributes: { 年齢: "17歳", 性格: "穏やか" } },
      { name: "ひだまり村", kind: "location" },
    ],
  });

  it("1件ごとに「名前：概要」、続けて属性を並べる。人物以外は種類を付け、概要が空なら「：」も付けない", () => {
    expect(formatProposals(parseEntityProposals(json).proposals)).toBe(
      "アキラ：村を出る剣士\n　年齢：17歳\n　性格：穏やか\nひだまり村（場所）",
    );
  });

  it("displayProposals：提案のJSONだけ読みやすくする。空の提案はその旨を出す", () => {
    expect(displayProposals(json)).toContain("アキラ：村を出る剣士");
    expect(displayProposals('{"entities":[]}')).toBe("追加できる項目は見つかりませんでした。");
  });

  it("displayProposals：普通の文章・壊れたJSON・行形式は、そのまま返す", () => {
    for (const text of ["彼は旅に出る。", '{"entities":[{"name":"ア', "【登場人物】\nアキラ：剣士", ""]) {
      expect(displayProposals(text)).toBe(text);
    }
  });
});
