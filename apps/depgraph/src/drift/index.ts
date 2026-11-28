/**
 * Grouping drift: where the intended structure (the developers' declared modules, depgraph's feature groups) and the
 * actual structure (the dependency graph and its Louvain / Leiden clusters) disagree.
 *
 * Everything is computed on the clustered graph of src/clustering/ (production files with at least one dependency,
 * undirected, a file pair weighs 1 or 2 by the directions in which one depends on the other) and over every seed run of
 * every algorithm, so a drift only counts when it holds in most runs. Deterministic for a given graph and seed runs.
 *
 * Per file, under an intended grouping:
 * - affinity to a group X = weight of the file's dependencies (both directions) to files of X; dependencies on a shared
 *   kernel group (modules file `shared`, e.g. core) are left out unless the file belongs to it, because using the
 *   kernel says nothing about where a file belongs;
 * - own share = affinity to its own group / sum of affinities; best = the other group with the highest affinity;
 * - away / toward = share of the runs in which the file's cluster is dominated by another group / by `best` (the
 *   dominant group of a cluster is the non-kernel group with the most files in it);
 * - misplaced = at least `minDegree` weighted dependencies, best share >= 0.5, best share > own share, toward >=
 *   `minStable`: the file depends mostly on another group and the clusters put it there too.
 *
 * Per group: cohesion = weight inside / weight touching the group; spread over the clusters of a run as the share of
 * the group's files in its largest cluster (main share), effective clusters (2^entropy in bits) and the clusters needed
 * for 80% of the files, each averaged over the runs; with module parts (the modules file entries, e.g. server and
 * client), the same per part and the size-weighted part main share, so the expected split between parts is not drift;
 * agreement = best F1 (2|X∩C| / (|X| + |C|)) against any cluster of a run, averaged; split stability = share of runs
 * in which the (part) main share is below `splitShare`.
 *
 * Per cluster of an algorithm's reference run: composition by group, purity = largest non-kernel group's share of the
 * cluster's non-kernel files, effective groups (2^entropy), groups holding at least `mixShare`, the dependency weight
 * between files of different non-kernel groups inside it, and reappear = share of the algorithm's other seed runs with a
 * cluster of Jaccard similarity above 0.5 to it.
 *
 * Findings: misplaced files; split groups (at least `minGroupFiles` files, split stability >= `minStable`); fused
 * clusters (at least `minClusterFiles` files, at least two non-kernel groups with `mixShare` each, reappear >=
 * `minStable`, from the reference run of the most stable algorithm). Each carries its evidence imports with lines.
 */
import { shortNames } from '../arch/names.js';
import type { ClusterGraph } from '../clustering/index.js';
import { numberClusters } from '../clustering/partitions.js';
import type { Graph } from '../types.js';
import type { Violation } from '../arch/types.js';

export interface DriftRun {
    algorithm: 'louvain' | 'leiden';
    seed: number;
    /** Cluster label per clustered node, aligned with ClusterGraph.nodes. */
    labels: number[];
}

/** One intended grouping of the repository's files. */
export interface IntendedGrouping {
    id: 'modules' | 'features';
    name: string;
    /** Group names; a group is referenced by its index. */
    names: string[];
    /** Display names for finding texts when they differ from `names` (feature groups: `names` are the ids). */
    labels?: string[];
    /** Group per graph file, -1 = none. */
    fileGroup: number[];
    /** Per group: a shared kernel everybody may use. */
    shared: boolean[];
    /** Part per graph file (modules file entry, e.g. server / client), null = none. Optional. */
    part?: (string | null)[];
    /** Feature group (graph.groups index) per group, where the viewer can show it; -1 = none. */
    viewGroup: number[];
}

export interface DriftOptions {
    minDegree?: number;
    minStable?: number;
    splitShare?: number;
    mixShare?: number;
    minGroupFiles?: number;
    minClusterFiles?: number;
}

export const DRIFT_DEFAULTS: Required<DriftOptions> = { minDegree: 4, minStable: 0.6, splitShare: 0.6, mixShare: 0.15, minGroupFiles: 20, minClusterFiles: 20 };

/** Per graph file, aligned with Graph.files; files outside the clustered graph keep the defaults (-1 / 0). */
export interface FileDrift {
    own: number[];
    /** Weighted dependencies counted for the shares. */
    degree: number[];
    /** -1 when not computed (not clustered, no group or no counted dependency). */
    ownShare: number[];
    best: number[];
    bestShare: number[];
    /** Share of runs whose cluster of the file is dominated by another group; -1 when not clustered or no group. */
    away: number[];
    /** Share of runs whose cluster of the file is dominated by `best`. */
    toward: number[];
    misplaced: number[];
}

export interface PartSpread { part: string; files: number; mainShare: number; effClusters: number }

export interface GroupDrift {
    group: number;
    /** Clustered files of the group. */
    files: number;
    internal: number;
    external: number;
    /** internal / (internal + external); null without dependencies. */
    cohesion: number | null;
    /** Other groups it shares dependencies with. */
    partners: number;
    topPartner: number;
    topPartnerShare: number;
    mainShare: number;
    effClusters: number;
    clusters80: number;
    /** Size-weighted main share over the parts; equals mainShare without parts. */
    partMainShare: number;
    parts: PartSpread[];
    agreement: number;
    splitStable: number;
    misplacedOut: number;
    misplacedIn: number;
    /** Clusters of the reference run holding the group: [cluster, files, share], largest first, at most 6. */
    clusters: [number, number, number][];
}

export interface ClusterDrift {
    cluster: number;
    size: number;
    /** [group, files, share of the cluster], largest first, at most 6; -1 = files in no group. */
    top: [number, number, number][];
    purity: number;
    effGroups: number;
    mixed: number;
    /** Non-kernel groups holding at least mixShare of the cluster's non-kernel files, largest first. */
    mixedGroups: number[];
    sharedShare: number;
    crossWeight: number;
    reappear: number;
    fused: boolean;
}

export type DriftType = 'misplaced' | 'split' | 'fused';

export interface DriftFinding {
    type: DriftType;
    /** 0..1: how strong the disagreement is. */
    badness: number;
    /** 0..1: share of runs in which it holds. */
    stability: number;
    title: string;
    why: string;
    file?: number;
    group?: number;
    target?: number;
    cluster?: { algorithm: DriftRun['algorithm']; cluster: number };
    /** Files of the finding (for highlighting): the file, the group's files in its second cluster, or the cluster's files. Capped at 400. */
    files: number[];
    at: Violation[];
}

export interface GroupingDrift {
    id: IntendedGrouping['id'];
    name: string;
    names: string[];
    shared: boolean[];
    viewGroup: number[];
    files: FileDrift;
    groups: GroupDrift[];
    clusters: { algorithm: DriftRun['algorithm']; referenceSeed: number; stability: number; clusters: ClusterDrift[] }[];
    summary: {
        files: number;
        misplaced: number;
        splitGroups: number;
        fusedClusters: number;
        /** Size-weighted mean agreement of the groups. */
        agreement: number;
        /** Share of the dependency weight between files of different groups (both labelled). */
        crossShare: number;
    };
    findings: DriftFinding[];
}

export interface DriftResult {
    runs: number;
    algorithms: string[];
    options: Required<DriftOptions>;
    /** The grouping the findings come from (developer modules when present). */
    primary: IntendedGrouping['id'];
    /** The algorithm whose seed runs agree most with each other: its reference run gives the cluster findings. */
    reference: DriftRun['algorithm'] | null;
    groupings: GroupingDrift[];
    history: DriftHistory | null;
}

const r3 = (x: number): number => Math.round(x * 1000) / 1000;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const plural = (n: number, one: string, many = one + 's'): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const pct = (x: number): string => `${Math.round(x * 100)}%`;

/** Shannon entropy in bits of the counts. */
function entropyBits(counts: Iterable<number>): number {
    let n = 0;
    const xs = [...counts];
    for (const c of xs) n += c;
    let h = 0;
    for (const c of xs) if (c > 0) h -= (c / n) * Math.log2(c / n);
    return h;
}

/** Spread of a set of nodes over the clusters of one run. */
function spreadOf(nodes: number[], labels: number[]): { main: number; eff: number; k80: number; counts: Map<number, number> } {
    const counts = new Map<number, number>();
    for (const v of nodes) counts.set(labels[v], (counts.get(labels[v]) ?? 0) + 1);
    const sorted = [...counts.values()].sort((a, b) => b - a);
    let cum = 0, k80 = 0;
    for (const c of sorted) { cum += c; k80++; if (cum >= 0.8 * nodes.length) break; }
    return { main: nodes.length ? sorted[0] / nodes.length : 0, eff: 2 ** entropyBits(sorted), k80, counts };
}

interface Prepared {
    n: number;
    nodeFile: number[];
    group: Int32Array;
    /** Adjacency of the clustered graph: [neighbour, weight] per node. */
    adj: [number, number][][];
}

function prepare(cg: ClusterGraph, nodeFile: number[], g: IntendedGrouping): Prepared {
    const n = cg.nodes.length;
    const group = new Int32Array(n);
    for (let v = 0; v < n; v++) group[v] = g.fileGroup[nodeFile[v]];
    const adj: [number, number][][] = Array.from({ length: n }, () => []);
    for (const [u, v, w] of cg.edges) { adj[u].push([v, w]); adj[v].push([u, w]); }
    return { n, nodeFile, group, adj };
}

/** Dominant non-kernel group per cluster of a run (kernel groups only when nothing else is in it); -1 = none. */
function dominant(p: Prepared, labels: number[], shared: boolean[]): Map<number, number> {
    const counts = new Map<number, Map<number, number>>();
    for (let v = 0; v < p.n; v++) {
        const x = p.group[v];
        if (x < 0) continue;
        const c = labels[v];
        const row = counts.get(c) ?? counts.set(c, new Map()).get(c)!;
        row.set(x, (row.get(x) ?? 0) + 1);
    }
    const dom = new Map<number, number>();
    for (const [c, row] of counts) {
        let best = -1, bestN = -1, bestShared = true;
        for (const [x, k] of [...row].sort((a, b) => a[0] - b[0])) {
            const sh = shared[x];
            if ((bestShared && !sh) || (sh === bestShared && k > bestN)) { best = x; bestN = k; bestShared = sh; }
        }
        dom.set(c, best);
    }
    return dom;
}

/** Import edges (with lines) between graph files, indexed for evidence. */
export interface EdgeIndex {
    /** Edges per importing file: [target file, line], sorted by line. */
    out: [number, number][][];
}

export function edgeIndex(graph: Graph): EdgeIndex {
    const index = new Map(graph.files.map((f, i) => [f.id, i]));
    const out: [number, number][][] = graph.files.map(() => []);
    for (const e of graph.edges) {
        const a = index.get(e.from), b = index.get(e.to);
        if (a === undefined || b === undefined || a === b) continue;
        out[a].push([b, e.line]);
    }
    for (const l of out) l.sort((x, y) => x[1] - y[1] || x[0] - y[0]);
    return { out };
}

/** Import lines from files in `from` to files accepted by `to`, sorted by importing file and line; at most `max`. */
function evidence(ei: EdgeIndex, from: number[], to: (f: number) => boolean, max = 6): Violation[] {
    const at: Violation[] = [];
    for (const f of [...from].sort((a, b) => a - b)) {
        for (const [t, line] of ei.out[f]) {
            if (!to(t)) continue;
            at.push({ from: f, to: t, line });
            if (at.length >= max) return at;
        }
    }
    return at;
}

function groupingDrift(graph: Graph, cg: ClusterGraph, nodeFile: number[], runs: DriftRun[], refs: Map<string, number>, g: IntendedGrouping, o: Required<DriftOptions>, ei: EdgeIndex): GroupingDrift {
    const p = prepare(cg, nodeFile, g);
    const NF = graph.files.length;
    const K = g.names.length;
    const R = runs.length;
    const base = shortNames(graph.files.map((f) => f.id));
    const name = (x: number): string => (x >= 0 ? (g.labels ?? g.names)[x] : 'no group');

    // ---------------------------------------------------------------- files
    const files: FileDrift = {
        own: new Array<number>(NF).fill(-1), degree: new Array<number>(NF).fill(0), ownShare: new Array<number>(NF).fill(-1),
        best: new Array<number>(NF).fill(-1), bestShare: new Array<number>(NF).fill(0), away: new Array<number>(NF).fill(-1),
        toward: new Array<number>(NF).fill(0), misplaced: new Array<number>(NF).fill(0),
    };
    const doms = runs.map((r) => dominant(p, r.labels, g.shared));
    for (let v = 0; v < p.n; v++) {
        const f = p.nodeFile[v], own = p.group[v];
        files.own[f] = own;
        if (own < 0) continue;
        const aff = new Map<number, number>();
        let d = 0;
        for (const [u, w] of p.adj[v]) {
            const x = p.group[u];
            if (x < 0 || (x !== own && g.shared[x])) continue;
            aff.set(x, (aff.get(x) ?? 0) + w);
            d += w;
        }
        files.degree[f] = d;
        let best = -1, bestW = 0;
        for (const [x, w] of [...aff].sort((a, b) => a[0] - b[0])) if (x !== own && w > bestW) { best = x; bestW = w; }
        const ownShare = d ? (aff.get(own) ?? 0) / d : -1;
        files.ownShare[f] = d ? r3(ownShare) : -1;
        files.best[f] = best;
        files.bestShare[f] = d ? r3(bestW / d) : 0;
        let away = 0, toward = 0;
        for (let r = 0; r < R; r++) {
            const dm = doms[r].get(runs[r].labels[v]) ?? -1;
            if (dm >= 0 && dm !== own) { away++; if (dm === best) toward++; }
        }
        files.away[f] = R ? r3(away / R) : -1;
        files.toward[f] = R ? r3(toward / R) : 0;
        const bs = d ? bestW / d : 0;
        if (d >= o.minDegree && best >= 0 && bs >= 0.5 && bs > ownShare && R && toward / R >= o.minStable) files.misplaced[f] = 1;
    }

    // ---------------------------------------------------------------- groups
    const members: number[][] = Array.from({ length: K }, () => []);
    for (let v = 0; v < p.n; v++) if (p.group[v] >= 0) members[p.group[v]].push(v);
    const internal = new Float64Array(K), external = new Float64Array(K);
    const partner = Array.from({ length: K }, () => new Map<number, number>());
    let crossW = 0, labelledW = 0;
    for (const [u, v, w] of cg.edges) {
        const a = p.group[u], b = p.group[v];
        if (a >= 0 && a === b) { internal[a] += w; labelledW += w; continue; }
        if (a >= 0) external[a] += w;
        if (b >= 0) external[b] += w;
        if (a >= 0 && b >= 0) {
            crossW += w; labelledW += w;
            partner[a].set(b, (partner[a].get(b) ?? 0) + w);
            partner[b].set(a, (partner[b].get(a) ?? 0) + w);
        }
    }
    const partOf = (v: number): string | null => (g.part ? g.part[p.nodeFile[v]] : null);
    const clusterSize = runs.map((r) => { const m = new Map<number, number>(); for (const l of r.labels) m.set(l, (m.get(l) ?? 0) + 1); return m; });
    const misplacedOut = new Array<number>(K).fill(0), misplacedIn = new Array<number>(K).fill(0);
    for (let f = 0; f < NF; f++) if (files.misplaced[f]) { misplacedOut[files.own[f]]++; misplacedIn[files.best[f]]++; }
    const refAlg = runs.length ? bestAlgorithm(runs, refs) : null;
    const refRun = refAlg ? refs.get(refAlg)! : -1;
    const refLabels = refRun >= 0 ? numberClusters(runs[refRun].labels) : [];

    const groups: GroupDrift[] = members.map((nodes, x) => {
        let main = 0, eff = 0, k80 = 0, partMain = 0, agree = 0, splitRuns = 0;
        const parts = new Map<string, number[]>();
        for (const v of nodes) { const pt = partOf(v) ?? ''; (parts.get(pt) ?? parts.set(pt, []).get(pt)!).push(v); }
        const partList = [...parts].sort((a, b) => b[1].length - a[1].length || cmp(a[0], b[0]));
        const partStats = partList.map(([pt, vs]) => ({ part: pt, files: vs.length, main: 0, eff: 0 }));
        for (let r = 0; r < R; r++) {
            const s = spreadOf(nodes, runs[r].labels);
            main += s.main; eff += s.eff; k80 += s.k80;
            let pm = 0;
            partList.forEach(([, vs], i) => { const ps = spreadOf(vs, runs[r].labels); partStats[i].main += ps.main; partStats[i].eff += ps.eff; pm += ps.main * vs.length; });
            pm = nodes.length ? pm / nodes.length : 0;
            partMain += pm;
            if (pm < o.splitShare) splitRuns++;
            let f1 = 0;
            for (const [c, k] of s.counts) f1 = Math.max(f1, (2 * k) / (nodes.length + clusterSize[r].get(c)!));
            agree += f1;
        }
        const avg = (x: number): number => (R ? r3(x / R) : 0);
        let topPartner = -1, topW = 0;
        for (const [y, w] of [...partner[x]].sort((a, b) => a[0] - b[0])) if (w > topW) { topPartner = y; topW = w; }
        const touching = internal[x] + external[x];
        const refCounts = new Map<number, number>();
        for (const v of nodes) refCounts.set(refLabels[v], (refCounts.get(refLabels[v]) ?? 0) + 1);
        return {
            group: x, files: nodes.length, internal: internal[x], external: external[x], cohesion: touching ? r3(internal[x] / touching) : null,
            partners: partner[x].size, topPartner, topPartnerShare: external[x] ? r3(topW / external[x]) : 0,
            mainShare: avg(main), effClusters: avg(eff), clusters80: avg(k80), partMainShare: avg(partMain),
            parts: partList.length > 1 || (partList.length === 1 && partList[0][0]) ? partStats.map((s) => ({ part: s.part, files: s.files, mainShare: avg(s.main), effClusters: avg(s.eff) })) : [],
            agreement: avg(agree), splitStable: avg(splitRuns), misplacedOut: misplacedOut[x], misplacedIn: misplacedIn[x],
            clusters: refRun >= 0 ? [...refCounts].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, 6).map(([c, k]) => [c, k, r3(k / nodes.length)] as [number, number, number]) : [],
        };
    });

    // ---------------------------------------------------------------- clusters (reference run per algorithm)
    const clusterTables: GroupingDrift['clusters'] = [];
    for (const [alg, ri] of [...refs].sort((a, b) => cmp(a[0], b[0]))) {
        const labels = numberClusters(runs[ri].labels);
        const byCluster = new Map<number, number[]>();
        labels.forEach((c, v) => (byCluster.get(c) ?? byCluster.set(c, []).get(c)!).push(v));
        const others = runs.map((r, i) => (i === ri || r.algorithm !== alg ? null : r.labels)).filter((l): l is number[] => l !== null);
        const otherSize = others.map((l) => { const m = new Map<number, number>(); for (const c of l) m.set(c, (m.get(c) ?? 0) + 1); return m; });
        const cross = new Map<number, number>();
        for (const [u, v, w] of cg.edges) {
            if (labels[u] !== labels[v]) continue;
            const a = p.group[u], b = p.group[v];
            if (a < 0 || b < 0 || a === b || g.shared[a] || g.shared[b]) continue;
            cross.set(labels[u], (cross.get(labels[u]) ?? 0) + w);
        }
        const clusters: ClusterDrift[] = [...byCluster.keys()].sort((a, b) => a - b).map((c) => {
            const nodes = byCluster.get(c)!;
            const comp = new Map<number, number>();
            for (const v of nodes) comp.set(p.group[v], (comp.get(p.group[v]) ?? 0) + 1);
            const sorted = [...comp].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
            const core = sorted.filter(([x]) => x >= 0 && !g.shared[x]);
            const coreN = core.reduce((s, [, k]) => s + k, 0);
            const sharedN = sorted.filter(([x]) => x >= 0 && g.shared[x]).reduce((s, [, k]) => s + k, 0);
            const mixedGroups = core.filter(([, k]) => coreN && k / coreN >= o.mixShare).map(([x]) => x);
            const mixed = mixedGroups.length;
            let reappear = 0;
            others.forEach((l, i) => {
                const inter = new Map<number, number>();
                for (const v of nodes) inter.set(l[v], (inter.get(l[v]) ?? 0) + 1);
                let best = 0;
                for (const [d, k] of inter) best = Math.max(best, k / (nodes.length + otherSize[i].get(d)! - k));
                if (best > 0.5) reappear++;
            });
            const re = others.length ? r3(reappear / others.length) : 1;
            return {
                cluster: c, size: nodes.length, top: sorted.slice(0, 6).map(([x, k]) => [x, k, r3(k / nodes.length)] as [number, number, number]),
                purity: coreN ? r3(core[0][1] / coreN) : 1, effGroups: r3(2 ** entropyBits(core.map(([, k]) => k))), mixed, mixedGroups,
                sharedShare: r3(sharedN / nodes.length), crossWeight: cross.get(c) ?? 0, reappear: re,
                fused: nodes.length >= o.minClusterFiles && mixed >= 2 && re >= o.minStable,
            };
        });
        const stab = stabilityOf(runs, alg);
        clusterTables.push({ algorithm: alg as DriftRun['algorithm'], referenceSeed: runs[ri].seed, stability: stab, clusters });
    }

    // ---------------------------------------------------------------- findings
    const findings: DriftFinding[] = [];
    const inGroup = (x: number) => (t: number): boolean => g.fileGroup[t] === x;
    for (let f = 0; f < NF; f++) {
        if (!files.misplaced[f]) continue;
        const own = files.own[f], best = files.best[f];
        const outAt = evidence(ei, [f], inGroup(best));
        const inFrom: number[] = [];
        for (let v = 0; v < p.n; v++) if (p.group[v] === best) inFrom.push(p.nodeFile[v]);
        const inAt = outAt.length >= 6 ? [] : evidence(ei, inFrom, (t) => t === f, 6 - outAt.length);
        findings.push({
            type: 'misplaced', file: f, group: own, target: best,
            badness: r3((files.bestShare[f] - Math.max(0, files.ownShare[f]))), stability: files.toward[f],
            title: `${base(f)} in ${name(own)} belongs more to ${name(best)}`,
            why: `${pct(files.bestShare[f])} of its dependencies are with ${name(best)}, ${pct(Math.max(0, files.ownShare[f]))} with its own module ${name(own)}; stable in ${Math.round(files.toward[f] * R)} of ${R} runs. Move it to ${name(best)}, or add an API between them`,
            files: [f], at: [...outAt, ...inAt],
        });
    }
    for (const gd of groups) {
        const x = gd.group;
        if (gd.files < o.minGroupFiles || gd.splitStable < o.minStable) continue;
        const nodes = members[x];
        // evidence: in the reference run, the group's files outside its main cluster (of their part) and what binds them there
        const byPart = new Map<string, number[]>();
        for (const v of nodes) { const pt = partOf(v) ?? ''; (byPart.get(pt) ?? byPart.set(pt, []).get(pt)!).push(v); }
        const largest = [...byPart].sort((a, b) => b[1].length - a[1].length || cmp(a[0], b[0]))[0];
        let frag: number[] = [], fragCluster = -1;
        if (refRun >= 0 && largest) {
            const s = spreadOf(largest[1], refLabels);
            const order = [...s.counts].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
            if (order.length > 1) { fragCluster = order[1][0]; frag = largest[1].filter((v) => refLabels[v] === fragCluster); }
        }
        const fragFiles = frag.map((v) => p.nodeFile[v]);
        const clusterFiles = new Set<number>();
        if (fragCluster >= 0) for (let v = 0; v < p.n; v++) if (refLabels[v] === fragCluster) clusterFiles.add(p.nodeFile[v]);
        let at = evidence(ei, fragFiles, (t) => clusterFiles.has(t) && g.fileGroup[t] !== x);
        if (!at.length) at = evidence(ei, fragFiles, (t) => g.fileGroup[t] !== x && !g.shared[g.fileGroup[t]]);
        const partTxt = gd.parts.length > 1 || (gd.parts[0] && gd.parts[0].part)
            ? gd.parts.filter((s) => s.files >= 5).map((s) => `${pct(s.mainShare)} of the ${s.part || 'other'} files`)
            : [`${pct(gd.mainShare)} of them`];
        const partWords = partTxt.length > 1 ? `${partTxt.slice(0, -1).join(', ')} and ${partTxt[partTxt.length - 1]}` : partTxt.join('');
        const fragDom = fragCluster >= 0 ? otherDominant(p, refLabels, fragCluster, x, g) : { own: false, other: '' };
        findings.push({
            type: 'split', group: x, badness: r3(1 - gd.partMainShare), stability: gd.splitStable,
            ...(fragCluster >= 0 && refAlg ? { cluster: { algorithm: refAlg, cluster: fragCluster } } : {}),
            title: `${name(x)} falls apart into ${Math.max(2, Math.round(gd.effClusters))} loosely tied parts`,
            why: `${plural(gd.files, 'file')}; its largest part holds only ${partWords}; stable in ${Math.round(gd.splitStable * R)} of ${R} runs${fragCluster >= 0 ? `; ${plural(frag.length, 'file')} form ${fragDom.own ? 'a part of their own' : 'a separate part'}${fragDom.other ? `${fragDom.own ? ' next to' : ' with'} ${fragDom.other}` : ''}` : ''}`,
            files: fragFiles.slice(0, 400), at,
        });
    }
    const fusedTable = refAlg ? clusterTables.find((t) => t.algorithm === refAlg) : undefined;
    if (fusedTable) {
        const labels = refLabels;
        const sameOthers = runs.filter((r) => r.algorithm === fusedTable.algorithm).length - 1;
        for (const c of fusedTable.clusters) {
            if (!c.fused) continue;
            const [a, b] = c.mixedGroups;
            const inC: number[] = [];
            for (let v = 0; v < p.n; v++) if (labels[v] === c.cluster) inC.push(p.nodeFile[v]);
            const inSet = new Set(inC);
            const aFiles = inC.filter((f) => g.fileGroup[f] === a), bFiles = inC.filter((f) => g.fileGroup[f] === b);
            const ab = evidence(ei, aFiles, (t) => inSet.has(t) && g.fileGroup[t] === b, 3);
            const ba = evidence(ei, bFiles, (t) => inSet.has(t) && g.fileGroup[t] === a, 6 - ab.length);
            const mixNames = c.mixedGroups.map(name);
            const memberNames = c.top.filter(([x]) => x >= 0).slice(0, 4).map(([x]) => name(x));
            const list = (xs: string[]): string => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}` : xs.join(''));
            findings.push({
                type: 'fused', cluster: { algorithm: fusedTable.algorithm, cluster: c.cluster }, group: a, target: b,
                badness: r3(1 - c.purity), stability: c.reappear,
                title: `${list(mixNames.slice(0, 2))} behave as one module`,
                why: `${plural(c.size, 'file')} from ${list(memberNames)} depend on each other more than on their own modules (${plural(c.crossWeight, 'dependency', 'dependencies')} between them); stable in ${Math.round(c.reappear * sameOthers) + 1} of ${sameOthers + 1} runs`,
                files: inC.slice(0, 400), at: [...ab, ...ba],
            });
        }
    }
    findings.sort((x, y) => y.badness * y.stability - x.badness * x.stability || cmp(x.type, y.type) || cmp(x.title, y.title));

    const labelled = groups.reduce((s, gd) => s + gd.files, 0);
    return {
        id: g.id, name: g.name, names: g.names, shared: g.shared, viewGroup: g.viewGroup, files, groups, clusters: clusterTables,
        summary: {
            files: labelled,
            misplaced: files.misplaced.reduce((s, x) => s + x, 0),
            splitGroups: findings.filter((x) => x.type === 'split').length,
            fusedClusters: findings.filter((x) => x.type === 'fused').length,
            agreement: labelled ? r3(groups.reduce((s, gd) => s + gd.agreement * gd.files, 0) / labelled) : 0,
            crossShare: labelledW ? r3(crossW / labelledW) : 0,
        },
        findings,
    };
}

/** Whether group x dominates the cluster, and the largest other non-kernel group in it with its share. */
function otherDominant(p: Prepared, labels: number[], cluster: number, x: number, g: IntendedGrouping): { own: boolean; other: string } {
    const counts = new Map<number, number>();
    let size = 0;
    for (let v = 0; v < p.n; v++) {
        if (labels[v] !== cluster) continue;
        size++;
        const y = p.group[v];
        if (y >= 0 && !g.shared[y]) counts.set(y, (counts.get(y) ?? 0) + 1);
    }
    const sorted = [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    const own = sorted.length > 0 && sorted[0][0] === x;
    const other = sorted.find(([y]) => y !== x);
    return { own, other: other ? `${(g.labels ?? g.names)[other[0]]} (${pct(other[1] / size)})` : '' };
}

/** Mean pairwise cluster match between an algorithm's runs (sameClusterAgreement), 1 with fewer than two runs. */
function stabilityOf(runs: DriftRun[], alg: string): number {
    const own = runs.filter((r) => r.algorithm === alg);
    if (own.length < 2) return 1;
    let s = 0, k = 0;
    for (let i = 0; i < own.length; i++) for (let j = i + 1; j < own.length; j++) { s += sameClusterAgreement(own[i].labels, own[j].labels); k++; }
    return r3(s / k);
}

/** Mean over the clusters of run a (weighted by size) of the best Jaccard match in run b. */
function sameClusterAgreement(a: number[], b: number[]): number {
    const sizeB = new Map<number, number>();
    for (const l of b) sizeB.set(l, (sizeB.get(l) ?? 0) + 1);
    const byA = new Map<number, Map<number, number>>();
    a.forEach((l, v) => { const m = byA.get(l) ?? byA.set(l, new Map()).get(l)!; m.set(b[v], (m.get(b[v]) ?? 0) + 1); });
    let s = 0;
    for (const m of byA.values()) {
        const size = [...m.values()].reduce((x, y) => x + y, 0);
        let best = 0;
        for (const [d, k] of m) best = Math.max(best, k / (size + sizeB.get(d)! - k));
        s += best * size;
    }
    return a.length ? s / a.length : 1;
}

/** The algorithm whose runs agree most with each other (Jaccard match), ties by name. */
function bestAlgorithm(runs: DriftRun[], refs: Map<string, number>): DriftRun['algorithm'] {
    let best: string | null = null, bestS = -1;
    for (const alg of [...refs.keys()].sort(cmp)) { const s = stabilityOf(runs, alg); if (s > bestS) { best = alg; bestS = s; } }
    return best as DriftRun['algorithm'];
}

export interface DriftInputs {
    cg: ClusterGraph;
    /** Graph file index per clustered node. */
    nodeFile: number[];
    runs: DriftRun[];
    /** Reference run index (into runs) per algorithm. */
    refs: Map<string, number>;
    groupings: IntendedGrouping[];
    options?: DriftOptions;
    baseline?: DriftSnapshot | null;
}

export function computeDrift(graph: Graph, inp: DriftInputs): DriftResult {
    const o = { ...DRIFT_DEFAULTS, ...(inp.options ?? {}) };
    const ei = edgeIndex(graph);
    const groupings = inp.groupings.map((g) => groupingDrift(graph, inp.cg, inp.nodeFile, inp.runs, inp.refs, g, o, ei));
    const primary = groupings.some((g) => g.id === 'modules') ? 'modules' : 'features';
    const result: DriftResult = {
        runs: inp.runs.length, algorithms: [...new Set(inp.runs.map((r) => r.algorithm))].sort(cmp), options: o, primary,
        reference: inp.runs.length ? bestAlgorithm(inp.runs, inp.refs) : null, groupings, history: null,
    };
    if (inp.baseline) result.history = compareSnapshot(graph, result, inp.baseline);
    return result;
}

/** The intended groupings of a graph: developer modules (when declared) and feature groups. */
export function intendedGroupings(graph: Graph, sharedNames: string[] = []): IntendedGrouping[] {
    const shared = new Set(sharedNames);
    const out: IntendedGrouping[] = [];
    const fgIndex = new Map(graph.groups.map((g, i) => [g.id, i]));
    const fileFg = graph.files.map(() => -1);
    const fileIndex = new Map(graph.files.map((f, i) => [f.id, i]));
    graph.groups.forEach((g, gi) => { for (const id of g.files) { const i = fileIndex.get(id); if (i !== undefined) fileFg[i] = gi; } });
    graph.files.forEach((f, i) => { if (fileFg[i] < 0 && f.group !== undefined) fileFg[i] = fgIndex.get(f.group) ?? -1; });
    const part = graph.modules?.part;
    if (graph.modules) {
        const m = graph.modules;
        const idx = new Map(m.modules.map((n, i) => [n, i]));
        const fileGroup = m.assignment.map((a) => (a === null ? -1 : idx.get(a)!));
        // the feature group holding most of each module's files, for showing it on the graph
        const votes = m.modules.map(() => new Map<number, number>());
        fileGroup.forEach((x, f) => { if (x >= 0 && fileFg[f] >= 0) votes[x].set(fileFg[f], (votes[x].get(fileFg[f]) ?? 0) + 1); });
        const viewGroup = votes.map((v) => { const s = [...v].sort((a, b) => b[1] - a[1] || a[0] - b[0]); return s.length ? s[0][0] : -1; });
        out.push({ id: 'modules', name: 'Developer modules', names: m.modules, fileGroup, shared: m.modules.map((n) => shared.has(n)), ...(part ? { part } : {}), viewGroup });
    }
    out.push({
        id: 'features', name: 'Feature groups', names: graph.groups.map((g) => g.id), labels: graph.groups.map((g) => g.name), fileGroup: fileFg,
        shared: graph.groups.map((g) => shared.has(g.id)), ...(part ? { part } : {}), viewGroup: graph.groups.map((_, i) => i),
    });
    return out;
}

// -------------------------------------------------------------------- drift over time

/** What a build keeps of its drift to be compared with a later build (`drift.json`). */
export interface DriftSnapshot {
    commit: string | null;
    date: string | null;
    grouping: IntendedGrouping['id'];
    groups: { name: string; files: number; mainShare: number; partMainShare: number; effClusters: number; cohesion: number | null; agreement: number; misplacedOut: number }[];
    /** Clustered files with a group in the primary grouping, and which of them were misplaced. */
    files: string[];
    misplaced: string[];
}

export function driftSnapshot(graph: Graph, d: DriftResult, date: string | null): DriftSnapshot {
    const g = d.groupings.find((x) => x.id === d.primary)!;
    const files: string[] = [], misplaced: string[] = [];
    graph.files.forEach((f, i) => { if (g.files.own[i] >= 0 && g.files.away[i] >= 0) { files.push(f.id); if (g.files.misplaced[i]) misplaced.push(f.id); } });
    return {
        commit: graph.repo.commit, date, grouping: g.id,
        groups: g.groups.map((x) => ({ name: g.names[x.group], files: x.files, mainShare: x.mainShare, partMainShare: x.partMainShare, effClusters: x.effClusters, cohesion: x.cohesion, agreement: x.agreement, misplacedOut: x.misplacedOut })),
        files, misplaced,
    };
}

export interface DriftHistory {
    baseline: { commit: string | null; date: string | null };
    grouping: IntendedGrouping['id'];
    /** Per group of the current primary grouping that existed then: values then and now. */
    groups: { group: number; filesThen: number; filesNow: number; partMainThen: number; partMainNow: number; effThen: number; effNow: number; agreementThen: number; agreementNow: number; misplacedThen: number; misplacedNow: number }[];
    /** Groups that did not exist then. */
    newGroups: number[];
    /** Files misplaced now that existed then (with a group) and were not misplaced then. */
    newMisplaced: number[];
    /** Misplaced now, and new since the baseline. */
    misplacedNewFiles: number;
    /** Misplaced then and still misplaced now. */
    stillMisplaced: number;
    /** Misplaced then, present now and no longer misplaced. */
    resolved: number;
}

export function compareSnapshot(graph: Graph, d: DriftResult, then: DriftSnapshot): DriftHistory {
    const g = d.groupings.find((x) => x.id === then.grouping) ?? d.groupings.find((x) => x.id === d.primary)!;
    const before = new Map(then.groups.map((x) => [x.name, x]));
    const groups: DriftHistory['groups'] = [];
    const newGroups: number[] = [];
    for (const x of g.groups) {
        const b = before.get(g.names[x.group]);
        if (!b) { if (x.files) newGroups.push(x.group); continue; }
        groups.push({
            group: x.group, filesThen: b.files, filesNow: x.files, partMainThen: b.partMainShare, partMainNow: x.partMainShare,
            effThen: b.effClusters, effNow: x.effClusters, agreementThen: b.agreement, agreementNow: x.agreement, misplacedThen: b.misplacedOut, misplacedNow: x.misplacedOut,
        });
    }
    const filesThen = new Set(then.files), misThen = new Set(then.misplaced);
    const newMisplaced: number[] = [];
    let misplacedNewFiles = 0, still = 0, resolved = 0;
    const index = new Map(graph.files.map((f, i) => [f.id, i]));
    graph.files.forEach((f, i) => {
        if (!g.files.misplaced[i]) return;
        if (misThen.has(f.id)) still++;
        else if (filesThen.has(f.id)) newMisplaced.push(i);
        else misplacedNewFiles++;
    });
    for (const p of misThen) { const i = index.get(p); if (i !== undefined && g.files.away[i] >= 0 && !g.files.misplaced[i]) resolved++; }
    return { baseline: { commit: then.commit, date: then.date }, grouping: g.id, groups, newGroups, newMisplaced, misplacedNewFiles, stillMisplaced: still, resolved };
}
