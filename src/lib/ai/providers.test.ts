import { describe, expect, it } from "vitest";
import { API_PRESETS, hostOf, isLocalApiUrl } from "./providers";

describe("providers（OpenAI互換APIの接続先の補助）", () => {
  it("プリセットはすべて、https か、このPC内の http", () => {
    for (const p of API_PRESETS) {
      expect(p.url.startsWith("https://") || isLocalApiUrl(p.url), p.label).toBe(true);
      expect(p.url.endsWith("/"), `${p.label} は末尾にスラッシュを付けない`).toBe(false);
    }
  });

  it("ホスト名を取り出す。URLとして読めないときは入力のまま", () => {
    expect(hostOf("https://api.openai.com/v1")).toBe("api.openai.com");
    expect(hostOf("  http://localhost:1234/v1 ")).toBe("localhost");
    expect(hostOf("not a url")).toBe("not a url");
  });

  it("このPC内の接続先を判定する", () => {
    for (const local of [
      "http://localhost:1234/v1",
      "http://LOCALHOST/v1",
      "http://127.0.0.1:8080/v1",
      "http://127.1.2.3/v1",
      "http://[::1]:8080/v1",
      "https://localhost:8443/v1",
    ]) {
      expect(isLocalApiUrl(local), local).toBe(true);
    }
  });

  it("それ以外・読めないURLは、外部として扱う", () => {
    for (const remote of [
      "https://api.openai.com/v1",
      "http://192.168.1.10:1234/v1",
      "http://localhost.example.com/v1",
      "http://127.0.0.1.example.com/v1",
      "",
      "api.openai.com",
    ]) {
      expect(isLocalApiUrl(remote), remote).toBe(false);
    }
  });
});
