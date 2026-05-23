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
    for (const q of m.questions) {
      if (q.confidence < confidenceThreshold) {
        reviewItems.push({
          questionId: q.questionId,
          category: m.category,
          reason: `信頼度 ${q.confidence.toFixed(2)} が閾値 ${confidenceThreshold} 未満`,
          confidence: q.confidence,
        });
      }
      if (q.revised) {
        reviewItems.push({
          questionId: q.questionId,
          category: m.category,
          reason: `Critic 指摘により再評価: ${q.criticFeedback ?? ""}`,
          confidence: q.confidence,
        });
      }
    }
  }

  if (crosscheck.needsReview) {
    for (const issue of crosscheck.inconsistencies) {
      reviewItems.push({
        questionId: null,
        category: "access-mgmt",
        reason: issue,
        confidence: 0,
      });
    }
  }

  const allQuestionScores = modules.flatMap((m) =>
    m.questions.map((q) => q.score),
  );
  const finalScore =
    allQuestionScores.length > 0
      ? allQuestionScores.reduce((s, v) => s + v, 0) /
        allQuestionScores.length
      : 0;

  return {
    modules,
    crosscheck,
    reviewItems,
    needsHumanReview: reviewItems.length > 0,
    finalScore,
  };
}
