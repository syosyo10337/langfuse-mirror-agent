/**
 * Dataset の各 item に対して generator prompt を流して LLM 呼び出し、
 * Langfuse に trace を残し、expected との比較で score を attach する Experiment Runner。
 *
 * Production agent は OTel で trace 出力するが、experiment runner は
 * 一回限りのバッチジョブなので Langfuse SDK で直接 trace を作る。
 *
 * 使い方:
 *   pnpm tsx scripts/run-dataset.ts [runName]
 *
 * runName は省略時にタイムスタンプ。Langfuse UI の Experiment 単位になる。
 *
 * 環境変数:
 *   DATASET_NAME (省略時 "evaluator-prompt-parts-v1")
 *   LANGFUSE_PROMPT_LABEL (省略時 "production")
 */
import { config as loadEnv } from "dotenv";
import { Langfuse } from "langfuse";
import { createVertexAIClient } from "../src/llm.js";
import { LangfusePromptProvider } from "../src/prompts/promptProvider.js";

loadEnv();

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) {
    console.error(`Missing required env var: ${name}`);
    process.exit(1);
  }
  return value;
};

const DATASET_NAME = process.env.DATASET_NAME ?? "evaluator-prompt-parts-v1";
const PROMPT_LABEL = process.env.LANGFUSE_PROMPT_LABEL ?? "production";
const RUN_NAME =
  process.argv[2] ?? `run-${new Date().toISOString().replace(/[:.]/g, "-")}`;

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

type DatasetInput = {
  question_prompt: string;
  rubric: string;
  report_text: string;
};

type DatasetExpected = {
  score: number;
  confidence_min?: number;
  confidence_max?: number;
  findings_must_include_any?: string[];
};

const main = async () => {
  const baseUrl = required("LANGFUSE_BASE_URL").replace(/\/$/, "");

  const langfuse = new Langfuse({
    publicKey: required("LANGFUSE_PUBLIC_KEY"),
    secretKey: required("LANGFUSE_SECRET_KEY"),
    baseUrl,
  });

  const llm = createVertexAIClient({
    project: required("GOOGLE_CLOUD_PROJECT"),
    location: process.env.GOOGLE_CLOUD_LOCATION ?? "us-central1",
    model: process.env.GEMINI_MODEL ?? "gemini-2.5-flash",
  });

  const prompts = new LangfusePromptProvider(langfuse, PROMPT_LABEL);
  const generatorTpl = await prompts.getGenerator();

  console.log(
    `Dataset: ${DATASET_NAME}, prompt: ${generatorTpl.name} v${generatorTpl.version}, run: ${RUN_NAME}`,
  );

  const dataset = await langfuse.getDataset(DATASET_NAME);
  console.log(`  ${dataset.items.length} items`);

  let matchCount = 0;

  for (const item of dataset.items) {
    const input = item.input as DatasetInput;
    const expected = item.expectedOutput as DatasetExpected;

    // Langfuse SDK 経由で trace を作る (experiment 用)
    const trace = langfuse.trace({
      name: `experiment.${item.id}`,
      input,
      metadata: {
        datasetName: DATASET_NAME,
        runName: RUN_NAME,
        promptLabel: PROMPT_LABEL,
      },
    });

    const systemPrompt = generatorTpl.compile({
      question_prompt: input.question_prompt,
      rubric: input.rubric,
      additional_context: "",
    });

    const generation = trace.generation({
      name: "generator",
      input: { systemPrompt, userPrompt: input.report_text },
      model: process.env.GEMINI_MODEL ?? "gemini-2.5-flash",
      prompt: generatorTpl as never, // Langfuse SDK が name+version を見て自動 link
    });

    let parsed: { findings: Array<{ quotedText: string }>; score: number; confidence: number } | null = null;
    try {
      const raw = await llm.chat({
        systemPrompt,
        userPrompt: input.report_text,
        responseSchema: GENERATOR_SCHEMA,
      });
      parsed = JSON.parse(raw);
      generation.end({ output: parsed });
    } catch (err) {
      generation.end({ output: null, statusMessage: String(err), level: "ERROR" });
      console.error(`  ${item.id}: ERROR ${err}`);
      continue;
    }
    if (!parsed) continue;

    trace.update({ output: parsed });

    // dataset item へ link (Experiment として集計される)
    await item.link(trace, RUN_NAME, {
      description: `prompt=${generatorTpl.name} v${generatorTpl.version}`,
      metadata: { promptLabel: PROMPT_LABEL },
    });

    // expected との比較で score 投入
    const scoreMatch = Math.abs(parsed.score - expected.score) <= 1;
    if (scoreMatch) matchCount += 1;

    trace.score({
      name: "score_match_within_1",
      value: scoreMatch ? 1 : 0,
      comment: `actual=${parsed.score} expected=${expected.score}`,
    });

    if (expected.findings_must_include_any) {
      const findingsText = parsed.findings
        .map((f) => f.quotedText)
        .join(" ");
      const anyMatch =
        expected.findings_must_include_any.length === 0 ||
        expected.findings_must_include_any.some((kw) =>
          findingsText.includes(kw),
        );
      trace.score({
        name: "expected_keywords_present",
        value: anyMatch ? 1 : 0,
        comment: `keywords=${expected.findings_must_include_any.join(",")}`,
      });
    }

    console.log(
      `  ${item.id}: actual=${parsed.score} expected=${expected.score} match=${scoreMatch}`,
    );
  }

  console.log(
    `\nSummary: ${matchCount}/${dataset.items.length} matched within ±1`,
  );

  await langfuse.shutdownAsync();
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
