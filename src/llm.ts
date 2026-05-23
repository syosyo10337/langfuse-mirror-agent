import { GoogleGenAI } from "@google/genai";
import type { LLMClient } from "./types.js";

export type GeminiClientConfig = {
  apiKey: string;
  model: string;
};

export function createGeminiClient(config: GeminiClientConfig): LLMClient {
  const ai = new GoogleGenAI({ apiKey: config.apiKey });

  return {
    chat: async ({ systemPrompt, userPrompt }) => {
      const response = await ai.models.generateContent({
        model: config.model,
        contents: [
          { role: "user", parts: [{ text: userPrompt }] },
        ],
        config: {
          systemInstruction: systemPrompt,
          responseMimeType: "application/json",
          temperature: 0.2,
        },
      });
      return response.text ?? "";
    },
  };
}
