/** OpenTelemetry setup: OTLP/HTTP (protobuf) export of OpenInference spans to a local Phoenix. */
import { trace } from '@opentelemetry/api';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import { SEMRESATTRS_PROJECT_NAME } from '@arizeai/openinference-semantic-conventions';

export interface TracingHandle { shutdown(): Promise<void>; endpoint: string; project: string }

export function initTracing(opts: { endpoint?: string; project?: string; service?: string } = {}): TracingHandle {
    const base = (opts.endpoint ?? process.env.PHOENIX_COLLECTOR_ENDPOINT ?? 'http://localhost:6006').replace(/\/+$/, '');
    const endpoint = base.endsWith('/v1/traces') ? base : `${base}/v1/traces`;
    const project = opts.project ?? process.env.PHOENIX_PROJECT_NAME ?? 'arch-agent';
    const provider = new TracerProvider({
        resource: resourceFromAttributes({ 'service.name': opts.service ?? 'arch-agent', [SEMRESATTRS_PROJECT_NAME]: project }),
        spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter({ url: endpoint }), scheduledDelayMillis: 1000 } as any)],
    });
    trace.setGlobalTracerProvider(provider);
    // A missing Phoenix must not fail the run: the report is written either way, the trace is just lost.
    const shutdown = async () => {
        try { await provider.forceFlush(); await provider.shutdown(); }
        catch (e) { console.warn(`tracing: could not export to ${endpoint} (${(e as any)?.code ?? (e as Error)?.message ?? e}); the run's files are complete, the trace is lost`); }
    };
    return { endpoint, project, shutdown };
}
