import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { trace } from '@opentelemetry/api';

const file = path.join(mkdtempSync(path.join(tmpdir(), 'aa-trace-')), 'trace.jsonl');
const env = process.env;
Object.assign(env, { PIPELINE_TRACE_FILE: file, PIPELINE_RUN_ID: 'run-7', PIPELINE_TRACE_ID: 'ab'.repeat(16), PIPELINE_PARENT_SPAN_ID: 'cd'.repeat(8) });
delete env.PIPELINE_TRACE;
const pt = await import('../src/pipeline-trace.ts');

test('events carry the run id, the component and only the fields given', async () => {
    assert.equal(pt.traceEnabled(), true);
    assert.equal(pt.pipelineParent(), 'cd'.repeat(8));
    // The root context joins the pipeline's trace.
    const ctx = pt.rootContext();
    assert.equal(trace.getSpanContext(ctx)?.traceId, 'ab'.repeat(16));
    const r = await pt.phase('rule-check', 'rules.check', undefined, 'run-7', (res) => { res.rules = 3; return 42; }, { rules: 3 });
    assert.equal(r, 42);
    pt.emit({ kind: 'point', phase: 'review', action: 'verdict', target: 'a/B.java', target_kind: 'file', result: { verdict: 'confirmed' } });
    pt.closeTrace();
    const ev = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(ev.length, 3);
    assert.ok(ev.every((e) => e.v === 1 && e.run_id === 'run-7' && e.component === 'arch-agent' && !Number.isNaN(Date.parse(e.ts))));
    assert.equal(ev[0].kind, 'start');
    assert.equal(ev[0].parent_id, 'cd'.repeat(8), 'a phase without a parent span hangs below the pipeline stage');
    assert.match(ev[0].span_id, /^[0-9a-f]{16}$/);
    assert.equal(ev[1].kind, 'end');
    assert.equal(ev[1].span_id, ev[0].span_id);
    assert.deepEqual(ev[1].result, { rules: 3 });
    assert.equal(ev[2].agent, undefined);
});

test('tool arguments are summarised and their target found', () => {
    const s = pt.summarise({ path: 'x'.repeat(400), start: 10, locations: [{ path: 'a' }], nested: { a: 1 }, flag: true });
    assert.equal((s!.path as string).length, 161);
    assert.equal(s!.start, 10);
    assert.equal(s!.locations, '[1 items]');
    assert.equal(s!.nested, '{…}');
    assert.deepEqual(pt.toolTarget('read_file', { path: 'src/A.java' }), { target: 'src/A.java', target_kind: 'file' });
    assert.deepEqual(pt.toolTarget('record_finding', { locations: [{ path: 'src/B.java' }] }), { target: 'src/B.java', target_kind: 'file' });
    assert.deepEqual(pt.toolTarget('search_code', { pattern: '@Transactional' }), { target: '@Transactional', target_kind: 'query' });
    assert.deepEqual(pt.toolTarget('record_verdict', { candidate: 'K2' }), { target: 'K2', target_kind: 'candidate' });
    assert.deepEqual(pt.toolTarget('x', null), {});
});
