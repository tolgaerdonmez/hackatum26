/**
 * OpenTelemetry export of the event log: every span of the components that do not export spans themselves (pipeline,
 * lint-aggregator, depgraph) becomes an OTLP span in Phoenix, with the event log's own trace and span ids, so the
 * non-LLM steps sit in the same trace as arch-agent's LLM and tool spans (which arch-agent exports live, parented to
 * the pipeline's span through PIPELINE_TRACE_ID and PIPELINE_PARENT_SPAN_ID). Points become span events, at most
 * maxEvents per span; the span carries their total count.
 */
import { createHash } from 'node:crypto';
import { SpanKind, SpanStatusCode, TraceFlags, type HrTime } from '@opentelemetry/api';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { resourceFromAttributes } from '@opentelemetry/resources';
import type { ReadableSpan, TimedEvent } from '@opentelemetry/sdk-trace';
import { SEMRESATTRS_PROJECT_NAME } from '@arizeai/openinference-semantic-conventions';
import { NATIVE_OTEL, spansOf, type TraceEvent } from './events.ts';

export const DEFAULT_PROJECT = 'hackatum26-pipeline';
/** Actions shown as TOOL spans in Phoenix (one tool run or check); every other span is a CHAIN step. */
const TOOL_ACTIONS = new Set(['backend.run', 'rule.check', 'cluster.seed', 'tool.call']);

const hr = (ms: number): HrTime => [Math.floor(ms / 1000), Math.round((ms % 1000) * 1e6)];
const json = (x: unknown): string => (x === undefined ? '' : JSON.stringify(x));

/** The run's trace id: the one the pipeline root carries, else one derived from the run id. */
export function traceIdOf(events: TraceEvent[]): string {
    const t = events.find((e) => e.trace_id)?.trace_id;
    return t ?? createHash('sha256').update(events[0]?.run_id ?? 'run').digest('hex').slice(0, 32);
}

export function toReadableSpans(events: TraceEvent[], opts: { project?: string; maxEvents?: number; skip?: Set<string> } = {}): ReadableSpan[] {
    const project = opts.project ?? DEFAULT_PROJECT, max = opts.maxEvents ?? 64, skip = opts.skip ?? NATIVE_OTEL;
    const traceId = traceIdOf(events);
    const lastMs = Math.max(...events.map((e) => Date.parse(e.ts)));
    const resources = new Map<string, ReturnType<typeof resourceFromAttributes>>();
    const resource = (component: string) => resources.get(component) ?? resources.set(component, resourceFromAttributes({ 'service.name': component, [SEMRESATTRS_PROJECT_NAME]: project })).get(component)!;
    const out: ReadableSpan[] = [];
    for (const s of spansOf(events).values()) {
        const e = s.start;
        if (skip.has(e.component)) continue;
        const startMs = Date.parse(e.ts), endMs = s.end ? Math.max(startMs, Date.parse(s.end.ts)) : lastMs;
        const status = !s.end ? { code: SpanStatusCode.ERROR, message: 'no end event: the component stopped before it ended this span' }
            : s.end.status === 'error' ? { code: SpanStatusCode.ERROR, message: String(s.end.result?.error ?? 'error') } : { code: SpanStatusCode.OK };
        const points = s.points.filter((p) => !skip.has(p.component));
        const timed: TimedEvent[] = points.slice(0, max).map((p) => ({
            name: p.action, time: hr(Date.parse(p.ts)),
            attributes: Object.fromEntries(Object.entries({ target: p.target, target_kind: p.target_kind, args: p.args ? json(p.args) : undefined, result: p.result ? json(p.result) : undefined }).filter(([, v]) => v !== undefined)) as Record<string, string>,
        }));
        const attributes: Record<string, string | number> = {
            'openinference.span.kind': TOOL_ACTIONS.has(e.action) ? 'TOOL' : 'CHAIN', 'session.id': e.run_id,
            'pipeline.component': e.component, 'pipeline.phase': e.phase, 'pipeline.action': e.action,
            'input.value': json(e.args ?? (e.target ? { target: e.target } : {})), 'output.value': json(s.end?.result ?? {}),
        };
        if (e.target) { attributes['pipeline.target'] = e.target; attributes['pipeline.target_kind'] = e.target_kind ?? ''; }
        if (s.end?.duration_ms !== undefined) attributes['pipeline.duration_ms'] = s.end.duration_ms;
        if (points.length) { attributes['pipeline.points'] = points.length; attributes['pipeline.points_dropped'] = Math.max(0, points.length - max); }
        if (e.action === 'tool.call' || e.action === 'backend.run') attributes['tool.name'] = e.target ?? e.action;
        const name = `${e.component}: ${e.action}${e.target && e.target_kind !== 'file' ? ' ' + e.target : ''}`.slice(0, 120);
        out.push({
            name, kind: SpanKind.INTERNAL,
            spanContext: () => ({ traceId, spanId: s.id, traceFlags: TraceFlags.SAMPLED }),
            parentSpanContext: s.parent ? { traceId, spanId: s.parent, traceFlags: TraceFlags.SAMPLED } : undefined,
            startTime: hr(startMs), endTime: hr(endMs), duration: hr(endMs - startMs), ended: true,
            status, attributes, links: [], events: timed, resource: resource(e.component),
            instrumentationScope: { name: 'pipeline-replay', version: '0.1.0' },
            droppedAttributesCount: 0, droppedEventsCount: Math.max(0, points.length - max), droppedLinksCount: 0,
        } as ReadableSpan);
    }
    return out;
}

/** Sends the spans to Phoenix (OTLP/HTTP protobuf). A missing Phoenix fails the export only, never the run. */
export async function exportToPhoenix(events: TraceEvent[], opts: { endpoint?: string; project?: string } = {}): Promise<{ spans: number; traceId: string; error?: string }> {
    const base = (opts.endpoint ?? 'http://localhost:6006').replace(/\/+$/, '');
    const url = base.endsWith('/v1/traces') ? base : `${base}/v1/traces`;
    const spans = toReadableSpans(events, { project: opts.project });
    const traceId = traceIdOf(events);
    const exporter = new OTLPTraceExporter({ url });
    const error = await new Promise<string | undefined>((resolve) => {
        exporter.export(spans, (r: any) => resolve(r.code === 0 ? undefined : String(r.error?.message ?? r.error ?? 'export failed')));
    });
    await exporter.shutdown();
    return { spans: spans.length, traceId, error };
}
