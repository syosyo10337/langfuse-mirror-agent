import { describe, expect, it, vi } from "vitest";
import { runPipeline } from "../pipeline.js";
import type { LLMClient, SecurityCategory } from "../types.js";

const stubResponses = (
  byCategory: Partial<Record<SecurityCategory, { score: number; confidence: number }>>,
): LLMClient => {
  const counters: Record<SecurityCategory, number> = {
    "access-mgmt": 0,
    "data-protect": 0,
    "incident-resp": 0,
  };

  return {
    chat: vi.fn(async ({ systemPrompt }) => {
      const category = (Object.keys(byCategory) as SecurityCategory[]).find((c) =>
        systemPrompt.includes(categoryHint(c)),
      );
      if (!category) {
        throw new Error(`no stub for systemPrompt: ${systemPrompt}`);
      }
      counters[category] += 1;

      if (counters[category] === 1) {
        return JSON.stringify({
          findings: [
            { quotedText: `${category} に関する記載`, source: "p.1" },
          ],
        });
      }

      const cfg = byCategory[category];
      if (!cfg) throw new Error(`missing config for ${category}`);
      return JSON.stringify({
        score: cfg.score,
        confidence: cfg.confidence,
        rationale: `${category} の評価`,
      });
    }),
  };
};

const categoryHint = (c: SecurityCategory): string => {
  switch (c) {
    case "access-mgmt":
      return "認証・アクセス管理";
    case "data-protect":
      return "データ保護";
    case "incident-resp":
      return "インシデント対応";
  }
};

describe("runPipeline", () => {
  it("returns a filtered report aggregating 3 module results", async () => {
    const llm = stubResponses({
      "access-mgmt": { score: 4, confidence: 0.9 },
      "data-protect": { score: 3, confidence: 0.9 },
      "incident-resp": { score: 3, confidence: 0.9 },
    });

    const report = await runPipeline({
      llm,
      input: {
        companyName: "Acme",
        reportText: "本レポートにはセキュリティ施策が記載されています...",
      },
      confidenceThreshold: 0.6,
    });

    expect(report.modules).toHaveLength(3);
    expect(report.modules.map((m) => m.category).sort()).toEqual([
      "access-mgmt",
      "data-protect",
      "incident-resp",
    ]);
    expect(report.finalScore).toBeCloseTo((4 + 3 + 3) / 3);
  });

  it("invokes the LLM 6 times in total (2 steps x 3 modules)", async () => {
    const llm = stubResponses({
      "access-mgmt": { score: 3, confidence: 0.9 },
      "data-protect": { score: 3, confidence: 0.9 },
      "incident-resp": { score: 3, confidence: 0.9 },
    });

    await runPipeline({
      llm,
      input: { companyName: "A", reportText: "..." },
      confidenceThreshold: 0.6,
    });

    expect(llm.chat).toHaveBeenCalledTimes(6);
  });

  it("runs the 3 modules in parallel (max concurrent step1 calls >= 3)", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const llm: LLMClient = {
      chat: vi.fn(async ({ systemPrompt }) => {
        const isStep1 = systemPrompt.includes("抽出");
        if (isStep1) {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise((r) => setTimeout(r, 20));
          inFlight -= 1;
          return JSON.stringify({ findings: [] });
        }
        return JSON.stringify({
          score: 3,
          confidence: 0.8,
          rationale: "",
        });
      }),
    };

    await runPipeline({
      llm,
      input: { companyName: "A", reportText: "..." },
      confidenceThreshold: 0.6,
    });

    expect(maxInFlight).toBe(3);
  });

  it("flags review when one module returns low confidence", async () => {
    const llm = stubResponses({
      "access-mgmt": { score: 3, confidence: 0.9 },
      "data-protect": { score: 3, confidence: 0.3 },
      "incident-resp": { score: 3, confidence: 0.9 },
    });

    const report = await runPipeline({
      llm,
      input: { companyName: "A", reportText: "..." },
      confidenceThreshold: 0.6,
    });

    expect(report.needsHumanReview).toBe(true);
    expect(
      report.reviewItems.some((r) => r.category === "data-protect"),
    ).toBe(true);
  });
});
