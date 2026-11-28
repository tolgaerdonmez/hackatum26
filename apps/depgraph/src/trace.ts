/**
 * Pipeline trace: append-only JSONL events of one run (schema: apps/pipeline-replay/README.md, "Event log").
 *
 * Off unless PIPELINE_TRACE_FILE names the log; PIPELINE_TRACE=0 turns it off even then. The pipeline runner
 * (apps/pipeline-replay) sets PIPELINE_TRACE_FILE, PIPELINE_RUN_ID, PIPELINE_TRACE_ID and PIPELINE_PARENT_SPAN_ID so that
 * every component writes into one log under one run id. Tracing only appends to that file and reads nothing back: the
 * build's outputs are the same, byte for byte, with tracing on or off (tests/trace.test.ts).
 * depgraph is synchronous, so a plain stack gives every event its parent span.
 */
import { closeSync, openSync, writeSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

export const COMPONENT = 'depgraph';
type Json = Record<string, unknown>;

export interface SpanOptions { target?: string; targetKind?: string; args?: Json; root?: boolean }
export interface OpenSpan { id: string; parent: string | null; phase: string; action: string; opts: SpanOptions; began: number; result: Json; status: string }

export class Tracer {
    private fd: number | null;
    private readonly stack: OpenSpan[] = [];
    readonly runId: string;
    private readonly rootParent: string | null;
    private readonly traceId: string | null;

    constructor(file: string | null, opts: { runId?: string; parent?: string | null; traceId?: string | null } = {}) {
        this.fd = file ? openSync(file, 'a') : null;
        this.runId = opts.runId ?? 'run-' + Math.floor(Date.now() / 1000);
        this.rootParent = opts.parent ?? null;
        this.traceId = opts.traceId ?? null;
    }

    get enabled(): boolean { return this.fd !== null; }

    private emit(e: Json): void {
        if (this.fd === null) return;
        const clean: Json = {};
        for (const [k, v] of Object.entries(e)) if (v !== undefined && v !== null) clean[k] = v;
        writeSync(this.fd, JSON.stringify(clean) + '\n');
    }

    private base(kind: string, phase: string, action: string, o: SpanOptions): Json {
        return { v: 1, ts: new Date().toISOString(), run_id: this.runId, kind, component: COMPONENT, phase, action, target: o.target, target_kind: o.targetKind };
    }

    current(): string | null { return this.stack.at(-1)?.id ?? this.rootParent; }

    start(phase: string, action: string, opts: SpanOptions = {}): OpenSpan {
        const s: OpenSpan = { id: this.fd === null ? '' : randomBytes(8).toString('hex'), parent: this.current(), phase, action, opts, began: performance.now(), result: {}, status: 'ok' };
        if (this.fd === null) return s;
        this.emit({ ...this.base('start', phase, action, opts), span_id: s.id, parent_id: s.parent, args: opts.args, trace_id: opts.root ? this.traceId : undefined });
        this.stack.push(s);
        return s;
    }

    end(s: OpenSpan, result?: Json, status?: string): void {
        if (this.fd === null) return;
        const k = this.stack.lastIndexOf(s);
        if (k < 0) return;
        // Spans left open inside this one (an exception skipped their end) end with it.
        for (const inner of this.stack.splice(k).slice(1).reverse()) this.close(inner, 'error');
        if (result) Object.assign(s.result, result);
        this.close(s, status ?? s.status);
    }

    private close(s: OpenSpan, status: string): void {
        this.emit({ ...this.base('end', s.phase, s.action, s.opts), span_id: s.id, parent_id: s.parent, status, result: Object.keys(s.result).length ? s.result : undefined, duration_ms: Math.round((performance.now() - s.began) * 10) / 10 });
    }

    /** Runs fn inside a span; fn may fill span.result. An exception ends the span with status error and is rethrown. */
    span<T>(phase: string, action: string, opts: SpanOptions, fn: (s: OpenSpan) => T, summary?: (r: T) => Json): T {
        if (this.fd === null) return fn({ id: '', parent: null, phase, action, opts, began: 0, result: {}, status: 'ok' });
        const s = this.start(phase, action, opts);
        let r: T;
        try { r = fn(s); } catch (e) { this.end(s, { error: String((e as Error)?.message ?? e) }, 'error'); throw e; }
        this.end(s, summary ? summary(r) : undefined);
        return r;
    }

    /** An instantaneous event inside the current span. */
    point(phase: string, action: string, opts: SpanOptions & { result?: Json } = {}): void {
        if (this.fd === null) return;
        this.emit({ ...this.base('point', phase, action, opts), parent_id: this.current(), args: opts.args, result: opts.result });
    }

    /** Ends every open span (status error when the process fails) and closes the log. */
    close_all(status = 'ok'): void {
        if (this.fd === null) return;
        for (const s of this.stack.splice(0).reverse()) this.close(s, status);
        closeSync(this.fd);
        this.fd = null;
    }
}

function fromEnvironment(): Tracer {
    const env = process.env;
    const file = env.PIPELINE_TRACE === '0' ? null : env.PIPELINE_TRACE_FILE || null;
    const t = new Tracer(file, { runId: env.PIPELINE_RUN_ID || undefined, parent: env.PIPELINE_PARENT_SPAN_ID || null, traceId: env.PIPELINE_TRACE_ID || null });
    if (t.enabled) process.on('exit', (code) => t.close_all(code ? 'error' : 'ok'));
    return t;
}

/** The process-wide tracer, configured from the environment. */
export const tr: Tracer = fromEnvironment();
