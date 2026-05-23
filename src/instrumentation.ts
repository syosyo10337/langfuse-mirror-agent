import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { context } from "@opentelemetry/api";
import { Resource } from "@opentelemetry/resources";
import { BatchSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { NodeTracerProvider } from "@opentelemetry/sdk-trace-node";
import {
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION,
} from "@opentelemetry/semantic-conventions";

export type InstrumentationConfig = {
  otlpEndpoint: string;
  publicKey: string;
  secretKey: string;
  serviceName: string;
  serviceVersion: string;
};

export function initInstrumentation(config: InstrumentationConfig): {
  shutdown: () => Promise<void>;
} {
  const contextManager = new AsyncLocalStorageContextManager();
  contextManager.enable();
  context.setGlobalContextManager(contextManager);

  const basicAuth = Buffer.from(
    `${config.publicKey}:${config.secretKey}`,
  ).toString("base64");

  const exporter = new OTLPTraceExporter({
    url: config.otlpEndpoint,
    headers: {
      Authorization: `Basic ${basicAuth}`,
    },
    timeoutMillis: 5000,
  });

  const resource = new Resource({
    [ATTR_SERVICE_NAME]: config.serviceName,
    [ATTR_SERVICE_VERSION]: config.serviceVersion,
  });

  const provider = new NodeTracerProvider({
    resource,
    spanProcessors: [
      new BatchSpanProcessor(exporter, {
        maxQueueSize: 2048,
        maxExportBatchSize: 256,
        scheduledDelayMillis: 1000,
      }),
    ],
  });

  provider.register();

  return {
    shutdown: async () => {
      await provider.shutdown();
    },
  };
}
