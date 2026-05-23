import { trace } from "@opentelemetry/api";
import type {
  ExtractedFinding,
  LLMClient,
  ModuleResult,
  SecurityCategory,
} from "../types.js";

const tracer = trace.getTracer("langfuse-mirror-agent");

const CATEGORY_DESCRIPTIONS: Record<SecurityCategory, string> = {
  "access-mgmt": "認証・アクセス管理（MFA、SSO、RBAC、退職者アクセス遮断 等）",
  "data-protect": "データ保護（暗号化、鍵管理、データ最小化、漏洩防止 等）",
  "incident-resp":
    "インシデント対応・BCP（検知、報告フロー、復旧手順、訓練 等）",
};

const EXTRACT_SCHEMA = {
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
  },
  required: ["findings"],
};

const SCORE_SCHEMA = {
  type: "OBJECT",
  properties: {
    score: { type: "INTEGER", minimum: 1, maximum: 5 },
    confidence: { type: "NUMBER", minimum: 0, maximum: 1 },
    rationale: { type: "STRING" },
  },
  required: ["score", "confidence", "rationale"],
};

export type EvaluateCategoryInput = {
  llm: LLMClient;
  category: SecurityCategory;
  reportText: string;
};

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

const toFiniteOr = (value: unknown, fallback: number): number => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return fallback;
};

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

const runExtract = async (
  llm: LLMClient,
  category: SecurityCategory,
  reportText: string,
): Promise<ExtractedFinding[]> => {
  const systemPrompt = [
    "あなたはセキュリティ専門家です。",
    `次のレポートから「${CATEGORY_DESCRIPTIONS[category]}」に関する記述を抽出してください。`,
    "JSON で返却。schema: {\"findings\": [{\"quotedText\": string, \"source\": string}]}",
  ].join("\n");

  const raw = await llm.chat({
    systemPrompt,
    userPrompt: reportText,
    responseSchema: EXTRACT_SCHEMA,
  });

  const parsed = safeJsonParse<{ findings: Array<{ quotedText: string; source: string }> }>(
    raw,
  );

  if (!parsed?.findings) {
    return [];
  }

  return parsed.findings.map((f) => ({
    category,
    quotedText: f.quotedText,
    source: f.source,
  }));
};

const runScore = async (
  llm: LLMClient,
  category: SecurityCategory,
  findings: ExtractedFinding[],
): Promise<{ score: number; confidence: number; rationale: string }> => {
  const systemPrompt = [
    `あなたは ${CATEGORY_DESCRIPTIONS[category]} の評価専門家です。`,
    "抽出された記述を 1-5 で評価してください。1=対策不十分、5=ベストプラクティス。",
    "JSON で返却。schema: {\"score\": number, \"confidence\": number, \"rationale\": string}",
  ].join("\n");

  const userPrompt =
    findings.length === 0
      ? "（抽出された記述なし。エビデンスが無いため低スコア + 低信頼度で評価してください）"
      : findings.map((f, i) => `${i + 1}. ${f.quotedText} (${f.source})`).join("\n");

  const raw = await llm.chat({
    systemPrompt,
    userPrompt,
    responseSchema: SCORE_SCHEMA,
  });

  const parsed = safeJsonParse<{
    score: unknown;
    confidence: unknown;
    rationale: unknown;
  }>(raw);

  if (!parsed) {
    return {
      score: 1,
      confidence: 0.1,
      rationale: "LLM 応答を JSON として解釈できませんでした",
    };
  }

  const hasValidScore = typeof parsed.score === "number" && Number.isFinite(parsed.score);
  const hasValidConfidence =
    typeof parsed.confidence === "number" && Number.isFinite(parsed.confidence);

  return {
    score: clamp(toFiniteOr(parsed.score, 1), 1, 5),
    confidence:
      hasValidScore && hasValidConfidence
        ? clamp(parsed.confidence as number, 0, 1)
        : 0.2,
    rationale:
      typeof parsed.rationale === "string" ? parsed.rationale : "",
  };
};

export async function evaluateCategory(
  input: EvaluateCategoryInput,
): Promise<ModuleResult> {
  const { llm, category, reportText } = input;

  return tracer.startActiveSpan(`module.${category}`, async (moduleSpan) => {
    try {
      moduleSpan.setAttribute("module.category", category);
      moduleSpan.setAttribute("input.text_length", reportText.length);

      moduleSpan.setAttribute(
        "langfuse.observation.input",
        JSON.stringify({ category, reportText }),
      );

      const findings = await tracer.startActiveSpan(
        `${category}.step1.extract`,
        async (span) => {
          try {
            span.setAttribute(
              "langfuse.observation.input",
              JSON.stringify({ category, reportText }),
            );
            const result = await runExtract(llm, category, reportText);
            span.setAttribute("findings.count", result.length);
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

      const scoring = await tracer.startActiveSpan(
        `${category}.step2.score`,
        async (span) => {
          try {
            span.setAttribute(
              "langfuse.observation.input",
              JSON.stringify({ category, findings }),
            );
            const result = await runScore(llm, category, findings);
            span.setAttribute("score", result.score);
            span.setAttribute("confidence", result.confidence);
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

      moduleSpan.setAttribute("module.score", scoring.score);
      moduleSpan.setAttribute("module.confidence", scoring.confidence);

      const moduleResult = {
        category,
        findings,
        score: scoring.score,
        confidence: scoring.confidence,
        rationale: scoring.rationale,
      };

      moduleSpan.setAttribute(
        "langfuse.observation.output",
        JSON.stringify(moduleResult),
      );

      return moduleResult;
    } finally {
      moduleSpan.end();
    }
  });
}
