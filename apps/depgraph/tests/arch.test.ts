import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildArch } from '../src/arch/index.js';
import { classLevel } from '../src/arch/classlevel.js';
import { fixFirst, KIND_CAP, KIND_WINDOW, percentiles } from '../src/arch/fixfirst.js';
import { shortNames } from '../src/arch/names.js';
import { bucketStarts, historyMetrics, NEW_FILE_WEIGHT, parseLog, renamedPath, type Commit } from '../src/arch/history.js';
import { adjacency, declarationKind, graphMetrics, productionCode, propagationCost } from '../src/arch/metrics.js';
import { checkRules, validateRules } from '../src/arch/rules.js';
import type { RulesFile } from '../src/arch/types.js';
import { toViewerData } from '../src/viewer/emit.js';
import { makeFindings, makeGraph, run, type FileSpec } from './fixtures/build.js';

/*
 * Module fixture in the Artemis layout: src/main/java/app/<module>/<layer>/X.java.
 *   quiz/service/QuizService -> exercise/service/ExerciseService  (violation: service is internal)
 *   quiz/service/QuizService -> exercise/domain/Exercise          (allowed: domain)
 *   quiz/web/QuizResource    -> exercise/service/ExerciseService  (violation)
 *   quiz/web/QuizResource    -> core/util/Util                    (allowed: core is the shared kernel)
 *   exercise/service/ExerciseService -> quiz/api/QuizApi          (allowed: api)
 *   exercise/service/ExerciseService -> exercise/domain/Exercise  (same module)
 *   App.java (root, no module) -> quiz/service/QuizService        (violation from the root package)
 *   quiz/test/QuizTest (test)  -> exercise/service/ExerciseService (out of scope: under src/test)
 */
const J = 'src/main/java/app/';
const modFiles: FileSpec[] = [
    { id: `${J}App.java`, group: 'core' },
    { id: `${J}core/util/Util.java`, group: 'core' },
    { id: `${J}exercise/domain/Exercise.java`, group: 'exercise' },
    { id: `${J}exercise/service/ExerciseService.java`, group: 'exercise' },
    { id: `${J}quiz/api/QuizApi.java`, group: 'quiz' },
    { id: `${J}quiz/service/QuizService.java`, group: 'quiz' },
    { id: `${J}quiz/web/QuizResource.java`, group: 'quiz' },
    { id: 'src/test/java/app/quiz/QuizTest.java', group: 'quiz', test: true },
];
const modEdges: [string, string][] = [
    [`${J}quiz/service/QuizService.java`, `${J}exercise/service/ExerciseService.java`],
    [`${J}quiz/service/QuizService.java`, `${J}exercise/domain/Exercise.java`],
    [`${J}quiz/web/QuizResource.java`, `${J}exercise/service/ExerciseService.java`],
    [`${J}quiz/web/QuizResource.java`, `${J}core/util/Util.java`],
    [`${J}exercise/service/ExerciseService.java`, `${J}quiz/api/QuizApi.java`],
    [`${J}exercise/service/ExerciseService.java`, `${J}exercise/domain/Exercise.java`],
    [`${J}App.java`, `${J}quiz/service/QuizService.java`],
    ['src/test/java/app/quiz/QuizTest.java', `${J}exercise/service/ExerciseService.java`],
];
const moduleRule: RulesFile = {
    rules: [{
        id: 'module-access', kind: 'module-access', name: 'api, domain, dto only',
        scope: ['src/main/java/app/**'], module: '^src/main/java/app/(?<module>[^/]+)/(?:(?<layer>[^/]+)/)?',
        allow: ['api', 'domain', 'dto'], shared: ['core'], enforcedFor: ['quiz'],
    }],
};

test('module-access rule: violations per module pair with file and line, allowed layers, shared kernel, scope', () => {
    const g = makeGraph(modFiles, modEdges);
    const [r] = checkRules(g, moduleRule);
    const name = (i: number): string => g.files[i].id.split('/').pop()!;
    assert.equal(r.imports, 3);
    assert.equal(r.filePairs, 3);
    assert.deepEqual(r.pairs.map((p) => [p.from, p.to, p.filePairs, p.enforced]), [['quiz', 'exercise', 2, false], ['(root)', 'quiz', 1, true]]);
    assert.deepEqual(r.pairs[0].violations.map((v) => [name(v.from), name(v.to), v.line]), [
        ['QuizService.java', 'ExerciseService.java', 1], ['QuizResource.java', 'ExerciseService.java', 3],
    ]);
    assert.equal(r.unenforcedImports, 2);
    assert.equal(r.modules, 3); // core, exercise, quiz; App.java sits in no module
});

test('forbidden rule and rules file validation', () => {
    const g = makeGraph(modFiles, modEdges);
    const [r] = checkRules(g, { rules: [{ id: 'no-web-to-service', kind: 'forbidden', name: 'web must not use services directly', from: ['**/web/**'], to: ['**/service/**'] }] });
    assert.equal(r.imports, 1);
    assert.throws(() => validateRules({}), /top-level `rules:`/);
    assert.throws(() => validateRules({ rules: [{ id: 'x', name: 'x', kind: 'module-access', scope: ['a'], module: '^(?<mod>a)', allow: [] }] }), /named group/);
    assert.throws(() => validateRules({ rules: [{ id: 'x', name: 'x', kind: 'nope' }] }), /unknown kind/);
    assert.doesNotThrow(() => validateRules(moduleRule));
});

test('declaration scan: abstract when only interfaces / abstract classes are declared', () => {
    assert.deepEqual(declarationKind('Java', 'package a;\n\npublic interface Foo {\n  void x();\n}\n'), { typed: true, abstract: true });
    assert.deepEqual(declarationKind('Java', '/* public class Nope */\npublic abstract class Base {\n  class Inner {}\n}\n'), { typed: true, abstract: true });
    assert.deepEqual(declarationKind('Java', '@Service\npublic class FooService {\n}\n'), { typed: true, abstract: false });
    assert.deepEqual(declarationKind('TypeScript', 'export interface A { x: number }\nexport type B = A;\n'), { typed: true, abstract: true });
    assert.deepEqual(declarationKind('TypeScript', 'export interface A {}\nexport class C {}\n'), { typed: true, abstract: false });
    assert.deepEqual(declarationKind('TypeScript', 'export type B = string;\n'), { typed: false, abstract: false });
});

/*
 * Graph fixture for layer 1 metrics. Groups a, b, c; all Java production code unless noted.
 *   a/A1 -> b/B1, a/A1 -> a/A2, a/A2 -> b/B1, b/B1 -> c/C1, b/B2 -> a/A1 (mutual a <-> b: a->b 2 imports, b->a 1)
 *   c/C1 -> c/C2 -> c/C1 (file cycle of 2), a/test/ATest (test) -> a/A1 (ignored)
 */
const gFiles: FileSpec[] = [
    { id: 'a/A1.java', group: 'a' }, { id: 'a/A2.java', group: 'a' }, { id: 'a/test/ATest.java', group: 'a', test: true },
    { id: 'b/B1.java', group: 'b' }, { id: 'b/B2.java', group: 'b' },
    { id: 'c/C1.java', group: 'c' }, { id: 'c/C2.java', group: 'c' },
];
const gEdges: [string, string][] = [
    ['a/A1.java', 'b/B1.java'], ['a/A1.java', 'a/A2.java'], ['a/A2.java', 'b/B1.java'], ['b/B1.java', 'c/C1.java'], ['b/B2.java', 'a/A1.java'],
    ['c/C1.java', 'c/C2.java'], ['c/C2.java', 'c/C1.java'], ['a/test/ATest.java', 'a/A1.java'],
];
const idx = (g: ReturnType<typeof makeGraph>, id: string): number => g.files.findIndex((f) => f.id === id);

test('graph metrics: fan-in/out, hub, cycles, Ca/Ce/I/A/D, mutual pairs with the cheapest cut', () => {
    const g = makeGraph(gFiles, gEdges);
    const prod = productionCode(g);
    const abstract = g.files.map((f) => f.id === 'c/C2.java');
    const m = graphMetrics(g, prod, { typed: g.files.map((_, i) => prod[i]), abstract });
    const A1 = idx(g, 'a/A1.java'), B1 = idx(g, 'b/B1.java'), C1 = idx(g, 'c/C1.java');
    assert.equal(m.fanIn[A1], 1); // B2 only; the test is not production code
    assert.equal(m.fanOut[A1], 2);
    assert.equal(m.fanIn[B1], 2);
    assert.equal(m.hub[B1], 1);
    assert.equal(m.cycle[C1], 2);
    assert.equal(m.largestCycle, 2);
    assert.equal(m.filesInCycles, 2);
    const [ga, gb, gc] = m.groups;
    assert.deepEqual([ga.ca, ga.ce, ga.instability], [1, 1, 0.5]); // a used by B2, a uses B1
    assert.deepEqual([gb.ca, gb.ce, gb.instability], [2, 2, 0.5]); // b used by A1, A2; uses C1, A1
    assert.deepEqual([gc.ca, gc.ce, gc.instability, gc.abstractness, gc.distance], [1, 0, 0, 0.5, 0.5]);
    assert.equal(m.mutual.length, 1);
    const mp = m.mutual[0];
    assert.deepEqual([mp.ab, mp.ba, mp.cutFrom, mp.cutTo, mp.cut.length], [2, 1, 1, 0, 1]);
    assert.equal(g.files[mp.cut[0].from].id, 'b/B2.java');
});

test('propagation cost: visibility matrix density including the file itself', () => {
    // chain 0 -> 1 -> 2: reaches 3, 2, 1 of 3 files = 6 / 9
    assert.equal(propagationCost([[1], [2], []], () => true).cost, 6 / 9);
    // a cycle of 3: everyone reaches everyone
    assert.equal(propagationCost([[1], [2], [0]], () => true).cost, 1);
    // excluded nodes are neither counted nor traversed
    assert.equal(propagationCost([[1], [2], []], (v) => v !== 1).cost, 2 / 4);
    const g = makeGraph(gFiles, gEdges);
    assert.ok(adjacency(g, productionCode(g))[idx(g, 'a/test/ATest.java')].length === 0);
});

test('history: parse git log, churn, ownership, change coupling filtered to hidden cross-group pairs', () => {
    const log = '\x011700000000\tAnn@x.org\n3\t1\ta/A1.java\n-\t-\timg.png\n\n\x011700000100\tbob@x.org\n1\t0\ta/A1.java\n';
    const parsed = parseLog(log);
    assert.deepEqual(parsed.map((c) => [c.author, c.files.length]), [['ann@x.org', 2], ['bob@x.org', 1]]);
    assert.deepEqual(parsed[0].files[1], { path: 'img.png', added: 0, deleted: 0 });

    const g = makeGraph(gFiles, gEdges);
    const commits: Commit[] = [];
    // A2 and C2 change together 5 times (different groups, no import): hidden coupling
    // A1 and B1 change together 5 times but A1 imports B1: excluded; C1 and C2 same group: excluded
    for (let i = 0; i < 5; i++) {
        commits.push({ author: i < 4 ? 'ann' : 'bob', time: i, files: [{ path: 'a/A2.java', added: 1, deleted: 1 }, { path: 'c/C2.java', added: 2, deleted: 0 }] });
        commits.push({ author: 'ann', time: i, files: [{ path: 'a/A1.java', added: 1, deleted: 0 }, { path: 'b/B1.java', added: 1, deleted: 0 }] });
        commits.push({ author: 'ann', time: i, files: [{ path: 'c/C1.java', added: 1, deleted: 0 }, { path: 'c/C2.java', added: 1, deleted: 0 }] });
    }
    const fg = g.files.map((f) => ['a', 'b', 'c'].indexOf(f.group!));
    const h = historyMetrics(g, commits, { months: 12, since: '2025-01-01', until: '2026-01-01', truncated: false }, productionCode(g), fg, { months: 12 });
    const A2 = idx(g, 'a/A2.java'), C2 = idx(g, 'c/C2.java');
    assert.equal(h.revisions[A2], 5);
    assert.equal(h.churn[A2], 10);
    assert.equal(h.authors[A2], 2);
    assert.equal(h.mainShare[A2], 0.8);
    assert.deepEqual(h.coupling.map((c) => [g.files[c.a].id, g.files[c.b].id, c.shared]), [['a/A2.java', 'c/C2.java', 5]]);
    assert.equal(h.coupling[0].degree, Math.round((5 / ((5 + 10) / 2)) * 1000) / 1000);
    assert.equal(h.meta.commits, 15);
    assert.equal(h.revisions[C2], 10);
});

test('history: added and deleted split churn; monthly churn series over buckets anchored at the HEAD date', () => {
    const day = (s: string): number => Date.parse(`${s}Z`) / 1000;
    // HEAD on 2026-03-31: month-end overflow resolves as for `since` (Feb 31 -> Mar 3), boundaries stay ordered
    const until = day('2026-03-31T10:00:00'), starts = bucketStarts(until, 3);
    assert.deepEqual(starts.map((t) => new Date(t * 1000).toISOString()), ['2025-12-31T10:00:00.000Z', '2026-01-31T10:00:00.000Z', '2026-03-03T10:00:00.000Z']);
    assert.deepEqual(bucketStarts(until, 0), []);

    const g = makeGraph(gFiles, gEdges);
    const A1 = idx(g, 'a/A1.java'), B1 = idx(g, 'b/B1.java'), C1 = idx(g, 'c/C1.java');
    const commits: Commit[] = [
        { author: 'ann', time: starts[0] - 5, files: [{ path: 'a/A1.java', added: 2, deleted: 1 }] }, // before the first bucket: clamped to it
        { author: 'ann', time: starts[0], files: [{ path: 'a/A1.java', added: 1, deleted: 0 }] }, // on a boundary: the bucket it starts
        { author: 'bob', time: starts[1] - 1, files: [{ path: 'a/A1.java', added: 0, deleted: 4 }, { path: 'b/B1.java', added: 0, deleted: 0 }] },
        { author: 'bob', time: starts[2], files: [{ path: 'a/A1.java', added: 5, deleted: 5 }] },
        { author: 'bob', time: until, files: [{ path: 'a/A1.java', added: 1, deleted: 1 }] }, // the HEAD commit: last bucket
        { author: 'bob', time: until + 9, files: [{ path: 'a/A1.java', added: 3, deleted: 0 }] }, // after until: clamped to the last bucket
    ];
    const meta = { months: 3, since: '2025-12-31', until: '2026-03-31', truncated: false };
    const fg = g.files.map((f) => ['a', 'b', 'c'].indexOf(f.group!));
    const h = historyMetrics(g, commits, meta, productionCode(g), fg, { months: 3, starts });
    assert.deepEqual(h.meta.buckets, ['2025-12-31', '2026-01-31', '2026-03-03']);
    assert.equal(h.meta.buckets[0], meta.since);
    assert.deepEqual([h.added[A1], h.deleted[A1], h.churn[A1]], [12, 11, 23]);
    for (let f = 0; f < g.files.length; f++) {
        assert.equal(h.churn[f], h.added[f] + h.deleted[f]);
        const s = h.churnSeries[f];
        if (s) { assert.equal(s.length, 3); assert.equal(s.reduce((x, y) => x + y, 0), h.churn[f]); } else assert.equal(h.churn[f], 0);
    }
    assert.deepEqual(h.churnSeries[A1], [3 + 1 + 4, 0, 10 + 2 + 3]);
    // B1 was touched without changed lines, C1 not at all: no series
    assert.equal(h.revisions[B1], 1);
    assert.equal(h.churnSeries[B1], null);
    assert.equal(h.churnSeries[C1], null);
    // deterministic, and no series without buckets
    assert.equal(JSON.stringify(historyMetrics(g, commits, meta, productionCode(g), fg, { months: 3, starts })), JSON.stringify(h));
    const none = historyMetrics(g, commits, meta, productionCode(g), fg, { months: 3 });
    assert.deepEqual(none.meta.buckets, []);
    assert.ok(none.churnSeries.every((s) => s === null));

    // buildArch carries the columns into architecture.json and the viewer data
    const decl = { typed: g.files.map(() => true), abstract: g.files.map(() => false) };
    const a = buildArch(g, { declarations: decl, sourceBase: null, history: { commits, meta, starts } });
    assert.deepEqual(a.history!.buckets, h.meta.buckets);
    assert.deepEqual(a.files.churnSeries, h.churnSeries);
    assert.deepEqual(toViewerData(g, undefined, a).arch!.files.added, h.added);
    const plain = buildArch(g, { declarations: decl, sourceBase: null, history: null });
    assert.ok(plain.files.added.every((x) => x === 0) && plain.files.deleted.every((x) => x === 0));
    assert.ok(plain.files.churnSeries.every((s) => s === null));
});

test('class level: lizard complexity, GodClass with its numbers, most complex function', () => {
    const g = makeGraph(gFiles, gEdges);
    const lint = makeFindings(['a/A1.java', 'b/B1.java'], [run('pmd', 'baseline', 'ok', 2), run('lizard', 'baseline', 'ok', 2)], [
        ['a/A1.java', 'pmd', 'GodClass', 'warning', { line: 12, message: 'Possible God Class (WMC=68, ATFD=6, TCC=4.295%)' }],
        ['a/A1.java', 'lizard', 'high-complexity', 'warning', { line: 40, message: 'Function `A1::run` has cyclomatic complexity 31 (threshold 15)' }],
        ['a/A1.java', 'lizard', 'high-complexity', 'warning', { line: 80, message: 'Function `A1::other` has cyclomatic complexity 18 (threshold 15)' }],
    ]);
    (lint.file_metrics[0] as unknown as Record<string, number>).functions = 4;
    (lint.file_metrics[0] as unknown as Record<string, number>).avg_ccn = 12.5;
    (lint.file_metrics[0] as unknown as Record<string, number>).max_ccn = 31;
    const cl = classLevel(g, lint);
    const A1 = idx(g, 'a/A1.java');
    assert.equal(cl.ccn[A1], 50);
    assert.equal(cl.maxCcn[A1], 31);
    assert.deepEqual(cl.godClasses, [{ file: A1, line: 12, wmc: 68, atfd: 6, tcc: 4.295 }]);
    assert.deepEqual(cl.worst[A1], { line: 40, name: 'A1::run', ccn: 31 });
    assert.equal(cl.score[A1], 6);
    assert.deepEqual(cl.duplication, []);
});

test('percentiles: share at or below, positive-only variant ignores zeros', () => {
    assert.deepEqual(percentiles([0, 1, 2, 2], () => true, false), [0.25, 0.5, 1, 1]);
    assert.deepEqual(percentiles([0, 1, 2, 2], () => true, true), [0, 0.5, 1, 1]);
    assert.deepEqual(percentiles([5, 9], (i) => i === 1, false), [0, 1]);
});

test('fix first mixes kinds and every item points at code', () => {
    const g = makeGraph(modFiles, modEdges);
    const prod = productionCode(g);
    const rules = checkRules(g, moduleRule);
    const n = g.files.length;
    const revisions = g.files.map((_, i) => i + 1);
    const items = fixFirst(g, {
        prod, fileGroup: g.files.map((f) => ['core', 'exercise', 'quiz'].indexOf(f.group!)), fanIn: new Array(n).fill(1), revisions,
        complexity: g.files.map((_, i) => 10 * (i + 1)), complexityLabel: 'lines of code', findingsScore: null, worst: new Array(n).fill(null),
        groupCa: [1, 1, 1], rules, mutual: [], coupling: [], months: 12,
    });
    assert.ok(items.length > 2);
    assert.notEqual(items[0].kind, items[1].kind);
    for (const it of items) {
        assert.ok(it.at.length > 0);
        assert.ok(it.score > 0 && it.score <= 1);
        // the priority is where the problem sits; reach (the impact) is reported, not multiplied in
        assert.ok(Math.abs(it.score - it.activity * it.badness) < 1e-3);
        assert.ok(it.reach >= 0 && it.reach <= 1);
    }
    assert.ok(items.some((it) => it.kind === 'boundary' && it.title.startsWith('quiz → exercise')));
});

test('fix first words: hotspots cite a line, couplings name both files, two runs give the same top titles', () => {
    const g = makeGraph(gFiles, gEdges);
    const prod = productionCode(g);
    const n = g.files.length;
    const A1 = idx(g, 'a/A1.java'), A2 = idx(g, 'a/A2.java'), B1 = idx(g, 'b/B1.java'), C2 = idx(g, 'c/C2.java');
    const worst = new Array(n).fill(null);
    worst[A1] = { line: 40, name: 'A1::run', ccn: 31 };
    const inputs = {
        prod, fileGroup: g.files.map((f) => ['a', 'b', 'c'].indexOf(f.group!)), fanIn: g.files.map((_, i) => i + 1), revisions: g.files.map((_, i) => i + 1),
        complexity: g.files.map((_, i) => 10 * (i + 1)), complexityLabel: 'complexity', findingsScore: g.files.map((_, i) => i), worst,
        godClasses: [{ file: B1, line: 30, wmc: 90 }, { file: B1, line: 12, wmc: 68 }],
        groupCa: [1, 2, 3], rules: [], mutual: [], coupling: [{ a: A2, b: C2, shared: 5, degree: 0.667 }], months: 12,
    };
    const items = fixFirst(g, inputs);
    const hot = (f: number) => items.find((it) => it.kind === 'hotspot' && it.file === f)!;
    // the most complex function wins; without one, the first god class declaration; the line is named in the reason
    assert.equal(hot(A1).at[0].line, 40);
    assert.match(hot(A1).why, /; most complex: A1::run, line 40$/);
    assert.equal(hot(B1).at[0].line, 12);
    assert.match(hot(B1).why, /; god class \(weighted method count 68\), line 12$/);
    for (const it of items) assert.doesNotMatch(it.why, /finding score|CCN/);
    assert.match(hot(B1).why, /, lint score \d+; impact: \d+ files depend on it/);
    const c = items.find((it) => it.kind === 'coupling')!;
    assert.equal(c.title, 'A2.java ↔ C2.java change together');
    assert.equal(c.why, '5 shared commits (67% of their changes) across modules a and c, no import between them');
    const again = fixFirst(g, inputs);
    assert.deepEqual(again.slice(0, 20).map((it) => it.title), items.slice(0, 20).map((it) => it.title));
    // every item says what to do; a hotspot names its function and line, with the function's range when lizard has one
    for (const it of items) assert.ok(it.action.length > 20, `${it.kind}: ${it.action}`);
    assert.match(hot(A1).action, /^Split A1\.java: .* Start with `A1::run` \(line 40, complexity 31\)\.$/);
    assert.equal(hot(B1).at[0].note, 'class declaration, weighted method count 68');
    worst[A1] = { line: 40, end: 72, name: 'A1::run', ccn: 31 };
    assert.deepEqual(fixFirst(g, inputs).find((it) => it.kind === 'hotspot' && it.file === A1)!.at[0], { from: A1, to: A1, line: 40, end: 72, note: 'most complex function `A1::run`, complexity 31' });
});

test('fix first merges items on the same line and keeps at most KIND_CAP of one kind in any KIND_WINDOW places', () => {
    const g = makeGraph(modFiles, modEdges);
    const prod = productionCode(g);
    const rules = checkRules(g, moduleRule);
    const n = g.files.length;
    const v = rules[0].pairs[0].violations[0];
    v.line = 7; // the fixture's imports have no line; merging needs one
    const gq = (f: number) => ['core', 'exercise', 'quiz'].indexOf(g.files[f].group!);
    // a mutual pair whose cut is the import the rule check flags: one problem, found twice
    const mutual = [{ a: gq(v.from), b: gq(v.to), ab: 1, ba: 9, cutFrom: gq(v.from), cutTo: gq(v.to), cut: [v] }];
    const inputs = {
        prod, fileGroup: g.files.map((f) => gq(g.files.indexOf(f))), fanIn: new Array(n).fill(1), revisions: g.files.map((_, i) => i + 1),
        complexity: g.files.map((_, i) => 10 * (i + 1)), complexityLabel: 'lines of code', findingsScore: null, worst: new Array(n).fill(null),
        groupCa: [1, 1, 1], rules, mutual, coupling: [], months: 12,
    };
    const items = fixFirst(g, inputs);
    const onLine = items.filter((it) => it.at[0] && it.at[0].from === v.from && it.at[0].line === v.line);
    assert.equal(onLine.length, 1);
    assert.deepEqual(onLine[0].also!.map((a) => a.kind), [onLine[0].kind === 'cycle' ? 'boundary' : 'cycle']);
    // ranked by priority; no window holds more than KIND_CAP items of one kind while another kind is left
    for (let i = 0; i + KIND_WINDOW <= items.length; i++) {
        const counts = new Map<string, number>();
        for (const it of items.slice(i, i + KIND_WINDOW)) counts.set(it.kind, (counts.get(it.kind) ?? 0) + 1);
        const left = new Set(items.slice(i + KIND_WINDOW).map((it) => it.kind));
        for (const [k, c] of counts) if (c > KIND_CAP) assert.ok(![...left].some((o) => o !== k), `${c} ${k} items in places ${i + 1}-${i + KIND_WINDOW}`);
    }
    const hot = items.filter((it) => it.kind === 'hotspot');
    for (let i = 1; i < hot.length; i++) assert.ok(hot[i - 1].score >= hot[i].score);
    assert.deepEqual(fixFirst(g, inputs).map((it) => it.title), items.map((it) => it.title));
});

test('change coupling pairs that share a file are one item, scored by the strongest pair', () => {
    const g = makeGraph(gFiles, gEdges);
    const n = g.files.length;
    const A2 = idx(g, 'a/A2.java'), B2 = idx(g, 'b/B2.java'), C1 = idx(g, 'c/C1.java'), C2 = idx(g, 'c/C2.java');
    const items = fixFirst(g, {
        prod: productionCode(g), fileGroup: g.files.map((f) => ['a', 'b', 'c'].indexOf(f.group!)), fanIn: new Array(n).fill(1), revisions: new Array(n).fill(0),
        complexity: new Array(n).fill(1), complexityLabel: 'complexity', findingsScore: null, worst: new Array(n).fill(null), groupCa: [1, 1, 1], rules: [], mutual: [],
        coupling: [{ a: A2, b: C2, shared: 6, degree: 0.8 }, { a: C2, b: B2, shared: 4, degree: 0.5 }, { a: C1, b: B2, shared: 3, degree: 0.4 }], months: 12,
    }).filter((it) => it.kind === 'coupling');
    assert.equal(items.length, 1);
    const [c] = items;
    // C2 and B2 share the most commits; each file points at the partner it shares most with
    assert.equal(c.title, '4 files change together: C2.java, B2.java and 2 more');
    assert.deepEqual(c.at.map((v) => [g.files[v.from].id, g.files[v.to].id]), [['c/C2.java', 'a/A2.java'], ['b/B2.java', 'c/C2.java'], ['a/A2.java', 'c/C2.java'], ['c/C1.java', 'b/B2.java']]);
    assert.match(c.why, /^3 pairs of them change together, the strongest A2\.java and C2\.java in 6 shared commits \(80% of their changes\), across modules c, b, a; no import between them$/);
    assert.ok(Math.abs(c.score - c.activity * c.badness) < 1e-3);
});

test('a hotspot is ranked by what the file reaches for and the rules it breaks, never by its fan-in', () => {
    const g = makeGraph(modFiles, modEdges);
    const prod = productionCode(g);
    const rules = checkRules(g, moduleRule);
    const n = g.files.length;
    const QS = idx(g, `${J}quiz/service/QuizService.java`), ES = idx(g, `${J}exercise/service/ExerciseService.java`), U = idx(g, `${J}core/util/Util.java`);
    const vOut = new Array<number>(n).fill(0), vIn = new Array<number>(n).fill(0);
    for (const r of rules) for (const p of r.pairs) for (const v of p.violations) { vOut[v.from]++; vIn[v.to]++; }
    const base = {
        prod, fileGroup: g.files.map((f) => ['core', 'exercise', 'quiz'].indexOf(f.group!)), revisions: new Array<number>(n).fill(3),
        fanOut: g.files.map((_, i) => (i === QS ? 2 : 1)), violationsOut: vOut, violationsIn: vIn,
        complexity: g.files.map((_, i) => (i === U ? 500 : 10)), complexityLabel: 'complexity', findingsScore: null, worst: new Array(n).fill(null),
        groupCa: [1, 1, 1], rules: [], mutual: [], coupling: [], months: 12,
    };
    const hot = (fanIn: number[]) => fixFirst(g, { ...base, fanIn }).filter((it) => it.kind === 'hotspot');
    const low = hot(g.files.map((_, i) => (i === U ? 50 : 1))), high = hot(g.files.map((_, i) => (i === QS ? 50 : 1)));
    // the same priorities whatever the fan-in; only the reported impact moves
    assert.deepEqual(low.map((it) => [it.file, it.score]), high.map((it) => [it.file, it.score]));
    assert.ok(high.find((it) => it.file === QS)!.reach > low.find((it) => it.file === QS)!.reach);
    // the importer with the most imports and a violation leads; the most complex, most used file without a violation is no hotspot
    assert.equal(low[0].file, QS);
    assert.ok(low.some((it) => it.file === ES));
    assert.ok(!low.some((it) => it.file === U));
    assert.match(low[0].why, /imports 2 files, 2 rule-breaking imports \(1 made, 1 received\).*; impact: 1 files depend on it/);
    // a repository without rule violations falls back to complexity as the badness
    const plain = fixFirst(g, { ...base, violationsOut: new Array<number>(n).fill(0), violationsIn: new Array<number>(n).fill(0), fanIn: new Array<number>(n).fill(1) }).filter((it) => it.kind === 'hotspot');
    assert.equal(plain[0].file, U);
});

test('buildArch is deterministic and the viewer data carries the arch block', () => {
    const g = makeGraph(modFiles, modEdges);
    const decl = { typed: g.files.map(() => true), abstract: g.files.map((f) => f.id.includes('/api/')) };
    const inp = { rules: moduleRule, declarations: decl, sourceBase: 'https://example.org/acme/fixture/blob/c0ffee/', history: null };
    const a = buildArch(g, inp), b = buildArch(g, inp);
    assert.equal(JSON.stringify(a), JSON.stringify(b));
    assert.equal(a.rules[0].imports, 3);
    assert.equal(a.history, null);
    assert.equal(a.complexitySource, 'loc');
    const v = toViewerData(g, undefined, a);
    assert.ok(v.arch);
    assert.deepEqual(v.arch!.files.abstract, g.files.map((f) => (f.id.includes('/api/') ? 1 : 0)));
    assert.equal(toViewerData(g).arch, undefined);
});

test('history: a rename is credited to the new path with the edited lines only', () => {
    assert.equal(renamedPath('src/{old => new}/A.java'), 'src/new/A.java');
    assert.equal(renamedPath('src/{ => sub}/A.java'), 'src/sub/A.java');
    assert.equal(renamedPath('src/{sub => }/A.java'), 'src/A.java');
    assert.equal(renamedPath('a/Old.java => b/New.java'), 'b/New.java');
    assert.equal(renamedPath('src/A.java'), 'src/A.java');
    const [c] = parseLog('\x011700000000\tx@y.z\n3\t1\tsrc/{old => new}/A.java\n0\t0\tB.scss => B.css\n');
    assert.deepEqual(c.files, [{ path: 'src/new/A.java', added: 3, deleted: 1 }, { path: 'B.css', added: 0, deleted: 0 }]);
});

test('history: the lines a file is created with count at a reduced weight in churnScore', () => {
    const [c1, c2] = parseLog('\x011700000000\tx@y.z\n100\t0\tNew.java\n10\t2\tOld.java\n create mode 100644 New.java\n\x011700000100\tx@y.z\n4\t4\tNew.java\n');
    assert.deepEqual(c1.files, [{ path: 'New.java', added: 100, deleted: 0, created: true }, { path: 'Old.java', added: 10, deleted: 2 }]);
    const graph = { files: [{ id: 'New.java' }, { id: 'Old.java' }], edges: [] } as unknown as Parameters<typeof historyMetrics>[0];
    const h = historyMetrics(graph, [c1, c2], { months: 12, since: '2023-01-01', until: '2023-12-31', truncated: false }, [true, true], [0, 0], { months: 12 });
    assert.deepEqual(h.churn, [108, 12]);
    assert.deepEqual(h.created, [100, 0]);
    // 108 - (1 - 0.25) x 100 = 33: the creation counts a quarter, the later edit in full; an older file keeps its churn
    assert.deepEqual(h.churnScore, [33, 12]);
    assert.equal(h.meta.newFileWeight, NEW_FILE_WEIGHT);
});

test('shortNames: a repeated file name gets the shortest unique path suffix', () => {
    const ids = ['apps/api/src/modules/announcements/repository.ts', 'apps/api/src/modules/events/repository.ts', 'apps/admin/src/lib/announcements.ts', 'a/x/index.ts', 'b/x/index.ts'];
    const name = shortNames(ids);
    assert.deepEqual(ids.map((_, i) => name(i)), ['announcements/repository.ts', 'events/repository.ts', 'announcements.ts', 'a/x/index.ts', 'b/x/index.ts']);
});
