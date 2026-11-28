/**
 * The module graph the swarm works from (no metrics): modules with their size and layers, and the number of imports
 * between every two modules. Modules are depgraph's declared modules (its modules file) when the build has them, else
 * depgraph's feature groups. A deterministic partition puts the modules into at most 15 groups for the map phase.
 */
import type { Analysis, FileRec } from '../../arch-agent/src/analysis.ts';

export interface ModuleNode { name: string; files: number; loc: number; layers: [string, number][] }
export interface ModuleEdge { from: string; to: string; imports: number }
export interface ModuleGraph { repo: string; commit: string; part: string | null; source: 'declared' | 'groups'; modules: ModuleNode[]; edges: ModuleEdge[] }

/** The module a file belongs to: its declared module, or its feature group when the build declares none. */
export function moduleOf(a: Analysis, f: FileRec): string | null {
    return a.graph.modules ? f.module : f.group;
}

/** Production files of the analysed part (all production files when the build declares no modules). */
export function scopeFiles(a: Analysis, part: string | null): FileRec[] {
    const declared = !!a.graph.modules;
    return a.visibleFiles().filter((f) => !f.test && moduleOf(a, f) && (!declared || !part || f.part === part));
}

export function moduleGraph(a: Analysis, part: string | null): ModuleGraph {
    const files = scopeFiles(a, part);
    const inScope = new Set(files.map((f) => f.i));
    const mods = new Map<string, { files: number; loc: number; layers: Map<string, number> }>();
    for (const f of files) {
        const m = moduleOf(a, f)!;
        const s = mods.get(m) ?? mods.set(m, { files: 0, loc: 0, layers: new Map() }).get(m)!;
        s.files++; s.loc += f.loc;
        const layer = a.graph.modules ? f.layer : f.path.split('/').slice(-2, -1)[0];
        if (layer) s.layers.set(layer, (s.layers.get(layer) ?? 0) + 1);
    }
    const edges = new Map<string, number>();
    for (const e of a.edges) {
        if (!inScope.has(e.from) || !inScope.has(e.to)) continue;
        const x = moduleOf(a, a.files[e.from])!, y = moduleOf(a, a.files[e.to])!;
        if (x === y) continue;
        const k = x + '\u0000' + y;
        edges.set(k, (edges.get(k) ?? 0) + 1);
    }
    return {
        repo: a.repoName, commit: a.commit, part: a.graph.modules ? part : null, source: a.graph.modules ? 'declared' : 'groups',
        modules: [...mods].map(([name, s]) => ({ name, files: s.files, loc: s.loc, layers: [...s.layers].sort((p, q) => q[1] - p[1] || p[0].localeCompare(q[0])) }))
            .sort((p, q) => q.loc - p.loc || p.name.localeCompare(q.name)),
        edges: [...edges].map(([k, n]) => { const [from, to] = k.split('\u0000'); return { from, to, imports: n }; })
            .sort((p, q) => q.imports - p.imports || p.from.localeCompare(q.from) || p.to.localeCompare(q.to)),
    };
}

/** Number of map subagents: min(#modules, max). */
export const groupCount = (g: ModuleGraph, max = 15) => Math.min(g.modules.length, max);

/**
 * Deterministic partition of the modules into groupCount groups that follow the structure: repeatedly merge the two
 * groups with the strongest coupling (imports both ways / sqrt(LOC x LOC)) whose merged size stays below 1.5 x the mean
 * group size; when no coupled pair fits, the two smallest groups are merged. Ties by name, so a graph always gives the
 * same groups.
 */
export function partition(g: ModuleGraph, max = 15): string[][] {
    const n = groupCount(g, max);
    const loc = new Map(g.modules.map((m) => [m.name, Math.max(1, m.loc)]));
    const w = new Map<string, number>();
    const key = (x: string, y: string) => (x < y ? x + '\u0000' + y : y + '\u0000' + x);
    for (const e of g.edges) w.set(key(e.from, e.to), (w.get(key(e.from, e.to)) ?? 0) + e.imports);
    let groups = g.modules.map((m) => ({ mods: [m.name], loc: loc.get(m.name)! }));
    const total = groups.reduce((s, x) => s + x.loc, 0);
    const cap = (1.5 * total) / Math.max(1, n);
    const name = (x: { mods: string[] }) => [...x.mods].sort().join('+');
    while (groups.length > n) {
        let best: { i: number; j: number; aff: number; k: string } | null = null;
        for (let i = 0; i < groups.length; i++) for (let j = i + 1; j < groups.length; j++) {
            const A = groups[i], B = groups[j];
            if (A.loc + B.loc > cap) continue;
            let wt = 0;
            for (const x of A.mods) for (const y of B.mods) wt += w.get(key(x, y)) ?? 0;
            if (!wt) continue;
            const aff = wt / Math.sqrt(A.loc * B.loc);
            const k = [name(A), name(B)].sort().join('|');
            if (!best || aff > best.aff || (aff === best.aff && k < best.k)) best = { i, j, aff, k };
        }
        let i: number, j: number;
        if (best) ({ i, j } = best);
        else {
            const order = groups.map((x, k) => k).sort((p, q) => groups[p].loc - groups[q].loc || name(groups[p]).localeCompare(name(groups[q])));
            [i, j] = [Math.min(order[0], order[1]), Math.max(order[0], order[1])];
        }
        const merged = { mods: [...groups[i].mods, ...groups[j].mods], loc: groups[i].loc + groups[j].loc };
        groups = groups.filter((_, k) => k !== i && k !== j).concat(merged);
    }
    return groups.map((x) => [...x.mods].sort((p, q) => (loc.get(q)! - loc.get(p)!) || p.localeCompare(q)))
        .sort((p, q) => groups.find((x) => x.mods.includes(q[0]))!.loc - groups.find((x) => x.mods.includes(p[0]))!.loc || p[0].localeCompare(q[0]));
}

/** A group's id: its module names joined by "+", shortened for long groups. */
export function groupId(mods: string[]): string {
    const s = mods.join('+');
    return (s.length <= 48 ? s : mods.slice(0, 3).join('+') + '+' + (mods.length - 3) + 'more').replace(/[^\w+.-]/g, '_');
}

/** Reading allowance of a group: base files, scaled by sqrt(group LOC / mean group LOC) within [0.6, 2]. */
export function readAllowance(groupLoc: number, meanLoc: number, base: number): number {
    const f = Math.min(2, Math.max(0.6, Math.sqrt(groupLoc / Math.max(1, meanLoc))));
    return Math.max(4, Math.round(base * f));
}

const top = (xs: ModuleEdge[], n: number) => xs.slice(0, n).map((e) => e.from + ' -> ' + e.to + ': ' + e.imports).join(', ');

/** The whole module graph as text (orchestrator). */
export function graphText(g: ModuleGraph, maxEdges = 160): string {
    const out = [
        'Module graph of ' + g.repo + ' @ ' + g.commit.slice(0, 10) + (g.part ? ', part ' + g.part : '') + ' (' + (g.source === 'declared' ? "the repository's declared modules" : "depgraph's feature groups, no declared modules") + '): ' + g.modules.length + ' modules, ' + g.edges.length + ' module dependencies.',
        'Modules (files, LOC, main layers/packages):',
        ...g.modules.map((m) => '- ' + m.name + ': ' + m.files + ' files, ' + m.loc + ' LOC; ' + m.layers.slice(0, 8).map(([l, c]) => l + ':' + c).join(' ')),
        'Imports between modules (from -> to: file-level imports), strongest first' + (g.edges.length > maxEdges ? ', first ' + maxEdges : '') + ':',
        top(g.edges, maxEdges),
    ];
    return out.join('\n');
}

/** The slice of the module graph one map subagent gets: its modules and every dependency touching them. */
export function sliceText(g: ModuleGraph, mods: string[]): string {
    const set = new Set(mods);
    const out: string[] = ['Your modules (files, LOC, layers/packages with file counts):'];
    for (const m of g.modules.filter((x) => set.has(x.name))) out.push('- ' + m.name + ': ' + m.files + ' files, ' + m.loc + ' LOC; ' + m.layers.slice(0, 14).map(([l, c]) => l + ':' + c).join(' '));
    const inner = g.edges.filter((e) => set.has(e.from) && set.has(e.to));
    if (inner.length) out.push('Imports between your modules: ' + top(inner, 40));
    for (const m of mods) {
        const outE = g.edges.filter((e) => e.from === m && !set.has(e.to)), inE = g.edges.filter((e) => e.to === m && !set.has(e.from));
        out.push(m + ' imports from: ' + (top(outE, 15) || 'none') + (outE.length > 15 ? ' (+' + (outE.length - 15) + ' more)' : ''));
        out.push(m + ' is imported by: ' + (top(inE, 15) || 'none') + (inE.length > 15 ? ' (+' + (inE.length - 15) + ' more)' : ''));
    }
    const sizes = g.modules.map((x) => x.name + ' ' + x.loc).join(', ');
    out.push('All modules of the codebase (LOC): ' + sizes);
    return out.join('\n');
}
