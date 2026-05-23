import { GoogleGenAI, type Schema } from "@google/genai";
import { SpanStatusCode, trace } from "@opentelemetry/api";
import type { LLMClient } from "./types.js";

const tracer = trace.getTracer("langfuse-mirror-agent");

export type VertexAIClientConfig = {
  project: string;
  location: string;
  model: string;
};

export function createVertexAIClient(config: VertexAIClientConfig): LLMClient {
  const ai = new GoogleGenAI({
    vertexai: true,
    project: config.project,
    location: config.location,
  });

  return {
    chat: async ({ systemPrompt, userPrompt, responseSchema }) => {
      return tracer.startActiveSpan("gen_ai.generate", async (span) => {
        const input = { systemPrompt, userPrompt };
        span.setAttributes({
          "langfuse.observation.type": "generation",
          "langfuse.observation.model.name": config.model,
          "langfuse.observation.input": JSON.stringify(input),
          "gen_ai.system": "vertex_ai",
          "gen_ai.request.model": config.model,
          "gen_ai.request.temperature": 0.2,
        });

        try {
          const response = await ai.models.generateContent({
            model: config.model,
            contents: [{ role: "user", parts: [{ text: userPrompt }] }],
            config: {
              systemInstruction: systemPrompt,
              responseMimeType: "application/json",
              ...(responseSchema && { responseSchema: responseSchema as Schema }),
              temperature: 0.2,
            },
          });

          const text = response.text ?? "";
          const usage = response.usageMetadata;

          span.setAttribute("langfuse.observation.output", text);

          if (usage) {
            const input_tokens = usage.promptTokenCount ?? 0;
            const output_tokens = usage.candidatesTokenCount ?? 0;
            const total_tokens = usage.totalTokenCount ?? input_tokens + output_tokens;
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
