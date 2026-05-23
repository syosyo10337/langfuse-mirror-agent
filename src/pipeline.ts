import { trace } from "@opentelemetry/api";
import { crosscheckModuleResults } from "./crosscheck.js";
import { evaluateCategory } from "./modules/evaluator.js";
import { applyRuleFilter } from "./ruleFilter.js";
import type {
  FilteredReport,
  LLMClient,
  PipelineInput,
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
  input: PipelineInput;
  confidenceThreshold: number;
};

export async function runPipeline(
  args: RunPipelineInput,
): Promise<FilteredReport> {
  const { llm, input, confidenceThreshold } = args;

  return tracer.startActiveSpan("report.evaluate", async (rootSpan) => {
    try {
      rootSpan.setAttribute("company.name", input.companyName);
      rootSpan.setAttribute("input.text_length", input.reportText.length);

      const modules = await Promise.all(
        CATEGORIES.map((category) =>
          evaluateCategory({
            llm,
            category,
            reportText: input.reportText,
          }),
        ),
      );

      const crosscheck = await tracer.startActiveSpan(
        "crosscheck",
        async (span) => {
          try {
            const result = crosscheckModuleResults(modules);
            span.setAttribute("variance", result.scoreVariance);
            span.setAttribute("needs_review", result.needsReview);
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
            const result = applyRuleFilter({
              modules,
              crosscheck,
              confidenceThreshold,
            });
            span.setAttribute("final_score", result.finalScore);
            span.setAttribute("needs_human_review", result.needsHumanReview);
            span.setAttribute("review_items", result.reviewItems.length);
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

      return report;
    } finally {
      rootSpan.end();
    }
  });
}
