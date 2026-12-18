import { describe, expect, it } from "vitest";
import type { ModelCapability, ModelInfo } from "../../types/ai";
import { capabilityStatus, METHOD_LABEL, STATUS_LABEL } from "./capability";

const capability: ModelCapability = {
  model: "gemma3:4b",
  modelModifiedAt: "2026-01-01T00:00:00Z",
  ollamaVersion: "0.40.18",
  verifiedAt: 1_000,
  logprobs: true,
  yesNoSingleToken: true,
  minYesNoCoverage: 1,
  batchLogprobs: false,
  structuredOutput: true,
  thinkingControl: true,
  recommended: "logprobs",
};

const model: ModelInfo = {
  name: "gemma3:4b",
  sizeBytes: null,
  parameterSize: null,
  family: null,
  quantization: null,
  modifiedAt: "2026-01-01T00:00:00Z",
};

describe("capabilityStatus", () => {
  it("モデルの更新日時もOllamaのバージョンも同じなら current", () => {
    expect(capabilityStatus(capability, model, "0.40.18")).toBe("current");
  });

  it("モデルが入れ替えられていたら stale", () => {
    expect(capabilityStatus(capability, { ...model, modifiedAt: "2026-02-01T00:00:00Z" }, "0.40.18")).toBe("stale");
  });

  it("Ollamaのバージョンが変わっていたら stale", () => {
    expect(capabilityStatus(capability, model, "0.41.0")).toBe("stale");
  });

  it("検証時に更新日時を取得できていなければ、今の値と比べて stale", () => {
    expect(capabilityStatus({ ...capability, modelModifiedAt: null }, model, "0.40.18")).toBe("stale");
    expect(capabilityStatus({ ...capability, modelModifiedAt: null }, { ...model, modifiedAt: null }, "0.40.18")).toBe("current");
  });

  it("モデルが一覧に無い、またはOllamaのバージョンが分からないときは unknown", () => {
    expect(capabilityStatus(capability, undefined, "0.40.18")).toBe("unknown");
    expect(capabilityStatus(capability, model, null)).toBe("unknown");
  });
});

describe("表示名", () => {
  it("すべての方式と状態に表示名がある", () => {
    for (const key of ["batch-logprobs", "logprobs", "structured-batch", "individual-text", "none"] as const) {
      expect(METHOD_LABEL[key].length).toBeGreaterThan(0);
    }
    for (const key of ["current", "stale", "unknown"] as const) {
      expect(STATUS_LABEL[key].length).toBeGreaterThan(0);
    }
  });
});
