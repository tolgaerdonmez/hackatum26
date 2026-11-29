import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { referenceModel, renderDiagrams } from '../src/diagram.js';
import { readReference } from '../src/reference.js';
import { toViewerData } from '../src/viewer/emit.js';
import { makeGraph } from './fixtures/build.js';

/*
 * Fixture: feature groups a, b, c, d. Production edges a->b (2), b->a, a->c; d is outside the reference.
 * Reference: a splits into A1 and A2, b becomes B (platform), c becomes C. b->a is forbidden. A1 may use B (a->b exists),
 * C may use B and A1 (no c->b or c->a import yet: both new).
 */
const graph = makeGraph([
    { id: 'a/A1.java', group: 'a' }, { id: 'a/A2.java', group: 'a' }, { id: 'b/B1.java', group: 'b' }, { id: 'c/C1.java', group: 'c', code: 50 },
    { id: 'd/D1.java', group: 'd' }, { id: 'a/A1Test.java', group: 'a', test: true },
], [['a/A1.java', 'b/B1.java'], ['a/A2.java', 'b/B1.java'], ['b/B1.java', 'a/A1.java'], ['a/A1.java', 'c/C1.java'], ['a/A1Test.java', 'c/C1.java']]);

const loc = (i: number) => ({ path: 'a/A1.java', start_line: i + 1, end_line: i + 2 });
const reference = {
    repo: 'fixture', commit: 'c0ffee', model: 'test/model', paradigm: 'Modular monolith', summary: 'Keep it modular.',
    principles: ['One owner per module'], layers: [{ name: 'api', responsibility: 'contracts', may_depend_on: [] }],
    modules: [
        { name: 'A1', kind: 'feature', responsibility: 'part one', owns: [], public_interface: [], may_depend_on: ['B'], current: ['a'] },
        { name: 'A2', kind: 'feature', responsibility: 'part two', owns: [], public_interface: ['A2Api'], may_depend_on: [], current: ['a'] },
        { name: 'B', kind: 'platform', responsibility: 'base', owns: [], public_interface: ['BaseApi'], may_depend_on: [], current: ['b'] },
        { name: 'C', kind: 'feature', responsibility: 'third', owns: [], public_interface: [], may_depend_on: ['B', 'A1'], current: ['c'] },
    ],
    externals: [{ name: 'Postgres', kind: 'database', purpose: 'storage', used_by: ['B'] }],
    rules: [{ id: 'r1', statement: 'B uses nothing', kind: 'dependency', rationale: 'base' }],
    mapping: [
        { current: 'a', target: ['A1', 'A2'], action: 'split', detail: 'split a' },
        { current: 'b', target: ['B'], action: 'keep', detail: '' },
        { current: 'c', target: ['C'], action: 'keep', detail: '' },
    ],
    gaps: [
        { id: 'G2', title: 'Name the C contract', kind: 'interface', severity: 'medium', modules: ['c'], current: 'x', target: 'y', fix: 'z', locations: [loc(0)] },
        { id: 'G1', title: 'Break the a/b cycle', kind: 'cycle', severity: 'high', modules: ['a', 'b'], current: 'x', target: 'y', fix: 'z', locations: [loc(1), { nope: 1 }] },
    ],
    forbiddenCurrentDependencies: [{ from: 'b', to: 'a', imports: 1, targetFrom: 'B', targetTo: 'A1' }],
};
const ranked = [
    { id: 'R-1', rank: 1, title: 'Name the contract', kind: 'interface', source: 'reference', gap_ids: ['G2'], modules: ['c'], locations: [loc(0)] },
    { id: 'R-3', rank: 3, title: 'Cut b -> a', kind: 'cycle', source: 'both', gap_ids: ['G1'], modules: ['a', 'b'], locations: Array.from({ length: 20 }, (_, i) => loc(i)) },
];
/** A run directory named fixture-static holding reference.json and ranked.json. */
function runDir(): string {
    const dir = path.join(mkdtempSync(path.join(tmpdir(), 'depgraph-ref-')), 'fixture-static');
    mkdirSync(dir);
    writeFileSync(path.join(dir, 'reference.json'), JSON.stringify(reference));
    writeFileSync(path.join(dir, 'ranked.json'), JSON.stringify(ranked));
    return dir;
}

test('readReference reads a run directory or its reference.json, with the ranked list beside it', () => {
    const dir = runDir();
    const r = readReference(dir);
    assert.equal(r.run, 'fixture-static');
    assert.equal(r.modules.length, 4);
    assert.equal(r.forbidden.length, 1);
    assert.equal(r.gaps.find((g) => g.id === 'G1')!.locations.length, 1, 'a location without a path is dropped');
    assert.equal(r.ranked!.find((x) => x.id === 'R-3')!.locations.length, 12, 'ranked locations are capped');
    assert.deepEqual(readReference(path.join(dir, 'reference.json')), { ...r, source: path.join(dir, 'reference.json') });
    writeFileSync(path.join(dir, 'reference.json'), JSON.stringify({ modules: [] }));
    assert.throws(() => readReference(dir), /not a reference\.json/);
});

test('the viewer data carries the reference block, and the model compares it with the current modules', () => {
    const ref = readReference(runDir());
    const D = toViewerData(graph, undefined, undefined, ref);
    assert.equal(D.reference, ref);
    assert.equal(toViewerData(graph).reference, undefined);
    const M = referenceModel(D);
    assert.deepEqual(M.curList.map((c: { key: string }) => c.key), ['a', 'b', 'c'], 'largest first; d is outside, tests do not count');
    assert.equal(M.summary.outside, 1);
    assert.deepEqual(M.edges.map((e: { from: string; to: string; imports: number; forbidden: unknown }) => [e.from, e.to, e.imports, !!e.forbidden]), [['a', 'b', 2, false], ['a', 'c', 1, false], ['b', 'a', 1, true]]);
    assert.deepEqual(M.cur.get('a').targets.map((i: number) => M.tgt[i].name), ['A1', 'A2']);
    assert.equal(M.cur.get('a').action, 'split');
    assert.deepEqual(M.tEdges.map((e: { from: number; to: number; fresh: boolean }) => [M.tgt[e.from].name, M.tgt[e.to].name, e.fresh]), [['A1', 'B', false], ['C', 'B', true], ['C', 'A1', true]]);
    assert.deepEqual(M.gaps.map((g: { id: string; best: number }) => [g.id, g.best]), [['G1', 3], ['G2', 1]], 'high before medium, whatever the rank');
    assert.deepEqual(M.gaps[0].curs, ['a', 'b']);
    assert.equal(M.summary.forbiddenSeen, 1);
    assert.equal(M.summary.fresh, 2);
});

test('the architecture diagrams are laid out deterministically and mark the forbidden dependency', async () => {
    const D = toViewerData(graph, undefined, undefined, readReference(runDir()));
    const one = await renderDiagrams(D), two = await renderDiagrams(D);
    assert.equal(one.current, two.current);
    assert.equal(one.reference, two.reference);
    assert.match(one.current, /class="aedge bad"/, 'b -> a is drawn as forbidden');
    assert.match(one.reference, /Platform services/);
    assert.match(one.reference, /Postgres/);
    assert.doesNotMatch(one.current + one.reference, /NaN|undefined/);
    const light = await renderDiagrams(D, { theme: 'light' });
    assert.match(light.reference, /fill="#ffffff"/);
});
