import { trace } from "@opentelemetry/api";
import {
  parseModelConfig,
  type PromptProvider,
} from "../prompts/promptProvider.js";
import type {
  CriticOutput,
  ExtractedFinding,
  GeneratorOutput,
  LLMClient,
  Question,
  QuestionResult,
} from "../types.js";

const tracer = trace.getTracer("langfuse-mirror-agent");

const GENERATOR_SCHEMA = {
  type: "OBJECT",
  properties: {
    findings: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          quotedText: { type: "STRING" },
          source: { type: "STRING" },
        },
        required: ["quotedText", "source"],
      },
    },
    score: { type: "INTEGER", minimum: 1, maximum: 5 },
    confidence: { type: "NUMBER", minimum: 0, maximum: 1 },
    rationale: { type: "STRING" },
  },
  required: ["findings", "score", "confidence", "rationale"],
};

const CRITIC_SCHEMA = {
  type: "OBJECT",
  properties: {
    hasIssues: { type: "BOOLEAN" },
    feedback: { type: "STRING" },
  },
  required: ["hasIssues", "feedback"],
};

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

const safeJsonParse = <T>(raw: string): T | null => {
  try {
    return JSON.parse(raw) as T;
  } catch {
    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      return JSON.parse(match[0]) as T;
    } catch {
      return null;
    }
  }
};

const FALLBACK_GENERATOR: GeneratorOutput = {
  findings: [],
  score: 1,
  confidence: 0.1,
  rationale: "LLM 応答を解釈できませんでした",
};

const normalizeGenerator = (raw: string): GeneratorOutput => {
  const parsed = safeJsonParse<{
    findings?: unknown;
    score?: unknown;
    confidence?: unknown;
    rationale?: unknown;
  }>(raw);
  if (!parsed) return FALLBACK_GENERATOR;

  const findings: ExtractedFinding[] = Array.isArray(parsed.findings)
    ? (parsed.findings as Array<{ quotedText?: unknown; source?: unknown }>)
        .filter(
          (f) =>
            typeof f?.quotedText === "string" && typeof f?.source === "string",
        )
        .map((f) => ({
          quotedText: f.quotedText as string,
          source: f.source as string,
        }))
    : [];

  const hasValidScore =
    typeof parsed.score === "number" && Number.isFinite(parsed.score);
  const hasValidConfidence =
    typeof parsed.confidence === "number" &&
    Number.isFinite(parsed.confidence);

  return {
    findings,
    score: hasValidScore ? clamp(parsed.score as number, 1, 5) : 1,
    confidence:
      hasValidScore && hasValidConfidence
        ? clamp(parsed.confidence as number, 0, 1)
        : 0.2,
    rationale:
      typeof parsed.rationale === "string" ? parsed.rationale : "",
  };
};

const normalizeCritic = (raw: string): CriticOutput => {
  const parsed = safeJsonParse<{ hasIssues?: unknown; feedback?: unknown }>(
    raw,
  );
  if (!parsed) return { hasIssues: false, feedback: "" };
  return {
    hasIssues: parsed.hasIssues === true,
    feedback: typeof parsed.feedback === "string" ? parsed.feedback : "",
  };
};

const buildReviseContext = (
  previousAttempt: GeneratorOutput,
  criticFeedback: string,
): string =>
  [
    "",
    "前回の評価:",
    JSON.stringify(previousAttempt),
    "",
    "Critic からの指摘:",
    criticFeedback,
    "",
    "指摘を反映して再評価してください。",
  ].join("\n");

export type EvaluateQuestionInput = {
  llm: LLMClient;
  prompts: PromptProvider;
  question: Question;
  reportText: string;
};

export async function evaluateQuestion(
  input: EvaluateQuestionInput,
): Promise<QuestionResult> {
  const { llm, prompts, question, reportText } = input;

  return tracer.startActiveSpan(`question.${question.id}`, async (qSpan) => {
    try {
      qSpan.setAttribute("question.id", question.id);
      qSpan.setAttribute("question.category", question.category);
      qSpan.setAttribute(
        "langfuse.observation.input",
        JSON.stringify({ question, reportText }),
      );

      const generatorTpl = await prompts.getGenerator();
      const criticTpl = await prompts.getCritic();
      const generatorModelConfig = parseModelConfig(generatorTpl.config);
      const criticModelConfig = parseModelConfig(criticTpl.config);

      const initial = await tracer.startActiveSpan(
        `${question.id}.generator`,
        async (span) => {
          try {
            const systemPrompt = generatorTpl.compile({
              question_prompt: question.prompt,
              rubric: question.rubric,
              additional_context: "",
            });
            span.setAttribute("langfuse.prompt.name", generatorTpl.name);
            span.setAttribute("langfuse.prompt.version", generatorTpl.version);
            span.setAttribute(
              "langfuse.observation.input",
              JSON.stringify({ question, reportText }),
            );
            const raw = await llm.chat({
              systemPrompt,
              userPrompt: reportText,
              responseSchema: GENERATOR_SCHEMA,
              modelConfig: generatorModelConfig,
            });
            const result = normalizeGenerator(raw);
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

      const critic = await tracer.startActiveSpan(
        `${question.id}.critic`,
        async (span) => {
          try {
            const systemPrompt = criticTpl.compile({
              question_prompt: question.prompt,
              rubric: question.rubric,
            });
            span.setAttribute("langfuse.prompt.name", criticTpl.name);
            span.setAttribute("langfuse.prompt.version", criticTpl.version);
            span.setAttribute(
              "langfuse.observation.input",
              JSON.stringify(initial),
            );
            const raw = await llm.chat({
              systemPrompt,
              userPrompt: JSON.stringify(initial),
              responseSchema: CRITIC_SCHEMA,
              modelConfig: criticModelConfig,
            });
            const result = normalizeCritic(raw);
            span.setAttribute(
              "langfuse.observation.output",
              JSON.stringify(result),
            );
            span.setAttribute("critic.has_issues", result.hasIssues);
            return result;
          } finally {
            span.end();
          }
        },
      );

      let final = initial;
      let revised = false;
      let criticFeedback: string | null = null;

      if (critic.hasIssues) {
        criticFeedback = critic.feedback;
        final = await tracer.startActiveSpan(
          `${question.id}.revise`,
          async (span) => {
            try {
              const reviseContext = buildReviseContext(initial, critic.feedback);
              const systemPrompt = generatorTpl.compile({
                question_prompt: question.prompt,
                rubric: question.rubric,
                additional_context: reviseContext,
              });
              span.setAttribute("langfuse.prompt.name", generatorTpl.name);
              span.setAttribute(
                "langfuse.prompt.version",
                generatorTpl.version,
              );
              span.setAttribute(
                "langfuse.observation.input",
                JSON.stringify({
                  previousAttempt: initial,
                  criticFeedback: critic.feedback,
                }),
              );
              const raw = await llm.chat({
                systemPrompt,
                userPrompt: reportText,
                responseSchema: GENERATOR_SCHEMA,
                modelConfig: generatorModelConfig,
              });
              const result = normalizeGenerator(raw);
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
        revised = true;
      }

      const questionResult: QuestionResult = {
        questionId: question.id,
        category: question.category,
        findings: final.findings,
        score: final.score,
        confidence: final.confidence,
        rationale: final.rationale,
        criticFeedback,
        revised,
      };

      qSpan.setAttribute("question.score", questionResult.score);
      qSpan.setAttribute("question.confidence", questionResult.confidence);
      qSpan.setAttribute("question.revised", revised);
      qSpan.setAttribute(
        "langfuse.observation.output",
        JSON.stringify(questionResult),
      );

      return questionResult;
    } finally {
      qSpan.end();
    }
  });
}
