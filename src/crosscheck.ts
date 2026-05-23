import type {
  CrosscheckResult,
  ModuleResult,
  SecurityCategory,
} from "./types.js";

const SCORE_GAP_THRESHOLD = 3;
const CONFIDENCE_FLOOR = 0.5;

export function crosscheckModuleResults(
  modules: ModuleResult[],
): CrosscheckResult {
  const scores = modules.reduce(
    (acc, m) => {
      acc[m.category] = m.aggregateScore;
      return acc;
    },
    {} as Record<SecurityCategory, number>,
  );

  const values = modules.map((m) => m.aggregateScore);
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  const scoreVariance =
    values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length;

  const inconsistencies: string[] = [];

  for (let i = 0; i < modules.length; i++) {
    for (let j = i + 1; j < modules.length; j++) {
      const a = modules[i];
      const b = modules[j];
      if (
        Math.abs(a.aggregateScore - b.aggregateScore) >= SCORE_GAP_THRESHOLD
      ) {
        inconsistencies.push(
          `${a.category} (${a.aggregateScore.toFixed(2)}) と ${b.category} (${b.aggregateScore.toFixed(
            2,
          )}) の集約スコア差が大きい`,
        );
      }
    }
  }

  for (const m of modules) {
    if (m.aggregateConfidence < CONFIDENCE_FLOOR) {
      inconsistencies.push(
        `${m.category} の集約信頼度 ${m.aggregateConfidence.toFixed(2)} が低い`,
      );
    }
  }

  return {
    scores,
    scoreVariance,
    inconsistencies,
    needsReview: inconsistencies.length > 0,
  };
}
