/**
 * Comparing groupings of the same nodes: NMI, ARI, modularity, seed-to-seed stability and composition.
 *
 * A labelling is an array with one label per node (node i has label `labels[i]`). Nothing here depends on the
 * clustering libraries, so the same definitions apply to the feature groups and to every derived grouping.
 *
 * - NMI: normalised mutual information with arithmetic-mean normalisation (scikit-learn's default),
 *   I(U, V) / ((H(U) + H(V)) / 2), natural logarithms. 1 for identical groupings up to renaming, 0 for independent
 *   ones; two single-group labellings give 1.
 * - ARI: adjusted Rand index (Hubert and Arabie), pair-counting agreement corrected for chance. 1 for identical
 *   groupings, about 0 for independent ones, negative when worse than chance.
 * - Modularity: for an undirected weighted graph with edge total m (a self-loop counted once) and degrees k (a
 *   self-loop counted twice), Q = sum over groups c of L_c / m - (K_c / 2m)^2, with L_c the weight inside c and K_c
 *   its degree sum (resolution 1; networkx's definition).
 */

export type Label = string | number;
/** Undirected weighted edge between node indexes. */
export type WEdge = [u: number, v: number, w: number];

export interface Spread {
    mean: number;
    min: number;
    max: number;
}

export const DIGITS = 4;
export const round = (x: number, digits = DIGITS): number => {
    const f = 10 ** digits;
    const r = Math.round(x * f) / f;
    return Object.is(r, -0) ? 0 : r;
};

function check(a: readonly Label[], b: readonly Label[]): void {
    if (a.length !== b.length) throw new Error(`labellings differ in length: ${a.length} != ${b.length}`);
}

function counts(xs: readonly Label[]): Map<Label, number> {
    const m = new Map<Label, number>();
    for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
    return m;
}

/** Contingency table: label of a -> label of b -> count. */
function joint(a: readonly Label[], b: readonly Label[]): Map<Label, Map<Label, number>> {
    const m = new Map<Label, Map<Label, number>>();
    for (let i = 0; i < a.length; i++) {
        const row = m.get(a[i]) ?? m.set(a[i], new Map()).get(a[i])!;
        row.set(b[i], (row.get(b[i]) ?? 0) + 1);
    }
    return m;
}

function entropy(c: Map<Label, number>, n: number): number {
    let h = 0;
    for (const k of c.values()) if (k) h -= (k / n) * Math.log(k / n);
    return h;
}

export function nmi(a: readonly Label[], b: readonly Label[]): number {
    check(a, b);
    const n = a.length;
    if (n === 0) return 1;
    const ca = counts(a), cb = counts(b);
    if (ca.size === 1 && cb.size === 1) return 1;
    let mutual = 0;
    for (const [i, row] of joint(a, b)) for (const [j, nij] of row) mutual += (nij / n) * Math.log((n * nij) / (ca.get(i)! * cb.get(j)!));
    const norm = (entropy(ca, n) + entropy(cb, n)) / 2;
    if (norm <= 0) return 1;
    return Math.min(1, Math.max(0, mutual / norm));
}

const pairs = (k: number): number => (k * (k - 1)) / 2;

export function ari(a: readonly Label[], b: readonly Label[]): number {
    check(a, b);
    const n = a.length;
    if (n < 2) return 1;
    let index = 0;
    for (const row of joint(a, b).values()) for (const nij of row.values()) index += pairs(nij);
    let sumA = 0, sumB = 0;
    for (const k of counts(a).values()) sumA += pairs(k);
    for (const k of counts(b).values()) sumB += pairs(k);
    const expected = (sumA * sumB) / pairs(n);
    const maximum = (sumA + sumB) / 2;
    if (maximum === expected) return 1; // both trivial (one group, or all singletons) in the same way
    return (index - expected) / (maximum - expected);
}

export function modularity(n: number, edges: readonly WEdge[], labels: readonly Label[]): number {
    if (labels.length !== n) throw new Error(`expected ${n} labels, got ${labels.length}`);
    let m = 0;
    for (const [, , w] of edges) m += w;
    if (m <= 0) return 0;
    const inside = new Map<Label, number>();
    const degree = new Map<Label, number>();
    for (const [u, v, w] of edges) {
        const lu = labels[u], lv = labels[v];
        degree.set(lu, (degree.get(lu) ?? 0) + w);
        degree.set(lv, (degree.get(lv) ?? 0) + w);
        if (lu === lv) inside.set(lu, (inside.get(lu) ?? 0) + w);
    }
    let q = 0;
    for (const [c, k] of degree) q += (inside.get(c) ?? 0) / m - (k / (2 * m)) ** 2;
    return q;
}

/** Mean, minimum and maximum, rounded; null when empty. */
export function spread(values: readonly number[]): Spread | null {
    if (!values.length) return null;
    return { mean: round(values.reduce((s, x) => s + x, 0) / values.length), min: round(Math.min(...values)), max: round(Math.max(...values)) };
}

export interface Stability {
    pairs: number;
    ari: Spread;
    nmi: Spread;
}

/** Pairwise ARI and NMI between labellings (one per seed); null with fewer than two. */
export function stability(labellings: readonly (readonly Label[])[]): Stability | null {
    if (labellings.length < 2) return null;
    const a: number[] = [], b: number[] = [];
    for (let i = 0; i < labellings.length; i++) {
        for (let j = i + 1; j < labellings.length; j++) {
            a.push(ari(labellings[i], labellings[j]));
            b.push(nmi(labellings[i], labellings[j]));
        }
    }
    return { pairs: a.length, ari: spread(a)!, nmi: spread(b)! };
}

/** Relabels as 1, 2, ... by group size (largest first), ties by the group's first node. */
export function numberClusters(labels: readonly Label[]): number[] {
    const first = new Map<Label, number>();
    labels.forEach((l, i) => { if (!first.has(l)) first.set(l, i); });
    const size = counts(labels);
    const order = [...size.keys()].sort((x, y) => size.get(y)! - size.get(x)! || first.get(x)! - first.get(y)!);
    const num = new Map(order.map((l, k) => [l, k + 1]));
    return labels.map((l) => num.get(l)!);
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export interface ClusterParts {
    cluster: number;
    size: number;
    /** Share of the cluster held by its largest group (unassigned files excluded from the numerator). */
    purity: number;
    /** [group id, nodes, share of the cluster], largest first, then by id. */
    groups: [string, number, number][];
}

export interface GroupParts {
    group: string;
    size: number;
    /** [cluster, nodes, share of the group], largest first, then by cluster number. */
    clusters: [number, number, number][];
}

/**
 * Both directions of the contingency table between numbered clusters and group ids. A group of `null` (a file in no
 * group) is listed under `unassignedId` in the cluster entries and gets no group entry of its own.
 */
export function composition(clusters: readonly number[], groups: readonly (string | null)[], unassignedId = '(unassigned)'): { byCluster: ClusterParts[]; byGroup: GroupParts[] } {
    check(clusters, groups.map((g) => g ?? unassignedId));
    const cells = new Map<number, Map<string, number>>();
    const groupCells = new Map<string, Map<number, number>>();
    clusters.forEach((c, i) => {
        const g = groups[i] ?? unassignedId;
        const row = cells.get(c) ?? cells.set(c, new Map()).get(c)!;
        row.set(g, (row.get(g) ?? 0) + 1);
        if (groups[i] !== null) {
            const col = groupCells.get(g) ?? groupCells.set(g, new Map()).get(g)!;
            col.set(c, (col.get(c) ?? 0) + 1);
        }
    });
    const byCluster = [...cells.keys()].sort((a, b) => a - b).map((c) => {
        const row = cells.get(c)!;
        const size = [...row.values()].reduce((s, x) => s + x, 0);
        const parts = [...row].sort((x, y) => y[1] - x[1] || cmp(x[0], y[0]));
        const largest = parts.find(([g]) => g !== unassignedId)?.[1] ?? 0;
        return { cluster: c, size, purity: round(largest / size), groups: parts.map(([g, k]) => [g, k, round(k / size)] as [string, number, number]) };
    });
    const byGroup = [...groupCells].map(([g, col]) => ({ g, col, size: [...col.values()].reduce((s, x) => s + x, 0) }))
        .sort((x, y) => y.size - x.size || cmp(x.g, y.g))
        .map(({ g, col, size }) => ({
            group: g, size,
            clusters: [...col].sort((x, y) => y[1] - x[1] || x[0] - y[0]).map(([c, k]) => [c, k, round(k / size)] as [number, number, number]),
        }));
    return { byCluster, byGroup };
}
