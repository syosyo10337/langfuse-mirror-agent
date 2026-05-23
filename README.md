# langfuse-mirror-agent

本番セキュリティチェックシート agent と同形の workflow pipeline を持つ、Langfuse 観測パターン習得用ミラー agent。

## アーキテクチャ

```
trace: report.evaluate (root)
├── span: module.access-mgmt
│   ├── span: access-mgmt.step1.extract  (Gemini call)
│   └── span: access-mgmt.step2.score    (Gemini call)
├── span: module.data-protect            (parallel)
│   ├── ...
├── span: module.incident-resp           (parallel)
│   ├── ...
├── span: crosscheck
└── span: rule-filter
```

- TypeScript + `@google/genai`（Vertex AI モード、本番と一致）
- OpenTelemetry SDK + OTLP/HTTP exporter → Langfuse
- `Promise.all` + AsyncLocalStorageContextManager で並列 span のネスト

## セットアップ

### 1. GCP の準備（一度だけ）

```bash
# 自分の GCP project で Vertex AI API を有効化
gcloud services enable aiplatform.googleapis.com --project=<your-project>

# ADC でログイン
gcloud auth application-default login
```

### 2. 依存インストール

```bash
pnpm install
```

### 3. `.env` を作る

```bash
cp .env.example .env
# 編集して以下を入れる
# - GOOGLE_CLOUD_PROJECT: 自分の GCP project ID
# - GOOGLE_CLOUD_LOCATION: 推奨 us-central1（全モデル GA）/ 要件次第で asia-northeast1
# - LANGFUSE_OTLP_ENDPOINT: cloud.langfuse.com or 自前 Langfuse URL
# - LANGFUSE_PUBLIC_KEY / LANGFUSE_SECRET_KEY: Langfuse の Settings -> API Keys
```

### 4. 実行

ローカル（tsx 直、ADC は ~/.config/gcloud から自動読み込み）:

```bash
pnpm start samples/sample-1.json
```

Docker compose（ホストの ADC ファイルを read-only でマウント）:

```bash
docker compose up --build
```

### 4. Langfuse UI で trace 確認

ブラウザで Langfuse UI → Tracing → `report.evaluate` という名前の trace が出ているか確認。

## テスト

```bash
pnpm test
```

18 のユニットテスト（ruleFilter / crosscheck / evaluator / pipeline）が走る。LLM はモックなので API key 不要。

## ファイル構成

```
src/
├── types.ts                # 共有型
├── llm.ts                  # Gemini wrapper (実装は LLMClient interface に準拠)
├── instrumentation.ts      # OTel SDK + Langfuse OTLP exporter
├── modules/evaluator.ts    # category-parameterized evaluator (A/B/C 共通)
├── crosscheck.ts           # 3 モジュール結果の整合性チェック
├── ruleFilter.ts           # 信頼度しきい値による要レビュー判定
├── pipeline.ts             # workflow orchestration
└── main.ts                 # CLI entry
```

## 学習ポイント

1. **AsyncLocalStorage で span context が伝搬する仕組み**
   - `src/instrumentation.ts` の `AsyncLocalStorageContextManager` がキー
   - これが本番 agent の自前 AsyncLocalStorage 実装と思想が一致

2. **並列実行と span のネスト**
   - `src/pipeline.ts` の `Promise.all` で 3 モジュール並列起動
   - 各モジュールの span は parent (`report.evaluate`) を保持しつつ独立して走る

3. **LLM 抽象化（Dependency Inversion）**
   - `LLMClient` interface に対してテストはモック、本番は Gemini 実装
   - 将来 Vertex AI への切替も interface 一致で済む

4. **OTel exporter 失敗時の挙動**
   - `BatchSpanProcessor` + `timeoutMillis: 5000` で本番 hot path に impact を出さない設計
   - 試しに `LANGFUSE_OTLP_ENDPOINT` を間違った値にして実行 → エラーが出ても pipeline は完走することを確認

## 本番への移植チェックリスト

このリポを本番 agent に移植する際:

- [ ] `src/llm.ts` の Vertex AI 設定（project / location / model）を本番値に変更
- [ ] 本番では ADC ではなく **Workload Identity** で認証（GKE ServiceAccount に IAM ロール付与）
- [ ] `src/instrumentation.ts` の serviceName を本番 agent 名に変更
- [ ] 既存の AsyncLocalStorage トレースを `tracer.startActiveSpan` に置換
- [ ] `OTEL_SERVICE_NAME` 環境変数で本番/開発を区別
- [ ] `LANGFUSE_OTLP_ENDPOINT` を本番 Langfuse URL に
- [ ] PII サニタイズ（本番データに含まれる可能性がある情報の masking）
