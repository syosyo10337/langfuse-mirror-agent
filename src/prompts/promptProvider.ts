import type { Langfuse } from "langfuse";
import {
  CRITIC_FALLBACK,
  GENERATOR_FALLBACK,
  PROMPT_NAMES,
} from "./templates.js";

export type CompiledPromptTemplate = {
  name: string;
  version: number;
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
): CompiledPromptTemplate => ({
  name,
  version: 0,
  compile: (variables) => substitute(template, variables),
});

/**
 * テストや Langfuse 不通時に使う固定テンプレート。
 * version=0 は「fallback / Langfuse 未統合」のセンチネル値。
 */
export class StaticPromptProvider implements PromptProvider {
  async getGenerator(): Promise<CompiledPromptTemplate> {
    return makeStaticTemplate(PROMPT_NAMES.generator, GENERATOR_FALLBACK);
  }
  async getCritic(): Promise<CompiledPromptTemplate> {
    return makeStaticTemplate(PROMPT_NAMES.critic, CRITIC_FALLBACK);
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
