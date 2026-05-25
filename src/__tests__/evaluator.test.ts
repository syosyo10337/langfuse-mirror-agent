import { describe, expect, it, vi } from "vitest";
import { evaluateQuestion } from "../modules/evaluator.js";
import { StaticPromptProvider } from "../prompts/promptProvider.js";
import type { LLMClient, Question } from "../types.js";

const prompts = new StaticPromptProvider();

const sampleQuestion: Question = {
  id: "Q01",
  category: "access-mgmt",
  prompt: "全従業員に対して多要素認証 (MFA) を必須化していますか？",
  rubric: "5: FIDO2 等のフィッシング耐性 MFA を全社必須 / 1: MFA 未導入",
};

const reportText = "全従業員に MFA (FIDO2) を必須化。";

const responseSequence = (responses: string[]): LLMClient => {
  const queue = [...responses];
  return {
    chat: vi.fn(async () => {
      const next = queue.shift();
      if (next === undefined) throw new Error("mock ran out of responses");
      return next;
    }),
  };
};

describe("evaluateQuestion", () => {
  it("returns generator output when critic raises no issues", async () => {
    const generatorOut = JSON.stringify({
      findings: [{ quotedText: "MFA を必須化", source: "p.1" }],
      score: 5,
      confidence: 0.95,
      rationale: "FIDO2 強制は最高水準",
    });
    const criticOut = JSON.stringify({
      hasIssues: false,
      feedback: "問題なし",
    });
    const llm = responseSequence([generatorOut, criticOut]);

    const result = await evaluateQuestion({
      llm,
      prompts,
      question: sampleQuestion,
      reportText,
    });

    expect(result.questionId).toBe("Q01");
    expect(result.score).toBe(5);
    expect(result.confidence).toBe(0.95);
    expect(result.revised).toBe(false);
    expect(result.criticFeedback).toBeNull();
    expect(llm.chat).toHaveBeenCalledTimes(2);
  });

  it("invokes revise when critic raises issues", async () => {
    const generatorOut = JSON.stringify({
      findings: [],
      score: 5,
      confidence: 0.9,
      rationale: "MFA 強制",
    });
    const criticOut = JSON.stringify({
      hasIssues: true,
      feedback: "evidence が無いのに score 5 は不適切",
    });
    const reviseOut = JSON.stringify({
      findings: [],
      score: 2,
      confidence: 0.6,
      rationale: "evidence 不足のため低スコア",
    });
    const llm = responseSequence([generatorOut, criticOut, reviseOut]);

    const result = await evaluateQuestion({
      llm,
      prompts,
      question: sampleQuestion,
      reportText,
    });

    expect(result.score).toBe(2);
    expect(result.confidence).toBe(0.6);
    expect(result.revised).toBe(true);
    expect(result.criticFeedback).toContain("evidence");
    expect(llm.chat).toHaveBeenCalledTimes(3);
  });

  it("clamps score and confidence to valid ranges", async () => {
    const generatorOut = JSON.stringify({
      findings: [],
      score: 99,
      confidence: 1.5,
      rationale: "",
    });
    const criticOut = JSON.stringify({ hasIssues: false, feedback: "" });
    const llm = responseSequence([generatorOut, criticOut]);

    const result = await evaluateQuestion({
      llm,
      prompts,
      question: sampleQuestion,
      reportText,
    });

    expect(result.score).toBe(5);
    expect(result.confidence).toBe(1);
  });

  it("falls back to safe values when score field is missing", async () => {
    const generatorOut = JSON.stringify({ findings: [], rationale: "理由のみ" });
    const criticOut = JSON.stringify({ hasIssues: false, feedback: "" });
    const llm = responseSequence([generatorOut, criticOut]);

    const result = await evaluateQuestion({
      llm,
      prompts,
      question: sampleQuestion,
      reportText,
    });

    expect(Number.isFinite(result.score)).toBe(true);
    expect(Number.isFinite(result.confidence)).toBe(true);
    expect(result.confidence).toBeLessThanOrEqual(0.3);
  });

  it("falls back when generator returns malformed JSON", async () => {
    const llm = responseSequence(["this is not json", JSON.stringify({ hasIssues: false, feedback: "" })]);

    const result = await evaluateQuestion({
      llm,
      prompts,
      question: sampleQuestion,
      reportText,
    });

    expect(result.score).toBeGreaterThanOrEqual(1);
    expect(result.score).toBeLessThanOrEqual(5);
    expect(result.confidence).toBeLessThanOrEqual(0.2);
  });

  it("forwards prompt config to LLM as modelConfig (generator and critic)", async () => {
    const promptsWithConfig = new StaticPromptProvider({
      generatorConfig: { model: "gemini-2.5-pro", temperature: 0.4 },
      criticConfig: { model: "gemini-2.5-flash", temperature: 0 },
    });

    type RecordedCall = {
      systemPrompt: string;
      modelConfig: { model?: string; temperature?: number } | undefined;
    };
    const calls: RecordedCall[] = [];
    const llm: LLMClient = {
      chat: vi.fn(async (params) => {
        calls.push({
          systemPrompt: params.systemPrompt,
          modelConfig: params.modelConfig,
        });
        // 1 回目 = generator, 2 回目 = critic (issues なし)
        if (calls.length === 1) {
          return JSON.stringify({
            findings: [],
            score: 4,
            confidence: 0.9,
            rationale: "",
          });
        }
        return JSON.stringify({ hasIssues: false, feedback: "" });
      }),
    };

    await evaluateQuestion({
      llm,
      prompts: promptsWithConfig,
      question: sampleQuestion,
      reportText,
    });

    expect(calls).toHaveLength(2);
    expect(calls[0].modelConfig).toEqual({
      model: "gemini-2.5-pro",
      temperature: 0.4,
    });
    expect(calls[1].modelConfig).toEqual({
      model: "gemini-2.5-flash",
      temperature: 0,
    });
  });

  it("propagates generator config also to revise call", async () => {
    const promptsWithConfig = new StaticPromptProvider({
      generatorConfig: { model: "gemini-2.5-pro", temperature: 0.7 },
      criticConfig: {},
    });

    const modelConfigPerCall: Array<unknown> = [];
    let callIdx = 0;
    const llm: LLMClient = {
      chat: vi.fn(async (params) => {
        modelConfigPerCall.push(params.modelConfig);
        callIdx += 1;
        if (callIdx === 1) {
          // initial generator
          return JSON.stringify({
            findings: [],
            score: 5,
            confidence: 0.9,
            rationale: "",
          });
        }
        if (callIdx === 2) {
          // critic flags issues
          return JSON.stringify({ hasIssues: true, feedback: "要再評価" });
        }
        // revise
        return JSON.stringify({
          findings: [],
          score: 3,
          confidence: 0.6,
          rationale: "revised",
        });
      }),
    };

    await evaluateQuestion({
      llm,
      prompts: promptsWithConfig,
      question: sampleQuestion,
      reportText,
    });

    expect(modelConfigPerCall).toHaveLength(3);
    expect(modelConfigPerCall[0]).toEqual({
      model: "gemini-2.5-pro",
      temperature: 0.7,
    });
    // revise も generator の config を使う
    expect(modelConfigPerCall[2]).toEqual({
      model: "gemini-2.5-pro",
      temperature: 0.7,
    });
  });
});
