/**
 * samples/dataset-prompt-parts.json を読み込んで
 * Langfuse Datasets として登録する。
 *
 * 使い方:
 *   pnpm tsx scripts/seed-dataset.ts
 *
 * 環境変数:
 *   DATASET_NAME (省略時 "evaluator-prompt-parts-v1")
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { config as loadEnv } from "dotenv";
import { Langfuse } from "langfuse";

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
const DATASET_FILE = resolve(
  process.cwd(),
  "samples/dataset-prompt-parts.json",
);

type DatasetItemFile = {
  name: string;
  input: Record<string, string>;
  expectedOutput: Record<string, unknown>;
  metadata?: Record<string, unknown>;
};

const main = async () => {
  const langfuse = new Langfuse({
    publicKey: required("LANGFUSE_PUBLIC_KEY"),
    secretKey: required("LANGFUSE_SECRET_KEY"),
    baseUrl: required("LANGFUSE_BASE_URL").replace(/\/$/, ""),
  });

  const items: DatasetItemFile[] = JSON.parse(readFileSync(DATASET_FILE, "utf-8"));

  console.log(`Creating dataset "${DATASET_NAME}" (${items.length} items)...`);

  await langfuse.createDataset({
    name: DATASET_NAME,
    description:
      "Reconstructed prompt parts (question + rubric + report excerpt) for generator/critic regression testing",
    metadata: { source: "samples/dataset-prompt-parts.json" },
  });

  for (const item of items) {
    await langfuse.createDatasetItem({
      datasetName: DATASET_NAME,
      input: item.input,
      expectedOutput: item.expectedOutput,
      metadata: { ...item.metadata, item_name: item.name },
    });
    console.log(`  ✓ ${item.name}`);
  }

  await langfuse.shutdownAsync();
  console.log("Done. Open Langfuse UI -> Datasets to verify.");
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
