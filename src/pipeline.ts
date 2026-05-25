import { trace } from "@opentelemetry/api";
import { crosscheckModuleResults } from "./crosscheck.js";
import { evaluateQuestion } from "./modules/evaluator.js";
import type { PromptProvider } from "./prompts/promptProvider.js";
import { applyRuleFilter } from "./ruleFilter.js";
import type {
  ChecksheetInput,
  FilteredReport,
  LLMClient,
  ModuleResult,
  Question,
  QuestionResult,
  SecurityCategory,
} from "./types.js";

const tracer = trace.getTracer("langfuse-mirror-agent");

const CATEGORIES: SecurityCategory[] = [
  "access-mgmt",
  "data-protect",
  "incident-resp",
];

export type RunPipelineInput = {
  llm: LLMClient;
  prompts: PromptProvider;
  input: ChecksheetInput;
  confidenceThreshold: number;
};

const groupByCategory = (questions: Question[]): Map<SecurityCategory, Question[]> => {
  const map = new Map<SecurityCategory, Question[]>();
  for (const c of CATEGORIES) map.set(c, []);
  for (const q of questions) {
    const list = map.get(q.category);
    if (list) list.push(q);
  }
  return map;
};

const aggregateModule = (
  category: SecurityCategory,
  questions: QuestionResult[],
): ModuleResult => {
  if (questions.length === 0) {
    return { category, questions, aggregateScore: 0, aggregateConfidence: 0 };
  }
  return {
    category,
    questions,
    aggregateScore:
      questions.reduce((s, q) => s + q.score, 0) / questions.length,
    aggregateConfidence:
      questions.reduce((s, q) => s + q.confidence, 0) / questions.length,
  };
};

export async function runPipeline(
  args: RunPipelineInput,
): Promise<FilteredReport> {
  const { llm, prompts, input, confidenceThreshold } = args;

  return tracer.startActiveSpan("checksheet.evaluate", async (rootSpan) => {
    try {
      rootSpan.setAttribute("company.name", input.companyName);
      rootSpan.setAttribute("checksheet.question_count", input.questions.length);
      rootSpan.setAttribute("langfuse.trace.input", JSON.stringify(input));
      rootSpan.setAttribute("langfuse.observation.input", JSON.stringify(input));

      const grouped = groupByCategory(input.questions);

      const modules = await Promise.all(
        CATEGORIES.map(async (category) => {
          const questions = grouped.get(category) ?? [];
          if (questions.length === 0) {
            return aggregateModule(category, []);
          }

          return tracer.startActiveSpan(
            `module.${category}`,
            async (moduleSpan) => {
              try {
                moduleSpan.setAttribute(
                  "langfuse.observation.input",
                  JSON.stringify(questions),
                );

                const results = await Promise.all(
                  questions.map((q) =>
                    evaluateQuestion({
                      llm,
                      prompts,
                      question: q,
                      reportText: input.reportText,
                    }),
                  ),
                );

                const moduleResult = aggregateModule(category, results);

                moduleSpan.setAttribute(
                  "module.aggregate_score",
                  moduleResult.aggregateScore,
                );
                moduleSpan.setAttribute(
                  "module.aggregate_confidence",
                  moduleResult.aggregateConfidence,
                );
                moduleSpan.setAttribute(
                  "langfuse.observation.output",
                  JSON.stringify(moduleResult),
                );

                return moduleResult;
              } finally {
                moduleSpan.end();
              }
            },
          );
        }),
      );

      const crosscheck = await tracer.startActiveSpan(
        "crosscheck",
        async (span) => {
          try {
            span.setAttribute(
              "langfuse.observation.input",
              JSON.stringify(modules),
            );
            const result = crosscheckModuleResults(modules);
            span.setAttribute("variance", result.scoreVariance);
            span.setAttribute("needs_review", result.needsReview);
            span.setAttribute(
              "langfuse.observation.output",
              JSON.stringify(result),
            );
            return result;
          } finally {
            span.end();
          }
        },
      );

      const report = await tracer.startActiveSpan(
        "rule-filter",
        async (span) => {
          try {
            span.setAttribute(
              "langfuse.observation.input",
              JSON.stringify({ modules, crosscheck, confidenceThreshold }),
            );
            const result = applyRuleFilter({
              modules,
              crosscheck,
              confidenceThreshold,
            });
            span.setAttribute("final_score", result.finalScore);
            span.setAttribute("needs_human_review", result.needsHumanReview);
            span.setAttribute("review_items", result.reviewItems.length);
            span.setAttribute(
              "langfuse.observation.output",
              JSON.stringify(result),
            );
            return result;
          } finally {
            span.end();
          }
        },
      );

      rootSpan.setAttribute("report.final_score", report.finalScore);
      rootSpan.setAttribute(
        "report.needs_human_review",
        report.needsHumanReview,
      );
      rootSpan.setAttribute("langfuse.trace.output", JSON.stringify(report));
      rootSpan.setAttribute(
        "langfuse.observation.output",
        JSON.stringify(report),
      );

      return report;
    } finally {
      rootSpan.end();
    }
  });
}
