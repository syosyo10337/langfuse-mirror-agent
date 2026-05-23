import { describe, expect, it } from "vitest";
import { applyRuleFilter } from "../ruleFilter.js";
import type {
  CrosscheckResult,
  ModuleResult,
  QuestionResult,
  SecurityCategory,
} from "../types.js";

const q = (
  id: string,
  category: SecurityCategory,
  score: number,
  confidence: number,
  revised = false,
  criticFeedback: string | null = null,
): QuestionResult => ({
  questionId: id,
  category,
  findings: [],
  score,
  confidence,
  rationale: "",
  revised,
  criticFeedback,
});

const aggregate = (questions: QuestionResult[]): ModuleResult => {
  const category = questions[0].category;
  const aggregateScore =
    questions.reduce((s, qr) => s + qr.score, 0) / questions.length;
  const aggregateConfidence =
    questions.reduce((s, qr) => s + qr.confidence, 0) / questions.length;
  return { category, questions, aggregateScore, aggregateConfidence };
};

const cleanCrosscheck: CrosscheckResult = {
  scores: { "access-mgmt": 3, "data-protect": 3, "incident-resp": 3 },
  scoreVariance: 0,
  inconsistencies: [],
  needsReview: false,
};

describe("applyRuleFilter", () => {
  it("preserves modules in the report", () => {
    const modules: ModuleResult[] = [
      aggregate([q("Q01", "access-mgmt", 4, 0.9)]),
      aggregate([q("Q02", "data-protect", 3, 0.9)]),
    ];
    const report = applyRuleFilter({
      modules,
      crosscheck: cleanCrosscheck,
      confidenceThreshold: 0.6,
    });
    expect(report.modules).toEqual(modules);
  });

  it("flags low-confidence questions", () => {
    const modules: ModuleResult[] = [
      aggregate([
        q("Q01", "access-mgmt", 4, 0.9),
        q("Q02", "access-mgmt", 2, 0.3),
      ]),
    ];
    const report = applyRuleFilter({
      modules,
      crosscheck: cleanCrosscheck,
      confidenceThreshold: 0.6,
    });
    const lowConf = report.reviewItems.filter((r) =>
      r.reason.includes("信頼度"),
    );
    expect(lowConf).toHaveLength(1);
    expect(lowConf[0].questionId).toBe("Q02");
  });

  it("flags revised questions as review items", () => {
    const modules: ModuleResult[] = [
      aggregate([q("Q01", "access-mgmt", 3, 0.9, true, "evidence 不足")]),
    ];
    const report = applyRuleFilter({
      modules,
      crosscheck: cleanCrosscheck,
      confidenceThreshold: 0.6,
    });
    expect(
      report.reviewItems.some(
        (r) => r.reason.includes("Critic") && r.questionId === "Q01",
      ),
    ).toBe(true);
  });

  it("includes crosscheck inconsistencies", () => {
    const modules: ModuleResult[] = [
      aggregate([q("Q01", "access-mgmt", 5, 0.9)]),
    ];
    const crosscheckWithIssue: CrosscheckResult = {
      scores: { "access-mgmt": 5, "data-protect": 1, "incident-resp": 3 },
      scoreVariance: 3,
      inconsistencies: ["スコア差が大きい"],
      needsReview: true,
    };
    const report = applyRuleFilter({
      modules,
      crosscheck: crosscheckWithIssue,
      confidenceThreshold: 0.6,
    });
    expect(report.needsHumanReview).toBe(true);
    expect(
      report.reviewItems.some((r) => r.reason.includes("スコア差")),
    ).toBe(true);
  });

  it("computes finalScore from all question scores", () => {
    const modules: ModuleResult[] = [
      aggregate([
        q("Q01", "access-mgmt", 4, 0.9),
        q("Q02", "access-mgmt", 2, 0.9),
      ]),
      aggregate([q("Q03", "data-protect", 3, 0.9)]),
    ];
    const report = applyRuleFilter({
      modules,
      crosscheck: cleanCrosscheck,
      confidenceThreshold: 0.6,
    });
    expect(report.finalScore).toBeCloseTo((4 + 2 + 3) / 3, 5);
  });

  it("marks clean when all confidences high, no revisions, no crosscheck issues", () => {
    const modules: ModuleResult[] = [
      aggregate([q("Q01", "access-mgmt", 4, 0.95)]),
      aggregate([q("Q02", "data-protect", 3, 0.9)]),
    ];
    const report = applyRuleFilter({
      modules,
      crosscheck: cleanCrosscheck,
      confidenceThreshold: 0.6,
    });
    expect(report.needsHumanReview).toBe(false);
    expect(report.reviewItems).toHaveLength(0);
  });
});
