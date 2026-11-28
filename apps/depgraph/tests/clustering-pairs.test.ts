import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clusterGraph, compareClusterings, compareGroupings, SAME_CUT_SHARE, type ClusterGraph, type NodeGrouping } from '../src/clustering/index.js';
import { assignModules, validateModules } from '../src/modules.js';
import type { Graph } from '../src/types.js';
import { makeGraph } from './fixtures/build.js';

/* Two folders s/a and s/b with two files each, joined by one import; feature groups by folder. */
function folders(source: 'declared' | 'inferred', module: string): Graph {
    const files = ['s/a/A1.java', 's/a/A2.java', 's/b/B1.java', 's/b/B2.java'].map((id) => ({ id, group: id.split('/')[1] }));
    const g = makeGraph(files, [['s/a/A1.java', 's/a/A2.java'], ['s/b/B1.java', 's/b/B2.java'], ['s/a/A1.java', 's/b/B1.java']]);
    for (const group of g.groups) group.source = source;
    g.modules = assignModules(g.files, validateModules({ modules: [{ name: 'all', scope: ['s/**'], module }] }), 'm.yml');
    return g;
}
const detect = (_: string, cg: ClusterGraph, seeds: number[]) => seeds.map(() => cg.nodes.map((n) => (n.includes('/a/') ? 0 : 1)));
const pair = (g: Graph, a: string, b: string) => compareClusterings(g, { seeds: 2, detect }).pairs.find((p) => p.a === a && p.b === b)!;

test('modules and inferred feature groups that cut at the same folder agree by construction', () => {
    const p = pair(folders('inferred', '^s/(?<module>[^/]+)/'), 'modules', 'features');
    assert.equal(p.nmi, 1);
    assert.equal(p.byConstruction, 'both cut at the same folder level (module name = feature group for 100% of files)');
    // only the modules~features pair can be by construction; the clusters agree here, but by evidence
    const r = compareClusterings(folders('inferred', '^s/(?<module>[^/]+)/'), { seeds: 2, detect });
    assert.deepEqual(r.pairs.filter((x) => x.byConstruction).map((x) => `${x.a}~${x.b}`), ['modules~features']);
});

test('a different cut, other module names or declared feature groups are not by construction', () => {
    // one module for everything: a different cut
    assert.equal(pair(folders('inferred', '^(?<module>s)/'), 'modules', 'features').byConstruction, undefined);
    // the same cut under other names: the partitions agree (NMI 1) but nothing ties the names together
    const renamed = folders('inferred', '^s/(?<module>[^/]+)/');
    renamed.modules!.assignment = renamed.modules!.assignment.map((m) => (m ? `mod-${m}` : m));
    const p = pair(renamed, 'modules', 'features');
    assert.equal(p.nmi, 1);
    assert.equal(p.byConstruction, undefined);
    // declared feature groups that match the modules are a finding, not construction
    assert.equal(pair(folders('declared', '^s/(?<module>[^/]+)/'), 'modules', 'features').byConstruction, undefined);
});

test('by construction needs the same name for at least 95% of the files labelled in both', () => {
    const n = 20;
    const cg: ClusterGraph = { nodes: Array.from({ length: n }, (_, i) => `f${i}`), edges: [[0, 1, 1]], groups: Array.from({ length: n }, (_, i) => (i < n / 2 ? 'x' : 'y')), unconnected: 0 };
    const features: NodeGrouping = { id: 'features', kind: 'features', name: 'F', labels: cg.groups, inferred: new Set(['x', 'y']) };
    const modules = (differ: number): NodeGrouping => ({ id: 'modules', kind: 'declared', name: 'M', labels: cg.groups.map((g, i) => (i < differ ? 'z' : g)) });
    assert.equal(SAME_CUT_SHARE, 0.95);
    assert.match(compareGroupings(cg, [modules(1), features]).pairs[0].byConstruction ?? '', /for 95% of files/);
    assert.equal(compareGroupings(cg, [modules(2), features]).pairs[0].byConstruction, undefined);
    // files without a module do not count against the share
    const partial: NodeGrouping = { ...modules(0), labels: cg.groups.map((g, i) => (i < 5 ? null : g)) };
    assert.match(compareGroupings(cg, [partial, features]).pairs[0].byConstruction ?? '', /for 100% of files/);
    // without the inferred set (for example a grouping built elsewhere) nothing is claimed
    assert.equal(compareGroupings(cg, [modules(0), { ...features, inferred: undefined }]).pairs[0].byConstruction, undefined);
});


test('generated files are left out of the clustered graph like tests', () => {
    const g = makeGraph(
        [{ id: 'a/A.java', group: 'a' }, { id: 'a/B.java', group: 'a' }, { id: 'a/Gen.java', generated: true }, { id: 'a/T.java', group: 'a', test: true }],
        [['a/A.java', 'a/B.java'], ['a/Gen.java', 'a/A.java'], ['a/B.java', 'a/Gen.java'], ['a/T.java', 'a/A.java']],
    );
    assert.deepEqual(clusterGraph(g).nodes, ['a/A.java', 'a/B.java']);
    assert.equal(clusterGraph(g).unconnected, 0); // generated files are out of scope, not unconnected
    assert.deepEqual(clusterGraph(g, true).nodes, ['a/A.java', 'a/B.java', 'a/T.java']);
});
