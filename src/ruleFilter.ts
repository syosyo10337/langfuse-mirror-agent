import type {
  CrosscheckResult,
  FilteredReport,
  ModuleResult,
  ReviewItem,
} from "./types.js";

export type RuleFilterInput = {
  modules: ModuleResult[];
  crosscheck: CrosscheckResult;
  confidenceThreshold: number;
};

export function applyRuleFilter(input: RuleFilterInput): FilteredReport {
  const { modules, crosscheck, confidenceThreshold } = input;

  const reviewItems: ReviewItem[] = [];

  for (const m of modules) {
    if (m.confidence < confidenceThreshold) {
      reviewItems.push({
        category: m.category,
        reason: `信頼度 ${m.confidence.toFixed(2)} が閾値 ${confidenceThreshold} 未満`,
        confidence: m.confidence,
      });
    }
  }

  if (crosscheck.needsReview) {
    for (const issue of crosscheck.inconsistencies) {
      reviewItems.push({
        category: "access-mgmt",
        reason: issue,
        confidence: 0,
      });
    }
  }

  const finalScore =
    modules.reduce((sum, m) => sum + m.score, 0) / modules.length;

  return {
    modules,
    crosscheck,
    reviewItems,
    needsHumanReview: reviewItems.length > 0,
    finalScore,
  };
}
