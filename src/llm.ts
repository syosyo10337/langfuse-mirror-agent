import { GoogleGenAI, type Schema } from "@google/genai";
import type { LLMClient } from "./types.js";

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
      return response.text ?? "";
    },
  };
}
