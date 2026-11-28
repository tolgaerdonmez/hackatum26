/**
 * Change coupling over commit windows and change ripple: a research layer on top of history.ts.
 *
 * history.ts counts per-commit co-change between production files (the baseline). This module groups the same
 * commits into windows (consecutive commits, per-author sessions, pull requests), computes association statistics
 * (support, confidence, lift, Jaccard) for files and modules per windowing, and a directed "ripple": which files
 * tend to change in the commits that follow a change to a file, beyond what their base rate predicts. Ripple
 * strengths are propagated until the scores stabilise (a Katz-style linear cascade, and a bounded probabilistic
 * cascade that always converges), and top-k overlap and rank-biased overlap compare the rankings of several
 * parameter sets. Tests are an own kind of file, so test-to-production and test-to-test co-change can be read
 * apart from production-only coupling. Everything here is pure and deterministic given the commits.
 */
import type { Graph } from '../types.js';
import { COUPLING_SKIP, type Commit } from './history.js';
import { CODE_LANGS } from './metrics.js';

export type FileKind = 'prod' | 'test';
/** prod: production code only (commit size counted over production files); all: production and test code. */
export type Scope = 'prod' | 'all';

/** How commits are grouped into windows (transactions). */
export type Windowing =
    | { kind: 'commit' }
    /** Commits that name the same pull request, "(#123)" at the end of the subject; others stand alone. */
    | { kind: 'pr' }
    /** Tumbling windows of size consecutive commits (chronological); the first window has offset commits when offset > 0. */
    | { kind: 'consecutive'; size: number; offset?: number }
    /** Per author: consecutive commits of the same author with at most gapHours between them. */
    | { kind: 'session'; gapHours: number };

export interface PreparedCommit {
    hash?: string;
    /** Eligible files before the incidental filter, when the commit was large and filtered. */
    before?: number;
    subject?: string;
    author: string;
    time: number;
    /** Eligible file indices (graph.files), sorted, unique. */
    files: number[];
}

export interface Prepared {
    /** Oldest first. */
    commits: PreparedCommit[];
    /** Per graph file: prod, test, or null when not eligible (not code, translations, generated folders). */
    kind: (FileKind | null)[];
    /** Commits with no eligible file in scope. */
    empty: number;
    /** Commits left out for touching more than maxCommitFiles eligible files (after the filter, if any). */
    large: number;
    /** Large commits kept: by the incidental filter (core small enough) or by keeping them for weighting. */
    recovered: number;
    /** Files the incidental filter took out of large commits, per reason. */
    incidental: Record<string, number>;
}

/**
 * How commits with more than maxCommitFiles eligible files are handled: drop them (history.ts), filter their
 * incidental changes and drop them only when the core is still too large, or keep them up to hardMax files (for
 * weighting by size; with filter, after the filter).
 */
export interface LargeCommits {
    mode: 'drop' | 'filter' | 'keep' | 'filter-keep';
    /** Per commit hash: the class of each changed path (classifyCommitDiff); needed for the filter modes. */
    classes?: Map<string, Map<string, Incidental | null>>;
    hardMax?: number;
}

export function fileKinds(graph: Graph): (FileKind | null)[] {
    return graph.files.map((f) => (!CODE_LANGS.has(f.lang) || COUPLING_SKIP.test(f.id) ? null : f.test ? 'test' : 'prod'));
}

/** Keeps the commits at or after since (epoch seconds), maps paths to graph files of the scope, drops large commits. */
export function prepareCommits(graph: Graph, commits: Commit[], opts: { scope: Scope; maxCommitFiles: number; since?: number; large?: LargeCommits }): Prepared {
    const large = opts.large ?? { mode: 'drop' };
    const filter = large.mode === 'filter' || large.mode === 'filter-keep', keepAll = large.mode === 'keep' || large.mode === 'filter-keep';
    const hardMax = large.hardMax ?? 1000;
    const incidental: Record<string, number> = {};
    let recovered = 0;
    const kind = fileKinds(graph);
    const index = new Map<string, number>(graph.files.map((f, i) => [f.id, i]));
    const out: PreparedCommit[] = [];
    let empty = 0, dropped = 0;
    // git log lists newest first; reverse keeps the git order for commits with the same time
    const ordered = commits.map((c, i) => ({ c, i })).sort((x, y) => x.c.time - y.c.time || y.i - x.i);
    for (const { c } of ordered) {
        if (opts.since !== undefined && c.time < opts.since) continue;
        const files = new Set<number>();
        for (const f of c.files) {
            const i = index.get(f.path);
            if (i === undefined || kind[i] === null || (opts.scope === 'prod' && kind[i] !== 'prod')) continue;
            files.add(i);
        }
        if (!files.size) { empty++; continue; }
        let before: number | undefined;
        if (files.size > opts.maxCommitFiles) {
            const cls = filter && c.hash ? large.classes?.get(c.hash) : undefined;
            if (cls) {
                before = files.size;
                for (const i of [...files]) {
                    const k = cls.get(graph.files[i].id);
                    if (k) { files.delete(i); incidental[k] = (incidental[k] ?? 0) + 1; }
                }
            }
            if (files.size > (keepAll ? hardMax : opts.maxCommitFiles) || (filter && !cls)) { dropped++; continue; }
            if (!files.size) { empty++; continue; }
            recovered++;
        }
        out.push({ ...(c.hash ? { hash: c.hash } : {}), ...(c.subject !== undefined ? { subject: c.subject } : {}), ...(before !== undefined ? { before } : {}), author: c.author, time: c.time, files: [...files].sort((a, b) => a - b) });
    }
    return { commits: out, kind, empty, large: dropped, recovered, incidental };
}

/** Why a file's change in a large commit counts as incidental (null: a substantive change). */
export type Incidental = 'rename' | 'format' | 'imports' | 'comments' | 'annotations' | 'repeated' | 'mixed';

const IMPORT = /^(import\b|package\b|export\s+(\*|\{[^}]*\}|type\s+\{[^}]*\})\s*from\b|\}\s*from\s*['"]|[\w$]+\s*,?\s*$|\}\s*;?$|require\()/;
const COMMENT = /^(\/\/|\/\*|\*|\*\/)/;
const ANNOTATION = /^@[\w.]+(\(.*\))?$/;

/**
 * Classifies every file of one commit's diff (`git show --format= -U0 -M <hash>`): a change is incidental when,
 * after cancelling removed against added lines that differ only in whitespace (formatting, moved lines), every
 * remaining changed line is an import / package line, a comment, an annotation, or a line that the same commit
 * changes in at least repeatFiles files (a mechanical sweep). A rename whose content change is incidental counts
 * as a rename; a new file is substantive. Returns the class per path as it is after the commit.
 */
export function classifyCommitDiff(diff: string, repeatFiles = 5): Map<string, Incidental | null> {
    interface F { path: string; renamed: boolean; created: boolean; removed: string[]; added: string[]; rest: string[] }
    const files: F[] = [];
    let cur: F | null = null;
    for (const line of diff.split('\n')) {
        if (line.startsWith('diff --git ')) {
            const m = / b\/(.*)$/.exec(line);
            cur = { path: m ? m[1] : '', renamed: false, created: false, removed: [], added: [], rest: [] };
            files.push(cur);
            continue;
        }
        if (!cur) continue;
        if (line.startsWith('rename to ')) { cur.renamed = true; cur.path = line.slice(10); }
        else if (line.startsWith('new file mode')) cur.created = true;
        else if (line.startsWith('+++ ')) { if (line.startsWith('+++ b/')) cur.path = line.slice(6); }
        else if (line.startsWith('--- ') || line.startsWith('@@')) continue;
        else if (line.startsWith('+')) cur.added.push(line.slice(1));
        else if (line.startsWith('-')) cur.removed.push(line.slice(1));
    }
    const norm = (l: string): string => l.replace(/\s+/g, '');
    for (const f of files) {
        const pool = new Map<string, number>();
        for (const l of f.removed) { const k = norm(l); pool.set(k, (pool.get(k) ?? 0) + 1); }
        const rest: string[] = [];
        for (const l of f.added) { const k = norm(l), c = pool.get(k) ?? 0; if (c) pool.set(k, c - 1); else rest.push(l.trim()); }
        for (const l of f.removed) { const k = norm(l), c = pool.get(k) ?? 0; if (c) { pool.set(k, c - 1); rest.push(l.trim()); } }
        f.rest = rest.filter((l) => l !== '');
    }
    // lines that the commit changes in many files: a sweep (rename of a symbol, a new annotation, a lint fix)
    const spread = new Map<string, number>();
    for (const f of files) for (const k of new Set(f.rest.map(norm))) if (k.length >= 3) spread.set(k, (spread.get(k) ?? 0) + 1);
    const out = new Map<string, Incidental | null>();
    for (const f of files) {
        if (!f.path) continue;
        if (f.created) { out.set(f.path, null); continue; }
        if (!f.rest.length) { out.set(f.path, f.renamed ? 'rename' : 'format'); continue; }
        const classes = new Set<Incidental>();
        let substantive = false;
        for (const l of f.rest) {
            if (IMPORT.test(l)) classes.add('imports');
            else if (COMMENT.test(l)) classes.add('comments');
            else if (ANNOTATION.test(l)) classes.add('annotations');
            else if ((spread.get(norm(l)) ?? 0) >= repeatFiles) classes.add('repeated');
            else { substantive = true; break; }
        }
        out.set(f.path, substantive ? null : f.renamed ? 'rename' : classes.size === 1 ? [...classes][0] : 'mixed');
    }
    return out;
}

export interface Window {
    /** Indices into Prepared.commits, oldest first. */
    commits: number[];
    /** Union of the commits' files, sorted. */
    files: number[];
}

const PR = /\(#(\d+)\)\s*$/;
const r3 = (x: number): number => Math.round(x * 1000) / 1000;

export function makeWindows(p: Prepared, w: Windowing): Window[] {
    const groups: number[][] = [];
    const cs = p.commits;
    if (w.kind === 'commit') cs.forEach((_, i) => groups.push([i]));
    else if (w.kind === 'pr') {
        const byKey = new Map<string, number[]>();
        cs.forEach((c, i) => {
            const m = c.subject !== undefined ? PR.exec(c.subject) : null;
            const key = m ? 'pr:' + m[1] : 'c:' + i;
            const g = byKey.get(key);
            if (g) g.push(i); else { const ng = [i]; byKey.set(key, ng); groups.push(ng); }
        });
    } else if (w.kind === 'consecutive') {
        if (!(w.size >= 1)) throw new Error('consecutive windows need size >= 1');
        const off = (w.offset ?? 0) % w.size;
        let cur: number[] = [];
        cs.forEach((_, i) => {
            cur.push(i);
            if ((i + 1 - off) % w.size === 0) { groups.push(cur); cur = []; }
        });
        if (cur.length) groups.push(cur);
    } else {
        const last = new Map<string, { time: number; group: number[] }>();
        cs.forEach((c, i) => {
            const l = last.get(c.author);
            if (l && c.time - l.time <= w.gapHours * 3600) { l.group.push(i); l.time = c.time; }
            else { const g = [i]; groups.push(g); last.set(c.author, { time: c.time, group: g }); }
        });
    }
    return groups.map((g) => {
        const s = new Set<number>();
        for (const i of g) for (const f of cs[i].files) s.add(f);
        return { commits: g, files: [...s].sort((a, b) => a - b) };
    });
}

export interface Association {
    /** Windows counted (their total weight when weighted); windows above maxItems are left out. */
    windows: number;
    /** Windows left out for holding more than maxItems items. */
    skipped: number;
    /** Windows per item. */
    count: number[];
    pairs: { a: number; b: number; support: number }[];
}

/** Counts per item and per item pair over item sets (each set sorted and unique), optionally weighted per set. */
export function associate(sets: number[][], nItems: number, opts: { minSupport: number; maxItems?: number; weights?: number[] }): Association {
    const count = new Array<number>(nItems).fill(0);
    const shared = new Map<number, number>();
    let windows = 0, skipped = 0;
    sets.forEach((s, si) => {
        if (opts.maxItems !== undefined && s.length > opts.maxItems) { skipped++; return; }
        const w = opts.weights ? opts.weights[si] : 1;
        windows += w;
        for (const x of s) count[x] += w;
        for (let i = 0; i < s.length; i++) for (let j = i + 1; j < s.length; j++) {
            const k = s[i] * nItems + s[j];
            shared.set(k, (shared.get(k) ?? 0) + w);
        }
    });
    const pairs: Association['pairs'] = [];
    for (const [k, support] of shared) if (support >= opts.minSupport - 1e-9) pairs.push({ a: Math.floor(k / nItems), b: k % nItems, support: r3(support) });
    pairs.sort((x, y) => y.support - x.support || x.a - y.a || x.b - y.b);
    return { windows, skipped, count, pairs };
}

export type PairCategory = 'prod-prod' | 'test-prod' | 'test-test';

export interface PairStat {
    a: number;
    b: number;
    support: number;
    countA: number;
    countB: number;
    /** P(b in window | a in window) and the reverse. */
    confAB: number;
    confBA: number;
    /** support * windows / (countA * countB): how much more often than independent changes. */
    lift: number;
    /** support / (countA + countB - support). */
    jaccard: number;
    /** support / mean(countA, countB), the degree of history.ts. */
    degree: number;
}

export function pairStats(as: Association): PairStat[] {
    const out = as.pairs.map(({ a, b, support }) => {
        const ca = as.count[a], cb = as.count[b];
        return {
            a, b, support, confAB: r3(support / ca), confBA: r3(support / cb),
            countA: r3(ca), countB: r3(cb), lift: r3((support * as.windows) / (ca * cb)), jaccard: r3(support / (ca + cb - support)), degree: r3(support / ((ca + cb) / 2)),
        };
    });
    // Jaccard first: support alone ranks the most changed files, lift alone the rarest ones.
    out.sort((x, y) => y.jaccard - x.jaccard || y.support - x.support || x.a - y.a || x.b - y.b);
    return out;
}

export function pairCategory(kind: (FileKind | null)[], a: number, b: number): PairCategory {
    const ta = kind[a] === 'test', tb = kind[b] === 'test';
    return ta && tb ? 'test-test' : ta || tb ? 'test-prod' : 'prod-prod';
}

/** Static links between files: direct (an edge either way) and within two steps (undirected). */
export function staticLinks(graph: Graph): { direct: (a: number, b: number) => boolean; twoStep: (a: number, b: number) => boolean } {
    const index = new Map<string, number>(graph.files.map((f, i) => [f.id, i]));
    const nb = graph.files.map(() => new Set<number>());
    for (const e of graph.edges) {
        const a = index.get(e.from), b = index.get(e.to);
        if (a === undefined || b === undefined || a === b) continue;
        nb[a].add(b); nb[b].add(a);
    }
    const direct = (a: number, b: number): boolean => nb[a].has(b);
    const twoStep = (a: number, b: number): boolean => {
        if (direct(a, b)) return true;
        const [s, l] = nb[a].size <= nb[b].size ? [nb[a], nb[b]] : [nb[b], nb[a]];
        for (const x of s) if (l.has(x)) return true;
        return false;
    };
    return { direct, twoStep };
}

/** Module per file: the declared module, else the feature group, else null. */
export function fileModules(graph: Graph): { names: string[]; of: number[] } {
    const names: string[] = [];
    const idx = new Map<string, number>();
    const id = (n: string): number => { let i = idx.get(n); if (i === undefined) { i = names.length; names.push(n); idx.set(n, i); } return i; };
    const of = graph.files.map((f, i) => {
        const m = graph.modules?.assignment[i] ?? null;
        if (m !== null) return id(m);
        if (f.group !== undefined) return id('group:' + f.group);
        return -1;
    });
    return { names, of };
}

/** Item sets per window for module-level co-change: one item per module, or per module and kind ("quiz (test)"). */
export function moduleSets(windows: number[][], fileModule: number[], kind: (FileKind | null)[], splitKind: boolean): number[][] {
    return windows.map((files) => {
        const s = new Set<number>();
        for (const f of files) {
            const m = fileModule[f];
            if (m < 0) continue;
            s.add(splitKind ? m * 2 + (kind[f] === 'test' ? 1 : 0) : m);
        }
        return [...s].sort((a, b) => a - b);
    });
}

export interface RippleOptions {
    /** Later commits that count as "after": the next horizon commits overall, or of the same author. */
    horizon: number;
    scope: 'all' | 'author';
    /** Occurrences of a followed by b needed for a ripple edge. */
    minSupport: number;
    /** P(b follows | a changed) / P(b follows a random commit) needed for a ripple edge. */
    minLift: number;
}

export interface RippleEdge {
    a: number;
    b: number;
    /** Occurrences of a with b changed within the horizon after it (and not in the same commit). */
    follow: number;
    conf: number;
    base: number;
    lift: number;
    /** conf - base: the probability above the base rate that b follows a change of a. */
    excess: number;
}

export interface RippleItem {
    item: number;
    /** Commits that changed the item and have at least one later commit in their horizon. */
    occurrences: number;
    /** Ripple edges out of the item. */
    followers: number;
    /** Sum of excess over the item's edges: expected number of other items changed beyond base rate. */
    direct: number;
    /** Mean number of later commits in the horizon that touch one of its followers. */
    laterCommits: number;
    /** Mean number of distinct followers changed in the horizon. */
    triggered: number;
}

export interface Ripple {
    positions: number;
    edges: RippleEdge[];
    items: RippleItem[];
}

/** Per position: the item set of the commit and of the next horizon commits (overall or of the same author). */
function sequences(sets: { author: string; items: number[] }[], scope: 'all' | 'author'): number[][] {
    if (scope === 'all') return [sets.map((_, i) => i)];
    const by = new Map<string, number[]>();
    sets.forEach((s, i) => { const l = by.get(s.author); if (l) l.push(i); else by.set(s.author, [i]); });
    return [...by.values()];
}

export function ripple(sets: { author: string; items: number[] }[], nItems: number, opts: RippleOptions): Ripple {
    const seqs = sequences(sets, opts.scope);
    const occ = new Array<number>(nItems).fill(0), inHorizon = new Array<number>(nItems).fill(0);
    const follow = new Map<number, number>();
    let positions = 0;
    const horizonOf = (seq: number[], p: number): Set<number> => {
        const h = new Set<number>();
        for (let q = p + 1; q <= Math.min(seq.length - 1, p + opts.horizon); q++) for (const x of sets[seq[q]].items) h.add(x);
        for (const x of sets[seq[p]].items) h.delete(x);
        return h;
    };
    for (const seq of seqs) for (let p = 0; p + 1 < seq.length; p++) {
        positions++;
        const h = horizonOf(seq, p);
        for (const x of h) inHorizon[x]++;
        for (const a of sets[seq[p]].items) {
            occ[a]++;
            for (const b of h) { const k = a * nItems + b; follow.set(k, (follow.get(k) ?? 0) + 1); }
        }
    }
    const edges: RippleEdge[] = [];
    for (const [k, f] of follow) {
        if (f < opts.minSupport) continue;
        const a = Math.floor(k / nItems), b = k % nItems;
        const conf = f / occ[a], base = inHorizon[b] / positions, lift = conf / base;
        if (lift < opts.minLift) continue;
        edges.push({ a, b, follow: f, conf: r3(conf), base: r3(base), lift: r3(lift), excess: conf - base });
    }
    edges.sort((x, y) => y.excess - x.excess || x.a - y.a || x.b - y.b);
    const out = new Map<number, Set<number>>();
    for (const e of edges) { let s = out.get(e.a); if (!s) out.set(e.a, (s = new Set())); s.add(e.b); }
    const later = new Array<number>(nItems).fill(0), trig = new Array<number>(nItems).fill(0);
    for (const seq of seqs) for (let p = 0; p + 1 < seq.length; p++) {
        const here = sets[seq[p]].items.filter((a) => out.has(a));
        if (!here.length) continue;
        const end = Math.min(seq.length - 1, p + opts.horizon);
        for (const a of here) {
            const fs = out.get(a)!, seen = new Set<number>();
            const own = new Set(sets[seq[p]].items);
            for (let q = p + 1; q <= end; q++) {
                let hit = false;
                for (const x of sets[seq[q]].items) if (fs.has(x) && !own.has(x)) { hit = true; seen.add(x); }
                if (hit) later[a]++;
            }
            trig[a] += seen.size;
        }
    }
    const direct = new Array<number>(nItems).fill(0), followers = new Array<number>(nItems).fill(0);
    for (const e of edges) { direct[e.a] += e.excess; followers[e.a]++; }
    const items: RippleItem[] = [];
    for (let i = 0; i < nItems; i++) {
        if (!occ[i]) continue;
        items.push({ item: i, occurrences: occ[i], followers: followers[i], direct: r3(direct[i]), laterCommits: r3(later[i] / occ[i]), triggered: r3(trig[i] / occ[i]) });
    }
    items.sort((x, y) => y.direct - x.direct || y.occurrences - x.occurrences || x.item - y.item);
    for (const e of edges) e.excess = r3(e.excess);
    return { positions, edges, items };
}

export interface Convergence {
    /** Spectral radius of the excess matrix by power iteration. */
    spectralRadius: number;
    radiusIterations: number;
    /** Linear cascade c = d + alpha P c per alpha: converged (and after how many iterations) or diverged. */
    katz: { alpha: number; converged: boolean; iterations: number; rate: number; top: { item: number; cascade: number }[] }[];
}

/**
 * Propagates ripple strength until it stabilises. P[a][b] = excess of the edge a -> b; d = P 1 (direct ripple).
 * The cascade c = d + alpha P c is iterated from c = d; it converges exactly when alpha * spectralRadius < 1,
 * with the error shrinking by about alpha * spectralRadius per iteration (rate = last delta / previous delta).
 */
export function converge(edges: RippleEdge[], nItems: number, alphas: number[], opts: { tol?: number; maxIter?: number; top?: number } = {}): Convergence {
    const tol = opts.tol ?? 1e-6, maxIter = opts.maxIter ?? 500, topN = opts.top ?? 20;
    const mul = (x: Float64Array): Float64Array => { const y = new Float64Array(nItems); for (const e of edges) y[e.a] += e.excess * x[e.b]; return y; };
    const norm = (x: Float64Array): number => { let m = 0; for (const v of x) m = Math.max(m, Math.abs(v)); return m; };
    // power iteration on a positive start vector; the radius estimate is the growth of the max norm
    let x: Float64Array = new Float64Array(nItems).fill(1), rho = 0, it = 0;
    for (; it < 1000; it++) {
        const y = mul(x), n = norm(y);
        if (n === 0) { rho = 0; break; }
        for (let i = 0; i < nItems; i++) y[i] /= n;
        const prev = rho; rho = n / norm(x); x = y;
        if (it > 5 && Math.abs(rho - prev) < 1e-9 * Math.max(1, rho)) break;
    }
    const d = mul(new Float64Array(nItems).fill(1));
    const katz = alphas.map((alpha) => {
        let c: Float64Array = new Float64Array(d), prevDelta = 0, rate = 0, iterations = 0, converged = false;
        for (; iterations < maxIter; iterations++) {
            const pc = mul(c), next = new Float64Array(nItems);
            let delta = 0;
            for (let i = 0; i < nItems; i++) { next[i] = d[i] + alpha * pc[i]; delta = Math.max(delta, Math.abs(next[i] - c[i])); }
            if (prevDelta > 0) rate = delta / prevDelta;
            prevDelta = delta; c = next;
            if (!Number.isFinite(delta) || delta > 1e12) break;
            if (delta <= tol * Math.max(1, norm(c))) { converged = true; iterations++; break; }
        }
        const top = converged ? [...c].map((v, item) => ({ item, cascade: r3(v) })).filter((t) => t.cascade > 0)
            .sort((p, q) => q.cascade - p.cascade || p.item - q.item).slice(0, topN) : [];
        return { alpha, converged, iterations, rate: r3(rate), top };
    });
    return { spectralRadius: r3(rho), radiusIterations: it, katz };
}

/**
 * Bounded cascade from one seed: r[seed] = 1, r[b] = 1 - prod over edges u -> b of (1 - r[u] * excess(u, b)),
 * iterated until no value moves more than tol. Values only grow and stay in [0, 1], so it always converges.
 * Returns the expected number of other items that change (sum of r without the seed) and the iterations.
 */
export function boundedCascade(edges: RippleEdge[], nItems: number, seed: number, tol = 1e-6, maxIter = 200): { reach: number; iterations: number; converged: boolean } {
    const inEdges = new Map<number, RippleEdge[]>();
    for (const e of edges) { let l = inEdges.get(e.b); if (!l) inEdges.set(e.b, (l = [])); l.push(e); }
    let r = new Float64Array(nItems); r[seed] = 1;
    for (let it = 1; it <= maxIter; it++) {
        const next = new Float64Array(nItems); next[seed] = 1;
        let delta = 0;
        for (const [b, l] of inEdges) {
            if (b === seed) continue;
            let keep = 1;
            for (const e of l) if (r[e.a]) keep *= 1 - r[e.a] * Math.min(1, e.excess);
            next[b] = Math.max(r[b], 1 - keep);
            delta = Math.max(delta, next[b] - r[b]);
        }
        r = next;
        if (delta <= tol) { let s = 0; r.forEach((v, i) => { if (i !== seed) s += v; }); return { reach: r3(s), iterations: it, converged: true }; }
    }
    let s = 0; r.forEach((v, i) => { if (i !== seed) s += v; });
    return { reach: r3(s), iterations: maxIter, converged: false };
}

/** |top k of a ∩ top k of b| / |union|. */
export function topJaccard(a: string[], b: string[], k: number): number {
    const A = new Set(a.slice(0, k)), B = new Set(b.slice(0, k));
    if (!A.size && !B.size) return 1;
    let x = 0; for (const v of A) if (B.has(v)) x++;
    return r3(x / (A.size + B.size - x));
}

/** Extrapolated rank-biased overlap (Webber et al. 2010) of the top k, persistence p. */
export function rbo(a: string[], b: string[], k: number, p = 0.9): number {
    const n = Math.min(k, Math.max(a.length, b.length));
    if (!n) return 1;
    const sa = new Set<string>(), sb = new Set<string>();
    let x = 0, sum = 0;
    for (let d = 1; d <= n; d++) {
        const va = a[d - 1], vb = b[d - 1];
        if (va !== undefined) { if (sb.has(va)) x++; sa.add(va); }
        if (vb !== undefined) { if (sa.has(vb) && vb !== va) x++; sb.add(vb); }
        if (va !== undefined && va === vb) x++;
        sum += (x / d) * Math.pow(p, d);
    }
    return r3((x / n) * Math.pow(p, n) + ((1 - p) / p) * sum);
}
