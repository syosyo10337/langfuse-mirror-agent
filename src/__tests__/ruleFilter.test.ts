import { describe, expect, it } from "vitest";
import { applyRuleFilter } from "../ruleFilter.js";
import type { CrosscheckResult, ModuleResult } from "../types.js";

const makeModuleResult = (
  overrides: Partial<ModuleResult> = {},
): ModuleResult => ({
  category: "access-mgmt",
  findings: [],
  score: 3,
  confidence: 0.8,
  rationale: "default",
  ...overrides,
});

const cleanCrosscheck: CrosscheckResult = {
  scores: { "access-mgmt": 3, "data-protect": 3, "incident-resp": 3 },
  scoreVariance: 0,
  inconsistencies: [],
  needsReview: false,
};

describe("applyRuleFilter", () => {
  it("returns a report containing the original module results", () => {
    const modules: ModuleResult[] = [
      makeModuleResult({ category: "access-mgmt" }),
      makeModuleResult({ category: "data-protect" }),
      makeModuleResult({ category: "incident-resp" }),
    ];

    const report = applyRuleFilter({
      modules,
      crosscheck: cleanCrosscheck,
      confidenceThreshold: 0.6,
    });

    expect(report.modules).toEqual(modules);
  });

  it("flags low-confidence modules as review items", () => {
    const modules: ModuleResult[] = [
      makeModuleResult({ category: "access-mgmt", confidence: 0.9 }),
      makeModuleResult({ category: "data-protect", confidence: 0.4 }),
      makeModuleResult({ category: "incident-resp", confidence: 0.55 }),
    ];

    const report = applyRuleFilter({
      modules,
      crosscheck: cleanCrosscheck,
      confidenceThreshold: 0.6,
    });

    expect(report.reviewItems).toHaveLength(2);
    expect(report.reviewItems.map((r) => r.category)).toEqual([
      "data-protect",
      "incident-resp",
    ]);
    expect(report.needsHumanReview).toBe(true);
  });

  it("includes crosscheck inconsistencies as review items", () => {
    const modules: ModuleResult[] = [
      makeModuleResult({ category: "access-mgmt", confidence: 0.9 }),
      makeModuleResult({ category: "data-protect", confidence: 0.9 }),
      makeModuleResult({ category: "incident-resp", confidence: 0.9 }),
    ];
    const crosscheckWithIssue: CrosscheckResult = {
      scores: { "access-mgmt": 5, "data-protect": 1, "incident-resp": 3 },
      scoreVariance: 2.67,
      inconsistencies: ["access-mgmt と data-protect のスコア差が大きい"],
      needsReview: true,
    };

    const report = applyRuleFilter({
      modules,
      crosscheck: crosscheckWithIssue,
      confidenceThreshold: 0.6,
    });

    expect(report.needsHumanReview).toBe(true);
    expect(report.reviewItems.some((r) => r.reason.includes("スコア差"))).toBe(
      true,
    );
  });

  it("computes finalScore as average of module scores", () => {
    const modules: ModuleResult[] = [
      makeModuleResult({ category: "access-mgmt", score: 4 }),
      makeModuleResult({ category: "data-protect", score: 2 }),
      makeModuleResult({ category: "incident-resp", score: 3 }),
    ];

    const report = applyRuleFilter({
      modules,
      crosscheck: cleanCrosscheck,
      confidenceThreshold: 0.6,
    });

    expect(report.finalScore).toBe(3);
  });

  it("marks as not needing human review when all confidences are high and no inconsistencies", () => {
    const modules: ModuleResult[] = [
      makeModuleResult({ category: "access-mgmt", confidence: 0.95 }),
      makeModuleResult({ category: "data-protect", confidence: 0.9 }),
      makeModuleResult({ category: "incident-resp", confidence: 0.85 }),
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
