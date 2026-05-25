# langfuse-mirror-agent

本番セキュリティチェックシート agent と同形の workflow pipeline を持つ、Langfuse 観測 + Prompt Management + Dataset Evaluation 練習用ミラー agent。

## アーキテクチャ

設問単位の評価フロー (`generator → critic → 条件付き revise`):

```
trace: checksheet.evaluate (root)
├── module.access-mgmt
│   ├── question.Q01
│   │   ├── Q01.generator   (Langfuse prompt: evaluator-generator)
│   │   ├── Q01.critic      (Langfuse prompt: evaluator-critic)
│   │   └── Q01.revise      (conditional, critic.hasIssues=true 時のみ)
│   └── question.Q02
├── module.data-protect (parallel)
├── module.incident-resp (parallel)
├── crosscheck
└── rule-filter
```

- TypeScript + `@google/genai` (Vertex AI モード)
- OpenTelemetry SDK + OTLP/HTTP exporter → Langfuse (本番トレース)
- Langfuse SDK で Prompt Management + Dataset / Experiment
- `Promise.all` + AsyncLocalStorageContextManager で並列 span のネスト

## セットアップ

### 1. GCP 準備（一度だけ）

```bash
gcloud services enable aiplatform.googleapis.com --project=<your-project>
gcloud auth application-default login
```

### 2. 依存インストール

```bash
pnpm install
```

### 3. `.env`

```bash
cp .env.example .env
# GOOGLE_CLOUD_PROJECT, LANGFUSE_BASE_URL, PUBLIC_KEY, SECRET_KEY を実値に
```

### 4. Langfuse へ初期 prompt を push（一度だけ）

```bash
pnpm seed:prompts
```

これで Langfuse UI の Prompts に `evaluator-generator` と `evaluator-critic` が作成され、`production` label が付く。以降は UI から自由に編集可能（コード変更不要、deploy 不要、label 切替で rollout）。

### 5. 実行

```bash
pnpm start samples/sample-1.json
```

Langfuse UI → Tracing で `checksheet.evaluate` が見える。各 LLM span は `langfuse.prompt.name` / `langfuse.prompt.version` 属性で Langfuse Prompt にリンクされ、prompt 詳細画面から該当 trace を逆引きできる。

## Dataset / Experiment（回帰評価）

prompt parts を input にした dataset を作って、prompt version の品質回帰を検出する。

### 1. dataset を作成

```bash
pnpm seed:dataset
```

`samples/dataset-prompt-parts.json` を読み込んで Langfuse Datasets に `evaluator-prompt-parts-v1` として登録される。各 item は:

- `input`: `{ question_prompt, rubric, report_text }` (本番では DB 再構築済みの markdown blocks)
- `expectedOutput`: `{ score, confidence_min, findings_must_include_any }` (expert ラベル)
- `metadata`: `{ labeled_by, labeled_at, comment }`

### 2. experiment 実行

```bash
pnpm run:dataset                          # auto-generated run name
pnpm run:dataset -- v3-improved-prompt    # 任意の run 名
```

各 dataset item に対して:

1. Langfuse から **現 production prompt** を fetch (label で resolve)
2. dataset の `input` を prompt template に compile して LLM 呼び出し
3. Langfuse に trace + generation span を残す (prompt version を link)
4. expected との比較で `score_match_within_1` / `expected_keywords_present` を score として attach
5. dataset item に link → Experiment として集計

Langfuse UI → Datasets → `evaluator-prompt-parts-v1` → Runs で複数 experiment の比較が見える。**prompt v2 → v3 で全体改善したが特定 item で regression** のような分析が可能。

### 3. prompt 改善ワークフロー

```
1. dev:    Langfuse UI で prompt edit → 新 version save → staging label
2. dev:    pnpm run:dataset (LANGFUSE_PROMPT_LABEL=staging で実行)
3. expert: Langfuse UI で staging 結果の trace を annotate
4. dev:    Comparison View で staging vs production の score 差を分析
5a. OK:    production label を新 version へ切替 (本番 5 秒で rollout)
5b. NG:    prompt を改善して v 上げ → 再ループ
```

## テスト

```bash
pnpm test
```

26 のユニットテスト（ruleFilter / crosscheck / evaluator / pipeline / promptProvider）が走る。LLM と Langfuse はモックなので API key 不要。

## ファイル構成

```
src/
├── types.ts                       # 共有型 (Question, ChecksheetInput 等)
├── llm.ts                         # Vertex AI Gemini wrapper
├── instrumentation.ts             # OTel SDK + Langfuse OTLP exporter
├── prompts/
│   ├── templates.ts               # fallback 文字列と PROMPT_NAMES 定数
│   └── promptProvider.ts          # StaticPromptProvider / LangfusePromptProvider
├── modules/evaluator.ts           # 設問単位 generator → critic → revise
├── crosscheck.ts                  # module aggregate の整合性
├── ruleFilter.ts                  # 信頼度 + revised flag による要レビュー判定
├── pipeline.ts                    # workflow orchestration
└── main.ts                        # CLI entry

scripts/
├── seed-prompts.ts                # Langfuse Prompts に初期 push
├── seed-dataset.ts                # samples を Langfuse Dataset に push
└── run-dataset.ts                 # dataset experiment runner

samples/
├── sample-1.json                  # フル checksheet 入力
├── sample-2.json                  # 記述薄め (revise が発火しやすい)
└── dataset-prompt-parts.json      # dataset item 用 (prompt parts + expected)
```

## 学習ポイント

1. **AsyncLocalStorage で span context が伝搬する仕組み**: `src/instrumentation.ts` の `AsyncLocalStorageContextManager`。本番 agent の自前トレース実装と思想が一致

2. **並列実行と span のネスト**: `Promise.all` で設問単位並列、各 span は parent (`checksheet.evaluate`) を保持しつつ独立して走る

3. **Dependency Inversion**: `LLMClient` / `PromptProvider` interface で LLM と prompt を抽象化、tests でモック・本番で実物

4. **Generator-Critic ループ**: critic が `hasIssues=true` を返した場合のみ revise（追加 LLM call）→ trace に条件分岐が可視化

5. **Prompt Management 統合**: prompt template は Langfuse、変数値（再構築済み prompt parts）はコード → expert は UI で表現編集、dev は構造変更のみ担当

6. **Prompt Config による model/temperature override**: Langfuse Prompt の "Config" 欄に
   `{ "model": "gemini-2.5-pro", "temperature": 0 }` のような JSON を入れると、
   その prompt を使う LLM 呼び出しがその設定で実行される。expert はコード触らずに
   モデル選定・温度調整ができる。

7. **Dataset-based regression eval**: dataset item の input に prompt parts を入れ、reconstruction ロジックをバイパスして純粋な LLM 挙動だけ評価

## 本番への移植チェックリスト

- [ ] `src/llm.ts` の Vertex AI 設定（project / location / model）を本番値に変更
- [ ] 本番では ADC ではなく **Workload Identity** で認証（GKE ServiceAccount → IAM）
- [ ] `src/instrumentation.ts` の serviceName を本番 agent 名に
- [ ] 既存の AsyncLocalStorage トレースを `tracer.startActiveSpan` に置換
- [ ] `LANGFUSE_BASE_URL` を本番 self-host URL に
- [ ] `pnpm seed:prompts` を本番 Langfuse 環境で実行（または UI から直接作成）
- [ ] PII サニタイズ（本番データに意図せぬ情報が含まれる可能性に対応）
- [ ] **prompt 変数名を本番に合わせる**: `target_question_block`, `related_questions_block` 等（DB 再構築側の変数命名と一致させる）
