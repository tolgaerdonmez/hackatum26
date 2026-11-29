/**
 * Cross-check of the feature groups: are they what the dependency graph itself would group together?
 *
 * The file graph is grouped twice by community detection, which never sees directory names or feature groups, and the
 * groupings are compared with the feature groups:
 *
 * - Graph: production files (test files only with `tests`), all edge kinds, undirected. Generated files (FileNode.generated)
 *   are always left out, like tests: their imports reflect a generator, not a design decision, and they are neither
 *   counted as clustered nor as unconnected. The weight of a file pair is
 *   the number of directions in which one depends on the other (1 or 2), however many import lines are behind it.
 *   Files without any dependency in scope are left out. Nodes are sorted by path and edges by node, so every run sees
 *   the same input order.
 * - Louvain: graphology-communities-louvain with a mulberry32 rng per seed; Leiden: ngraph.leiden with `randomSeed`
 *   and its refinement step off (`refine: false`). Both optimise modularity at resolution 1 and run once per seed
 *   (1..seeds).
 *   Why refinement is off: ngraph.leiden 0.3.0 samples refinement merges with probability exp(gain / theta), theta =
 *   0.01, but its gains are normalised modularity (about 1 / total edge weight, 2.4e-5 on Artemis), so every allowed
 *   merge is about equally likely whatever its gain. On Artemis (10 seeds) refinement on
 *   reached modularity 0.47 to 0.57 and seed-to-seed ARI 0.29; a theta rescaled to the gain units 0.55 to 0.60;
 *   refinement off 0.62 to 0.63 and ARI 0.52, level with Louvain (0.63). Without refinement the library is Louvain with
 *   Leiden's queue-based fast local moving, so the second algorithm is a second, independently implemented
 *   modularity optimiser rather than full Leiden (no well-connectedness guarantee).
 * - Comparison: NMI and ARI against the feature groups per seed, over the nodes that have a group; modularity of the
 *   feature groups and of every run on the same graph (each unassigned file is its own group there); stability as
 *   pairwise ARI and NMI between the seeds. The run with the highest modularity (lowest seed on ties) is the reference
 *   grouping: its clusters are numbered by size and described in the composition tables and the per-file membership.
 *
 * The research on Artemis (2026-11-27) found these groupings unstable across seeds, so they are a cross-check that
 * shows which groups do not stand alone, never a score.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { UndirectedGraph } from 'graphology';
import louvainModule from 'graphology-communities-louvain';
import createGraph from 'ngraph.graph';
import { detectClusters } from 'ngraph.leiden';
import { mulberry32 } from '../groups/util.js';
import { tr } from '../trace.js';
import type { ClusteringAlgorithm, ClusteringResult, Edge, Graph, GroupingPair, GroupingSummary } from '../types.js';
import { ari, composition, modularity, nmi, numberClusters, round, spread, stability, type WEdge } from './partitions.js';

// Same CommonJS default-export workaround as groups/attach.ts.
const louvain = ((louvainModule as unknown as { default?: unknown }).default ?? louvainModule) as typeof louvainModule.default;

export const ALGORITHMS = ['louvain', 'leiden'] as const;
export type Algorithm = (typeof ALGORITHMS)[number];
/** 5 seeds overstated Louvain's stability on Artemis (seed-to-seed ARI 0.86 over 5 seeds, 0.80 with a minimum of 0.64
 *  over 10); 10 seeds keep the clustering stage at about a second there. */
export const DEFAULT_SEEDS = 10;
export const UNASSIGNED = '(unassigned)';

const KINDS: Edge['kind'][] = ['import', 'template', 'http'];
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export interface ClusterGraph {
    /** File ids, sorted. */
    nodes: string[];
    edges: WEdge[];
    /** Feature group per node, null when unassigned. */
    groups: (string | null)[];
    unconnected: number;
}

export interface ClusterOptions {
    seeds?: number;
    tests?: boolean;
    algorithms?: readonly Algorithm[];
    /** Replaces the community detection (tests): one labelling per seed, aligned with `cg.nodes`. */
    detect?: (algorithm: Algorithm, cg: ClusterGraph, seeds: number[]) => number[][];
}

/** The undirected weighted file graph that is clustered: hand-written files (tests only with `tests`). */
export function clusterGraph(graph: Graph, tests = false): ClusterGraph {
    const inScope = new Map(graph.files.filter((f) => !f.generated && (tests || !f.test)).map((f) => [f.id, f]));
    const directed = new Set<string>();
    for (const e of graph.edges) {
        if (e.from === e.to || !inScope.has(e.from) || !inScope.has(e.to)) continue;
        directed.add(`${e.from}\0${e.to}`);
    }
    const weights = new Map<string, number>();
    for (const k of directed) {
        const [a, b] = k.split('\0');
        const key = a < b ? `${a}\0${b}` : `${b}\0${a}`;
        weights.set(key, (weights.get(key) ?? 0) + 1);
    }
    const nodes = [...new Set([...weights.keys()].flatMap((k) => k.split('\0')))].sort(cmp);
    const index = new Map(nodes.map((n, i) => [n, i]));
    const edges: WEdge[] = [...weights].map(([k, w]) => {
        const [a, b] = k.split('\0');
        return [index.get(a)!, index.get(b)!, w] as WEdge;
    }).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    const groups = nodes.map((n) => inScope.get(n)!.group ?? null);
    return { nodes, edges, groups, unconnected: inScope.size - nodes.length };
}

function packageVersion(name: string): string {
    const require = createRequire(import.meta.url);
    let dir = path.dirname(require.resolve(name));
    for (;;) {
        try {
            const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as { name?: string; version?: string };
            if (pkg.name === name) return `${name}@${pkg.version}`;
        } catch { /* keep looking upwards */ }
        const up = path.dirname(dir);
        if (up === dir) return name;
        dir = up;
    }
}

const LIBRARY: Record<Algorithm, string> = { louvain: 'graphology-communities-louvain', leiden: 'ngraph.leiden' };

/** Runs one algorithm once per seed with the real libraries. */
export function detect(algorithm: Algorithm, cg: ClusterGraph, seeds: number[]): number[][] {
    if (algorithm === 'louvain') {
        const g = new UndirectedGraph({ multi: false, allowSelfLoops: false });
        for (const n of cg.nodes) g.addNode(n);
        for (const [u, v, w] of cg.edges) g.addEdge(cg.nodes[u], cg.nodes[v], { weight: w });
        return seeds.map((seed) => tr.span('clustering', 'cluster.seed', { target: `louvain#${seed}`, targetKind: 'run' }, () => {
            const comm = louvain(g, { rng: mulberry32(seed), getEdgeWeight: 'weight', resolution: 1 });
            return cg.nodes.map((n) => comm[n]);
        }, (labels) => ({ clusters: new Set(labels).size })));
    }
    const g = createGraph();
    cg.nodes.forEach((_, i) => g.addNode(i));
    for (const [u, v, w] of cg.edges) g.addLink(u, v, { weight: w });
    return seeds.map((seed) => tr.span('clustering', 'cluster.seed', { target: `leiden#${seed}`, targetKind: 'run' }, () => {
        // Refinement off: see the header comment.
        const res = detectClusters(g, { quality: 'modularity', randomSeed: seed, refine: false });
        return cg.nodes.map((_, i) => res.getClass(i));
    }, (labels) => ({ clusters: new Set(labels).size })));
}

function evaluate(algorithm: Algorithm, cg: ClusterGraph, seeds: number[], labellings: number[][], fileIndex: Map<string, number>, nFiles: number): ClusteringAlgorithm {
    const n = cg.nodes.length;
    const grouped = cg.groups.map((g, i) => (g === null ? -1 : i)).filter((i) => i >= 0);
    const declared = grouped.map((i) => cg.groups[i]!);
    const pick = (labels: number[]): number[] => grouped.map((i) => labels[i]);
    const qs = labellings.map((l) => modularity(n, cg.edges, l));
    const nmis = labellings.map((l) => nmi(declared, pick(l)));
    const aris = labellings.map((l) => ari(declared, pick(l)));
    const runs = labellings.map((l, k) => ({
        seed: seeds[k],
        clusters: new Set(l).size,
        modularity: round(qs[k]),
        nmi: round(nmis[k]),
        ari: round(aris[k]),
    }));
    let best = 0;
    for (let k = 1; k < qs.length; k++) if (qs[k] > qs[best]) best = k; // ties keep the lower seed
    const reference = numberClusters(labellings[best]);
    const { byCluster, byGroup } = composition(reference, cg.groups, UNASSIGNED);
    const membership = new Array<number>(nFiles).fill(0);
    cg.nodes.forEach((id, i) => { membership[fileIndex.get(id)!] = reference[i]; });
    return {
        algorithm,
        library: packageVersion(LIBRARY[algorithm]),
        status: 'ok',
        reason: '',
        runs,
        referenceSeed: seeds[best],
        clusters: runs[best].clusters,
        modularity: runs[best].modularity,
        vsGroups: { nmi: spread(nmis), ari: spread(aris) },
        stability: stability(labellings),
        composition: byCluster,
        groups: byGroup.map((g) => ({ group: g.group, size: g.size, clusters: g.clusters })),
        membership,
    };
}

function notRun(algorithm: Algorithm, status: 'skipped' | 'failed', reason: string, nFiles: number): ClusteringAlgorithm {
    return {
        algorithm, library: LIBRARY[algorithm], status, reason, runs: [], referenceSeed: 0, clusters: 0, modularity: 0,
        vsGroups: { nmi: null, ari: null }, stability: null, composition: [], groups: [], membership: new Array<number>(nFiles).fill(0),
    };
}

/** One grouping of the clustered nodes: a label per node, null = the node has no group in it. */
export interface NodeGrouping {
    id: GroupingSummary['id'];
    kind: GroupingSummary['kind'];
    name: string;
    labels: (string | null)[];
    /** Labels depgraph inferred from the repository (feature groups with source "inferred") rather than read from a
     *  declared file; used to tell agreement by construction from agreement by evidence. */
    inferred?: ReadonlySet<string>;
}

/** Share of the files labelled in both at or above which a declared and an inferred grouping count as one cut. */
export const SAME_CUT_SHARE = 0.95;

/**
 * Why a pair of groupings agrees by construction, or undefined when its agreement is evidence.
 *
 * The inferred feature groups are named after folders that recur across feature roots, and developer modules are
 * usually such folders too (on Artemis both cut at the folder directly below `artemis/` and `app/`). When a module
 * name equals the file's inferred feature group for at least SAME_CUT_SHARE of the files labelled in both, the two
 * groupings are the same folder cut and their NMI and ARI say nothing about either. Declared feature groups are left
 * alone: someone chose them, so matching the modules is a finding.
 */
export function sameByConstruction(declared: NodeGrouping, features: NodeGrouping): string | undefined {
    if (declared.kind !== 'declared' || features.kind !== 'features' || !features.inferred) return undefined;
    let both = 0, same = 0;
    declared.labels.forEach((m, k) => {
        const f = features.labels[k];
        if (m === null || f === null) return;
        both++;
        if (m === f && features.inferred!.has(f)) same++;
    });
    if (!both || same / both < SAME_CUT_SHARE) return undefined;
    const pct = Math.floor((1000 * same) / both) / 10;
    return `both cut at the same folder level (module name = feature group for ${pct}% of files)`;
}

/**
 * Summaries of the groupings and their pairwise agreement (NMI, ARI) over the nodes labelled in both, with
 * `byConstruction` set where the agreement comes from how the groupings were built (see sameByConstruction).
 * Modularity counts every unlabelled node as a group of its own.
 */
export function compareGroupings(cg: ClusterGraph, groupings: NodeGrouping[]): { groupings: GroupingSummary[]; pairs: GroupingPair[] } {
    const n = cg.nodes.length;
    const summaries = groupings.map((g) => {
        const labelled = g.labels.filter((l) => l !== null);
        return {
            id: g.id, kind: g.kind, name: g.name,
            groups: new Set(labelled).size,
            labelled: labelled.length,
            modularity: round(modularity(n, cg.edges, g.labels.map((l, i) => l ?? `\0${i}`))),
        };
    });
    const pairs: GroupingPair[] = [];
    for (let i = 0; i < groupings.length; i++) {
        for (let j = i + 1; j < groupings.length; j++) {
            const a: string[] = [], b: string[] = [];
            groupings[i].labels.forEach((la, k) => {
                const lb = groupings[j].labels[k];
                if (la !== null && lb !== null) { a.push(la); b.push(lb); }
            });
            const pair: GroupingPair = { a: groupings[i].id, b: groupings[j].id, files: a.length, nmi: round(nmi(a, b)), ari: round(ari(a, b)) };
            const reason = sameByConstruction(groupings[i], groupings[j]) ?? sameByConstruction(groupings[j], groupings[i]);
            if (reason) pair.byConstruction = reason;
            pairs.push(pair);
        }
    }
    return { groupings: summaries, pairs };
}

/** Clusters the graph's files and compares the result with its feature groups. Deterministic for a given graph. */
export function compareClusterings(graph: Graph, opts: ClusterOptions = {}): ClusteringResult {
    return runClusterings(graph, opts).result;
}

/** Every seed run behind a ClusteringResult: the clustered graph, its nodes' file indexes and the labelling of each run. */
export interface ClusterRuns {
    result: ClusteringResult;
    cg: ClusterGraph;
    nodeFile: number[];
    runs: { algorithm: Algorithm; seed: number; labels: number[] }[];
    /** Index into `runs` of each algorithm's reference run. */
    refs: Map<string, number>;
}

/** compareClusterings, keeping the labelling of every run (for the drift metrics, src/drift/). */
export function runClusterings(graph: Graph, opts: ClusterOptions = {}): ClusterRuns {
    const seedCount = opts.seeds ?? DEFAULT_SEEDS;
    if (!Number.isInteger(seedCount) || seedCount < 1) throw new Error(`seeds must be a positive integer, got ${seedCount}`);
    const seeds = Array.from({ length: seedCount }, (_, i) => i + 1);
    const tests = !!opts.tests;
    const cg = clusterGraph(graph, tests);
    const fileIndex = new Map(graph.files.map((f, i) => [f.id, i]));
    const nFiles = graph.files.length;
    const run = opts.detect ?? detect;
    // Unassigned files are singletons for modularity: being in no group is not a group.
    const groupLabels = cg.groups.map((g, i) => g ?? `${UNASSIGNED}:${i}`);
    const runs: ClusterRuns['runs'] = [];
    const refs = new Map<string, number>();
    const algorithms = (opts.algorithms ?? ALGORITHMS).map((algorithm) => {
        if (!cg.edges.length) return notRun(algorithm, 'skipped', 'the graph has no edges', nFiles);
        try {
            const labellings = run(algorithm, cg, seeds);
            if (labellings.length !== seeds.length || labellings.some((l) => l.length !== cg.nodes.length)) throw new Error('one labelling per seed and node expected');
            const evaluated = evaluate(algorithm, cg, seeds, labellings, fileIndex, nFiles);
            refs.set(algorithm, runs.length + seeds.indexOf(evaluated.referenceSeed));
            labellings.forEach((labels, k) => runs.push({ algorithm, seed: seeds[k], labels }));
            return evaluated;
        } catch (e) {
            return notRun(algorithm, 'failed', (e as Error).message, nFiles);
        }
    });
    const totalWeight = cg.edges.reduce((s, [, , w]) => s + w, 0);
    const nodeFile = cg.nodes.map((id) => fileIndex.get(id)!);
    const groupings: NodeGrouping[] = [];
    for (const a of algorithms) {
        if (a.status !== 'ok') continue;
        groupings.push({ id: a.algorithm, kind: 'calculated', name: a.algorithm === 'louvain' ? 'Louvain clusters' : 'Leiden clusters', labels: nodeFile.map((f) => `#${a.membership[f]}`) });
    }
    if (graph.modules) groupings.push({ id: 'modules', kind: 'declared', name: 'Developer modules', labels: nodeFile.map((f) => graph.modules!.assignment[f]) });
    const inferred = new Set(graph.groups.filter((g) => g.source === 'inferred').map((g) => g.id));
    groupings.push({ id: 'features', kind: 'features', name: 'Feature groups', labels: cg.groups, inferred });
    const compared = compareGroupings(cg, groupings);
    const result: ClusteringResult = {
        scope: { tests, kinds: KINDS, seeds },
        graph: { nodes: cg.nodes.length, edges: cg.edges.length, totalWeight, unconnected: cg.unconnected, grouped: cg.groups.filter((g) => g !== null).length },
        groups: { count: new Set(cg.groups.filter((g) => g !== null)).size, modularity: round(modularity(cg.nodes.length, cg.edges, groupLabels)) },
        algorithms,
        groupings: compared.groupings,
        pairs: compared.pairs,
    };
    return { result, cg, nodeFile, runs, refs };
}
