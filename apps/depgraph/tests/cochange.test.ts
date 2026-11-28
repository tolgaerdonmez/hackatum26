import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    associate, boundedCascade, classifyCommitDiff, converge, fileKinds, makeWindows, pairCategory, pairStats, prepareCommits, rbo, ripple, staticLinks, topJaccard,
    type RippleEdge,
} from '../src/arch/cochange.js';
import { JEV_QUESTIONS, jevState, parseJev } from '../src/arch/cochange-jev.js';
import { parseLog, type Commit } from '../src/arch/history.js';
import { makeGraph } from './fixtures/build.js';

const J = 'src/main/java/app/';
const files = [
    { id: J + 'quiz/QuizService.java', group: 'quiz' },
    { id: J + 'quiz/QuizResource.java', group: 'quiz' },
    { id: J + 'text/TextService.java', group: 'text' },
    { id: J + 'text/TextResource.java', group: 'text' },
    { id: 'src/test/java/app/quiz/QuizServiceTest.java', group: 'quiz', test: true },
    { id: 'src/main/webapp/app/i18n/labels.ts', group: 'quiz' },
    { id: 'README.txt', group: 'quiz', lang: 'Other' },
];
const g = makeGraph(files, [[J + 'quiz/QuizResource.java', J + 'quiz/QuizService.java'], [J + 'text/TextResource.java', J + 'text/TextService.java']]);
const id = (p: string): number => g.files.findIndex((f) => f.id === p);
const QS = id(J + 'quiz/QuizService.java'), QR = id(J + 'quiz/QuizResource.java'), TS = id(J + 'text/TextService.java'), TR = id(J + 'text/TextResource.java');
const QT = id('src/test/java/app/quiz/QuizServiceTest.java');
const c = (time: number, author: string, paths: string[], subject = 'x', hash?: string): Commit =>
    ({ ...(hash ? { hash } : {}), subject, author, time, files: paths.map((path) => ({ path, added: 1, deleted: 0 })) });

test('parseLog reads the detailed format with hash and subject, and still the short one', () => {
    const h = 'a'.repeat(40);
    const detail = parseLog('\x01' + h + '\t100\tA@x.org\tQuiz: fix export (#12)\n\n3\t1\tsrc/A.java\n');
    assert.deepEqual(detail, [{ hash: h, subject: 'Quiz: fix export (#12)', author: 'a@x.org', time: 100, files: [{ path: 'src/A.java', added: 3, deleted: 1 }] }]);
    assert.deepEqual(parseLog('\x01100\tA@x.org\n\n3\t1\tsrc/A.java\n'), [{ author: 'a@x.org', time: 100, files: [{ path: 'src/A.java', added: 3, deleted: 1 }] }]);
});

test('file kinds and commit preparation: scope, order, since, large commits', () => {
    const kinds = fileKinds(g);
    assert.equal(kinds[QT], 'test');
    assert.equal(kinds[QS], 'prod');
    assert.equal(kinds[id('src/main/webapp/app/i18n/labels.ts')], null);
    assert.equal(kinds[id('README.txt')], null);
    // newest first, as git log lists them
    const log = [c(30, 'b', [J + 'text/TextService.java', J + 'text/TextResource.java', J + 'quiz/QuizService.java']), c(20, 'a', [J + 'quiz/QuizService.java', 'src/test/java/app/quiz/QuizServiceTest.java']), c(10, 'a', ['README.txt'])];
    const prod = prepareCommits(g, log, { scope: 'prod', maxCommitFiles: 2 });
    assert.deepEqual(prod.commits.map((x) => x.files), [[QS]]);
    assert.equal(prod.large, 1);
    assert.equal(prod.empty, 1);
    const all = prepareCommits(g, log, { scope: 'all', maxCommitFiles: 10, since: 15 });
    assert.deepEqual(all.commits.map((x) => x.time), [20, 30]);
    assert.deepEqual(all.commits[0].files, [QS, QT].sort((a, b) => a - b));
    assert.equal(pairCategory(all.kind, QS, QT), 'test-prod');
    assert.equal(pairCategory(all.kind, QS, TS), 'prod-prod');
});

test('windows: commit, pull request, consecutive with offset, author session', () => {
    const log = [
        c(1, 'a', [J + 'quiz/QuizService.java'], 'Quiz: a (#7)'), c(2, 'b', [J + 'text/TextService.java'], 'Text: b'),
        c(3600 * 3, 'a', [J + 'quiz/QuizResource.java'], 'Quiz: follow-up (#7)'), c(3600 * 30, 'a', [J + 'text/TextResource.java'], 'later'),
    ].reverse();
    const p = prepareCommits(g, log, { scope: 'prod', maxCommitFiles: 10 });
    assert.deepEqual(makeWindows(p, { kind: 'commit' }).map((w) => w.commits), [[0], [1], [2], [3]]);
    assert.deepEqual(makeWindows(p, { kind: 'pr' }).map((w) => w.commits), [[0, 2], [1], [3]]);
    assert.deepEqual(makeWindows(p, { kind: 'consecutive', size: 2 }).map((w) => w.commits), [[0, 1], [2, 3]]);
    assert.deepEqual(makeWindows(p, { kind: 'consecutive', size: 2, offset: 1 }).map((w) => w.commits), [[0], [1, 2], [3]]);
    const s = makeWindows(p, { kind: 'session', gapHours: 8 });
    assert.deepEqual(s.map((w) => w.commits), [[0, 2], [1], [3]]);
    assert.deepEqual(s[0].files, [QS, QR].sort((a, b) => a - b));
});

test('association: support, confidence, lift, Jaccard, weights and minimum support', () => {
    // 4 windows: {0,1} {0,1} {0,2} {3}
    const as = associate([[0, 1], [0, 1], [0, 2], [3]], 4, { minSupport: 2 });
    assert.equal(as.windows, 4);
    assert.deepEqual(as.pairs, [{ a: 0, b: 1, support: 2 }]);
    const [s] = pairStats(as);
    assert.deepEqual([s.countA, s.countB, s.confAB, s.confBA, s.lift, s.jaccard, s.degree], [3, 2, 0.667, 1, 1.333, 0.667, 0.8]);
    const big = associate([[0, 1], [0, 1, 2, 3, 4]], 5, { minSupport: 0, maxItems: 4 });
    assert.equal(big.skipped, 1);
    const w = associate([[0, 1], [0, 1, 2]], 3, { minSupport: 0, weights: [1, 0.5] });
    assert.equal(w.windows, 1.5);
    assert.equal(w.pairs.find((x) => x.a === 0 && x.b === 1)!.support, 1.5);
});

test('static links: direct import either way and two steps undirected', () => {
    const l = staticLinks(g);
    assert.equal(l.direct(QS, QR), true);
    assert.equal(l.direct(QR, QS), true);
    assert.equal(l.direct(QS, TS), false);
    const g2 = makeGraph(files, [[J + 'quiz/QuizResource.java', J + 'quiz/QuizService.java'], [J + 'text/TextResource.java', J + 'quiz/QuizService.java']]);
    const l2 = staticLinks(g2);
    const id2 = (p: string): number => g2.files.findIndex((f) => f.id === p);
    assert.equal(l2.twoStep(id2(J + 'quiz/QuizResource.java'), id2(J + 'text/TextResource.java')), true);
    assert.equal(l2.twoStep(id2(J + 'quiz/QuizResource.java'), id2(J + 'text/TextService.java')), false);
});

test('ripple: a followed by b within the horizon, above the base rate; per author', () => {
    // items 0 (a), 1 (b), 2 (noise); author x: a, b, a, b, a, b; author y: noise in between
    const seq = [[0], [2], [1], [0], [2], [1], [0], [2], [1]].map((items, i) => ({ author: i % 3 === 1 ? 'y' : 'x', items }));
    const r = ripple(seq, 3, { horizon: 1, scope: 'author', minSupport: 2, minLift: 1.5 });
    const e = r.edges.find((x) => x.a === 0 && x.b === 1)!;
    assert.equal(e.follow, 3);
    assert.equal(e.conf, 1);
    assert.ok(e.lift > 1.5);
    const a = r.items.find((x) => x.item === 0)!;
    assert.equal(a.followers, 1);
    assert.equal(a.laterCommits, 1);
    assert.equal(a.triggered, 1);
    // over the whole repository with horizon 1, b never directly follows a (noise sits in between)
    const all = ripple(seq, 3, { horizon: 1, scope: 'all', minSupport: 2, minLift: 1.5 });
    assert.equal(all.edges.some((x) => x.a === 0 && x.b === 1), false);
});

test('convergence: Katz cascade converges below 1 / spectral radius and diverges above; bounded cascade always converges', () => {
    const E = (a: number, b: number, excess: number): RippleEdge => ({ a, b, excess, follow: 5, conf: excess, base: 0, lift: 2 });
    // complete directed graph on 3 items with excess 0.8: spectral radius 1.6
    const edges = [E(0, 1, 0.8), E(0, 2, 0.8), E(1, 0, 0.8), E(1, 2, 0.8), E(2, 0, 0.8), E(2, 1, 0.8)];
    const cv = converge(edges, 3, [0.5, 1]);
    assert.ok(Math.abs(cv.spectralRadius - 1.6) < 1e-3);
    assert.equal(cv.katz[0].converged, true);
    assert.ok(Math.abs(cv.katz[0].rate - 0.8) < 0.01);
    // c = d + 0.5 P c with d = 1.6 per item: c = 1.6 / (1 - 0.8) = 8
    assert.ok(Math.abs(cv.katz[0].top[0].cascade - 8) < 1e-3);
    assert.equal(cv.katz[1].converged, false);
    const b = boundedCascade(edges, 3, 0);
    assert.equal(b.converged, true);
    assert.ok(b.reach > 1.6 && b.reach <= 2);
    // a chain converges in a few steps: 0 -> 1 -> 2 with 0.5 each
    assert.equal(boundedCascade([E(0, 1, 0.5), E(1, 2, 0.5)], 3, 0).reach, 0.75);
});

test('ranking overlap: top-k Jaccard and rank-biased overlap', () => {
    assert.equal(topJaccard(['a', 'b', 'c'], ['a', 'b', 'c'], 3), 1);
    assert.equal(topJaccard(['a', 'b'], ['c', 'd'], 2), 0);
    assert.equal(topJaccard(['a', 'b', 'c'], ['b', 'c', 'd'], 3), 0.5);
    assert.equal(rbo(['a', 'b', 'c'], ['a', 'b', 'c'], 3), 1);
    assert.equal(rbo(['a', 'b'], ['c', 'd'], 2), 0);
    assert.ok(rbo(['a', 'b', 'c', 'd'], ['a', 'b', 'd', 'c'], 4) > rbo(['a', 'b', 'c', 'd'], ['b', 'a', 'd', 'c'], 4));
});

test('incidental changes in a large commit: format, imports, comments, rename, repeated sweep, substantive, new file', () => {
    const file = (p: string, body: string[], head: string[] = []): string => ['diff --git a/' + p + ' b/' + p, ...head, '--- a/' + p, '+++ b/' + p, '@@ -1 +1 @@', ...body].join('\n');
    const sweep = (p: string): string => file(p, ['-    repo.findOld(id);', '+    repo.findByIdElseThrow(id);', '-    return a;', '+    return a; ']);
    const diff = [
        file('F.java', ['-int x=1;', '+int x = 1;']),
        file('I.java', ['-import a.B;', '+import c.B;']),
        file('C.java', ['-// old', '+/* new */']),
        ['diff --git a/old/R.java b/new/R.java', 'similarity index 95%', 'rename from old/R.java', 'rename to new/R.java', '--- a/old/R.java', '+++ b/new/R.java', '@@ -1 +1 @@', '-package old;', '+package new;'].join('\n'),
        ...['S1.java', 'S2.java', 'S3.java'].map(sweep),
        file('X.java', ['-return a + b;', '+return a - b;']),
        ['diff --git a/N.java b/N.java', 'new file mode 100644', '--- /dev/null', '+++ b/N.java', '@@ -0,0 +1 @@', '+class N {}'].join('\n'),
    ].join('\n');
    const m = classifyCommitDiff(diff, 3);
    assert.deepEqual(Object.fromEntries(m), {
        'F.java': 'format', 'I.java': 'imports', 'C.java': 'comments', 'new/R.java': 'rename',
        'S1.java': 'repeated', 'S2.java': 'repeated', 'S3.java': 'repeated', 'X.java': null, 'N.java': null,
    });
    // filter mode: the commit is too large, its incidental changes leave and the core is analysed
    const big = c(5, 'a', [J + 'quiz/QuizService.java', J + 'quiz/QuizResource.java', J + 'text/TextService.java', J + 'text/TextResource.java'], 'sweep', 'f'.repeat(40));
    const classes = new Map([['f'.repeat(40), new Map<string, ReturnType<typeof m.get> & {}>([[J + 'text/TextService.java', 'imports'], [J + 'text/TextResource.java', 'rename']])]]);
    assert.equal(prepareCommits(g, [big], { scope: 'prod', maxCommitFiles: 3 }).commits.length, 0);
    const f = prepareCommits(g, [big], { scope: 'prod', maxCommitFiles: 3, large: { mode: 'filter', classes } });
    assert.deepEqual(f.commits.map((x) => [x.files, x.before]), [[[QS, QR].sort((a, b) => a - b), 4]]);
    assert.deepEqual([f.recovered, f.incidental], [1, { imports: 1, rename: 1 }]);
    const k = prepareCommits(g, [big], { scope: 'prod', maxCommitFiles: 3, large: { mode: 'keep' } });
    assert.deepEqual([k.commits[0].files.length, k.recovered], [4, 1]);
    void TR;
});

test('Jev state and answer parsing', () => {
    const cm = (hash: string) => ({ hash, subject: 'Quiz: fix', author: 'dev@x.org', date: '2026-01-01' });
    const s = jevState('A.java', 'B.ts', 'single commit', { windows: [{ a: [cm('1234567890')], b: [cm('1234567890')] }], diffA: '+x', diffB: '+y' });
    assert.deepEqual((s.examples as { sameCommit: boolean; commitsChangingB: unknown }[])[0], { sameCommit: true, commitsChangingA: ['123456789 2026-01-01 dev: Quiz: fix'], commitsChangingB: 'same commits as A' });
    assert.deepEqual(Object.keys(JEV_QUESTIONS), ['related', 'kind']);
    const v = parseJev(JSON.stringify({ answers: [{ id: 'related', answer: 0.9, confidence: 0.8 }, { id: 'kind', answer: 'contract', confidence: 0.6 }], usage: '300in/20out 500ms jev $0.00001', raw: [{ cached: false }] }));
    assert.deepEqual(v, { related: 0.9, kind: 'contract', kindConfidence: 0.6, cost: 0.00001, cached: false });
    assert.throws(() => parseJev('{"answers":[]}'), /no related answer/);
});
