import { describe, expect, it } from "vitest";
import {
  buildManuscript,
  contentToMarkdown,
  sceneToMarkdown,
  type TiptapMark,
  type TiptapNode,
} from "./markdown";

const text = (value: string, ...marks: TiptapMark[]): TiptapNode => ({
  type: "text",
  text: value,
  ...(marks.length ? { marks } : {}),
});
const para = (...content: TiptapNode[]): TiptapNode => ({ type: "paragraph", content });
const doc = (...content: TiptapNode[]): TiptapNode => ({ type: "doc", content });
const heading = (level: number, value: string): TiptapNode => ({
  type: "heading",
  attrs: { level },
  content: [text(value)],
});
const bold: TiptapMark = { type: "bold" };

describe("contentToMarkdown", () => {
  it("段落と太字・斜体・取り消し線・リンク・コード", () => {
    expect(contentToMarkdown(doc(para(text("朝、"), text("アキラ", bold), text("は村を出た。"))))).toBe(
      "朝、**アキラ**は村を出た。",
    );
    expect(contentToMarkdown(doc(para(text("強調", { type: "italic" }))))).toBe("*強調*");
    expect(contentToMarkdown(doc(para(text("消す", { type: "strike" }))))).toBe("~~消す~~");
    expect(
      contentToMarkdown(
        doc(para(text("公式", { type: "link", attrs: { href: "https://example.com" } }))),
      ),
    ).toBe("[公式](https://example.com)");
    expect(contentToMarkdown(doc(para(text("x`y", { type: "code" }))))).toBe("``x`y``");
  });

  it("太字の前後の空白は記号の外に出す", () => {
    expect(contentToMarkdown(doc(para(text("太字 ", bold), text("です"))))).toBe("**太字** です");
  });

  it("段落は空行で区切り、空の段落は出力しない", () => {
    expect(contentToMarkdown(doc(para(text("一段落目")), para(), para(text("二段落目"))))).toBe(
      "一段落目\n\n二段落目",
    );
  });

  it("改行（hardBreak）", () => {
    expect(
      contentToMarkdown(doc(para(text("a"), { type: "hardBreak" }, text("b")))),
    ).toBe("a  \nb");
  });

  it("見出しレベルにオフセットを足す（上限は6）", () => {
    expect(contentToMarkdown(doc(heading(1, "見出し")), { headingOffset: 2 })).toBe("### 見出し");
    expect(contentToMarkdown(doc(heading(3, "深い")), { headingOffset: 5 })).toBe("###### 深い");
  });

  it("引用", () => {
    expect(
      contentToMarkdown(doc({ type: "blockquote", content: [para(text("一行目")), para(text("二行目"))] })),
    ).toBe("> 一行目\n>\n> 二行目");
  });

  it("箇条書き（入れ子）と番号付きリスト", () => {
    const item = (...content: TiptapNode[]): TiptapNode => ({ type: "listItem", content });
    const bullets = doc({
      type: "bulletList",
      content: [
        item(para(text("A")), { type: "bulletList", content: [item(para(text("A1")))] }),
        item(para(text("B"))),
      ],
    });
    expect(contentToMarkdown(bullets)).toBe("- A\n  - A1\n- B");

    const ordered = doc({
      type: "orderedList",
      attrs: { start: 3 },
      content: [item(para(text("x"))), item(para(text("y")))],
    });
    expect(contentToMarkdown(ordered)).toBe("3. x\n4. y");
  });

  it("コードブロックと区切り線", () => {
    expect(
      contentToMarkdown(
        doc({ type: "codeBlock", attrs: { language: "js" }, content: [text("const a = 1;")] }),
      ),
    ).toBe("```js\nconst a = 1;\n```");
    expect(contentToMarkdown(doc({ type: "horizontalRule" }))).toBe("---");
  });

  it("Markdownの記号は文字として残るようエスケープする", () => {
    expect(contentToMarkdown(doc(para(text("価格は*安い*_です"))))).toBe("価格は\\*安い\\*\\_です");
    expect(contentToMarkdown(doc(para(text("# 見出しではない"))))).toBe("\\# 見出しではない");
    expect(contentToMarkdown(doc(para(text("- 箇条書きではない"))))).toBe("\\- 箇条書きではない");
  });

  it("文字列のJSONも受け取れる。空・不正な入力は空文字", () => {
    expect(contentToMarkdown(JSON.stringify(doc(para(text("本文")))))).toBe("本文");
    expect(contentToMarkdown("")).toBe("");
    expect(contentToMarkdown("not json")).toBe("");
    expect(contentToMarkdown("123")).toBe("");
    expect(contentToMarkdown(null)).toBe("");
    expect(contentToMarkdown(undefined)).toBe("");
  });
});

describe("sceneToMarkdown / buildManuscript", () => {
  it("シーン単体：シーン名を # にし、本文中の見出しは ## から", () => {
    const content = JSON.stringify(doc(heading(1, "見出し"), para(text("本文"))));
    expect(sceneToMarkdown("出発の朝", content)).toBe("# 出発の朝\n\n## 見出し\n\n本文\n");
  });

  it("作品全体：作品名 / 章 / シーンの階層で、本文中の見出しはその下", () => {
    const content = JSON.stringify(doc(heading(1, "小見出し"), para(text("本文"))));
    const md = buildManuscript({
      title: "星の旅",
      chapters: [
        {
          title: "第一章",
          scenes: [
            { title: "出発", content },
            { title: "空のシーン", content: "" },
          ],
        },
        { title: "第二章", scenes: [] },
      ],
    });
    expect(md).toBe(
      "# 星の旅\n\n## 第一章\n\n### 出発\n\n#### 小見出し\n\n本文\n\n### 空のシーン\n\n## 第二章\n",
    );
  });
});
