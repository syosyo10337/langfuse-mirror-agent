import type { Langfuse } from "langfuse";
import type { LLMModelConfig } from "../types.js";
import {
  CRITIC_FALLBACK,
  GENERATOR_FALLBACK,
  PROMPT_NAMES,
} from "./templates.js";

export type CompiledPromptTemplate = {
  name: string;
  version: number;
  /**
   * Langfuse Prompt の "Config" 欄 (任意 JSON) の raw 値。
   * model / temperature 等の override 用。parseModelConfig() で抽出する。
   */
  config: Record<string, unknown>;
  compile(variables: Record<string, string>): string;
};

export type PromptProvider = {
  getGenerator(): Promise<CompiledPromptTemplate>;
  getCritic(): Promise<CompiledPromptTemplate>;
};

const substitute = (
  template: string,
  variables: Record<string, string>,
): string => {
  return Object.entries(variables).reduce((acc, [key, value]) => {
    const pattern = new RegExp(`\\{\\{\\s*${key}\\s*\\}\\}`, "g");
    return acc.replace(pattern, value);
  }, template);
};

const makeStaticTemplate = (
  name: string,
  template: string,
  config: Record<string, unknown>,
): CompiledPromptTemplate => ({
  name,
  version: 0,
  config,
  compile: (variables) => substitute(template, variables),
});

export type StaticPromptProviderOptions = {
  generatorConfig?: Record<string, unknown>;
  criticConfig?: Record<string, unknown>;
};

/**
 * テストや Langfuse 不通時に使う固定テンプレート。
 * version=0 は「fallback / Langfuse 未統合」のセンチネル値。
 * config は generatorConfig/criticConfig で上書き可能（テスト用途）。
 */
export class StaticPromptProvider implements PromptProvider {
  constructor(private readonly options: StaticPromptProviderOptions = {}) {}

  async getGenerator(): Promise<CompiledPromptTemplate> {
    return makeStaticTemplate(
      PROMPT_NAMES.generator,
      GENERATOR_FALLBACK,
      this.options.generatorConfig ?? {},
    );
  }
  async getCritic(): Promise<CompiledPromptTemplate> {
    return makeStaticTemplate(
      PROMPT_NAMES.critic,
      CRITIC_FALLBACK,
      this.options.criticConfig ?? {},
    );
  }
}

/**
 * Langfuse Prompt Management から template を取得する provider。
 * 通信失敗 / 未作成時は fallback 文字列に降格（Langfuse SDK の fallback 機能を使用）。
 */
export class LangfusePromptProvider implements PromptProvider {
  constructor(
    private readonly langfuse: Langfuse,
    private readonly label: string = "production",
  ) {}

  private async fetch(
    name: string,
    fallback: string,
  ): Promise<CompiledPromptTemplate> {
    const prompt = await this.langfuse.getPrompt(name, undefined, {
      label: this.label,
      fallback,
      type: "text",
    });
    return {
      name: prompt.name,
      version: prompt.version,
      config: (prompt.config as Record<string, unknown>) ?? {},
      compile: (variables) => prompt.compile(variables),
    };
  }

  async getGenerator(): Promise<CompiledPromptTemplate> {
    return this.fetch(PROMPT_NAMES.generator, GENERATOR_FALLBACK);
  }
  async getCritic(): Promise<CompiledPromptTemplate> {
    return this.fetch(PROMPT_NAMES.critic, CRITIC_FALLBACK);
  }
}

/**
 * Langfuse Prompts の Config 欄 (任意 JSON) から LLM 設定を抽出。
 * - キャメルケース (topP, maxOutputTokens) を正規形とする
 * - スネーク互換 (top_p, max_tokens) も受け入れる
 * - 型が合わない値は無視
 */
export const parseModelConfig = (raw: unknown): LLMModelConfig => {
  if (!raw || typeof raw !== "object") return {};
  const obj = raw as Record<string, unknown>;
  const result: LLMModelConfig = {};

  if (typeof obj.model === "string") result.model = obj.model;
  if (typeof obj.temperature === "number") result.temperature = obj.temperature;

  const topP = obj.topP ?? obj.top_p;
  if (typeof topP === "number") result.topP = topP;

  const maxOut = obj.maxOutputTokens ?? obj.max_tokens;
  if (typeof maxOut === "number") result.maxOutputTokens = maxOut;

  return result;
};
