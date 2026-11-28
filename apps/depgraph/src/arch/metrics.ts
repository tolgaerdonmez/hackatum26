/**
 * Layer 1 graph metrics on the production code graph: fan-in, fan-out, hub score, abstractness, instability and
 * main-sequence distance per group, file import cycles, propagation cost and mutual group pairs with their cheapest cut.
 *
 * Population: production code files (not tests; languages in CODE_LANGS). Every edge kind counts; template edges
 * end in HTML and therefore drop out. Counts are distinct files, so several imports of one file count once.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Graph } from '../types.js';
import type { GroupArch, MutualPair, Violation } from './types.js';

export const CODE_LANGS = new Set([
    'Java', 'Kotlin', 'Groovy', 'Scala', 'TypeScript', 'JavaScript', 'C', 'C++', 'C#', 'Go', 'Rust', 'Swift', 'PHP', 'Dart', 'Python', 'Ruby',
    'Astro', 'Vue', 'Svelte', 'Objective-C',
]);

export function productionCode(graph: Graph): boolean[] {
    return graph.files.map((f) => !f.test && CODE_LANGS.has(f.lang));
}

/** Distinct production code successors per file (sorted), from all edges between production code files. */
export function adjacency(graph: Graph, prod: boolean[]): number[][] {
    const index = new Map<string, number>(graph.files.map((f, i) => [f.id, i]));
    const sets = graph.files.map(() => new Set<number>());
    for (const e of graph.edges) {
        const a = index.get(e.from), b = index.get(e.to);
        if (a === undefined || b === undefined || a === b || !prod[a] || !prod[b]) continue;
        sets[a].add(b);
    }
    return sets.map((s) => [...s].sort((x, y) => x - y));
}

/** Iterative Tarjan on an int graph. comp[v] = component index; components are numbered in reverse topological order. */
export function tarjan(adj: number[][], include: (v: number) => boolean = () => true): { comp: Int32Array; count: number } {
    const n = adj.length;
    const index = new Int32Array(n).fill(-1), low = new Int32Array(n), on = new Uint8Array(n), comp = new Int32Array(n).fill(-1);
    const stack: number[] = [];
    let idx = 0, c = 0;
    for (let s = 0; s < n; s++) {
        if (index[s] !== -1 || !include(s)) continue;
        const work: [number, number][] = [[s, 0]];
        index[s] = low[s] = idx++; stack.push(s); on[s] = 1;
        while (work.length) {
            const top = work[work.length - 1], v = top[0];
            if (top[1] < adj[v].length) {
                const w = adj[v][top[1]++];
                if (!include(w)) continue;
                if (index[w] === -1) { index[w] = low[w] = idx++; stack.push(w); on[w] = 1; work.push([w, 0]); }
                else if (on[w]) low[v] = Math.min(low[v], index[w]);
            } else {
                work.pop();
                if (work.length) { const u = work[work.length - 1][0]; low[u] = Math.min(low[u], low[v]); }
                if (low[v] === index[v]) { let w: number; do { w = stack.pop()!; on[w] = 0; comp[w] = c; } while (w !== v); c++; }
            }
        }
    }
    return { comp, count: c };
}

function popcount(x: number): number {
    x -= (x >>> 1) & 0x55555555;
    x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
    return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/**
 * Propagation cost (MacCormack et al.): density of the visibility matrix, i.e. the mean share of the population a file
 * reaches through dependencies, itself included. Computed on the SCC condensation with one bitset per component.
 */
export function propagationCost(adj: number[][], include: (v: number) => boolean): { files: number; cost: number } {
    const members: number[] = [];
    for (let v = 0; v < adj.length; v++) if (include(v)) members.push(v);
    const n = members.length;
    if (!n) return { files: 0, cost: 0 };
    const pos = new Int32Array(adj.length).fill(-1);
    members.forEach((v, i) => (pos[v] = i));
    const { comp, count } = tarjan(adj, include);
    const W = Math.ceil(n / 32);
    const bits = new Uint32Array(count * W);
    const size = new Int32Array(count);
    for (const v of members) { const c = comp[v]; size[c]++; bits[c * W + (pos[v] >>> 5)] |= 1 << (pos[v] & 31); }
    const succ: Set<number>[] = Array.from({ length: count }, () => new Set());
    for (const v of members) for (const w of adj[v]) if (include(w) && comp[w] !== comp[v]) succ[comp[v]].add(comp[w]);
    let total = 0;
    // Tarjan numbers components in reverse topological order: every successor component has a lower index
    for (let c = 0; c < count; c++) {
        const base = c * W;
        for (const d of succ[c]) { const db = d * W; for (let k = 0; k < W; k++) bits[base + k] |= bits[db + k]; }
        let r = 0;
        for (let k = 0; k < W; k++) r += popcount(bits[base + k]);
        total += size[c] * r;
    }
    return { files: n, cost: total / (n * n) };
}

const JAVA_DECL = /^(?:(?:public|protected|private|static|final|sealed|non-sealed|abstract|strictfp)\s+)*(class|interface|enum|record|@interface)\s+[A-Za-z_$]/;
const TS_DECL = /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(abstract\s+)?(class|interface|enum|function|const|let|var|type)\b/;
/** Python top-level class (with its bases) or function. */
const PY_DECL = /^(?:class\s+[A-Za-z_]\w*\s*(?:\(([^)]*)\))?\s*:|(?:async\s+)?def\s)/;
const PY_ABSTRACT_BASE = /\b(ABC|ABCMeta|Protocol)\b/;
/** Dart top-level class-like declaration with its modifiers (Dart 3 class modifiers included). */
const DART_DECL = /^((?:(?:abstract|base|final|interface|sealed|mixin)\s+)*)(class|mixin|enum|extension(?:\s+type)?)\b/;

/**
 * Declaration scan for abstractness. Only unindented (top-level) declarations count.
 * Java: abstract when every top-level type is an interface, annotation or abstract class.
 * TypeScript / JavaScript: abstract when the file declares at least one interface or abstract class and no concrete
 * class, function, enum or value; `type` aliases are neutral.
 * Python: a top-level class is abstract when its bases name ABC, ABCMeta or Protocol; top-level functions and other
 * classes are concrete. Dart: abstract, interface and sealed classes and mixins are abstract; other classes, enums and
 * extensions concrete (top-level functions are not counted).
 * `typed` = the file has at least one counted declaration (the denominator of A).
 */
export function declarationKind(lang: string, text: string): { typed: boolean; abstract: boolean } {
    let abstract = 0, concrete = 0;
    const java = lang === 'Java' || lang === 'Kotlin' || lang === 'Groovy' || lang === 'Scala';
    if (lang === 'Python') {
        for (const line of text.split('\n')) {
            const m = PY_DECL.exec(line);
            if (!m) continue;
            if (line.startsWith('class') && PY_ABSTRACT_BASE.test(m[1] ?? '')) abstract++;
            else concrete++;
        }
        return { typed: abstract + concrete > 0, abstract: abstract > 0 && concrete === 0 };
    }
    let inBlock = false;
    for (const raw of text.split('\n')) {
        let line = raw;
        if (inBlock) { const e = line.indexOf('*/'); if (e < 0) continue; line = line.slice(e + 2); inBlock = false; }
        if (line.startsWith('/*')) { if (line.indexOf('*/', 2) < 0) inBlock = true; continue; }
        if (!line || line[0] === ' ' || line[0] === '\t' || line.startsWith('//') || line.startsWith('@') && !line.startsWith('@interface')) continue;
        if (lang === 'Dart') {
            const m = DART_DECL.exec(line);
            if (!m) continue;
            if (m[2] === 'mixin' || /\b(abstract|interface|sealed)\b/.test(m[1]) || /^mixin\s/.test(m[1])) abstract++;
            else concrete++;
        } else if (java) {
            const m = JAVA_DECL.exec(line);
            if (!m) continue;
            if (m[1] === 'interface' || m[1] === '@interface' || (m[1] === 'class' && /\babstract\s/.test(line.slice(0, m.index + m[0].length)))) abstract++;
            else concrete++;
        } else {
            const m = TS_DECL.exec(line);
            if (!m) continue;
            if (m[2] === 'type') continue;
            if (m[2] === 'interface' || (m[2] === 'class' && m[1])) abstract++;
            else concrete++;
        }
    }
    return { typed: abstract + concrete > 0, abstract: abstract > 0 && concrete === 0 };
}

export function scanDeclarations(repoRoot: string, graph: Graph, prod: boolean[]): { typed: boolean[]; abstract: boolean[] } {
    const typed: boolean[] = [], abstract: boolean[] = [];
    graph.files.forEach((f, i) => {
        if (!prod[i]) { typed.push(false); abstract.push(false); return; }
        let text = '';
        try { text = readFileSync(path.join(repoRoot, f.id), 'utf8'); } catch { /* unreadable: no declarations */ }
        const d = declarationKind(f.lang, text);
        typed.push(d.typed);
        abstract.push(d.abstract);
    });
    return { typed, abstract };
}

const r3 = (x: number): number => Math.round(x * 1000) / 1000;

/** Group index per file (-1 = unassigned); Group.files is authoritative, FileNode.group the fallback (as in the viewer). */
export function fileGroups(graph: Graph, index: Map<string, number>): number[] {
    const gIndex = new Map<string, number>(graph.groups.map((g, i) => [g.id, i]));
    const fg = graph.files.map((f) => (f.group !== undefined ? gIndex.get(f.group) ?? -1 : -1));
    graph.groups.forEach((g, gi) => { for (const id of g.files) { const i = index.get(id); if (i !== undefined) fg[i] = gi; } });
    return fg;
}

export interface GraphMetrics {
    fanIn: number[];
    fanOut: number[];
    hub: number[];
    cycle: number[];
    groups: GroupArch[];
    propagationCost: number;
    byLanguage: Record<string, { files: number; propagationCost: number }>;
    largestCycle: number;
    filesInCycles: number;
    mutual: MutualPair[];
}

export function graphMetrics(graph: Graph, prod: boolean[], decl: { typed: boolean[]; abstract: boolean[] }): GraphMetrics {
    const n = graph.files.length;
    const adj = adjacency(graph, prod);
    const fanOut = adj.map((s) => s.length);
    const fanIn = new Array<number>(n).fill(0);
    for (const s of adj) for (const b of s) fanIn[b]++;
    const hub = fanIn.map((x, i) => Math.min(x, fanOut[i]));

    const { comp, count } = tarjan(adj, (v) => prod[v]);
    const csize = new Int32Array(count);
    for (let v = 0; v < n; v++) if (prod[v]) csize[comp[v]]++;
    const cycle = graph.files.map((_, v) => (prod[v] ? csize[comp[v]] : 1));
    let largestCycle = 0, filesInCycles = 0;
    for (let c = 0; c < count; c++) { if (csize[c] > 1) filesInCycles += csize[c]; largestCycle = Math.max(largestCycle, csize[c] > 1 ? csize[c] : 0); }

    const all = propagationCost(adj, (v) => prod[v]);
    const byLanguage: GraphMetrics['byLanguage'] = {};
    const langCount = new Map<string, number>();
    graph.files.forEach((f, i) => { if (prod[i]) langCount.set(f.lang, (langCount.get(f.lang) ?? 0) + 1); });
    for (const [lang, c] of [...langCount].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))) {
        if (c < 50) continue;
        const pc = propagationCost(adj, (v) => prod[v] && graph.files[v].lang === lang);
        byLanguage[lang] = { files: pc.files, propagationCost: r3(pc.cost) };
    }

    const index = new Map<string, number>(graph.files.map((f, i) => [f.id, i]));
    const { groups, mutual } = groupArch(graph, prod, decl, fileGroups(graph, index), graph.groups.length);
    return { fanIn, fanOut, hub, cycle, groups, propagationCost: r3(all.cost), byLanguage, largestCycle, filesInCycles, mutual };
}

/**
 * Ca, Ce, I, A, D, hub and mutual pairs for any grouping of the files: `fg` gives the group per file (-1 = none) and
 * `G` the number of groups. Used for the feature groups and for the developer modules.
 */
export function groupArch(graph: Graph, prod: boolean[], decl: { typed: boolean[]; abstract: boolean[] }, fg: number[], G: number): { groups: GroupArch[]; mutual: MutualPair[] } {
    const n = graph.files.length;
    const index = new Map<string, number>(graph.files.map((f, i) => [f.id, i]));
    const ca = Array.from({ length: G }, () => new Set<number>());
    const ce = Array.from({ length: G }, () => new Set<number>());
    const dep = Array.from({ length: G }, () => new Set<number>());
    const depBy = Array.from({ length: G }, () => new Set<number>());
    const pairEdges = new Map<number, Violation[]>();
    for (const e of graph.edges) {
        const a = index.get(e.from), b = index.get(e.to);
        if (a === undefined || b === undefined || !prod[a] || !prod[b]) continue;
        const ga = fg[a], gb = fg[b];
        if (ga === gb) continue;
        if (ga >= 0) ce[ga].add(b);
        if (gb >= 0) ca[gb].add(a);
        if (ga >= 0 && gb >= 0) {
            dep[ga].add(gb); depBy[gb].add(ga);
            const k = ga * G + gb;
            (pairEdges.get(k) ?? pairEdges.set(k, []).get(k)!).push({ from: a, to: b, line: e.line });
        }
    }
    const groups: GroupArch[] = Array.from({ length: G }, (_, gi) => {
        let files = 0, typed = 0, abs = 0;
        for (let i = 0; i < n; i++) if (fg[i] === gi && prod[i]) { files++; if (decl.typed[i]) { typed++; if (decl.abstract[i]) abs++; } }
        const Ca = ca[gi].size, Ce = ce[gi].size;
        const I = Ca + Ce ? r3(Ce / (Ca + Ce)) : null;
        const A = typed ? r3(abs / typed) : null;
        return {
            files, ca: Ca, ce: Ce, instability: I, abstractness: A,
            distance: I !== null && A !== null ? r3(Math.abs(A + I - 1)) : null,
            hub: Math.min(Ca, Ce), dependsOn: dep[gi].size, dependedOnBy: depBy[gi].size,
        };
    });

    const mutual: MutualPair[] = [];
    for (let a = 0; a < G; a++) for (let b = a + 1; b < G; b++) {
        const ab = pairEdges.get(a * G + b), ba = pairEdges.get(b * G + a);
        if (!ab || !ba) continue;
        const weakAB = ab.length < ba.length || (ab.length === ba.length && a < b);
        const cut = (weakAB ? ab : ba).slice().sort((x, y) => x.from - y.from || x.line - y.line || x.to - y.to);
        mutual.push({ a, b, ab: ab.length, ba: ba.length, cutFrom: weakAB ? a : b, cutTo: weakAB ? b : a, cut });
    }
    // cheapest cut first; among equal cuts the most lopsided pair (clearest intended direction) first
    mutual.sort((x, y) => x.cut.length - y.cut.length || Math.max(y.ab, y.ba) - Math.max(x.ab, x.ba) || x.a - y.a || x.b - y.b);
    return { groups, mutual };
}
