import { describe, expect, it } from "vitest";
import { crosscheckModuleResults } from "../crosscheck.js";
import type { ModuleResult, SecurityCategory } from "../types.js";

const m = (
  category: SecurityCategory,
  aggregateScore: number,
  aggregateConfidence = 0.9,
): ModuleResult => ({
  category,
  questions: [],
  aggregateScore,
  aggregateConfidence,
});

describe("crosscheckModuleResults", () => {
  it("collects aggregate scores into a category-keyed record", () => {
    const result = crosscheckModuleResults([
      m("access-mgmt", 4),
      m("data-protect", 3),
      m("incident-resp", 5),
    ]);

    expect(result.scores).toEqual({
      "access-mgmt": 4,
      "data-protect": 3,
      "incident-resp": 5,
    });
  });

  it("computes variance of aggregate scores", () => {
    const result = crosscheckModuleResults([
      m("access-mgmt", 2),
      m("data-protect", 3),
      m("incident-resp", 4),
    ]);
    expect(result.scoreVariance).toBeCloseTo(2 / 3, 5);
  });

  it("flags inconsistency when score gap >= 3", () => {
    const result = crosscheckModuleResults([
      m("access-mgmt", 5),
      m("data-protect", 1),
      m("incident-resp", 3),
    ]);
    expect(result.needsReview).toBe(true);
    expect(result.inconsistencies.length).toBeGreaterThan(0);
  });

  it("flags low aggregate confidence (< 0.5)", () => {
    const result = crosscheckModuleResults([
      m("access-mgmt", 3, 0.9),
      m("data-protect", 3, 0.3),
      m("incident-resp", 3, 0.9),
    ]);
    expect(result.needsReview).toBe(true);
    expect(
      result.inconsistencies.some((i) => i.includes("集約信頼度")),
    ).toBe(true);
  });

  it("returns clean when all scores close and confidence high", () => {
    const result = crosscheckModuleResults([
      m("access-mgmt", 3),
      m("data-protect", 4),
      m("incident-resp", 3),
    ]);
    expect(result.needsReview).toBe(false);
    expect(result.inconsistencies).toHaveLength(0);
  });
});
