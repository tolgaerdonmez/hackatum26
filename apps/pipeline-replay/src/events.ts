/**
 * The pipeline event log: one JSONL file, one event per line, written by every component of a run (schema in README.md,
 * "Event log"). This module reads, validates and writes it; each component has its own small writer with the same format
 * (apps/lint-aggregator/src/lintagg/trace.py, apps/depgraph/src/trace.ts, apps/arch-agent/src/pipeline-trace.ts).
 */
import { closeSync, openSync, readFileSync, writeSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

export const SCHEMA_VERSION = 1;
export const KINDS = ['start', 'end', 'point'] as const;
export type Kind = (typeof KINDS)[number];
/** Components that write events. arch-reference is reserved for the reference agent (README.md). */
export const COMPONENTS = ['pipeline', 'lint-aggregator', 'depgraph', 'arch-agent', 'arch-reference'] as const;
/** Components that export their own OpenTelemetry spans (arch-reference through arch-agent's tracing); the exporter (otel.ts) leaves their events out. */
export const NATIVE_OTEL = new Set(['arch-agent', 'arch-reference']);

export interface LlmUsage {
    model: string;
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens?: number;
    cache_write_tokens?: number;
    reasoning_tokens?: number;
    total_tokens: number;
    cost_usd: number;
}

export interface TraceEvent {
    v: 1;
    /** ISO 8601 UTC with milliseconds. */
    ts: string;
    run_id: string;
    kind: Kind;
    component: string;
    phase: string;
    action: string;
    /** start and end: the span; 16 hex digits (an OpenTelemetry span id). */
    span_id?: string;
    /** The enclosing span (for a point: the span it happened in); absent at the top. */
    parent_id?: string;
    /** 32 hex digits, on the root start event of the pipeline and of each component run. */
    trace_id?: string;
    target?: string;
    target_kind?: string;
    args?: Record<string, unknown>;
    result?: Record<string, unknown>;
    /** end: ok, error, skipped, rejected. */
    status?: string;
    /** end: wall time of the span. */
    duration_ms?: number;
    /** arch-agent and arch-reference: the agent or subagent session (reviewer:quiz, map:exam, ...). */
    agent?: string;
    /** LLM calls: tokens and cost. */
    llm?: LlmUsage;
}

/** Reads a JSONL event log; a line that is not JSON fails with its line number. */
/** A text file, gunzipped when it holds gzip data (the committed traces/). */
export function readText(file: string): string {
    const data = readFileSync(file);
    return (data[0] === 0x1f && data[1] === 0x8b ? gunzipSync(data) : data).toString('utf8');
}

export function readEvents(file: string): TraceEvent[] {
    return parseEvents(readText(file), file);
}

export function parseEvents(text: string, name = 'log'): TraceEvent[] {
    const out: TraceEvent[] = [];
    text.split('\n').forEach((line, i) => {
        if (!line.trim()) return;
        try { out.push(JSON.parse(line)); } catch (e) { throw new Error(`${name}:${i + 1}: not JSON (${(e as Error).message})`); }
    });
    return out;
}

const HEX16 = /^[0-9a-f]{16}$/, HEX32 = /^[0-9a-f]{32}$/;

/**
 * Checks every event against the schema: required fields, kinds, timestamps, ids, one end per start with the same
 * action, parents that exist (or the one external parent a component was started under), numeric LLM usage.
 * Spans without an end are warnings (a component that crashed), everything else is an error.
 */
export function validateEvents(events: TraceEvent[]): { errors: string[]; warnings: string[] } {
    const errors: string[] = [], warnings: string[] = [];
    const starts = new Map<string, TraceEvent>(), ended = new Set<string>();
    const err = (i: number, msg: string) => { if (errors.length < 50) errors.push(`event ${i + 1}: ${msg}`); };
    const runIds = new Set<string>();
    events.forEach((e, i) => {
        if (e.v !== SCHEMA_VERSION) err(i, `v must be ${SCHEMA_VERSION}`);
        if (typeof e.ts !== 'string' || Number.isNaN(Date.parse(e.ts))) err(i, 'ts must be an ISO 8601 time');
        if (!e.run_id) err(i, 'run_id missing');
        runIds.add(e.run_id);
        if (!KINDS.includes(e.kind)) err(i, `kind must be one of ${KINDS.join(', ')}`);
        for (const k of ['component', 'phase', 'action'] as const) if (typeof e[k] !== 'string' || !e[k]) err(i, `${k} missing`);
        if (e.trace_id !== undefined && !HEX32.test(e.trace_id)) err(i, 'trace_id must be 32 hex digits');
        if (e.parent_id !== undefined && !HEX16.test(e.parent_id)) err(i, 'parent_id must be 16 hex digits');
        if (e.kind !== 'point' && !HEX16.test(e.span_id ?? '')) err(i, 'span_id must be 16 hex digits');
        if (e.kind === 'start') {
            if (starts.has(e.span_id!)) err(i, `span ${e.span_id} started twice`);
            starts.set(e.span_id!, e);
        }
        if (e.kind === 'end') {
            const s = starts.get(e.span_id!);
            if (!s) err(i, `end of span ${e.span_id} (${e.action}) without a start`);
            else if (s.action !== e.action) err(i, `span ${e.span_id} started as ${s.action} and ended as ${e.action}`);
            if (ended.has(e.span_id!)) err(i, `span ${e.span_id} ended twice`);
            ended.add(e.span_id!);
            if (e.duration_ms !== undefined && !(e.duration_ms >= 0)) err(i, 'duration_ms must be a non-negative number');
        }
        if (e.llm) for (const k of ['input_tokens', 'output_tokens', 'total_tokens', 'cost_usd'] as const) if (typeof e.llm[k] !== 'number') err(i, `llm.${k} must be a number`);
    });
    if (runIds.size > 1) errors.push(`one run per log expected, found run ids ${[...runIds].join(', ')}`);
    // Parents: a known span, or an external parent (the span a component was started under by a runner outside the log).
    const external = new Set<string>();
    events.forEach((e, i) => {
        if (!e.parent_id || starts.has(e.parent_id)) return;
        if (e.kind === 'start' && e.trace_id) { external.add(e.parent_id); return; }
        if (!external.has(e.parent_id)) err(i, `parent ${e.parent_id} of ${e.action} is no span of the log`);
    });
    for (const [id, s] of starts) if (!ended.has(id)) warnings.push(`span ${id} (${s.component} ${s.action}) has no end`);
    return { errors, warnings };
}

export const newSpanId = (): string => randomBytes(8).toString('hex');
export const newTraceId = (): string => randomBytes(16).toString('hex');

/** The runner's own writer (component pipeline). */
export class EventWriter {
    private fd: number;
    private readonly open = new Map<string, { ev: TraceEvent; t0: number }>();
    constructor(readonly file: string, readonly runId: string, readonly component = 'pipeline') { this.fd = openSync(file, 'a'); }

    private write(e: Omit<TraceEvent, 'v' | 'ts' | 'run_id' | 'component'>): TraceEvent {
        const ev = { v: 1, ts: new Date().toISOString(), run_id: this.runId, component: this.component, ...e } as TraceEvent;
        const clean = Object.fromEntries(Object.entries(ev).filter(([, x]) => x !== undefined && x !== null));
        writeSync(this.fd, JSON.stringify(clean) + '\n');
        return ev;
    }

    start(phase: string, action: string, o: { parent?: string; target?: string; target_kind?: string; args?: Record<string, unknown>; trace_id?: string; span_id?: string } = {}): string {
        const span_id = o.span_id ?? newSpanId();
        const ev = this.write({ kind: 'start', phase, action, span_id, parent_id: o.parent, target: o.target, target_kind: o.target_kind, args: o.args, trace_id: o.trace_id });
        this.open.set(span_id, { ev, t0: performance.now() });
        return span_id;
    }

    end(span_id: string, o: { status?: string; result?: Record<string, unknown> } = {}): void {
        const s = this.open.get(span_id);
        if (!s) throw new Error(`span ${span_id} is not open`);
        this.open.delete(span_id);
        this.write({ kind: 'end', phase: s.ev.phase, action: s.ev.action, span_id, parent_id: s.ev.parent_id, target: s.ev.target, target_kind: s.ev.target_kind, status: o.status ?? 'ok', result: o.result, duration_ms: Math.round((performance.now() - s.t0) * 10) / 10 });
    }

    point(phase: string, action: string, o: { parent?: string; target?: string; target_kind?: string; args?: Record<string, unknown>; result?: Record<string, unknown> } = {}): void {
        this.write({ kind: 'point', phase, action, parent_id: o.parent, target: o.target, target_kind: o.target_kind, args: o.args, result: o.result });
    }

    close(): void { closeSync(this.fd); }
}

/** A span of the log: its start, its end (null when it never ended) and the points directly inside it. */
export interface SpanRec { id: string; parent: string | null; start: TraceEvent; end: TraceEvent | null; points: TraceEvent[] }

export function spansOf(events: TraceEvent[]): Map<string, SpanRec> {
    const spans = new Map<string, SpanRec>();
    for (const e of events) {
        if (e.kind === 'start') spans.set(e.span_id!, { id: e.span_id!, parent: e.parent_id ?? null, start: e, end: null, points: [] });
        else if (e.kind === 'end') { const s = spans.get(e.span_id!); if (s) s.end = e; }
    }
    for (const e of events) if (e.kind === 'point' && e.parent_id) spans.get(e.parent_id)?.points.push(e);
    return spans;
}
