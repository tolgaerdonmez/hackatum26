import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { EventWriter, parseEvents, readEvents, spansOf, validateEvents, type TraceEvent } from '../src/events.ts';
import { fixtureEvents } from './fixture.ts';

test('the fixture run, arch-reference phases included, is a valid log', () => {
    const v = validateEvents(fixtureEvents());
    assert.deepEqual(v, { errors: [], warnings: [] });
});

test('schema errors name the event', () => {
    const ev = fixtureEvents();
    const bad: TraceEvent[] = JSON.parse(JSON.stringify(ev));
    bad[1].span_id = 'xyz';
    bad.push({ ...bad[bad.length - 1], kind: 'end', span_id: 'ffffffffffffffff' });
    bad.push({ ...ev[0], kind: 'point', action: 'x', span_id: undefined, trace_id: undefined, parent_id: '1234567890abcdef' });
    const end = bad.findIndex((e) => e.kind === 'end' && e.action === 'backend.run');
    bad[end] = { ...bad[end], action: 'other' };
    const { errors } = validateEvents(bad);
    assert.ok(errors.some((e) => /span_id must be 16 hex digits/.test(e)));
    assert.ok(errors.some((e) => /without a start/.test(e)));
    assert.ok(errors.some((e) => /is no span of the log/.test(e)));
    assert.ok(errors.some((e) => /started as backend.run and ended as other/.test(e)));
});

test('a span without an end is a warning, and a component root may hang below an outside span', () => {
    const ev = fixtureEvents().filter((e) => !(e.kind === 'end' && e.action === 'pipeline.run'));
    const v = validateEvents(ev);
    assert.equal(v.errors.length, 0);
    assert.equal(v.warnings.length, 1);
    // depgraph run alone: its root carries a trace id and a parent outside the log.
    const alone = fixtureEvents().filter((e) => e.component === 'depgraph');
    assert.deepEqual(validateEvents(alone).errors, []);
});

test('the writer writes start, end and point events the reader accepts', () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'pr-')), 't.jsonl');
    const w = new EventWriter(file, 'run-x');
    const root = w.start('pipeline', 'pipeline.run', { trace_id: 'cd'.repeat(16) });
    w.point('pipeline', 'note', { parent: root, result: { n: 1 } });
    w.end(root, { result: { ok: true } });
    w.close();
    const ev = readEvents(file);
    assert.equal(ev.length, 3);
    assert.deepEqual(validateEvents(ev).errors, []);
    assert.equal(ev[2].duration_ms! >= 0, true);
    assert.throws(() => parseEvents('{"v":1}\nnot json', 'x.jsonl'), /x.jsonl:2: not JSON/);
    assert.equal(spansOf(ev).get(root)!.points.length, 1);
    assert.ok(readFileSync(file, 'utf8').endsWith('\n'));
});
