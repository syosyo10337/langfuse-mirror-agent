import { GoogleGenAI, type Schema } from "@google/genai";
import { SpanStatusCode, trace } from "@opentelemetry/api";
import type { LLMClient } from "./types.js";

const tracer = trace.getTracer("langfuse-mirror-agent");

export type VertexAIClientConfig = {
  project: string;
  location: string;
  /** デフォルトモデル。chat() の modelConfig.model で override 可能 */
  model: string;
  /** デフォルト temperature (0-1)。chat() の modelConfig.temperature で override 可能 */
  defaultTemperature?: number;
};

export function createVertexAIClient(config: VertexAIClientConfig): LLMClient {
  const ai = new GoogleGenAI({
    vertexai: true,
    project: config.project,
    location: config.location,
  });

  const defaultTemperature = config.defaultTemperature ?? 0.2;

  return {
    chat: async ({ systemPrompt, userPrompt, responseSchema, modelConfig }) => {
      const effectiveModel = modelConfig?.model ?? config.model;
      const effectiveTemperature =
        modelConfig?.temperature ?? defaultTemperature;
      const effectiveTopP = modelConfig?.topP;
      const effectiveMaxOutputTokens = modelConfig?.maxOutputTokens;

      return tracer.startActiveSpan("gen_ai.generate", async (span) => {
        const input = { systemPrompt, userPrompt };
        const modelParameters = {
          temperature: effectiveTemperature,
          ...(effectiveTopP !== undefined && { topP: effectiveTopP }),
          ...(effectiveMaxOutputTokens !== undefined && {
            maxOutputTokens: effectiveMaxOutputTokens,
          }),
        };
        span.setAttributes({
          "langfuse.observation.type": "generation",
          "langfuse.observation.model.name": effectiveModel,
          "langfuse.observation.model.parameters": JSON.stringify(modelParameters),
          "langfuse.observation.input": JSON.stringify(input),
          "gen_ai.system": "vertex_ai",
          "gen_ai.request.model": effectiveModel,
          "gen_ai.request.temperature": effectiveTemperature,
        });

        try {
          const response = await ai.models.generateContent({
            model: effectiveModel,
            contents: [{ role: "user", parts: [{ text: userPrompt }] }],
            config: {
              systemInstruction: systemPrompt,
              responseMimeType: "application/json",
              ...(responseSchema && { responseSchema: responseSchema as Schema }),
              temperature: effectiveTemperature,
              ...(effectiveTopP !== undefined && { topP: effectiveTopP }),
              ...(effectiveMaxOutputTokens !== undefined && {
                maxOutputTokens: effectiveMaxOutputTokens,
              }),
            },
          });

          const text = response.text ?? "";
          const usage = response.usageMetadata;

          span.setAttribute("langfuse.observation.output", text);

          if (usage) {
            const input_tokens = usage.promptTokenCount ?? 0;
            const output_tokens = usage.candidatesTokenCount ?? 0;
            const total_tokens =
              usage.totalTokenCount ?? input_tokens + output_tokens;
            span.setAttribute(
              "langfuse.observation.usage_details",
              JSON.stringify({
                input: input_tokens,
                output: output_tokens,
                total: total_tokens,
              }),
            );
            span.setAttribute("gen_ai.usage.input_tokens", input_tokens);
            span.setAttribute("gen_ai.usage.output_tokens", output_tokens);
          }

          return text;
        } catch (err) {
          span.recordException(err as Error);
          span.setStatus({ code: SpanStatusCode.ERROR });
          throw err;
        } finally {
          span.end();
        }
      });
    },
  };
}
