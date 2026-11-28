import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clusterGraph, compareClusterings, detect, type ClusterGraph } from '../src/clustering/index.js';
import { ari, composition, modularity, nmi, numberClusters, stability, type WEdge } from '../src/clustering/partitions.js';
import { toViewerData } from '../src/viewer/emit.js';
import { makeGraph, type FileSpec } from './fixtures/build.js';

// Two triangles {0, 1, 2} and {3, 4, 5} joined by the edge 2-3.
const TRIANGLES: WEdge[] = [[0, 1, 1], [0, 2, 1], [1, 2, 1], [2, 3, 1], [3, 4, 1], [3, 5, 1], [4, 5, 1]];

test('NMI and ARI: identical, renamed, unrelated and trivial groupings', () => {
    const a = ['x', 'x', 'y', 'y', 'z'];
    assert.equal(nmi(a, a), 1);
    assert.equal(ari(a, a), 1);
    const renamed = [7, 7, 3, 3, 1];
    assert.ok(Math.abs(nmi(a, renamed) - 1) < 1e-12);
    assert.ok(Math.abs(ari(a, renamed) - 1) < 1e-12);
    // every combination equally often: statistically independent
    const u = Array.from({ length: 200 }, (_, i) => Math.floor(i / 100));
    const v = Array.from({ length: 200 }, (_, i) => i % 2);
    assert.ok(Math.abs(nmi(u, v)) < 1e-12);
    assert.ok(Math.abs(ari(u, v)) < 0.01); // chance-corrected: about 0 (-0.005)
    assert.equal(nmi([1, 1, 1], [2, 2, 2]), 1);
    assert.equal(ari([1, 1, 1], [2, 2, 2]), 1);
    assert.equal(nmi([1, 1, 1], [1, 2, 3]), 0);
    assert.equal(ari([1, 1, 1], [1, 2, 3]), 0);
    assert.throws(() => nmi([1, 2], [1]), /differ in length/);
});

test('NMI and ARI: reference values', () => {
    // scikit-learn's documented example: adjusted_rand_score([0, 0, 1, 1], [0, 0, 1, 2]) = 0.57 (4/7)
    assert.ok(Math.abs(ari([0, 0, 1, 1], [0, 0, 1, 2]) - 4 / 7) < 1e-12);
    // I = ln 2, H(a) = ln 2, H(b) = 1.5 ln 2, so NMI = ln 2 / (1.25 ln 2) = 0.8
    assert.ok(Math.abs(nmi([0, 0, 1, 1], [0, 0, 1, 2]) - 0.8) < 1e-12);
});

test('modularity', () => {
    // m = 7; each triangle has 3 inner edges and degree sum 7
    assert.ok(Math.abs(modularity(6, TRIANGLES, [0, 0, 0, 1, 1, 1]) - 2 * (3 / 7 - 0.25)) < 1e-12);
    assert.ok(Math.abs(modularity(6, TRIANGLES, [0, 0, 0, 0, 0, 0])) < 1e-12);
    // a self-loop of weight 2 on node 0 and the edge 0-1: m = 3, degrees 5 and 1
    assert.ok(Math.abs(modularity(2, [[0, 0, 2], [0, 1, 1]], [0, 1]) - (2 / 3 - (5 / 6) ** 2 - (1 / 6) ** 2)) < 1e-12);
    assert.equal(modularity(3, [], [0, 1, 2]), 0);
});

test('stability across seeds', () => {
    const s = stability([[0, 0, 0, 1, 1, 1], [0, 0, 1, 1, 1, 1], [0, 0, 0, 1, 1, 1]])!;
    assert.equal(s.pairs, 3);
    assert.equal(s.ari.max, 1);
    assert.ok(s.ari.min < 1 && s.ari.mean < 1);
    assert.deepEqual(stability([[0, 1, 1], [5, 2, 2]]), { pairs: 1, ari: { mean: 1, min: 1, max: 1 }, nmi: { mean: 1, min: 1, max: 1 } });
    assert.equal(stability([[0, 1]]), null);
});

test('cluster numbering and composition', () => {
    assert.deepEqual(numberClusters(['b', 'a', 'a', 'c', 'c', 'd']), [3, 1, 1, 2, 2, 4]);
    const { byCluster, byGroup } = composition([1, 1, 1, 1, 2, 2, 2], ['x', 'x', 'y', null, 'y', 'y', null]);
    // a cluster mixing groups lists them largest first; unassigned files are listed but never count as the largest group
    assert.deepEqual(byCluster[0], { cluster: 1, size: 4, purity: 0.5, groups: [['x', 2, 0.5], ['(unassigned)', 1, 0.25], ['y', 1, 0.25]] });
    assert.deepEqual(byCluster[1], { cluster: 2, size: 3, purity: 0.6667, groups: [['y', 2, 0.6667], ['(unassigned)', 1, 0.3333]] });
    // a group split over clusters lists the clusters; unassigned files have no group entry
    assert.deepEqual(byGroup, [
        { group: 'y', size: 3, clusters: [[2, 2, 0.6667], [1, 1, 0.3333]] },
        { group: 'x', size: 2, clusters: [[1, 2, 1]] },
    ]);
});

/* Fixture: groups a and b, each four files that all import each other, joined by A0 -> B0; plus a test file, an
 * unassigned file importing B1, and a file without dependencies. */
function cliques() {
    const files: FileSpec[] = [];
    const edges: [string, string][] = [];
    for (const g of ['a', 'b']) {
        const ids = [0, 1, 2, 3].map((i) => `${g}/${g.toUpperCase()}${i}.java`);
        for (const id of ids) files.push({ id, group: g });
        for (const x of ids) for (const y of ids) if (x !== y) edges.push([x, y]);
    }
    edges.push(['a/A0.java', 'b/B0.java'], ['a/A0.java', 'b/B0.java']); // two import lines, one dependency
    files.push({ id: 'a/test/A0Test.java', group: 'a', test: true }, { id: 'misc/U.java' }, { id: 'a/Alone.java', group: 'a' });
    edges.push(['a/test/A0Test.java', 'a/A0.java'], ['misc/U.java', 'b/B1.java']);
    return makeGraph(files, edges);
}

test('clustered graph: production files, undirected weights, unconnected files left out', () => {
    const cg = clusterGraph(cliques());
    assert.deepEqual(cg.nodes, ['a/A0.java', 'a/A1.java', 'a/A2.java', 'a/A3.java', 'b/B0.java', 'b/B1.java', 'b/B2.java', 'b/B3.java', 'misc/U.java']);
    assert.equal(cg.unconnected, 1); // a/Alone.java
    const w = (x: string, y: string) => cg.edges.find(([u, v]) => cg.nodes[u] === x && cg.nodes[v] === y)?.[2];
    assert.equal(w('a/A0.java', 'a/A1.java'), 2); // both directions
    assert.equal(w('a/A0.java', 'b/B0.java'), 1); // one direction, however many lines
    assert.deepEqual(cg.groups.slice(-2), ['b', null]);
    assert.ok(clusterGraph(cliques(), true).nodes.includes('a/test/A0Test.java'));
});

/** Fake detection: groups by directory, except that even seeds move the first node into the other group. */
const byDir = (_: string, cg: ClusterGraph, seeds: number[]) =>
    seeds.map((seed) => cg.nodes.map((n, i) => (i === 0 && seed % 2 === 0 ? 1 : n.startsWith('a/') ? 0 : 1)));

test('comparison: per-seed agreement, reference run by modularity, stability and membership', () => {
    const graph = cliques();
    const r = compareClusterings(graph, { seeds: 3, detect: byDir });
    assert.deepEqual(r.scope.seeds, [1, 2, 3]);
    assert.deepEqual(r.graph, { nodes: 9, edges: 14, totalWeight: 26, unconnected: 1, grouped: 8 });
    assert.equal(r.groups.count, 2);
    const louvain = r.algorithms[0];
    assert.equal(louvain.status, 'ok');
    assert.deepEqual(louvain.runs.map((x) => [x.seed, x.nmi, x.ari]).map(([s, n, a]) => [s, n === 1, a === 1]), [[1, true, true], [2, false, false], [3, true, true]]);
    assert.equal(louvain.referenceSeed, 1);
    assert.ok(louvain.stability!.ari.min < 1);
    assert.equal(louvain.stability!.ari.max, 1);
    assert.equal(louvain.vsGroups.nmi!.max, 1);
    assert.deepEqual(louvain.composition.map((c) => [c.cluster, c.size, c.purity]), [[1, 5, 0.8], [2, 4, 1]]);
    assert.deepEqual(louvain.groups.map((g) => [g.group, g.clusters.length]), [['a', 1], ['b', 1]]);
    const ids = graph.files.map((f) => f.id);
    assert.equal(louvain.membership.length, ids.length);
    assert.equal(louvain.membership[ids.indexOf('misc/U.java')], 1);
    assert.equal(louvain.membership[ids.indexOf('a/A0.java')], 2);
    assert.equal(louvain.membership[ids.indexOf('a/Alone.java')], 0);
    assert.equal(louvain.membership[ids.indexOf('a/test/A0Test.java')], 0);
});

test('comparison: a failing algorithm does not stop the other, a graph without edges is skipped', () => {
    const detect = (alg: string, cg: ClusterGraph, seeds: number[]) => {
        if (alg === 'leiden') throw new Error('boom');
        return byDir(alg, cg, seeds);
    };
    const r = compareClusterings(cliques(), { detect });
    assert.deepEqual(r.algorithms.map((a) => [a.algorithm, a.status, a.reason]), [['louvain', 'ok', ''], ['leiden', 'failed', 'boom']]);
    const empty = compareClusterings(makeGraph([{ id: 'a/A.java', group: 'a' }], []), { detect });
    assert.deepEqual(empty.algorithms.map((a) => a.status), ['skipped', 'skipped']);
    assert.throws(() => compareClusterings(cliques(), { seeds: 0 }), /positive integer/);
});

test('Louvain and Leiden find the two cliques, deterministically', () => {
    const graph = cliques();
    const r = compareClusterings(graph, { seeds: 3 });
    for (const a of r.algorithms) {
        assert.equal(a.status, 'ok', `${a.algorithm}: ${a.reason}`);
        assert.equal(a.clusters, 2, a.algorithm);
        assert.equal(a.vsGroups.nmi!.min, 1, a.algorithm);
        assert.equal(a.vsGroups.ari!.min, 1, a.algorithm);
        assert.equal(a.stability!.ari.min, 1, a.algorithm);
        assert.match(a.library, a.algorithm === 'louvain' ? /^graphology-communities-louvain@\d/ : /^ngraph\.leiden@\d/);
    }
    assert.equal(JSON.stringify(compareClusterings(cliques(), { seeds: 3 })), JSON.stringify(r));
});

test('viewer data carries the clustering block', () => {
    const graph = cliques();
    assert.equal('clustering' in toViewerData(graph), false);
    graph.clustering = compareClusterings(graph, { seeds: 2 });
    const data = toViewerData(graph);
    assert.equal(data.clustering?.algorithms.length, 2);
    assert.equal(data.clustering?.algorithms[0].membership.length, data.files.path.length);
});

test('Leiden reaches the modularity of Louvain on a ring of cliques', () => {
    // 8 cliques of 5 nodes in a ring, each joined to the next by one edge: the best split is one cluster per clique.
    const size = 5, count = 8;
    const nodes = Array.from({ length: size * count }, (_, i) => `n${String(i).padStart(3, '0')}`);
    const edges: WEdge[] = [];
    for (let c = 0; c < count; c++) {
        for (let i = 0; i < size; i++) for (let j = i + 1; j < size; j++) edges.push([c * size + i, c * size + j, 1]);
        edges.push([c * size + size - 1, ((c + 1) % count) * size, 1]);
    }
    edges.sort((x, y) => Math.min(x[0], x[1]) - Math.min(y[0], y[1]) || Math.max(x[0], x[1]) - Math.max(y[0], y[1]));
    const cg: ClusterGraph = { nodes, edges: edges.map(([u, v, w]) => [Math.min(u, v), Math.max(u, v), w] as WEdge), groups: nodes.map(() => null), unconnected: 0 };
    const seeds = [1, 2, 3, 4, 5];
    const best = (labellings: number[][]) => Math.max(...labellings.map((l) => modularity(nodes.length, cg.edges, l)));
    const louvain = best(detect('louvain', cg, seeds));
    const leiden = detect('leiden', cg, seeds);
    assert.ok(best(leiden) >= louvain - 0.01, `leiden ${best(leiden)} vs louvain ${louvain}`);
    // every run keeps each clique together
    for (const l of leiden) for (let c = 0; c < count; c++) assert.equal(new Set(l.slice(c * size, (c + 1) * size)).size, 1);
});
