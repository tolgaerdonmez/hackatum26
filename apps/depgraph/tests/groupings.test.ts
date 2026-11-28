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

test('regrouping: one box per label by size, files without a label share a trailing box', () => {
    //            0     1     2     3     4     5    6
    const labels = ['#2', '#1', '#2', null, '#3', '#1', '#2'];
    const p = GH.partition(labels);
    assert.deepEqual(p.boxes.map((b: { label: string | null; files: number[]; none: boolean }) => [b.label, b.files, b.none]), [
        ['#2', [0, 2, 6], false],
        ['#1', [1, 5], false],
        ['#3', [4], false],
        [null, [3], true],
    ]);
    assert.deepEqual(Array.from(p.of), [0, 1, 0, 3, 2, 1, 0]);
    // every file sits in exactly one box, and the box lists agree with `of`
    p.boxes.forEach((b: { files: number[] }, k: number) => b.files.forEach((f) => assert.equal(p.of[f], k)));
    assert.equal(GH.partition(['a', 'b']).boxes.some((b: { none: boolean }) => b.none), false);
    // the same labels give the same boxes
    assert.deepEqual(GH.partition(labels), p);
});

test('regrouping: a cluster is named by its largest feature groups', () => {
    const feature = ['exercise', 'exercise', 'exercise', 'exercise', 'assessment', 'assessment', 'text', null, 'core', 'exercise'];
    // files 0-9: 5 exercise, 2 assessment, 1 text, 1 core, 1 without a group (not counted)
    const all = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    const t = GH.topLabels(all, feature, 3, 0.1);
    assert.equal(t.labelled, 9);
    assert.deepEqual(t.top.map((x: { label: string; files: number }) => [x.label, x.files]), [['exercise', 5], ['assessment', 2], ['core', 1]]);
    // below the share the third group is left out; the largest is always kept
    assert.deepEqual(GH.topLabels(all, feature, 3, 0.2).top.map((x: { label: string }) => x.label), ['exercise', 'assessment']);
    assert.deepEqual(GH.topLabels([0, 1, 2], feature, 3, 0.9).top.map((x: { label: string }) => x.label), ['exercise']);
    assert.deepEqual(GH.topLabels(all, feature, 1, 0).top.map((x: { label: string }) => x.label), ['exercise']);
    assert.deepEqual(GH.topLabels([7], feature, 3, 0.1).top, []);
});

test('regrouping: file edges are aggregated between boxes', () => {
    const { of } = GH.partition(['a', 'a', 'b', 'b', 'c', null]);
    //            e0 e1 e2 e3 e4 e5 e6
    const from = [0, 1, 0, 2, 3, 4, 5];
    const to = [2, 3, 1, 0, 4, 0, 0];
    const pairs = GH.boxEdges(of, from, to);
    // e2 is inside box a; e5 (c -> a), e6 (no label -> a) are separate pairs; a -> b holds e0 and e1
    assert.deepEqual(pairs.map((p: { a: number; b: number; edges: number[] }) => [p.a, p.b, p.edges]), [
        [0, 1, [0, 1]],
        [1, 0, [3]],
        [1, 2, [4]],
        [2, 0, [5]],
        [3, 0, [6]],
    ]);
    // a filter (the viewer's edge-kind and test filters) drops edges before they are counted
    const kept = GH.boxEdges(of, from, to, (e: number) => e !== 0 && e !== 6);
    assert.deepEqual(kept.map((p: { a: number; b: number; edges: number[] }) => [p.a, p.b, p.edges.length]), [[0, 1, 1], [1, 0, 1], [1, 2, 1], [2, 0, 1]]);
});

test('cluster names: the dominant folder and the side a cluster sits on', () => {
    const paths = [
        'src/main/webapp/app/exercise/a.ts', 'src/main/webapp/app/course/b.ts', 'src/main/webapp/app/quiz/c.ts', 'src/main/webapp/app/exam/d.ts',
        'src/main/java/app/exercise/E.java', 'src/main/java/app/core/F.java', 'src/main/java/app/core/G.java', 'README.md',
    ];
    const all = paths.map((_, i) => i);
    // over all files: src/main holds 7 of 8, then neither webapp (4) nor java (3) holds 80%
    assert.equal(GH.dominantPrefix(all, paths, 0.8), 'src/main');
    assert.equal(GH.dominantPrefix(all, paths, 0.5), 'src/main/webapp/app');
    assert.equal(GH.dominantPrefix([], paths, 0.8), '');
    // the side is the first folder below the trunk, by its short name
    assert.equal(GH.sideOf([0, 1, 2, 3], paths, 'src/main', 0.8), 'client');
    assert.equal(GH.sideOf([4, 5, 6], paths, 'src/main', 0.8), 'server');
    assert.equal(GH.sideOf([0, 1, 4, 5], paths, 'src/main', 0.8), null, 'no side holds 80%');
    assert.equal(GH.sideOf([7], paths, 'src/main', 0.8), null, 'outside the trunk');
    // a repository without client and server trees: the folder name itself
    const other = ['lib/optimize/a.js', 'lib/optimize/b.js', 'lib/util/c.js', 'test/d.js', 'test/e.js'];
    const trunk = GH.dominantPrefix([0, 1, 2, 3, 4], other, 0.8);
    assert.equal(trunk, '');
    assert.equal(GH.sideOf([0, 1, 2], other, trunk, 0.8), 'lib');
});

test('cluster names: mixed below 30%, the largest groups otherwise, prefixed with the side', () => {
    const show = (l: string) => (l.startsWith('~') ? l.slice(1) : l);
    // a client cluster of 10 files where no group holds 30% (the Artemis cluster #1 case)
    const mixed = ['exercise', 'exercise', 'course', 'course', 'quiz', 'quiz', 'exam', 'admin', 'shared', null];
    const files = mixed.map((_, i) => i);
    const m = GH.clusterName(files, mixed, { show, side: 'client' });
    assert.equal(m.name, 'client: mixed (course, exercise, …)');
    assert.equal(m.mixed, true);
    assert.equal(m.share, 0.2);
    // exactly two groups: no ellipsis
    assert.equal(GH.clusterName([0, 1, 2, 3, 4], ['a', 'b', 'c', 'c', null], { mixedBelow: 0.5 }).name, 'mixed (c, a, …)');
    assert.equal(GH.clusterName([0, 1, 2, 3], ['a', 'a', 'b', 'b'], { mixedBelow: 0.6 }).name, 'mixed (a, b)');
    // a dominant group: the largest, then up to two more with at least 10% each (shares of all files)
    // (non-feature files carry their bucket, "~generated"; ties go by label)
    const dom = ['exercise', 'exercise', 'exercise', 'exercise', 'exercise', '~generated', '~generated', 'text', 'assessment', null];
    const d = GH.clusterName(files, dom, { show, side: 'server' });
    assert.equal(d.name, 'server: exercise + generated + assessment');
    assert.equal(d.mixed, false);
    assert.equal(GH.clusterName(files, dom, { show, minShare: 0.15 }).name, 'exercise + generated');
    // the side is left out when it only repeats the name; nothing known gives the fallback
    assert.equal(GH.clusterName([0, 1], ['client', 'client'], { side: 'client' }).name, 'client');
    assert.equal(GH.clusterName([0, 1], [null, null], { side: 'server', none: 'not a feature' }).name, 'server: not a feature');
    // deterministic: the same input gives the same name
    assert.deepEqual(GH.clusterName(files, mixed, { show, side: 'client' }), m);
});

test('regrouping: clusters under five files are folded into one box', () => {
    // clusters: #1 x6, #2 x5, #3 x2, #4 x1, #5 x1, no cluster x2
    const labels = ['#1', '#1', '#1', '#1', '#1', '#1', '#2', '#2', '#2', '#2', '#2', '#3', '#3', '#4', '#5', null, null];
    const P = GH.foldSmall(GH.partition(labels), 5);
    assert.deepEqual(P.boxes.map((b: { label: string | null; small?: number; none: boolean; files: number[] }) => [b.label, b.small ?? 0, b.none, b.files.length]), [
        ['#1', 0, false, 6], ['#2', 0, false, 5], [null, 3, false, 4], [null, 0, true, 2],
    ]);
    assert.deepEqual(P.boxes[2].labels, ['#3', '#4', '#5']);
    assert.deepEqual(P.boxes[2].files, [11, 12, 13, 14]);
    P.boxes.forEach((b: { files: number[] }, k: number) => b.files.forEach((f) => assert.equal(P.of[f], k)));
    // one small cluster alone is not folded
    const one = GH.partition(['a', 'a', 'a', 'a', 'a', 'b']);
    assert.equal(GH.foldSmall(one, 5), one);
    // nothing small at all
    const none = GH.partition(['a', 'a', null]);
    assert.equal(GH.foldSmall(none, 1), none);
});

test('non-feature buckets under the Hide tests filter: rows agree with the totals, hidden tests are counted', () => {
    // bucket indexes as in BUCKETS: config 3, docs 5, tests 6, other 7; -1 = no bucket
    const BUCKETS = ['generated', 'templates', 'ci', 'config', 'scripts', 'docs', 'tests', 'other'];
    const files = [
        { b: 7, code: 5, test: false }, { b: 6, code: 40, test: true }, { b: 3, code: 10, test: false }, { b: -1, code: 1, test: false },
        { b: 6, code: 60, test: true }, { b: 5, code: 2, test: false }, { b: 3, code: 7, test: true },
    ];
    const ids = files.map((_, i) => i);
    const split = (hideTests: boolean, fs = ids) => GH.bucketRows(fs, (f: number) => files[f].b, (f: number) => files[f].code, (f: number) => !hideTests || !files[f].test, (f: number) => files[f].test);
    const name = (r: { b: number }) => (r.b < 0 ? 'none' : BUCKETS[r.b]);

    const shown = split(false);
    assert.deepEqual(shown.rows.map(name), ['config', 'docs', 'tests', 'other', 'none'], 'bucket order, no bucket last');
    assert.deepEqual(shown.rows.find((r: { b: number }) => r.b === 6).files, [1, 4]);
    assert.equal(shown.rows.find((r: { b: number }) => r.b === 6).loc, 100);
    assert.deepEqual([shown.files, shown.loc, shown.hidden, shown.hiddenTests], [7, 125, 0, 0]);

    // Hide tests: the tests bucket goes, and so does a test file sorted elsewhere (older data: config); both counted
    const hidden = split(true);
    assert.deepEqual(hidden.rows.map(name), ['config', 'docs', 'other', 'none']);
    assert.equal(hidden.files, hidden.rows.reduce((s: number, r: { files: number[] }) => s + r.files.length, 0));
    assert.deepEqual([hidden.files, hidden.loc, hidden.hidden, hidden.hiddenTests], [4, 18, 3, 3]);

    // "Not a feature" holding only tests: nothing to list, every file accounted for as hidden
    const onlyTests = split(true, [1, 4]);
    assert.deepEqual([onlyTests.rows, onlyTests.files, onlyTests.hiddenTests], [[], 0, 2]);
    assert.deepEqual(split(true, []), { rows: [], files: 0, loc: 0, hidden: 0, hiddenTests: 0 });
});
