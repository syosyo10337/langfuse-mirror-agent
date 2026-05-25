export type SecurityCategory =
  | "access-mgmt"
  | "data-protect"
  | "incident-resp";

export type Question = {
  id: string;
  category: SecurityCategory;
  prompt: string;
  rubric: string;
};

export type ExtractedFinding = {
  quotedText: string;
  source: string;
};

export type GeneratorOutput = {
  findings: ExtractedFinding[];
  score: number;
  confidence: number;
  rationale: string;
};

export type CriticOutput = {
  hasIssues: boolean;
  feedback: string;
};

export type QuestionResult = {
  questionId: string;
  category: SecurityCategory;
  findings: ExtractedFinding[];
  score: number;
  confidence: number;
  rationale: string;
  criticFeedback: string | null;
  revised: boolean;
};

export type ModuleResult = {
  category: SecurityCategory;
  questions: QuestionResult[];
  aggregateScore: number;
  aggregateConfidence: number;
};

export type CrosscheckResult = {
  scores: Record<SecurityCategory, number>;
  scoreVariance: number;
  inconsistencies: string[];
  needsReview: boolean;
};

export type ReviewItem = {
  questionId: string | null;
  category: SecurityCategory;
  reason: string;
  confidence: number;
};

export type FilteredReport = {
  modules: ModuleResult[];
  crosscheck: CrosscheckResult;
  reviewItems: ReviewItem[];
  needsHumanReview: boolean;
  finalScore: number;
};

export type ChecksheetInput = {
  companyName: string;
  reportText: string;
  questions: Question[];
};

/**
 * LLM 呼び出し時に prompt config (Langfuse Prompts の "Config" 欄) から
 * override 可能なモデル設定。すべて optional で、未指定なら llm client の
 * 既定値が使われる。
 */
export type LLMModelConfig = {
  model?: string;
  temperature?: number;
  topP?: number;
  maxOutputTokens?: number;
};

export type LLMClient = {
  chat: (params: {
    systemPrompt: string;
    userPrompt: string;
    responseSchema?: object;
    modelConfig?: LLMModelConfig;
  }) => Promise<string>;
};
