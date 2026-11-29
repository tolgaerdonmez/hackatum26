import { test } from 'node:test';
import assert from 'node:assert/strict';
import { baseId, codeUrl, select, toRecommendations } from '../src/analysis/recommend.ts';
import type { Recommendation } from '../src/contract.ts';
import { arch, fixFirst, graph, item, SOURCE_BASE } from './fixtures/arch.ts';

const recs = (): Recommendation[] => toRecommendations(arch(), graph);

test('every kind maps to a recommendation with paths, module names and the rank as position', () => {
    const r = recs();
    assert.equal(r.length, fixFirst().length);
    assert.deepEqual(r.map((x) => x.rank), r.map((_, i) => i + 1));
    assert.deepEqual(r.map((x) => x.graphHash), r.map((_, i) => `#lens=arch&fix=${i + 1}`));
    assert.deepEqual(r.map((x) => x.kind), ['cycle', 'hotspot', 'boundary', 'coupling', 'drift', 'drift', 'agent', 'boundary', 'drift', 'drift']);

    const { id, ...cycle } = r[0];
    assert.match(id, /^cycle-[0-9a-f]{8}$/);
    assert.deepEqual(cycle, {
        rank: 1, kind: 'cycle', source: 'static', score: 0.9995, activity: 0.9995, badness: 1, impact: 0.6463,
        title: 'Cut 1 import core → hyperion',
        why: 'core and hyperion depend on each other (1 vs 212 imports); the weaker direction is the cheapest cut',
        action: 'Remove the import of hyperion from core listed below, or invert it, so that core no longer depends on hyperion.',
        locations: [{ path: 'src/core/navbar.ts', line: 64, targetPath: 'src/hyperion/tray.ts', codeUrl: `${SOURCE_BASE}src/core/navbar.ts#L64` }],
        target: { modules: ['core', 'hyperion'] },
        graphHash: '#lens=arch&fix=1',
    });

    assert.deepEqual(r[1].target, { file: 'src/exam/ExamService.java' });
    assert.deepEqual(r[1].locations, [{ path: 'src/exam/ExamService.java', line: 120, codeUrl: `${SOURCE_BASE}src/exam/ExamService.java#L120` }]);
    assert.deepEqual(r[3].target, { file: 'src/a/A.ts', modules: ['a', 'b'] });
    assert.deepEqual(r[3].locations.map((l) => [l.path, l.targetPath, l.codeUrl]), [
        ['src/a/A.ts', 'src/b/B.ts', `${SOURCE_BASE}src/a/A.ts`],
        ['src/b/B.ts', 'src/a/A.ts', `${SOURCE_BASE}src/b/B.ts`],
    ]);
    assert.deepEqual(r[5].target, { module: 'a' });
    assert.deepEqual(r[5].locations, [], 'an item without locations or file has none');
    assert.equal(r[6].source, 'review');
    assert.deepEqual(r.filter((x) => x.kind !== 'agent').map((x) => x.source), Array(9).fill('static'));
    assert.equal(r[6].impact, 0.5, 'impact is FixItem.reach');
});

test('one action sentence per kind', () => {
    const actions = recs().map((x) => x.action);
    assert.deepEqual(actions, [
        'Remove the import of hyperion from core listed below, or invert it, so that core no longer depends on hyperion.',
        'Split ExamService.java or move responsibilities out of it, starting at line 120.',
        'Use the public API of core for these imports, or move the code they need there.',
        'These files change together without importing each other: move the shared logic into one place, or make the dependency explicit.',
        'Move the file to the module it depends on, or give that module an API for it.',
        'Split the module along its parts, or tie them together through one API.',
        'Introduce an interface.',
        'Stop these imports from breaking the rule.',
        'Merge the two modules, or cut the dependencies between them.',
        'Merge the two modules, or cut the dependencies between them.',
    ]);
    const more = toRecommendations({ sourceBase: null, fixFirst: [
        item({ kind: 'cycle', score: 1, pair: [3, 4], title: 'Cut 12 imports a → b', at: [1, 2, 3, 4, 5].map((line) => ({ from: 3, to: 4, line })) }),
        item({ kind: 'hotspot', score: 1, file: 3, title: 'A.ts', at: [{ from: 3, to: 3, line: 1 }] }),
    ] }, graph);
    assert.equal(more[0].action, 'Remove the 12 imports of b from a listed below, or invert them, so that a no longer depends on b.');
    assert.equal(more[1].action, 'Split A.ts or move responsibilities out of it.');
});

test('depgraph\'s own action wins over the sentence per kind', () => {
    const [r] = toRecommendations({ sourceBase: null, fixFirst: [
        item({ kind: 'hotspot', score: 1, file: 2, title: 'ExamService.java', action: 'Split ExamService.java: start with `run` (line 120).', at: [{ from: 2, to: 2, line: 120 }] }),
    ] }, graph);
    assert.equal(r.action, 'Split ExamService.java: start with `run` (line 120).');
});

test('ids are stable under a changed count and unique in rank order', () => {
    const ids = recs().map((x) => x.id);
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(ids[9], `${ids[8]}-2`, 'the second item with the same key gets -2');
    for (const id of ids) assert.match(id, /^(hotspot|boundary|cycle|coupling|drift|agent)-[0-9a-f]{8}(-\d+)?$/);

    const changed = fixFirst();
    changed[0] = { ...changed[0], title: 'Cut 2 imports core → hyperion', why: 'core and hyperion depend on each other (2 vs 211 imports)', score: 0.8, at: [...changed[0].at, { from: 0, to: 1, line: 70 }] };
    changed[2] = { ...changed[2], title: 'exam → core: 35 imports break module-access' };
    const again = toRecommendations({ sourceBase: SOURCE_BASE, fixFirst: changed }, graph).map((x) => x.id);
    assert.deepEqual(again, ids);
});

test('the id of the spec\'s Artemis example', () => {
    const g = { files: [], groups: [{ id: 'core', name: 'core' }, { id: 'hyperion', name: 'hyperion' }] };
    assert.equal(baseId(item({ kind: 'cycle', score: 1, title: 'Cut 1 import core → hyperion', pair: [0, 1] }), g), 'cycle-f1827a4e');
});

test('code links encode each path segment and anchor lines after the first', () => {
    assert.equal(codeUrl(SOURCE_BASE, 'src/a/my file.ts', 3), `${SOURCE_BASE}src/a/my%20file.ts#L3`);
    assert.equal(codeUrl(SOURCE_BASE, 'src/a/A.ts', 1), `${SOURCE_BASE}src/a/A.ts`);
    assert.equal(codeUrl(null, 'src/a/A.ts', 3), null);
    assert.ok(toRecommendations(arch(null), graph).every((r) => r.locations.every((l) => l.codeUrl === null)));
});

test('select keeps a score of exactly the threshold and drops one just below it', () => {
    const s = select(recs(), { top: 'all', minScore: 0.5, scope: '' });
    assert.deepEqual(s.shown.map((x) => x.rank), [1, 2, 3, 4]);
    assert.equal(s.eligible, 4);
    assert.equal(s.ranked, 10);
    assert.equal(s.best, 0.9995);
});

test('select shows the first top of the eligible items in rank order', () => {
    const all = recs();
    assert.deepEqual(select(all, { top: 1, minScore: 0.5, scope: '' }).shown.map((x) => x.rank), [1]);
    assert.deepEqual(select(all, { top: 3, minScore: 0.5, scope: '' }).shown.map((x) => x.rank), [1, 2, 3]);
    assert.deepEqual(select(all, { top: 3, minScore: 0, scope: '' }).shown.map((x) => x.rank), [1, 2, 3]);
    assert.equal(select(all, { top: 'all', minScore: 0, scope: '' }).shown.length, 10);
    const none = select(all, { top: 1, minScore: 0.9999, scope: '' });
    assert.deepEqual([none.shown, none.eligible, none.ranked, none.best], [[], 0, 10, 0.9995]);
    const empty = select([], { top: 1, minScore: 0.5, scope: '' });
    assert.deepEqual(empty, { shown: [], eligible: 0, ranked: 0, best: null });
});

test('the scope keeps items with a location, target path or target file inside the directory', () => {
    const all = recs();
    const a = select(all, { top: 'all', minScore: 0, scope: 'src/a' });
    // coupling (A.ts), drift misplaced (my file.ts), agent and boundary (A.ts); the split drift has no location
    assert.deepEqual(a.shown.map((x) => x.rank), [4, 5, 7, 8]);
    assert.equal(a.ranked, 4);
    assert.equal(a.best, 0.5);
    // the cycle reaches src/hyperion only as its import target
    assert.deepEqual(select(all, { top: 'all', minScore: 0, scope: 'src/hyperion' }).shown.map((x) => x.rank), [1]);
    assert.deepEqual(select(all, { top: 'all', minScore: 0, scope: 'src/hyper' }).shown, [], 'a prefix of a directory name is not inside it');
    assert.equal(select(all, { top: 1, minScore: 0.5, scope: 'src/b' }).shown[0].rank, 4);
});
