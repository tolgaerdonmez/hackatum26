import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixFirst } from '../src/arch/fixfirst.js';
import { clusterGraph, runClusterings, type ClusterGraph } from '../src/clustering/index.js';
import { compareSnapshot, computeDrift, driftSnapshot, intendedGroupings, type DriftRun, type IntendedGrouping } from '../src/drift/index.js';
import { assignModules, validateModules } from '../src/modules.js';
import type { Edge, Graph } from '../src/types.js';
import { makeGraph } from './fixtures/build.js';

/** Small options so a few files can make a finding. */
const OPTS = { minDegree: 3, minGroupFiles: 4, minClusterFiles: 4 };

/** One run per labelling function; labels follow the clustered nodes. */
function runs(cg: ClusterGraph, ...fns: ((id: string) => number)[]): DriftRun[] {
    return fns.map((fn, i) => ({ algorithm: 'louvain', seed: i + 1, labels: cg.nodes.map(fn) }));
}

/** An intended grouping from the files' group field (group names sorted). */
function byGroup(graph: Graph, shared: string[] = [], part?: (id: string) => string | null): IntendedGrouping {
    const names = [...new Set(graph.files.flatMap((f) => (f.group ? [f.group] : [])))].sort();
    return {
        id: 'modules', name: 'Developer modules', names,
        fileGroup: graph.files.map((f) => (f.group ? names.indexOf(f.group) : -1)),
        shared: names.map((n) => shared.includes(n)),
        ...(part ? { part: graph.files.map((f) => part(f.id)) } : {}),
        viewGroup: names.map((_, i) => i),
    };
}

function drift(graph: Graph, g: IntendedGrouping, labelFns: ((id: string) => number)[]) {
    const cg = clusterGraph(graph);
    const index = new Map(graph.files.map((f, i) => [f.id, i]));
    const rs = runs(cg, ...labelFns);
    return computeDrift(graph, { cg, nodeFile: cg.nodes.map((id) => index.get(id)!), runs: rs, refs: new Map([['louvain', 0]]), groupings: [g], options: OPTS });
}

const ring = (ids: string[]): [string, string][] => ids.map((id, i) => [id, ids[(i + 1) % ids.length]]);

// Two modules A and B, each a ring of four files, a shared kernel K, and m.ts: declared in A, but its dependencies are
// mostly with B (four of its five dependencies).
function twoModules(): Graph {
    const A = ['a1.ts', 'a2.ts', 'a3.ts', 'a4.ts'], B = ['b1.ts', 'b2.ts', 'b3.ts', 'b4.ts'];
    const edges: [string, string, Edge['kind']?][] = [
        ...ring(A), ...ring(B),
        ['m.ts', 'b1.ts'], ['m.ts', 'b2.ts'], ['m.ts', 'b3.ts'], ['b4.ts', 'm.ts'], ['m.ts', 'a1.ts'],
        ['a1.ts', 'k1.ts'], ['a2.ts', 'k1.ts'], ['b1.ts', 'k1.ts'],
        // n.ts uses the kernel a lot and one file of its own module
        ['n.ts', 'k1.ts'], ['n.ts', 'k2.ts'], ['n.ts', 'k3.ts'], ['n.ts', 'a2.ts'],
    ];
    return makeGraph([
        ...A.map((id) => ({ id, group: 'A' })), ...B.map((id) => ({ id, group: 'B' })),
        { id: 'm.ts', group: 'A' }, { id: 'n.ts', group: 'A' },
        { id: 'k1.ts', group: 'K' }, { id: 'k2.ts', group: 'K' }, { id: 'k3.ts', group: 'K' },
    ], edges);
}
const clusterOf = (id: string): number => (id.startsWith('b') || id === 'm.ts' ? 2 : id.startsWith('k') ? 3 : 1);
const fileIdx = (g: Graph, id: string): number => g.files.findIndex((f) => f.id === id);

test('drift: a file that depends mostly on another module, and is clustered there, is misplaced', () => {
    const g = twoModules();
    const d = drift(g, byGroup(g, ['K']), [clusterOf, clusterOf, clusterOf, clusterOf]).groupings[0];
    const m = fileIdx(g, 'm.ts'), B = d.names.indexOf('B'), A = d.names.indexOf('A');
    assert.equal(d.files.own[m], A);
    assert.equal(d.files.degree[m], 5); // b1, b2, b3, b4 and a1, one direction each
    assert.equal(d.files.best[m], B);
    assert.equal(d.files.ownShare[m], 0.2);
    assert.equal(d.files.bestShare[m], 0.8);
    assert.equal(d.files.toward[m], 1);
    assert.equal(d.files.misplaced[m], 1);
    const it = d.findings.find((x) => x.type === 'misplaced')!;
    assert.equal(it.file, m);
    assert.match(it.title, /m\.ts in A belongs more to B/);
    assert.match(it.why, /^80% of its dependencies are with B, 20% with its own module A; stable in 4 of 4 runs\. Move it to B/);
    // evidence: m's imports into B with their lines, then B's imports of m
    assert.deepEqual(it.at.map((v) => [g.files[v.from].id, g.files[v.to].id]), [['m.ts', 'b1.ts'], ['m.ts', 'b2.ts'], ['m.ts', 'b3.ts'], ['b4.ts', 'm.ts']]);
    assert.ok(it.at.every((v) => v.line > 0));
    assert.equal(d.groups[A].misplacedOut, 1);
    assert.equal(d.groups[B].misplacedIn, 1);
});

test('drift: dependencies on a shared kernel do not count for where a file belongs', () => {
    const g = twoModules();
    const d = drift(g, byGroup(g, ['K']), [clusterOf]).groupings[0];
    const n = fileIdx(g, 'n.ts');
    assert.equal(d.files.degree[n], 1); // only n -> a2 counts
    assert.equal(d.files.ownShare[n], 1);
    assert.equal(d.files.best[n], -1);
    assert.equal(d.files.misplaced[n], 0);
    // without the kernel declaration, n.ts would lean to K
    const plain = drift(g, byGroup(g), [clusterOf]).groupings[0];
    assert.equal(plain.names[plain.files.best[n]], 'K');
    assert.equal(plain.files.bestShare[n], 0.75);
});

test('drift: a misplacement that holds in too few runs is not counted', () => {
    const g = twoModules();
    const flip = (id: string): number => (id === 'm.ts' ? 1 : clusterOf(id));
    const d = drift(g, byGroup(g, ['K']), [clusterOf, flip, flip, flip]).groupings[0];
    const m = fileIdx(g, 'm.ts');
    assert.equal(d.files.away[m], 0.25);
    assert.equal(d.files.toward[m], 0.25);
    assert.equal(d.files.misplaced[m], 0);
    assert.equal(d.findings.filter((x) => x.type === 'misplaced').length, 0);
});

// Module A of 8 files in two rings of four (a and c), module B one ring of four.
function splitModule(): Graph {
    const a = ['srv/a1.ts', 'srv/a2.ts', 'srv/a3.ts', 'srv/a4.ts'], c = ['web/c1.ts', 'web/c2.ts', 'web/c3.ts', 'web/c4.ts'], b = ['srv/b1.ts', 'srv/b2.ts', 'srv/b3.ts', 'srv/b4.ts'];
    return makeGraph([...a.map((id) => ({ id, group: 'A' })), ...c.map((id) => ({ id, group: 'A' })), ...b.map((id) => ({ id, group: 'B' }))],
        [...ring(a), ...ring(c), ...ring(b), ['web/c1.ts', 'srv/a1.ts'], ['srv/b1.ts', 'srv/a2.ts']]);
}
const halves = (id: string): number => (id.startsWith('web/') ? 2 : id.includes('/b') ? 3 : 1);

test('drift: a module spread over clusters is split, unless the split follows its parts', () => {
    const g = splitModule();
    const d = drift(g, byGroup(g), [halves, halves, halves]).groupings[0];
    const A = d.groups[d.names.indexOf('A')];
    assert.equal(A.files, 8);
    assert.equal(A.mainShare, 0.5);
    assert.equal(A.effClusters, 2);
    assert.equal(A.clusters80, 2);
    assert.equal(A.agreement, 0.667); // best F1: 2 * 4 / (8 + 4)
    assert.equal(A.splitStable, 1);
    assert.equal(A.cohesion, 0.9); // two rings and c1 -> a1 inside, b1 -> a2 from outside
    const split = d.findings.find((x) => x.type === 'split')!;
    assert.equal(split.group, d.names.indexOf('A'));
    assert.equal(split.title, 'A falls apart into 2 loosely tied parts');
    assert.match(split.why, /^8 files; its largest part holds only 50% of them; stable in 3 of 3 runs/);
    assert.equal(split.files.length, 4);
    // the same files with parts srv / web: each part sits in one cluster, so the split is expected
    const parts = drift(g, byGroup(g, [], (id) => id.split('/')[0]), [halves, halves, halves]).groupings[0];
    const Ap = parts.groups[parts.names.indexOf('A')];
    assert.equal(Ap.partMainShare, 1);
    assert.deepEqual(Ap.parts.map((p) => [p.part, p.files, p.mainShare]), [['srv', 4, 1], ['web', 4, 1]]);
    assert.equal(Ap.splitStable, 0);
    assert.equal(parts.findings.filter((x) => x.type === 'split').length, 0);
});

test('drift: a stable cluster that mixes two modules fuses them; an unstable one does not', () => {
    const g = splitModule();
    // A's srv files and B in one cluster
    const fused = (id: string): number => (id.startsWith('web/') ? 2 : 1);
    const d = drift(g, byGroup(g), [fused, fused, fused]).groupings[0];
    const table = d.clusters[0];
    const c1 = table.clusters.find((c) => c.size === 8)!;
    assert.equal(c1.purity, 0.5);
    assert.equal(c1.mixed, 2);
    assert.equal(c1.effGroups, 2);
    assert.equal(c1.reappear, 1);
    assert.equal(c1.crossWeight, 1); // srv/b1 -> srv/a2
    assert.equal(c1.fused, true);
    const it = d.findings.find((x) => x.type === 'fused')!;
    assert.match(it.title, /^(A and B|B and A) behave as one module$/);
    assert.match(it.why, /^8 files from (A and B|B and A) depend on each other more than on their own modules \(1 dependency between them\); stable in 3 of 3 runs$/);
    assert.doesNotMatch(it.title + it.why, /Louvain|Leiden|cluster|group/i);
    assert.deepEqual(it.at.map((v) => [g.files[v.from].id, g.files[v.to].id]), [['srv/b1.ts', 'srv/a2.ts']]);
    // the other seeds never form that cluster: no finding
    const apart = (id: string): number => (id.startsWith('web/') ? 2 : id.includes('/b') ? 3 : 1);
    const unstable = drift(g, byGroup(g), [fused, apart, apart]).groupings[0];
    assert.equal(unstable.clusters[0].clusters.find((c) => c.size === 8)!.reappear, 0);
    assert.equal(unstable.findings.filter((x) => x.type === 'fused').length, 0);
});

test('drift: repository summary, determinism and the snapshot comparison', () => {
    const g = twoModules();
    const a = drift(g, byGroup(g, ['K']), [clusterOf, clusterOf]);
    const b = drift(g, byGroup(g, ['K']), [clusterOf, clusterOf]);
    assert.deepEqual(JSON.stringify(a), JSON.stringify(b));
    const s = a.groupings[0].summary;
    assert.equal(s.misplaced, 1);
    assert.ok(s.crossShare > 0 && s.crossShare < 1);
    // then: m.ts existed and was fine, n.ts was misplaced
    const snap = driftSnapshot(g, a, '2025-02-28');
    assert.deepEqual(snap.misplaced, ['m.ts']);
    const then = { ...snap, misplaced: ['n.ts'], groups: snap.groups.map((x) => (x.name === 'A' ? { ...x, partMainShare: 0.9, effClusters: 1.2 } : x)).filter((x) => x.name !== 'B') };
    const h = compareSnapshot(g, a, then);
    assert.deepEqual(h.newMisplaced, [fileIdx(g, 'm.ts')]);
    assert.equal(h.resolved, 1);
    assert.equal(h.stillMisplaced, 0);
    assert.deepEqual(h.newGroups, [a.groupings[0].names.indexOf('B')]);
    const hA = h.groups.find((x) => x.group === a.groupings[0].names.indexOf('A'))!;
    assert.equal(hA.partMainThen, 0.9);
});

test('drift: intended groupings from the modules file (parts, kernels) and the feature groups', () => {
    const g = makeGraph([
        { id: 'src/app/exam/ExamService.java', group: 'exam' },
        { id: 'web/app/exam/exam.component.ts', group: 'exam' },
        { id: 'web/app/core/http.ts', group: 'core' },
        { id: 'tools/x.ts' },
    ], []);
    const spec = validateModules({
        modules: [{ name: 'server', scope: ['src/app/**'], module: '^src/app/(?<module>[^/]+)/' }, { name: 'client', scope: ['web/app/**'], module: '^web/app/(?<module>[^/]+)/' }],
        shared: ['core'],
    });
    g.modules = assignModules(g.files, spec, 'modules/x.yml');
    assert.deepEqual(g.modules.part, ['server', null, 'client', 'client']);
    assert.deepEqual(g.modules.shared, ['core']);
    const [mods, feats] = intendedGroupings(g, g.modules.shared);
    assert.equal(mods.id, 'modules');
    assert.deepEqual(mods.names, ['core', 'exam']);
    assert.deepEqual(mods.shared, [true, false]);
    assert.deepEqual(mods.fileGroup, [1, -1, 0, 1]);
    assert.deepEqual(mods.viewGroup.map((x) => g.groups[x].id), ['core', 'exam']);
    assert.equal(feats.id, 'features');
    assert.deepEqual(feats.fileGroup.map((x) => (x >= 0 ? g.groups[x].id : null)), ['exam', null, 'core', 'exam']);
    assert.throws(() => validateModules({ ...spec, shared: 'core' }), /shared/);
});

test('drift: every seed run is kept, and the reference run matches the stored membership', () => {
    const g = splitModule();
    const r = runClusterings(g, { seeds: 3 });
    assert.equal(r.runs.length, 6);
    for (const a of r.result.algorithms) {
        const ref = r.runs[r.refs.get(a.algorithm)!];
        assert.equal(ref.algorithm, a.algorithm);
        assert.equal(ref.seed, a.referenceSeed);
        // same partition as the numbered membership
        const m = r.nodeFile.map((f) => a.membership[f]);
        const pairs = (l: number[]) => l.flatMap((x, i) => l.slice(i + 1).map((y) => x === y));
        assert.deepEqual(pairs(ref.labels), pairs(m));
    }
});

test('drift: findings join Fix first as the drift kind, misplaced, split and fused taking turns', () => {
    const g = splitModule();
    const fused = (id: string): number => (id.startsWith('web/') ? 2 : 1);
    const d = drift(g, byGroup(g), [fused, fused, fused]);
    const dg = d.groupings[0];
    const n = g.files.length;
    const zeros = new Array<number>(n).fill(0);
    const items = fixFirst(g, {
        prod: g.files.map(() => true), fileGroup: g.files.map((f) => g.groups.findIndex((x) => x.id === f.group)), fanIn: g.files.map((_, i) => i % 3),
        revisions: zeros, complexity: zeros, complexityLabel: 'x', findingsScore: null, worst: g.files.map(() => null), groupCa: g.groups.map(() => 1),
        rules: [], mutual: [], coupling: [], months: null, drift: dg, driftCa: dg.groups.map((_, i) => i + 1),
    });
    assert.ok(items.length > 0);
    assert.ok(items.every((it) => it.kind === 'drift' && it.drift));
    // never changed files still get half the activity: drift is static
    assert.ok(items.every((it) => it.activity === 0.5));
    const types = items.map((it) => it.drift!.type);
    assert.deepEqual([...new Set(types)].sort(), ['fused', 'split']);
    assert.notEqual(types[0], types[1]);
    for (const it of items) assert.equal(it.title, dg.findings[it.drift!.index].title);
});
