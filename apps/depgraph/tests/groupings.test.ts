import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { compareClusterings, compareGroupings, type ClusterGraph } from '../src/clustering/index.js';
import { assignModules, validateModules } from '../src/modules.js';
import { toViewerData } from '../src/viewer/emit.js';
import type { ModulesFile } from '../src/types.js';
import { makeGraph } from './fixtures/build.js';

// groupings.js is a classic browser script; load it the way the browser does and read the global it defines.
vm.runInThisContext(readFileSync(fileURLToPath(new URL('../src/viewer/assets/groupings.js', import.meta.url)), 'utf8'), { filename: 'groupings.js' });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const GH = (globalThis as any).DepgraphGroupings;

const SPEC: ModulesFile = {
    modules: [
        { name: 'server', scope: ['src/main/java/app/**'], module: '^src/main/java/app/(?<module>[^/]+)/' },
        { name: 'client', scope: ['web/app/**'], module: '^web/app/(?<module>[^/]+)/' },
    ],
    aliases: { 'exam-mode': 'exam' },
};

test('declared modules: first matching entry, same name across entries, aliases, files in no module', () => {
    const g = makeGraph([
        { id: 'src/main/java/app/exam/ExamService.java' },
        { id: 'src/main/java/app/App.java' }, // directly in the root package: no module
        { id: 'web/app/exam/exam.component.ts' },
        { id: 'web/app/exam-mode/mode.ts' }, // alias -> exam
        { id: 'web/app/shared-ui/button.ts' },
        { id: 'docs/readme.ts' }, // out of every scope
    ], []);
    const m = assignModules(g.files, validateModules(SPEC), 'modules/x.yml');
    const by = Object.fromEntries(g.files.map((f, i) => [f.id, m.assignment[i]]));
    assert.deepEqual(by, {
        'docs/readme.ts': null,
        'src/main/java/app/App.java': null,
        'src/main/java/app/exam/ExamService.java': 'exam',
        'web/app/exam-mode/mode.ts': 'exam',
        'web/app/exam/exam.component.ts': 'exam',
        'web/app/shared-ui/button.ts': 'shared-ui',
    });
    assert.deepEqual(m.modules, ['exam', 'shared-ui']);
    assert.equal(m.assigned, 4);
    assert.deepEqual(m.entries, [{ name: 'server', files: 1 }, { name: 'client', files: 3 }]);
});

test('declared modules: the file is validated', () => {
    assert.throws(() => validateModules({}), /modules:/);
    assert.throws(() => validateModules({ modules: [{ name: 'a', scope: ['**'], module: '^(.*)/' }] }), /named group/);
    assert.throws(() => validateModules({ modules: [{ name: 'a', scope: [], module: '^(?<module>x)' }] }), /scope/);
    assert.throws(() => validateModules({ modules: [{ name: 'a', scope: ['**'], module: '(?<module>' }] }), /invalid module regex/);
    assert.throws(() => validateModules({ ...SPEC, aliases: ['x'] }), /aliases/);
});

test('pairwise comparison of groupings over the files labelled in both', () => {
    const cg: ClusterGraph = { nodes: ['a', 'b', 'c', 'd'], edges: [[0, 1, 1], [2, 3, 1]], groups: ['x', 'x', 'y', null], unconnected: 0 };
    const r = compareGroupings(cg, [
        { id: 'louvain', kind: 'calculated', name: 'L', labels: ['1', '1', '2', '2'] },
        { id: 'modules', kind: 'declared', name: 'M', labels: ['p', 'p', 'q', null] },
        { id: 'features', kind: 'features', name: 'F', labels: cg.groups },
    ]);
    assert.deepEqual(r.groupings.map((g) => [g.id, g.groups, g.labelled]), [['louvain', 2, 4], ['modules', 2, 3], ['features', 2, 3]]);
    // the louvain labels split the two edges perfectly: Q = 2 * (1/2 - 1/4)
    assert.equal(r.groupings[0].modularity, 0.5);
    assert.deepEqual(r.pairs.map((p) => [p.a, p.b, p.files, p.nmi, p.ari]), [
        ['louvain', 'modules', 3, 1, 1],
        ['louvain', 'features', 3, 1, 1],
        ['modules', 'features', 3, 1, 1],
    ]);
});

test('clustering result lists the developer modules as a grouping when the graph has them', () => {
    const files = ['s/a/A1.java', 's/a/A2.java', 's/b/B1.java', 's/b/B2.java'].map((id) => ({ id, group: id.split('/')[1] }));
    const g = makeGraph(files, [['s/a/A1.java', 's/a/A2.java'], ['s/b/B1.java', 's/b/B2.java'], ['s/a/A1.java', 's/b/B1.java']]);
    g.modules = assignModules(g.files, validateModules({ modules: [{ name: 'all', scope: ['s/**'], module: '^s/(?<module>[^/]+)/' }] }), 'm.yml');
    const detect = (_: string, cg: ClusterGraph, seeds: number[]) => seeds.map(() => cg.nodes.map((n) => (n.includes('/a/') ? 0 : 1)));
    const r = compareClusterings(g, { seeds: 2, detect });
    assert.deepEqual(r.groupings.map((x) => x.id), ['louvain', 'leiden', 'modules', 'features']);
    assert.equal(r.pairs.length, 6);
    assert.ok(r.pairs.every((p) => p.nmi === 1 && p.files === 4));
    const without = compareClusterings({ ...g, modules: undefined }, { seeds: 2, detect });
    assert.deepEqual(without.groupings.map((x) => x.id), ['louvain', 'leiden', 'features']);
    const v = toViewerData(g);
    assert.deepEqual(v.modules?.names, ['a', 'b']);
    assert.deepEqual(v.modules?.file_module, [0, 0, 1, 1]);
});

test('cross table: rows and columns by size, the rest combined, files per cell', () => {
    //            0    1    2    3    4    5    6     7
    const rows = ['m', 'm', 'm', 'n', 'n', 'o', null, 'm'];
    const cols = ['1', '1', '2', '2', '2', '3', '1', null];
    const t = GH.crosstab(rows, cols, 2, 1);
    assert.deepEqual(t.rows.map((r: { label: string | null; files: number; others: number }) => [r.label, r.files, r.others]), [['m', 3, 0], ['n', 2, 0], [null, 1, 1]]);
    assert.deepEqual(t.cols.map((c: { label: string | null; files: number; others: number }) => [c.label, c.files, c.others]), [['2', 3, 0], [null, 3, 2]]);
    assert.deepEqual(t.cells, [[1, 2], [2, 0], [0, 1]]);
    assert.deepEqual(t.files(0, 1), [0, 1]);
    assert.deepEqual(t.files(1, 0), [3, 4]);
    assert.equal(t.total, 6);
    assert.equal(t.skipped, 2);
    assert.deepEqual(GH.bestMatch(t).map((b: { col: number; share: number }) => [b.col, Math.round(b.share * 100)]), [[1, 67], [0, 100], [1, 100]]);
    assert.deepEqual(GH.rankLabels(['b', 'a', 'b', null, 'a', 'c']).map((x: { label: string }) => x.label), ['a', 'b', 'c']);
    assert.throws(() => GH.crosstab(['a'], [], 1, 1), /length/);
});
