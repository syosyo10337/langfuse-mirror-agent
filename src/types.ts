export type SecurityCategory =
  | "access-mgmt"
  | "data-protect"
  | "incident-resp";

export type ExtractedFinding = {
  category: SecurityCategory;
  quotedText: string;
  source: string;
};

export type ModuleResult = {
  category: SecurityCategory;
  findings: ExtractedFinding[];
  score: number;
  confidence: number;
  rationale: string;
};

export type CrosscheckResult = {
  scores: Record<SecurityCategory, number>;
  scoreVariance: number;
  inconsistencies: string[];
  needsReview: boolean;
};

export type ReviewItem = {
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

export type PipelineInput = {
  companyName: string;
  reportText: string;
};

export type LLMClient = {
  chat: (params: {
    systemPrompt: string;
    userPrompt: string;
    responseSchema?: object;
  }) => Promise<string>;
};
