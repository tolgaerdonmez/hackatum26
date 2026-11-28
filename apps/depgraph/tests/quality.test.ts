import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { joinFindings } from '../src/findings.js';
import { toViewerData, type ViewerData } from '../src/viewer/emit.js';
import { makeFindings, makeGraph, run, type FileSpec, type FindingSpec } from './fixtures/build.js';

// quality.js is a classic browser script; load it the way the browser does and read the global it defines.
const source = readFileSync(fileURLToPath(new URL('../src/viewer/assets/quality.js', import.meta.url)), 'utf8');
vm.runInThisContext(source, { filename: 'quality.js' });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const DQ = (globalThis as any).DepgraphQuality;

/*
 * Main fixture. Groups a..f (indexes 0..5), unassigned = 6. Code lines 100 unless noted.
 *   a: a/A1.java, a/A2.java, a/test/A1Test.java (test, 50)   b: b/B1.java, b/B2.ts (200)   c: c/C1.java, c/C2.java
 *   d: d/D1.java, d/page.html (50, no backend)                e: e/style.css (no backend)   f: f/F1.java, f/F2.java
 *   unassigned: misc/U1.java
 * Edges (from imports to): A1->B1, A2->B1, A1->C1, B1->C1, C1->B1 (file and group cycle b<->c), C2->D1,
 *   B2->page.html (template), U1->C2, A1Test->A1, D1->F1, F2->D1 (group cycle d<->f).
 * Baseline findings: C1 pmd R1 error x2 + checkstyle R2 warning (12), B1 pmd R1 warning (2), B2 eslint error (5),
 *   A1Test pmd R1 note x2 (1), D1 lizard warning (2), F1 lizard warning (2). Repo ruleset: A2 pmd R1 error.
 */
const files: FileSpec[] = [
    { id: 'a/A1.java', group: 'a' }, { id: 'a/A2.java', group: 'a' }, { id: 'a/test/A1Test.java', group: 'a', code: 50, test: true },
    { id: 'b/B1.java', group: 'b' }, { id: 'b/B2.ts', group: 'b', code: 200 },
    { id: 'c/C1.java', group: 'c' }, { id: 'c/C2.java', group: 'c' },
    { id: 'd/D1.java', group: 'd' }, { id: 'd/page.html', group: 'd', code: 50 },
    { id: 'e/style.css', group: 'e', code: 80 },
    { id: 'f/F1.java', group: 'f' }, { id: 'f/F2.java', group: 'f' },
    { id: 'misc/U1.java' },
];
const edges: [string, string, ('import' | 'template' | 'http')?][] = [
    ['a/A1.java', 'b/B1.java'], ['a/A2.java', 'b/B1.java'], ['a/A1.java', 'c/C1.java'], ['b/B1.java', 'c/C1.java'], ['c/C1.java', 'b/B1.java'],
    ['c/C2.java', 'd/D1.java'], ['b/B2.ts', 'd/page.html', 'template'], ['misc/U1.java', 'c/C2.java'], ['a/test/A1Test.java', 'a/A1.java'],
    ['d/D1.java', 'f/F1.java'], ['f/F2.java', 'd/D1.java'],
];
const findings: FindingSpec[] = [
    ['c/C1.java', 'pmd', 'R1', 'error', { line: 5 }], ['c/C1.java', 'pmd', 'R1', 'error', { line: 7 }],
    ['c/C1.java', 'checkstyle', 'R2', 'warning', { line: 2 }],
    ['b/B1.java', 'pmd', 'R1', 'warning'], ['b/B2.ts', 'eslint', 'no-unused', 'error'],
    ['a/test/A1Test.java', 'pmd', 'R1', 'note'], ['a/test/A1Test.java', 'pmd', 'R1', 'note', { line: 4 }],
    ['d/D1.java', 'lizard', 'high-complexity', 'warning'], ['f/F1.java', 'lizard', 'high-complexity', 'warning'],
    ['a/A2.java', 'pmd', 'R1', 'error', { ruleset: 'repo' }],
];

function build(fs: FileSpec[], es: typeof edges, fsSpec: FindingSpec[] | null, runs?: ReturnType<typeof run>[]): ViewerData {
    const g = makeGraph(fs, es);
    if (!fsSpec) return toViewerData(g);
    const discovered = fs.map((f) => f.id).filter((p) => /\.(java|ts)$/.test(p));
    const java = discovered.filter((p) => p.endsWith('.java')).length, ts = discovered.length - java;
    const r = runs ?? [run('eslint', 'baseline', 'ok', ts), run('pmd', 'baseline', 'ok', java), run('checkstyle', 'baseline', 'ok', java),
        run('lizard', 'baseline', 'ok', discovered.length), run('pmd', 'repo', 'ok', java)];
    return toViewerData(g, joinFindings(g, makeFindings(discovered, r, fsSpec)).block);
}

const data = build(files, edges, findings);
const Q = DQ.create(data);
const F = (p: string): number => data.files.path.indexOf(p);
const [A, B, C, Dg, E, Fg] = [0, 1, 2, 3, 4, 5];
const UN = 6;
const close = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('score, counts and density per file and group', () => {
    const V = Q.view({});
    const c1 = V.file(F('c/C1.java'));
    assert.equal(c1.score, 12);
    assert.deepEqual(c1.counts, { error: 2, warning: 1, note: 0 });
    close(c1.density, 120);
    assert.equal(c1.analysed, true);
    assert.deepEqual(c1.coveredBy.map((r: { backend: string; ruleset: string }) => `${r.backend}/${r.ruleset}`), ['pmd/baseline', 'checkstyle/baseline', 'lizard/baseline', 'pmd/repo']);
    const g = V.heat.groups;
    close(g[A].density, 4);           // 1 point over 250 lines
    close(g[B].density, (7 * 1000) / 300);
    close(g[C].density, 60);
    close(g[Dg].density, 20);         // page.html is not analysed and does not dilute the density
    assert.equal(g[Dg].notAnalysedFiles, 1);
    assert.equal(g[Dg].analysedCode, 100);
    assert.equal(g[E].density, null);
    assert.equal(g[E].step, -1);
    assert.equal(g[UN].density, 0);
    assert.equal(g[UN].step, 0);
    // directory rollup and arbitrary aggregates
    assert.equal(V.heat.dir(A, 'a/test').score, 1);
    assert.equal(V.heat.dir(A, '').files, 3);
    assert.equal(V.heat.aggregate([F('c/C1.java'), F('b/B1.java')]).score, 14);
});

test('unanalysed files are a separate state, not zero findings', () => {
    const V = Q.view({});
    assert.equal(V.file(F('d/page.html')).analysed, false);
    assert.equal(V.file(F('d/page.html')).step, -1);
    assert.equal(V.file(F('d/page.html')).density, null);
    assert.equal(V.file(F('a/A1.java')).step, 0);
    const s = V.summary();
    assert.equal(s.notAnalysed.files, 2);
    assert.deepEqual(s.notAnalysed.byLang.map((l: { lang: string }) => l.lang), ['CSS', 'HTML']);
    assert.ok(!V.hotFiles({ by: 'density', minCode: 0, tests: true }).some((r: { path: string }) => r.path.endsWith('.html')));
    assert.deepEqual(V.hotFiles({ limit: 3 }).map((r: { path: string }) => r.path), ['c/C1.java', 'b/B2.ts', 'b/B1.java']);
    assert.deepEqual(V.hotFiles({ tests: 'only' }).map((r: { path: string }) => r.path), ['a/test/A1Test.java']);
});

test('the group ranking takes a size floor on analysed code', () => {
    const V = Q.view({});
    const all = V.hotGroups({ limit: 100 });
    const codes = all.map((g: { analysedCode: number }) => g.analysedCode);
    const floor = Math.max(...codes);
    assert.ok(codes.some((c: number) => c < floor), 'fixture has groups of different sizes');
    const kept = V.hotGroups({ limit: 100, minCode: floor });
    assert.ok(kept.length >= 1 && kept.length < all.length);
    assert.ok(kept.every((g: { analysedCode: number }) => g.analysedCode >= floor));
    assert.equal(V.hotGroups({ by: 'score', limit: 100 }).length, all.length, 'no floor unless asked for');
    assert.equal(DQ.THRESHOLDS.groupDensityMinCode, 10000);
});

test('quantile steps over non-zero analysed densities', () => {
    const st = DQ.quantileSteps([0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, NaN]);
    assert.deepEqual(st.breaks, [2, 4, 6, 8]);
    assert.equal(st.zero, 2);
    assert.deepEqual(st.steps.map((s: { count: number }) => s.count), [2, 2, 2, 2, 2, 2]);
    assert.deepEqual([st.of(0), st.of(1), st.of(2), st.of(3), st.of(10), st.of(NaN), st.of(null)], [0, 1, 1, 2, 5, -1, -1]);
    assert.deepEqual(DQ.quantileSteps([]).of(3), 1);
    // fixture: file densities 0 x5, 20 x4 (A1Test, B1, D1, F1), 25 (B2), 120 (C1)
    const V = Q.view({});
    assert.deepEqual(V.heat.fileSteps.breaks, [20, 20, 20, 25]);
    assert.deepEqual(V.heat.fileSteps.steps.map((s: { count: number }) => s.count), [5, 4, 0, 0, 1, 1]);
    assert.equal(V.heat.fileStep[F('c/C1.java')], 5);
    assert.equal(V.heat.fileStep[F('b/B2.ts')], 4);
    assert.equal(V.heat.stepOf(200, 'file'), 5);
    assert.equal(V.heat.groupSteps.count, 5);
});

test('filters recompute every aggregate', () => {
    const errors = Q.view({ severities: ['error'] });
    assert.equal(errors.file(F('c/C1.java')).score, 10);
    close(errors.heat.groups[C].density, 50);
    assert.equal(errors.heat.groups[B].score, 5);

    const eslint = Q.view({ backends: ['eslint'] });
    assert.equal(eslint.file(F('c/C1.java')).analysed, false, 'Java is not analysed by the selected backend');
    assert.equal(eslint.heat.groups[A].density, null);
    close(eslint.heat.groups[B].density, 25);
    assert.equal(eslint.heat.groups[B].notAnalysedFiles, 1);

    const noTests = Q.view({ hideTests: true });
    assert.equal(noTests.heat.groups[A].files, 2);
    assert.equal(noTests.heat.groups[A].density, 0);
    assert.equal(noTests.heat.fileStep[F('a/test/A1Test.java')], -2);

    const repo = Q.view({ rulesets: ['repo'] });
    assert.equal(repo.file(F('a/A2.java')).score, 5);
    assert.equal(repo.file(F('c/C1.java')).score, 0);
    assert.equal(repo.file(F('b/B2.ts')).analysed, false, 'no repo run covers TypeScript');

    const bugRisk = Q.view({ categories: ['bug-risk'] });
    assert.equal(bugRisk.file(F('c/C1.java')).score, 10);
    assert.equal(bugRisk.file(F('b/B2.ts')).analysed, true, 'category filters do not change coverage');

    // memoised per normalised filter
    assert.equal(Q.view({ severities: ['warning', 'error'] }), Q.view({ severities: ['error', 'warning'] }));
    assert.equal(Q.view({}), Q.view(Q.defaultFilter()));
    assert.deepEqual(Q.defaultFilter().rulesets, ['baseline']);
});

test('transitive dependents across a cycle', () => {
    const { direct, transitive } = Q.view({}).dependents();
    const t = (p: string) => transitive[F(p)];
    assert.equal(t('c/C1.java'), 4);   // B1 (cycle), A1, A2 via B1, A1Test via A1
    assert.equal(t('b/B1.java'), 4);   // C1 (cycle), A1, A2, A1Test
    assert.equal(t('f/F1.java'), 4);   // D1, C2, F2, U1
    assert.equal(t('d/D1.java'), 3);
    assert.equal(t('misc/U1.java'), 0);
    assert.equal(direct[F('b/B1.java')], 3);
    const { cycleSize } = Q.view({}).dependents();
    assert.equal(cycleSize[F('c/C1.java')], 2);
    assert.equal(cycleSize[F('a/A1.java')], 1);
    assert.equal(t('d/page.html'), 1);
    // edge state follows hideTests and edge kinds
    assert.equal(Q.view({ hideTests: true }).dependents().transitive[F('c/C1.java')], 3);
    assert.equal(Q.view({ edgeKinds: ['import'] }).dependents().transitive[F('d/page.html')], 0);
    // brute force check against BFS on every file
    const V = Q.view({});
    for (let f = 0; f < data.files.path.length; f++) assert.equal(V.dependentsOf({ file: f }).total, transitive[f], data.files.path[f]);
});

test('dependents of a file or a group, with depth limit', () => {
    const V = Q.view({});
    const r = V.dependentsOf({ file: F('c/C1.java') });
    const paths = Array.from(r.files as Int32Array, (f) => data.files.path[f]);
    assert.deepEqual(paths, ['a/A1.java', 'b/B1.java', 'a/A2.java', 'a/test/A1Test.java']);
    assert.deepEqual(Array.from(r.dist), [1, 1, 2, 2]);
    assert.deepEqual(r.groups, [{ group: A, affected: 3, files: 3, share: 1 }, { group: B, affected: 1, files: 2, share: 0.5 }]);
    assert.equal(V.dependentsOf({ file: F('c/C1.java') }, 1).total, 2);
    const g = V.dependentsOf({ group: C });
    assert.equal(g.seeds, 2);
    assert.equal(g.total, 5); // A1, B1, U1, A2, A1Test
    assert.equal(g.groupsAffected, 3);
    assert.deepEqual(g.groups.map((x: { group: number }) => x.group), [A, B, UN]);
    // any set of files (a directory or bundle in the viewer) behaves like a group of its own
    const fl = V.dependentsOf({ files: [F('c/C1.java'), F('c/C2.java')] });
    assert.equal(fl.seeds, 2);
    assert.equal(fl.total, g.total);
    assert.equal(V.dependentsOf({ files: [F('c/C1.java')] }, 1).total, 2);
});

test('risk ranking combines score and transitive dependents', () => {
    const rows = Q.view({}).risk();
    assert.deepEqual(rows.map((r: { path: string }) => r.path), ['c/C1.java', 'b/B1.java', 'f/F1.java', 'd/D1.java', 'b/B2.ts']);
    // reach = mean of pct(direct) and pct(transitive): C1 (0.8 + 1) / 2, B1 (1 + 1) / 2, F1 (0.4 + 1) / 2, D1 (0.8 + 0.4) / 2
    assert.deepEqual(rows.map((r: { risk: number }) => r.risk), [94.9, 77.5, 64.8, 60, 40]);
    const b2 = rows[4];
    close(b2.pScore, 0.8);
    close(b2.pDirect, 0.2);
    close(b2.pTransitive, 0.2);
    close(b2.pDependents, 0.2);
    close(rows[0].pDependents, 0.9);
    assert.equal(rows[0].direct, 2);
    assert.equal(rows[0].cycleSize, 2);
    assert.ok(!rows.some((r: { path: string }) => r.path.includes('Test')), 'test files are not ranked');
    assert.equal(Q.view({}).risk({ limit: 2 }).length, 2);
});

test('rule spread labels at each threshold', () => {
    const L = DQ.spreadLabel;
    assert.equal(L(3, 0.2, 10), 'local');      // at most 3 groups
    assert.equal(L(4, 0.5, 10), 'local');      // top group holds half
    assert.equal(L(4, 0.49, 10), 'spread');
    assert.equal(L(4, 0.2, 10), 'spread');     // fewer than half of the eligible groups
    assert.equal(L(5, 0.24, 10), 'systemic');
    assert.equal(L(5, 0.25, 10), 'spread');    // top share not below 25%
    assert.equal(L(5, 0.2, 9), 'systemic');    // 5 >= 4.5
    assert.equal(L(6, 0.1, 0), 'spread');

    // ten Java groups g0..g9 and one TypeScript group g10
    const fs: FileSpec[] = Array.from({ length: 10 }, (_, i) => ({ id: `g${i}/X.java`, group: `g${i}` }));
    fs.push({ id: 'g10/t.ts', group: 'g10' });
    const hits = (rule: string, perGroup: number[]): FindingSpec[] =>
        perGroup.flatMap((n, g) => Array.from({ length: n }, (_, k) => [`g${g}/X.java`, 'pmd', rule, 'warning', { line: k + 1 }] as FindingSpec));
    const spec = [
        ...hits('SYS', [1, 1, 1, 1, 1, 1]), ...hits('SPR', [1, 1, 1, 1]), ...hits('SPR2', [2, 1, 1, 1, 1]),
        ...hits('LOC1', [3, 1, 1, 1]), ...hits('LOC2', [1, 1, 1]),
    ];
    const d = build(fs, [], spec, [run('pmd', 'baseline', 'ok', 10), run('eslint', 'baseline', 'ok', 1)]);
    const S = DQ.create(d).view({}).ruleSpread();
    const by = Object.fromEntries(S.rules.map((r: { name: string }) => [r.name, r]));
    assert.equal(by.SYS.label, 'systemic');
    assert.equal(by.SYS.eligibleGroups, 10, 'the TypeScript group cannot get PMD findings');
    close(by.SYS.topShare, 1 / 6);
    assert.equal(by.SPR.label, 'spread');
    assert.equal(by.SPR2.label, 'spread');
    assert.equal(by.LOC1.label, 'local');
    assert.equal(by.LOC2.label, 'local');
    assert.equal(S.categories[0].eligibleGroups, 11);
    assert.equal(S.categories[0].rules, 5);
});

test('rule layer recolours by one rule and lists groups and files', () => {
    const V = Q.view({});
    const spread = V.ruleSpread();
    const r1 = spread.rules.find((r: { name: string }) => r.name === 'R1');
    assert.equal(r1.count, 5);
    assert.equal(r1.groups, 3);
    assert.equal(r1.label, 'local');
    assert.equal(r1.eligibleGroups, 5); // a, b, c, d, f have Java
    const layer = V.ruleLayer(r1.key);
    assert.equal(layer, V.ruleLayer({ rule: r1.id }));
    assert.deepEqual(layer.detail.groups.map((g: { group: number; count: number }) => [g.group, g.count]), [[C, 2], [A, 2], [B, 1]]); // ties broken by score
    assert.equal(layer.detail.files[0].path, 'c/C1.java');
    assert.equal(layer.fileStep[F('b/B2.ts')], -1, 'PMD does not analyse TypeScript');
    assert.equal(layer.fileStep[F('c/C2.java')], 0);
    const cat = V.ruleLayer({ category: data.findings!.categories.indexOf('complexity') });
    assert.equal(cat.detail.spread.count, 3); // R2 + 2 lizard
});

test('flagged group dependencies and cycles', () => {
    const b = Q.view({}).boundaries();
    // densities with analysed code: a 4, b 23.3, c 60, d 20, f 10 -> top quarter = 2 groups, threshold = b's density
    close(b.threshold, (7 * 1000) / 300);
    assert.deepEqual(b.flagged.map((x: { from: number; to: number }) => [x.from, x.to]), [[A, B], [A, C], [B, C]]);
    assert.ok(!b.flaggedKeys.has(`${C}>${B}`), 'b is hot but not twice as dense as c');
    assert.ok(!b.flaggedKeys.has(`${C}>${Dg}`), 'd is not in the top quarter');
    const ab = b.flagged[0];
    assert.equal(ab.edges, 2);
    assert.equal(ab.hotTargets, 1);
    assert.equal(b.flagged[2].inCycle, true);
    assert.deepEqual(b.mutual.map((m: { a: number; b: number; back: number; score: number }) => [m.a, m.b, m.back, m.score]), [[B, C, 1, 19], [Dg, Fg, 1, 4]]);
    assert.deepEqual(b.cycles.map((c: { groups: number[]; score: number }) => [c.groups, c.score]), [[[C, B], 19], [[Dg, Fg], 4]]);
    const ev = Q.view({}).boundaryEvidence(A, B);
    assert.equal(ev.hotCount, 1);
    assert.equal(ev.targets[0].path, 'b/B1.java');
    assert.deepEqual(ev.targets[0].importers.map((i: { file: number }) => data.files.path[i.file]), ['a/A1.java', 'a/A2.java']);

    // the factor-two rule at its boundary: four groups with one 1,000-line file each, edges into q from all others
    const fs: FileSpec[] = ['p', 'q', 'r', 's'].map((g) => ({ id: `${g}/X.java`, group: g, code: 1000 }));
    const es: typeof edges = [['p/X.java', 'q/X.java'], ['r/X.java', 'q/X.java'], ['s/X.java', 'q/X.java'], ['q/X.java', 'p/X.java']];
    const base: FindingSpec[] = [['q/X.java', 'pmd', 'R', 'warning'], ['q/X.java', 'pmd', 'R', 'warning', { line: 2 }], ['r/X.java', 'pmd', 'R', 'note']];
    const flags = (extra: FindingSpec[]) => DQ.create(build(fs, es, [...base, ...extra], [run('pmd', 'baseline', 'ok', 4)])).view({}).boundaries().flagged.map((x: { from: number; to: number }) => `${x.from}>${x.to}`);
    assert.deepEqual(flags([['p/X.java', 'pmd', 'R', 'warning']]), ['0>1', '2>1', '3>1']);     // q 4 = 2 x p 2
    assert.deepEqual(flags([['p/X.java', 'pmd', 'R', 'warning'], ['p/X.java', 'pmd', 'R', 'note', { line: 2 }]]), ['2>1', '3>1']); // q 4 < 2 x 2.5
});

test('findings of one file grouped by rule for the detail panel', () => {
    const V = Q.view({});
    const rows = V.fileFindings(F('c/C1.java'));
    assert.deepEqual(rows.map((r: { name: string; count: number; lines: number[]; severity: string }) => [r.name, r.count, r.lines, r.severity]), [['R1', 2, [5, 7], 'error'], ['R2', 1, [2], 'warning']]);
    assert.equal(rows[0].backend, 'pmd');
    assert.equal(rows[0].items[0].message, 'R1 in c/C1.java');
    assert.deepEqual(V.fileFindings(F('a/A2.java')), []);
    assert.equal(V.fileFindings(F('a/A2.java'), { all: true })[0].ruleset, 'repo');
    assert.equal(Q.view({}).fileFindings(F('b/B2.ts'))[0].url, 'https://eslint.org/docs/latest/rules/no-unused');
    assert.equal(Q.sourceUrl(F('c/C1.java'), 5), 'https://example.org/acme/fixture/blob/c0ffee/c/C1.java#L5');
});

test('viewer data without findings still supports dependents', () => {
    const plain = DQ.create(build(files, edges, null));
    assert.equal(plain.hasFindings, false);
    assert.equal(plain.meta, null);
    const V = plain.view({});
    assert.equal(V.dependents().transitive[F('c/C1.java')], 4);
    assert.deepEqual(V.risk(), []);
    assert.deepEqual(V.fileFindings(0), []);
    assert.deepEqual(V.ruleSpread(), { rules: [], categories: [] });
    assert.equal(V.heat.fileStep[0], -1);
});

test('helpers: percentile ranks and SCC order', () => {
    assert.deepEqual(Array.from(DQ.percentileRanks([1, 2, 2, 3])), [0.25, 0.75, 0.75, 1]);
    // 0 <-> 1, 1 -> 2, 3 -> 2
    const start = Int32Array.from([0, 1, 3, 3, 4]), adj = Int32Array.from([1, 0, 2, 2]);
    const { comp, count } = DQ.scc(4, start, adj);
    assert.equal(count, 3);
    assert.equal(comp[0], comp[1]);
    assert.ok(comp[2] < comp[1] && comp[2] < comp[3], 'sinks come first');
});

test('hot files leave out generated code unless asked for', () => {
    const gen: FileSpec[] = [...files, { id: 'web/openapi/Api.ts', generated: true, bucket: 'generated' }];
    const d = build(gen, edges, [...findings, ['web/openapi/Api.ts', 'eslint', 'no-unused', 'error'], ['web/openapi/Api.ts', 'eslint', 'no-any', 'error'], ['web/openapi/Api.ts', 'eslint', 'no-x', 'error']]);
    const V = DQ.create(d).view({});
    const path = (r: { path: string }) => r.path;
    assert.ok(!V.hotFiles({ limit: 50 }).map(path).includes('web/openapi/Api.ts'));
    assert.equal(V.hotFiles({ limit: 1, generated: true }).map(path)[0], 'web/openapi/Api.ts', 'score 15 ranks first when generated files are included');
    // generated files stay in their (non-feature) group's numbers; the Heat panel ranks feature groups only
    assert.equal(V.hotGroups({ limit: 100 }).find((g: { unassigned: boolean }) => g.unassigned).findings, 3);
});

test('the risk ranking leaves out generated code unless asked for; it still counts as a dependent', () => {
    // a generated client with the highest score, imported by A1 and B1, that itself imports D1
    const gen: FileSpec[] = [...files, { id: 'web/openapi/Api.ts', generated: true, bucket: 'generated' }];
    const es: typeof edges = [...edges, ['a/A1.java', 'web/openapi/Api.ts'], ['b/B1.java', 'web/openapi/Api.ts'], ['web/openapi/Api.ts', 'd/D1.java']];
    const d = build(gen, es, [...findings, ['web/openapi/Api.ts', 'eslint', 'no-unused', 'error'], ['web/openapi/Api.ts', 'eslint', 'no-any', 'error'], ['web/openapi/Api.ts', 'eslint', 'no-x', 'error']]);
    const V = DQ.create(d).view({});
    const path = (r: { path: string }) => r.path;
    const rows = V.risk();
    assert.ok(!rows.map(path).includes('web/openapi/Api.ts'), 'generated files are not ranked by default');
    assert.equal(rows.length, 5);
    // percentiles are taken over the ranked files only: B2 (score 5) is above 4 of the 5, as without the generated file
    close(rows.find((r: { path: string }) => r.path === 'b/B2.ts').pScore, 0.8);
    // the generated file is a real importer: D1 keeps it as a direct dependent (C2, F2 and Api.ts)
    const d1 = rows.find((r: { path: string }) => r.path === 'd/D1.java');
    assert.equal(d1.direct, 3);
    assert.equal(V.dependents().direct[d.files.path.indexOf('d/D1.java')], 3);
    const all = V.risk({ generated: true });
    assert.equal(all.length, 6);
    assert.equal(all[0].path, 'web/openapi/Api.ts', 'highest score and most dependents: first when generated files are included');
    assert.equal(V.risk({ limit: 2 }).length, 2);
    assert.ok(!V.risk({ limit: 2 }).map(path).includes('web/openapi/Api.ts'));
});
