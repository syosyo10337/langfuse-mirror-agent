import { trace } from "@opentelemetry/api";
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

const runGenerator = async (
  llm: LLMClient,
  question: Question,
  reportText: string,
  previousAttempt?: GeneratorOutput,
  criticFeedback?: string,
): Promise<GeneratorOutput> => {
  const systemPrompt = [
    "あなたはセキュリティチェックシート評価者です。",
    `設問: ${question.prompt}`,
    `スコアリング基準: ${question.rubric}`,
    "レポートから関連記述を抽出し、1-5 でスコアリングし、confidence と rationale を返してください。",
    "JSON で返却。",
  ]
    .concat(
      previousAttempt && criticFeedback
        ? [
            "",
            "前回の評価:",
            JSON.stringify(previousAttempt),
            "",
            "Critic からの指摘:",
            criticFeedback,
            "",
            "指摘を反映して再評価してください。",
          ]
        : [],
    )
    .join("\n");

  const raw = await llm.chat({
    systemPrompt,
    userPrompt: reportText,
    responseSchema: GENERATOR_SCHEMA,
  });

  return normalizeGenerator(raw);
};

const runCritic = async (
  llm: LLMClient,
  question: Question,
  candidate: GeneratorOutput,
): Promise<CriticOutput> => {
  const systemPrompt = [
    "あなたはセキュリティ評価のレビュアーです。以下の評価をレビューし、問題があれば指摘してください。",
    `設問: ${question.prompt}`,
    `基準: ${question.rubric}`,
    "観点: (1) 評価対象の記述が rubric と整合 (2) score と findings の不一致 (3) confidence が高すぎる/低すぎる",
    "問題があれば hasIssues=true、無ければ false。feedback には具体的な指摘を 1-2 文で。",
    "JSON で返却。",
  ].join("\n");

  const userPrompt = JSON.stringify(candidate);

  const raw = await llm.chat({
    systemPrompt,
    userPrompt,
    responseSchema: CRITIC_SCHEMA,
  });

  return normalizeCritic(raw);
};

export type EvaluateQuestionInput = {
  llm: LLMClient;
  question: Question;
  reportText: string;
};

export async function evaluateQuestion(
  input: EvaluateQuestionInput,
): Promise<QuestionResult> {
  const { llm, question, reportText } = input;

  return tracer.startActiveSpan(`question.${question.id}`, async (qSpan) => {
    try {
      qSpan.setAttribute("question.id", question.id);
      qSpan.setAttribute("question.category", question.category);
      qSpan.setAttribute(
        "langfuse.observation.input",
        JSON.stringify({ question, reportText }),
      );

      const initial = await tracer.startActiveSpan(
        `${question.id}.generator`,
        async (span) => {
          try {
            span.setAttribute(
              "langfuse.observation.input",
              JSON.stringify({ question, reportText }),
            );
            const result = await runGenerator(llm, question, reportText);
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
            span.setAttribute(
              "langfuse.observation.input",
              JSON.stringify(initial),
            );
            const result = await runCritic(llm, question, initial);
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
              span.setAttribute(
                "langfuse.observation.input",
                JSON.stringify({
                  previousAttempt: initial,
                  criticFeedback: critic.feedback,
                }),
              );
              const result = await runGenerator(
                llm,
                question,
                reportText,
                initial,
                critic.feedback,
              );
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
