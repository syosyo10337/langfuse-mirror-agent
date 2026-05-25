/**
 * Langfuse Prompt Management へ初期 prompt を push する一回限りの bootstrap script。
 *
 * 使い方:
 *   pnpm tsx scripts/seed-prompts.ts
 *
 * 同名 prompt が既に存在する場合は新 version として追加される。
 * production label は明示的に第 2 引数で渡したいバージョンを指定する必要があるので、
 * 初回は staging label を付け、UI で内容確認後に production へ昇格させる運用を推奨。
 */
import { config as loadEnv } from "dotenv";
import { Langfuse } from "langfuse";
import {
  CRITIC_FALLBACK,
  GENERATOR_FALLBACK,
  PROMPT_NAMES,
} from "../src/prompts/templates.js";

loadEnv();

const required = (name: string): string => {
  const value = process.env[name];
  if (!value) {
    console.error(`Missing required env var: ${name}`);
    process.exit(1);
  }
  return value;
};

const LABEL = process.env.LANGFUSE_PROMPT_LABEL ?? "production";

const main = async () => {
  const langfuse = new Langfuse({
    publicKey: required("LANGFUSE_PUBLIC_KEY"),
    secretKey: required("LANGFUSE_SECRET_KEY"),
    baseUrl: required("LANGFUSE_BASE_URL").replace(/\/$/, ""),
  });

  console.log(`Seeding prompts with label '${LABEL}'...`);

  const generator = await langfuse.createPrompt({
    name: PROMPT_NAMES.generator,
    type: "text",
    prompt: GENERATOR_FALLBACK,
    labels: [LABEL, "latest"],
    config: {
      model: "gemini-2.5-flash",
      temperature: 0.2,
    },
  });
  console.log(
    `  ✓ ${generator.name} v${generator.version} (label=${LABEL})`,
  );

  const critic = await langfuse.createPrompt({
    name: PROMPT_NAMES.critic,
    type: "text",
    prompt: CRITIC_FALLBACK,
    labels: [LABEL, "latest"],
    config: {
      model: "gemini-2.5-flash",
      temperature: 0.2,
    },
  });
  console.log(`  ✓ ${critic.name} v${critic.version} (label=${LABEL})`);

  await langfuse.shutdownAsync();
  console.log("Done. Open Langfuse UI -> Prompts to verify.");
};

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
