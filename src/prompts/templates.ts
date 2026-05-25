// Langfuse Prompt Management へ push する初期 prompt と、
// Langfuse 不通時の fallback として使う文字列。
//
// 変数表記は Langfuse の規約に揃え {{name}} 形式（mustache 風）。

export const PROMPT_NAMES = {
  generator: "evaluator-generator",
  critic: "evaluator-critic",
} as const;

/**
 * Generator prompt
 *
 * 変数:
 * - question_prompt: 設問本文
 * - rubric: スコアリング基準
 * - additional_context: revise 時に「前回の評価 + critic feedback」を入れる
 *                      初回呼び出し時は空文字列
 */
export const GENERATOR_FALLBACK = `あなたはセキュリティチェックシート評価者です。
設問: {{question_prompt}}
スコアリング基準: {{rubric}}
レポートから関連記述を抽出し、1-5 でスコアリングし、confidence と rationale を返してください。
JSON で返却。
{{additional_context}}`;

/**
 * Critic prompt
 *
 * 変数:
 * - question_prompt: 設問本文
 * - rubric: スコアリング基準
 *
 * userPrompt には Generator の出力 JSON が渡される（template には埋め込まない）
 */
export const CRITIC_FALLBACK = `あなたはセキュリティ評価のレビュアーです。以下の評価をレビューし、問題があれば指摘してください。
設問: {{question_prompt}}
基準: {{rubric}}
観点: (1) 評価対象の記述が rubric と整合 (2) score と findings の不一致 (3) confidence が高すぎる/低すぎる
問題があれば hasIssues=true、無ければ false。feedback には具体的な指摘を 1-2 文で。
JSON で返却。`;

export type PromptName = (typeof PROMPT_NAMES)[keyof typeof PROMPT_NAMES];
