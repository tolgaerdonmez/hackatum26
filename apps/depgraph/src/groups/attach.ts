/**
 * Import-graph signal: places the files the directory step left over.
 *
 * Leftover files are clustered with Louvain on the undirected leftover-only subgraph (sorted insertion, seeded rng,
 * so the result is deterministic). Then, in rounds until nothing changes, first every leftover cluster and then every
 * single leftover file is attached to the group it is clearly most connected to. Affinity to group G counts edges
 * from G into the entity (G uses it) at weight 1 and edges from the entity into G at weight 1, or GENERIC_OUT_WEIGHT
 * when G is infrastructure (everything imports `core`; importing it says little about where a file belongs).
 * "Clear" means the best group has >= MIN_SHARE (tunable: `State.tuned`) of the entity's affinity to all groups plus its edges to other
 * unplaced files, and >= MIN_AFFINITY, or is the only thing the entity is connected to at all. Assignments within a round are applied together (order-independent).
 * Files of a workspace package (`packageOf`) and of a standalone feature root join only groups that already hold files of
 * that package or root (RootGuard).
 * Clusters that stay unattached are merged by anchor (package, else feature root, else dominant directory) and become
 * groups of their own when they reach minCluster files; a package anchor names the group after the package
 * (`packageLabel`). Everything else stays unassigned.
 */
import { UndirectedGraph } from 'graphology';
import louvainModule from 'graphology-communities-louvain';
import type { Edge, FileNode } from '../types.js';
import { cmp, mulberry32, nameKey, packageLabel, packageOf, parentDir, slug, topCounts, uniqueId, type State, type Tuned } from './util.js';

export const GENERIC_OUT_WEIGHT = 0.25;
export const MIN_SHARE = 0.6;
export const MIN_AFFINITY = 2;
export const LOUVAIN_SEED = 24;
const MAX_ROUNDS = 25;

// The package is CommonJS with an ESM-style `export default` in its typings; under NodeNext the default import is the
// whole module object for the type checker but the function itself at runtime. Accept both.
const louvain = ((louvainModule as unknown as { default?: unknown }).default ?? louvainModule) as typeof louvainModule.default;

interface Adj {
    out: Map<string, Map<string, number>>;
    inc: Map<string, Map<string, number>>;
}

function buildAdj(edges: Edge[]): Adj {
    const out = new Map<string, Map<string, number>>();
    const inc = new Map<string, Map<string, number>>();
    const add = (m: Map<string, Map<string, number>>, a: string, b: string) => {
        const x = m.get(a) ?? m.set(a, new Map()).get(a)!;
        x.set(b, (x.get(b) ?? 0) + 1);
    };
    for (const e of edges) {
        if (e.from === e.to) continue;
        add(out, e.from, e.to);
        add(inc, e.to, e.from);
    }
    return { out, inc };
}

interface Decision {
    group: string;
    aff: number;
    total: number;
}

/** Best group for a set of leftover files, or undefined when the connection is not clear. `allowed` limits the candidate groups. */
function decide(members: string[], adj: Adj, state: State, allowed?: Set<string>): Decision | undefined {
    const inside = new Set(members);
    const aff = new Map<string, number>();
    let other = 0; // weight to leftover files outside the entity
    for (const f of members) {
        for (const [t, w] of adj.out.get(f) ?? []) {
            if (inside.has(t)) continue;
            const g = state.assign.get(t);
            if (g === undefined) { other += w; continue; }
            aff.set(g, (aff.get(g) ?? 0) + w * (state.drafts.get(g)!.generic ? GENERIC_OUT_WEIGHT : 1));
        }
        for (const [s, w] of adj.inc.get(f) ?? []) {
            if (inside.has(s)) continue;
            const g = state.assign.get(s);
            if (g === undefined) { other += w; continue; }
            aff.set(g, (aff.get(g) ?? 0) + w);
        }
    }
    if (allowed) for (const g of [...aff.keys()]) if (!allowed.has(g)) { other += aff.get(g)!; aff.delete(g); }
    if (!aff.size) return undefined;
    const ranked = [...aff].sort((a, b) => b[1] - a[1] || cmp(a[0], b[0]));
    const total = ranked.reduce((s, [, w]) => s + w, 0);
    const [group, best] = ranked[0];
    // Edges to other unplaced files count against clarity: a barrel file tied to its own leftover package must not be
    // pulled into the one group that happens to import it; it waits until its package is placed.
    const clear = best >= state.tuned.minShare * (total + other) && (best >= state.tuned.minAffinity || (ranked.length === 1 && other === 0));
    return clear ? { group, aff: best, total } : undefined;
}

/** Louvain clusters of the leftover-only subgraph, as sorted member lists (sorted by first member). */
function clusterLeftovers(leftovers: string[], adj: Adj): string[][] {
    const set = new Set(leftovers);
    const g = new UndirectedGraph({ multi: false, allowSelfLoops: false });
    const weights = new Map<string, number>();
    for (const f of leftovers) {
        for (const [t, w] of adj.out.get(f) ?? []) {
            if (!set.has(t)) continue;
            const key = f < t ? `${f}\0${t}` : `${t}\0${f}`;
            weights.set(key, (weights.get(key) ?? 0) + w);
        }
    }
    if (!weights.size) return [];
    const keys = [...weights.keys()].sort(cmp);
    const nodes = [...new Set(keys.flatMap((k) => k.split('\0')))].sort(cmp);
    for (const n of nodes) g.addNode(n);
    for (const k of keys) {
        const [a, b] = k.split('\0');
        g.addEdge(a, b, { weight: weights.get(k)! });
    }
    const comm = louvain(g, { rng: mulberry32(LOUVAIN_SEED), getEdgeWeight: 'weight', resolution: 1 });
    const byComm = new Map<number, string[]>();
    for (const n of nodes) (byComm.get(comm[n]) ?? byComm.set(comm[n], []).get(comm[n])!).push(n);
    return [...byComm.values()].map((m) => m.sort(cmp)).sort((a, b) => cmp(a[0], b[0]));
}

/** Deepest directory holding at least `minShare` (default half) of `files`. */
function dominantDir(files: string[], minShare = 0.5): { dir: string; share: number } {
    const counts = new Map<string, number>();
    for (const f of files) for (let d = parentDir(f); ; d = parentDir(d)) {
        counts.set(d, (counts.get(d) ?? 0) + 1);
        if (!d) break;
    }
    let best = '';
    for (const [d, n] of counts) {
        if (n < minShare * files.length) continue;
        const depth = d ? d.split('/').length : 0;
        const bestDepth = best ? best.split('/').length : 0;
        if (depth > bestDepth || (depth === bestDepth && cmp(d, best) < 0)) best = d;
    }
    return { dir: best, share: counts.get(best)! / files.length };
}

interface Attached {
    files: string[];
    viaCluster: number;
    clusters: number;
}

/**
 * Files of a workspace package, and files under a standalone feature root (one no directory group reached: a separate
 * package such as a UI library without a manifest), join only groups that already hold files of that package or root, so
 * a library's components are never filed under the app feature that uses them most. `standaloneOf` gives a file's
 * scope: `pkg:<package root>` or `root:<feature root>`, if any.
 */
interface RootGuard {
    standaloneOf: (f: string) => string | undefined;
}

/** Per standalone root, the groups holding files of it; computed at the start of each pass. */
function groupsByRoot(guard: RootGuard, state: State): Map<string, Set<string>> {
    const out = new Map<string, Set<string>>();
    for (const [f, g] of state.assign) {
        const r = guard.standaloneOf(f);
        if (r !== undefined) (out.get(r) ?? out.set(r, new Set()).get(r)!).add(g);
    }
    return out;
}

/** Groups the members may join: those holding files of the members' scope; undefined (any group) without a scope. */
function allowedFor(members: string[], guard: RootGuard, under: Map<string, Set<string>>): Set<string> | undefined {
    const root = guard.standaloneOf(members[0]);
    if (root === undefined || members.some((f) => guard.standaloneOf(f) !== root)) return undefined;
    return under.get(root) ?? new Set();
}

function runRounds(clusters: string[][], adj: Adj, state: State, log: Map<string, Attached>, guard: RootGuard): void {
    const note = (g: string, files: string[], cluster: boolean) => {
        const a = log.get(g) ?? log.set(g, { files: [], viaCluster: 0, clusters: 0 }).get(g)!;
        a.files.push(...files);
        if (cluster) { a.viaCluster += files.length; a.clusters++; }
    };
    for (let round = 0; round < MAX_ROUNDS; round++) {
        let changed = false;
        // Cluster pass: what remains of each cluster, decided on the state at the start of the pass.
        const clusterMoves: [string, string[]][] = [];
        let under = groupsByRoot(guard, state);
        for (const c of clusters) {
            // A cluster that spans scopes (an app's files and the library they use) is decided per scope, so the
            // library's part cannot ride along into an app group.
            const byScope = new Map<string, string[]>();
            for (const f of c) {
                if (state.assign.has(f)) continue;
                const k = guard.standaloneOf(f) ?? '';
                (byScope.get(k) ?? byScope.set(k, []).get(k)!).push(f);
            }
            for (const k of [...byScope.keys()].sort(cmp)) {
                const rest = byScope.get(k)!;
                if (rest.length < 2) continue;
                const d = decide(rest, adj, state, allowedFor(rest, guard, under));
                if (d) clusterMoves.push([d.group, rest]);
            }
        }
        for (const [g, fs] of clusterMoves) {
            for (const f of fs) state.assign.set(f, g);
            note(g, fs, true);
            changed = true;
        }
        // File pass.
        const fileMoves: [string, string][] = [];
        under = groupsByRoot(guard, state);
        for (const f of new Set([...adj.out.keys(), ...adj.inc.keys()])) {
            if (state.assign.has(f)) continue;
            const d = decide([f], adj, state, allowedFor([f], guard, under));
            if (d) fileMoves.push([d.group, f]);
        }
        fileMoves.sort((a, b) => cmp(a[1], b[1]));
        for (const [g, f] of fileMoves) {
            state.assign.set(f, g);
            note(g, [f], false);
            changed = true;
        }
        if (!changed) return;
    }
}

/** `pkgRoots` are the package roots (`packageRoots` in buckets.ts). */
export function attachLeftovers(files: FileNode[], edges: Edge[], state: State, roots: string[], pkgRoots: ReadonlySet<string> = new Set()): void {
    const adj = buildAdj(edges);
    const leftovers = files.map((f) => f.id).filter((id) => !state.assign.has(id));
    const clusters = clusterLeftovers(leftovers, adj);
    const log = new Map<string, Attached>();
    const rootsByLength = [...roots].sort((a, b) => b.length - a.length || cmp(a, b));
    const rootOf = (f: string): string | undefined => rootsByLength.find((r) => r === '' || f.startsWith(`${r}/`));
    const reached = new Set<string>();
    for (const f of state.assign.keys()) { const r = rootOf(f); if (r !== undefined) reached.add(r); }
    const standalone = new Set(roots.filter((r) => r !== '' && !reached.has(r)));
    const guard: RootGuard = {
        standaloneOf: (f) => {
            const p = packageOf(f, pkgRoots);
            if (p !== undefined) return `pkg:${p}`;
            const r = rootOf(f);
            return r !== undefined && standalone.has(r) ? `root:${r}` : undefined;
        },
    };
    runRounds(clusters, adj, state, log, guard);

    // Unattached clusters become groups of their own, merged by anchor: their package, else their feature root, else
    // their dominant directory. Louvain tends to split one leftover package (a UI kit) into several clusters; merging by
    // anchor keeps it one group. A cluster can also span packages or feature roots (a client's root router and the UI kit
    // it imports), so it is first split by package, else feature root: a group made from leftovers never mixes them.
    const minCluster = Math.max(8, Math.round(files.length * 0.0005));
    type Kind = 'package' | 'root' | 'dir';
    const byAnchor = new Map<string, { files: string[]; clusters: number; kind: Kind }>();
    for (const c of clusters) {
        const parts = new Map<string, { anchor: string | undefined; kind: Kind; files: string[] }>();
        for (const f of c) {
            if (state.assign.has(f)) continue;
            const pkg = packageOf(f, pkgRoots);
            const root = pkg === undefined ? rootOf(f) : undefined;
            const kind: Kind = pkg !== undefined ? 'package' : root !== undefined ? 'root' : 'dir';
            const key = pkg !== undefined ? `pkg:${pkg}` : root !== undefined ? `root:${root}` : '\0';
            (parts.get(key) ?? parts.set(key, { anchor: pkg ?? root, kind, files: [] }).get(key)!).files.push(f);
        }
        for (const key of [...parts.keys()].sort(cmp)) {
            const { anchor: a0, kind, files: rest } = parts.get(key)!;
            if (rest.length < 2) continue;
            const anchor = a0 ?? dominantDir(rest).dir;
            const mapKey = `${kind}:${anchor}`;
            const a = byAnchor.get(mapKey) ?? byAnchor.set(mapKey, { files: [], clusters: 0, kind }).get(mapKey)!;
            a.files.push(...rest);
            a.clusters++;
        }
    }
    let made = false;
    const anchorText: Record<Kind, string> = {
        package: 'the workspace package the group is named after',
        root: 'a feature root whose subdirectory names matched no group',
        dir: 'the deepest directory holding at least half of each community',
    };
    for (const mapKey of [...byAnchor.keys()].sort(cmp)) {
        const a = byAnchor.get(mapKey)!;
        const anchor = mapKey.slice(a.kind.length + 1);
        if (a.files.length < minCluster) continue;
        const set = new Set(a.files);
        let internal = 0;
        for (const f of a.files) for (const [t, w] of adj.out.get(f) ?? []) if (set.has(t)) internal += w;
        const under = a.files.filter((f) => !anchor || f.startsWith(`${anchor}/`)).length;
        const name = a.kind === 'package' ? packageGroupName(anchor, a.files, state.tuned) : meaningfulName(anchor, state.tuned);
        const id = uniqueId(slug(name), state.drafts);
        state.drafts.set(id, {
            id,
            // a package name keeps its spelling (`editor/apksig`); a folder name is shown as its id, as before
            name: a.kind === 'package' && id === slug(name) ? name : id,
            source: 'inferred',
            generic: false,
            evidence: [
                `import-graph cluster: ${a.clusters} Louvain communit${a.clusters > 1 ? 'ies' : 'y'} of leftover files (seed ${LOUVAIN_SEED}, resolution 1), ${a.files.length} files with ${internal} internal edges, not clearly attached to any directory group`,
                `${under} of ${a.files.length} files are under ${anchor || '.'}/ (${anchorText[a.kind]})`,
                `directories: ${topCounts(countDirs(a.files), 6)}`,
            ],
        });
        for (const f of a.files) state.assign.set(f, id);
        made = true;
    }
    if (made) runRounds(clusters, adj, state, log, guard);

    for (const g of [...log.keys()].sort(cmp)) {
        const a = log.get(g)!;
        state.drafts.get(g)!.evidence.push(
            `import-graph attachment: ${a.files.length} leftover file(s) placed here because >= ${+(state.tuned.minShare * 100).toFixed(4)}% of their import edges (to groups or other unplaced files) point to or from this group` +
                (a.clusters ? ` (${a.viaCluster} of them as ${a.clusters} Louvain cluster(s))` : ''),
            `attached from: ${topCounts(countDirs(a.files), 6)}`,
        );
    }
}

/** Share of a package cluster's files one subdirectory must hold to name the group (`editor/apksig`). */
export const PACKAGE_SUBDIR_SHARE = 0.9;

/**
 * Name of a leftover group anchored in a package: the package (`packageLabel`), followed by the last meaningful folder
 * below it when one subdirectory holds >= PACKAGE_SUBDIR_SHARE of the files (a library vendored into an Android module
 * becomes `editor/apksig`, not just `editor`).
 */
function packageGroupName(pkg: string, files: string[], tuned: Tuned): string {
    const label = packageLabel(pkg, tuned.generic);
    const { dir } = dominantDir(files, PACKAGE_SUBDIR_SHARE);
    if (!dir.startsWith(`${pkg}/`)) return label;
    const segs = dir.slice(pkg.length + 1).split('/');
    for (let i = segs.length - 1; i >= 0; i--) {
        const k = nameKey(segs[i]);
        if (!tuned.generic.has(k) && !tuned.structural.has(k)) return k === nameKey(label) ? label : `${label}/${segs[i]}`;
    }
    return label;
}

/** Last path segment that is not a generic or structural container name (`packages/ui-kit/src/components` -> `ui-kit`). */
function meaningfulName(dir: string, tuned: Tuned): string {
    const segs = dir ? dir.split('/') : [];
    for (let i = segs.length - 1; i >= 0; i--) if (!tuned.generic.has(nameKey(segs[i])) && !tuned.structural.has(nameKey(segs[i]))) return segs[i];
    return segs[segs.length - 1] ?? 'root';
}

function countDirs(files: string[]): Map<string, number> {
    const m = new Map<string, number>();
    for (const f of files) m.set(`${parentDir(f)}/`, (m.get(`${parentDir(f)}/`) ?? 0) + 1);
    return m;
}
