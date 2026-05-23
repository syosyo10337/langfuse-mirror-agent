import { describe, expect, it, vi } from "vitest";
import { evaluateCategory } from "../modules/evaluator.js";
import type { LLMClient } from "../types.js";

const mockLLM = (responses: string[]): LLMClient => {
  const queue = [...responses];
  return {
    chat: vi.fn(async () => {
      const next = queue.shift();
      if (next === undefined) {
        throw new Error("mock ran out of responses");
      }
      return next;
    }),
  };
};

describe("evaluateCategory", () => {
  it("runs step1 (extract) then step2 (score) sequentially via the LLM", async () => {
    const extractResponse = JSON.stringify({
      findings: [
        {
          quotedText: "全社員に多要素認証を必須化",
          source: "p.12 認証ポリシー",
        },
      ],
    });
    const scoreResponse = JSON.stringify({
      score: 4,
      confidence: 0.85,
      rationale: "MFA 必須化は強い対策",
    });
    const llm = mockLLM([extractResponse, scoreResponse]);

    const result = await evaluateCategory({
      llm,
      category: "access-mgmt",
      reportText: "認証ポリシー: 全社員に多要素認証を必須化...",
    });

    expect(result.category).toBe("access-mgmt");
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0].quotedText).toContain("多要素認証");
    expect(result.score).toBe(4);
    expect(result.confidence).toBe(0.85);
    expect(result.rationale).toContain("MFA");
  });

  it("calls the LLM exactly twice (step1 + step2)", async () => {
    const llm = mockLLM([
      JSON.stringify({ findings: [] }),
      JSON.stringify({ score: 1, confidence: 0.3, rationale: "記載なし" }),
    ]);

    await evaluateCategory({
      llm,
      category: "data-protect",
      reportText: "（データ保護に関する記載なし）",
    });

    expect(llm.chat).toHaveBeenCalledTimes(2);
  });

  it("clamps score to 1-5 range and confidence to 0-1 range", async () => {
    const llm = mockLLM([
      JSON.stringify({ findings: [] }),
      JSON.stringify({ score: 99, confidence: 1.5, rationale: "" }),
    ]);

    const result = await evaluateCategory({
      llm,
      category: "incident-resp",
      reportText: "...",
    });

    expect(result.score).toBe(5);
    expect(result.confidence).toBe(1);
  });

  it("treats malformed LLM JSON as low-confidence fallback", async () => {
    const llm = mockLLM(["this is not json", "neither is this"]);

    const result = await evaluateCategory({
      llm,
      category: "access-mgmt",
      reportText: "...",
    });

    expect(result.confidence).toBeLessThanOrEqual(0.2);
    expect(result.findings).toEqual([]);
  });

  it("falls back when score field is missing from valid JSON", async () => {
    const llm = mockLLM([
      JSON.stringify({ findings: [] }),
      JSON.stringify({ rationale: "理由だけ返ってきた" }),
    ]);

    const result = await evaluateCategory({
      llm,
      category: "data-protect",
      reportText: "...",
    });

    expect(Number.isFinite(result.score)).toBe(true);
    expect(Number.isFinite(result.confidence)).toBe(true);
    expect(result.score).toBeGreaterThanOrEqual(1);
    expect(result.score).toBeLessThanOrEqual(5);
    expect(result.confidence).toBeLessThanOrEqual(0.3);
  });

  it("falls back when score is null in valid JSON", async () => {
    const llm = mockLLM([
      JSON.stringify({ findings: [] }),
      JSON.stringify({ score: null, confidence: null, rationale: "" }),
    ]);

    const result = await evaluateCategory({
      llm,
      category: "incident-resp",
      reportText: "...",
    });

    expect(Number.isFinite(result.score)).toBe(true);
    expect(Number.isFinite(result.confidence)).toBe(true);
  });
});
