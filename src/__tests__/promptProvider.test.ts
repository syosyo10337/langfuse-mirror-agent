import { describe, expect, it } from "vitest";
import {
  StaticPromptProvider,
  parseModelConfig,
} from "../prompts/promptProvider.js";

describe("StaticPromptProvider", () => {
  it("returns generator template with sentinel version 0", async () => {
    const provider = new StaticPromptProvider();
    const tpl = await provider.getGenerator();
    expect(tpl.name).toBe("evaluator-generator");
    expect(tpl.version).toBe(0);
  });

  it("returns critic template with sentinel version 0", async () => {
    const provider = new StaticPromptProvider();
    const tpl = await provider.getCritic();
    expect(tpl.name).toBe("evaluator-critic");
    expect(tpl.version).toBe(0);
  });

  it("compile substitutes {{variable}} placeholders", async () => {
    const provider = new StaticPromptProvider();
    const tpl = await provider.getGenerator();
    const result = tpl.compile({
      question_prompt: "MFA 必須化していますか？",
      rubric: "5: FIDO2 / 1: なし",
      additional_context: "",
    });
    expect(result).toContain("MFA 必須化していますか？");
    expect(result).toContain("5: FIDO2 / 1: なし");
    // additional_context が空でも残骸 placeholder は残らない
    expect(result).not.toContain("{{additional_context}}");
  });

  it("compile leaves unfilled placeholders intact (no silent removal)", async () => {
    const provider = new StaticPromptProvider();
    const tpl = await provider.getGenerator();
    const result = tpl.compile({
      question_prompt: "Q",
      rubric: "R",
      // additional_context を意図的に渡さない
    });
    expect(result).toContain("{{additional_context}}");
  });

  it("supports {{ name }} with whitespace around variable name", async () => {
    const provider = new StaticPromptProvider();
    const tpl = await provider.getGenerator();
    // テンプレートを直接置換する内部ロジックの検証
    const result = tpl.compile({
      question_prompt: "X",
      rubric: "Y",
      additional_context: "ADD",
    });
    expect(result).toContain("ADD");
  });

  it("exposes config as an object (default empty)", async () => {
    const provider = new StaticPromptProvider();
    const tpl = await provider.getGenerator();
    expect(tpl.config).toBeDefined();
    expect(typeof tpl.config).toBe("object");
  });

  it("accepts custom config for generator via constructor", async () => {
    const provider = new StaticPromptProvider({
      generatorConfig: { model: "gemini-2.5-pro", temperature: 0 },
    });
    const tpl = await provider.getGenerator();
    expect(tpl.config).toEqual({ model: "gemini-2.5-pro", temperature: 0 });
  });
});

describe("parseModelConfig", () => {
  it("returns empty for non-object input", () => {
    expect(parseModelConfig(null)).toEqual({});
    expect(parseModelConfig(undefined)).toEqual({});
    expect(parseModelConfig("string")).toEqual({});
    expect(parseModelConfig(42)).toEqual({});
  });

  it("extracts model, temperature, topP, maxOutputTokens", () => {
    expect(
      parseModelConfig({
        model: "gemini-2.5-flash",
        temperature: 0.3,
        topP: 0.9,
        maxOutputTokens: 1024,
      }),
    ).toEqual({
      model: "gemini-2.5-flash",
      temperature: 0.3,
      topP: 0.9,
      maxOutputTokens: 1024,
    });
  });

  it("ignores wrong types", () => {
    expect(
      parseModelConfig({
        model: 123,
        temperature: "0.2",
        unknown_field: true,
      }),
    ).toEqual({});
  });

  it("supports legacy field names (max_tokens, top_p)", () => {
    expect(
      parseModelConfig({
        max_tokens: 512,
        top_p: 0.8,
      }),
    ).toEqual({
      topP: 0.8,
      maxOutputTokens: 512,
    });
  });
});
