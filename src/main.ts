import { readFileSync } from "node:fs";
import { argv, env } from "node:process";
import { config as loadEnv } from "dotenv";
import { Langfuse } from "langfuse";
import { initInstrumentation } from "./instrumentation.js";
import { createVertexAIClient } from "./llm.js";
import { runPipeline } from "./pipeline.js";
import { LangfusePromptProvider } from "./prompts/promptProvider.js";
import type { ChecksheetInput } from "./types.js";

loadEnv();

const required = (name: string): string => {
  const value = env[name];
  if (!value) {
    console.error(`Missing required env var: ${name}`);
    process.exit(1);
  }
  return value;
};

const main = async () => {
  const inputPath = argv[2];
  if (!inputPath) {
    console.error("Usage: tsx src/main.ts <input-json-path>");
    process.exit(1);
  }

  const input: ChecksheetInput = JSON.parse(readFileSync(inputPath, "utf-8"));

  const baseUrl = required("LANGFUSE_BASE_URL").replace(/\/$/, "");
  const { shutdown } = initInstrumentation({
    otlpEndpoint: `${baseUrl}/api/public/otel/v1/traces`,
    publicKey: required("LANGFUSE_PUBLIC_KEY"),
    secretKey: required("LANGFUSE_SECRET_KEY"),
    serviceName: env.OTEL_SERVICE_NAME ?? "langfuse-mirror-agent",
    serviceVersion: env.OTEL_SERVICE_VERSION ?? "0.1.0",
  });

  const llm = createVertexAIClient({
    project: required("GOOGLE_CLOUD_PROJECT"),
    location: env.GOOGLE_CLOUD_LOCATION ?? "us-central1",
    model: env.GEMINI_MODEL ?? "gemini-2.0-flash-001",
  });

  const langfuse = new Langfuse({
    publicKey: required("LANGFUSE_PUBLIC_KEY"),
    secretKey: required("LANGFUSE_SECRET_KEY"),
    baseUrl: baseUrl,
  });
  const prompts = new LangfusePromptProvider(
    langfuse,
    env.LANGFUSE_PROMPT_LABEL ?? "production",
  );

  try {
    console.log(`Evaluating ${input.companyName}...`);
    const report = await runPipeline({
      llm,
      prompts,
      input,
      confidenceThreshold: 0.6,
    });

    console.log("\n=== Evaluation Report ===");
    console.log(`Company: ${input.companyName}`);
    console.log(`Questions: ${input.questions.length}`);
    console.log(`Final Score: ${report.finalScore.toFixed(2)} / 5`);
    console.log(`Needs Human Review: ${report.needsHumanReview}`);

    console.log("\nPer-Module Aggregate:");
    for (const m of report.modules) {
      console.log(
        `  - ${m.category}: aggregate=${m.aggregateScore.toFixed(2)} (confidence=${m.aggregateConfidence.toFixed(2)}, n=${m.questions.length})`,
      );
    }

    console.log("\nPer-Question Detail:");
    for (const m of report.modules) {
      for (const q of m.questions) {
        const flag = q.revised ? " (REVISED)" : "";
        console.log(
          `  - ${q.questionId} [${q.category}]: score=${q.score} conf=${q.confidence.toFixed(2)}${flag}`,
        );
        if (q.criticFeedback) {
          console.log(`      critic: ${q.criticFeedback}`);
        }
      }
    }

    if (report.reviewItems.length > 0) {
      console.log("\nReview Items:");
      for (const item of report.reviewItems) {
        const id = item.questionId ?? "—";
        console.log(`  - [${id} / ${item.category}] ${item.reason}`);
      }
    }
    console.log("\nFull JSON output:");
    console.log(JSON.stringify(report, null, 2));
  } finally {
    console.log("\nFlushing traces to Langfuse...");
    await shutdown();
    await langfuse.shutdownAsync();
    console.log("Done.");
  }
};

main().catch((err) => {
  console.error("Pipeline error:", err);
  process.exit(1);
});
