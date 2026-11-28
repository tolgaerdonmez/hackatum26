import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { SpanStatusCode } from '@opentelemetry/api';
import { exportToPhoenix, toReadableSpans, traceIdOf } from '../src/otel.ts';
import { pack, replayModel } from '../src/pack.ts';
import { fixtureEvents, fixtureGraph, TRACE_ID } from './fixture.ts';

const RM = replayModel();

test('compact graph: groups, buckets, modules, clusters and one edge per file pair', () => {
    const g = RM.compactGraph(fixtureGraph());
    assert.deepEqual(Array.from(g.files), ['src/a/A.java', 'src/a/A2.java', 'src/b/B.java', 'src/b/B2.java', 'web/x.ts', 'web/y.ts']);
    assert.deepEqual(g.groups.map((x: any) => x.id), ['a', 'b', 'web', '~tests']);
    assert.deepEqual(Array.from(g.group), [0, 0, 1, 1, 2, 3]);
    assert.deepEqual(Array.from(g.module), [0, 0, 1, 1, -1, -1]);
    assert.equal(g.edges.length, 6, 'A -> A2 twice counts once');
    assert.deepEqual(Array.from(g.edgeStep), [0, 0, 2], 'Java, Java, HTTP');
    assert.deepEqual(Array.from(g.edgeSteps), ['Java', 'TypeScript', 'HTTP', 'Python', 'Dart', 'C/C++', 'other']);
});

test('the model orders events, keeps idle gaps short and stretches short key steps', () => {
    const m = RM.buildModel(fixtureEvents(), RM.compactGraph(fixtureGraph()), { compress: true });
    assert.equal(m.events[0].t, 0);
    assert.equal(m.duration, 100000);
    assert.deepEqual(Array.from(m.components), ['pipeline', 'lint-aggregator', 'depgraph', 'arch-agent', 'arch-reference']);
    const w = m.warp;
    // Monotonic, and display -> real inverts real -> display.
    let last = -1;
    for (let t = 0; t <= m.duration; t += 250) { const d = w.toDisplay(t); assert.ok(d >= last); last = d; assert.ok(Math.abs(w.toReal(d) - t) < 1 || w.toDisplay(w.toReal(d)) === d); }
    // The 29 s the PMD run took with no events in between take far less on screen ...
    assert.ok(w.toDisplay(28990) - w.toDisplay(30) < 3000);
    // ... while a 100 ms clustering step gets at least its minimum.
    assert.ok(w.toDisplay(30600) - w.toDisplay(30500) >= 6999);
    const real = RM.buildModel(fixtureEvents(), null, { compress: false }).warp;
    assert.ok(real.toDisplay(28990) - real.toDisplay(30) >= 28960);
    assert.deepEqual([...m.agents].map((a: any) => a.name), ['reviewer:a', 'mapper:a', 'jev-filter', 'reducer', 'comparer']);
    assert.equal(m.agents[0].module, 0, 'reviewer:a reviews module a');
    assert.equal(m.agents[1].module, 0, 'mapper:a maps module a (from its dispatch)');
    assert.equal(m.agents[1].component, 'arch-reference');
});

test('the state at the end counts what the log holds, and seeking back gives the same state', () => {
    const m = RM.buildModel(fixtureEvents(), RM.compactGraph(fixtureGraph()), {});
    const s = new RM.ReplayState(m).applyUntil(m.duration);
    assert.equal(s.c['lint-aggregator'].findings, 3);
    assert.equal(s.c['lint-aggregator'].filesWithFindings, 2);
    assert.equal(s.c.depgraph.files, 6);
    assert.equal(s.c.depgraph.edges, 3);
    assert.equal(s.c.depgraph.violations, 1);
    assert.equal(s.c['arch-agent'].tokens, 1200);
    assert.equal(s.c['arch-agent'].verdictsOk, 1);
    assert.equal(s.c['arch-agent'].tools, 1);
    // The mapper's model call and Jev's decision both count for arch-reference.
    assert.equal(s.c['arch-reference'].tokens, 3900);
    assert.ok(Math.abs(s.c['arch-reference'].cost - 0.0041) < 1e-9);
    assert.equal(s.c['arch-reference'].llm, 2);
    assert.deepEqual([s.c['arch-reference'].notes, s.c['arch-reference'].kept, s.c['arch-reference'].dropped, s.c['arch-reference'].gaps, s.c['arch-reference'].ranked], [1, 1, 0, 1, 1]);
    assert.equal(s.gap[0], 1);
    assert.equal(s.rankItems[0].rank, 1);
    assert.equal(s.verdict[0], 1);
    assert.equal(s.fix[0], 1);
    assert.equal(s.c['lint-aggregator'].elapsed, 29880);
    const mid = new RM.ReplayState(m).applyUntil(45150);
    assert.equal(mid.agents[0].file, 0, 'the reviewer is at the file it reads');
    assert.equal(mid.agents[0].active, 1);
    s.applyUntil(45150);
    assert.deepEqual(Array.from(s.lint), Array.from(mid.lint));
    assert.equal(s.c['arch-agent'].tokens, mid.c['arch-agent'].tokens);
});

test('every event gets a log line; bulk points are merged', () => {
    const m = RM.buildModel(fixtureEvents(), RM.compactGraph(fixtureGraph()), {});
    const scans = m.log.filter((x: any) => x.action === 'scan.file');
    assert.equal(scans.length, 1);
    assert.equal(scans[0].count, 6);
    for (const x of m.log) assert.equal(typeof m.describe(x.ev, x.count), 'string');
    assert.match(m.describe(m.log.find((x: any) => x.action === 'verdict').ev, 1), /^confirmed a:K1/);
});

test('OpenTelemetry spans keep the log ids, skip arch-agent and turn points into events', () => {
    const ev = fixtureEvents();
    const spans = toReadableSpans(ev, { maxEvents: 1 });
    assert.equal(traceIdOf(ev), TRACE_ID);
    assert.ok(spans.every((s) => s.spanContext().traceId === TRACE_ID));
    assert.ok(!spans.some((s) => s.resource.attributes['service.name'] === 'arch-agent'), 'arch-agent exports its own spans');
    const pmd = spans.find((s) => s.attributes['pipeline.action'] === 'backend.run')!;
    assert.equal(pmd.spanContext().spanId, '0000000000000004');
    assert.equal(pmd.parentSpanContext!.spanId, '0000000000000003');
    assert.equal(pmd.attributes['openinference.span.kind'], 'TOOL');
    assert.equal(pmd.events.length, 1);
    assert.equal(pmd.attributes['pipeline.points'], 2);
    assert.equal(pmd.droppedEventsCount, 1);
    const root = spans.find((s) => s.attributes['pipeline.action'] === 'pipeline.run')!;
    assert.equal(root.parentSpanContext, undefined);
    const open = toReadableSpans(ev.filter((e) => !(e.kind === 'end' && e.action === 'pipeline.run')));
    assert.equal(open.find((s) => s.attributes['pipeline.action'] === 'pipeline.run')!.status.code, SpanStatusCode.ERROR);
});

test('the export posts OTLP protobuf to /v1/traces', async () => {
    const got: { url?: string; type?: string; bytes: number } = { bytes: 0 };
    const server = createServer((req, res) => {
        got.url = req.url; got.type = req.headers['content-type'];
        req.on('data', (c) => (got.bytes += c.length));
        req.on('end', () => { res.writeHead(200, { 'content-type': 'application/x-protobuf' }); res.end(); });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as any).port;
    const r = await exportToPhoenix(fixtureEvents(), { endpoint: `http://127.0.0.1:${port}` });
    server.close();
    assert.equal(r.error, undefined);
    assert.ok(r.spans > 10);
    assert.equal(got.url, '/v1/traces');
    assert.equal(got.type, 'application/x-protobuf');
    assert.ok(got.bytes > 500);
});

test('pack reads a gzipped trace and a gzipped compact graph, as committed in traces/', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'pr-gz-'));
    const trace = path.join(dir, 'trace.jsonl.gz'), graph = path.join(dir, 'graph.json.gz');
    const compact = replayModel().compactGraph(fixtureGraph());
    writeFileSync(trace, gzipSync(fixtureEvents().map((e) => JSON.stringify(e)).join('\n') + '\n'));
    writeFileSync(graph, gzipSync(JSON.stringify(compact)));
    pack({ trace, graph, out: path.join(dir, 'replay') });
    const js = readFileSync(path.join(dir, 'replay', 'replay-data.js'), 'utf8');
    const data = JSON.parse(js.replace(/^window\.REPLAY_DATA = /, '').replace(/;\n$/, ''));
    assert.equal(data.events.length, fixtureEvents().length);
    assert.deepEqual(data.graph, JSON.parse(JSON.stringify(compact)));
});

test('pack writes a page that opens from disk with the data inlined', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'pr-pack-'));
    const trace = path.join(dir, 'trace.jsonl');
    writeFileSync(trace, fixtureEvents().map((e) => JSON.stringify(e)).join('\n') + '\n');
    writeFileSync(path.join(dir, 'graph.json'), JSON.stringify(fixtureGraph()));
    const page = pack({ trace, graph: dir, out: path.join(dir, 'replay') });
    const html = readFileSync(page, 'utf8');
    for (const s of ['model.js', 'replay-data.js', 'replay.js']) assert.ok(html.includes(`src="${s}"`));
    assert.doesNotMatch(html, /https?:\/\//, 'no CDN or network');
    const js = readFileSync(path.join(dir, 'replay', 'replay-data.js'), 'utf8');
    const data = JSON.parse(js.replace(/^window\.REPLAY_DATA = /, '').replace(/;\n$/, ''));
    assert.equal(data.runId, 'r1');
    assert.equal(data.events.length, fixtureEvents().length);
    assert.equal(data.events[0].v, undefined);
    assert.equal(data.graph.files.length, 6);
});
