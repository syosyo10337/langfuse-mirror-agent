import { describe, expect, it, vi } from "vitest";
import { runPipeline } from "../pipeline.js";
import { StaticPromptProvider } from "../prompts/promptProvider.js";
import type {
  ChecksheetInput,
  LLMClient,
  Question,
  SecurityCategory,
} from "../types.js";

const prompts = new StaticPromptProvider();

const makeQuestion = (
  id: string,
  category: SecurityCategory,
): Question => ({
  id,
  category,
  prompt: `${id} の設問本文`,
  rubric: "1-5 のスコア基準",
});

const fixedInput: ChecksheetInput = {
  companyName: "Test Co.",
  reportText: "レポート本文 ...",
  questions: [
    makeQuestion("Q01", "access-mgmt"),
    makeQuestion("Q02", "access-mgmt"),
    makeQuestion("Q03", "data-protect"),
    makeQuestion("Q04", "data-protect"),
    makeQuestion("Q05", "incident-resp"),
  ],
};

// LLM mock that recognizes which stage it's being called for by inspecting prompts
const buildLLM = (
  config: {
    generatorScore?: number;
    generatorConfidence?: number;
    criticHasIssues?: boolean;
    reviseScore?: number;
    reviseConfidence?: number;
  } = {},
): LLMClient => {
  return {
    chat: vi.fn(async ({ systemPrompt, userPrompt }) => {
      const isCritic = systemPrompt.includes("レビュアー");
      const isRevise = systemPrompt.includes("Critic からの指摘");

      if (isCritic) {
        return JSON.stringify({
          hasIssues: config.criticHasIssues ?? false,
          feedback: config.criticHasIssues ? "evidence 不足" : "問題なし",
        });
      }

      if (isRevise) {
        return JSON.stringify({
          findings: [],
          score: config.reviseScore ?? 2,
          confidence: config.reviseConfidence ?? 0.5,
          rationale: "revise 後",
        });
      }

      // generator (initial)
      return JSON.stringify({
        findings: [
          { quotedText: `${userPrompt.slice(0, 10)}...`, source: "p.1" },
        ],
        score: config.generatorScore ?? 4,
        confidence: config.generatorConfidence ?? 0.9,
        rationale: "generator 初回",
      });
    }),
  };
};

describe("runPipeline (question-based)", () => {
  it("aggregates questions into 3 module results", async () => {
    const llm = buildLLM({ generatorScore: 4, criticHasIssues: false });

    const report = await runPipeline({
      llm,
      prompts,
      input: fixedInput,
      confidenceThreshold: 0.6,
    });

    expect(report.modules).toHaveLength(3);
    const accessMgmt = report.modules.find((m) => m.category === "access-mgmt");
    expect(accessMgmt?.questions).toHaveLength(2);
    const incident = report.modules.find(
      (m) => m.category === "incident-resp",
    );
    expect(incident?.questions).toHaveLength(1);
  });

  it("makes exactly 2 LLM calls per question when critic has no issues", async () => {
    const llm = buildLLM({ criticHasIssues: false });

    await runPipeline({ llm, prompts, input: fixedInput, confidenceThreshold: 0.6 });

    // 5 questions × 2 calls (generator + critic) = 10
    expect(llm.chat).toHaveBeenCalledTimes(10);
  });

  it("makes 3 LLM calls per question when critic raises issues (revise triggered)", async () => {
    const llm = buildLLM({ criticHasIssues: true });

    const report = await runPipeline({
      llm,
      prompts,
      input: fixedInput,
      confidenceThreshold: 0.6,
    });

    // 5 questions × 3 calls (generator + critic + revise) = 15
    expect(llm.chat).toHaveBeenCalledTimes(15);
    const revisedCount = report.modules
      .flatMap((m) => m.questions)
      .filter((q) => q.revised).length;
    expect(revisedCount).toBe(5);
  });

  it("runs all questions in parallel (max in-flight generator calls = total questions)", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const llm: LLMClient = {
      chat: vi.fn(async ({ systemPrompt }) => {
        const isFirstGenerator =
          !systemPrompt.includes("レビュアー") &&
          !systemPrompt.includes("Critic からの指摘");

        if (isFirstGenerator) {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise((r) => setTimeout(r, 20));
          inFlight -= 1;
          return JSON.stringify({
            findings: [],
            score: 3,
            confidence: 0.8,
            rationale: "",
          });
        }

        return JSON.stringify({ hasIssues: false, feedback: "" });
      }),
    };

    await runPipeline({ llm, prompts, input: fixedInput, confidenceThreshold: 0.6 });

    expect(maxInFlight).toBe(5);
  });

  it("flags revised questions in reviewItems", async () => {
    const llm = buildLLM({ criticHasIssues: true });

    const report = await runPipeline({
      llm,
      prompts,
      input: fixedInput,
      confidenceThreshold: 0.6,
    });

    expect(report.needsHumanReview).toBe(true);
    const criticReviewItems = report.reviewItems.filter((r) =>
      r.reason.includes("Critic"),
    );
    expect(criticReviewItems.length).toBeGreaterThanOrEqual(5);
  });
});
