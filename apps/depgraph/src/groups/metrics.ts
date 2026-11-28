import type { Edge, FileNode, GroupEdge, GroupMetrics } from '../types.js';
import { CODE_LANGS } from '../arch/metrics.js';
import { cmp } from './util.js';

/**
 * Per-group metrics and aggregated group edges from file-level edges. `groupOf` maps file id -> group id.
 *
 * Production only: `files`, `loc` and `languages` count the group's production files, its test files are counted in
 * `tests`; edges, cohesion, dependsOn / dependedOnBy and the group edges (hence group cycles) use edges whose both ends
 * are production code files (not tests, a code language: the population of the architecture layer, `productionCode` in
 * src/arch/metrics.ts), so the group edges in both directions agree with architecture.json's mutual group pairs.
 * Template edges end in HTML or CSS and drop out.
 */
export function computeMetrics(
    groupIds: string[],
    files: FileNode[],
    edges: Edge[],
    groupOf: Map<string, string>,
): { metrics: Map<string, GroupMetrics>; groupEdges: GroupEdge[] } {
    const metrics = new Map<string, GroupMetrics>();
    for (const id of groupIds) {
        metrics.set(id, { files: 0, loc: 0, tests: { files: 0, loc: 0 }, languages: {}, internalEdges: 0, outgoingEdges: 0, incomingEdges: 0, cohesion: 0, dependsOn: 0, dependedOnBy: 0 });
    }
    const langs = new Map<string, Map<string, number>>();
    const prodCode = new Set<string>();
    for (const f of files) {
        if (!f.test && CODE_LANGS.has(f.lang)) prodCode.add(f.id);
        const g = groupOf.get(f.id);
        if (g === undefined) continue;
        const m = metrics.get(g)!;
        if (f.test) {
            m.tests.files++;
            m.tests.loc += f.loc.code;
            continue;
        }
        m.files++;
        m.loc += f.loc.code;
        const l = langs.get(g) ?? langs.set(g, new Map()).get(g)!;
        l.set(f.lang, (l.get(f.lang) ?? 0) + f.loc.code);
    }
    for (const [g, l] of langs) metrics.get(g)!.languages = Object.fromEntries([...l].sort((a, b) => cmp(a[0], b[0])));

    const weights = new Map<string, number>();
    for (const e of edges) {
        if (!prodCode.has(e.from) || !prodCode.has(e.to)) continue;
        const a = groupOf.get(e.from);
        const b = groupOf.get(e.to);
        if (a !== undefined && a === b) { metrics.get(a)!.internalEdges++; continue; }
        if (a !== undefined) metrics.get(a)!.outgoingEdges++;
        if (b !== undefined) metrics.get(b)!.incomingEdges++;
        if (a !== undefined && b !== undefined) {
            const k = `${a}\0${b}`;
            weights.set(k, (weights.get(k) ?? 0) + 1);
        }
    }
    for (const m of metrics.values()) {
        const all = m.internalEdges + m.outgoingEdges + m.incomingEdges;
        m.cohesion = all ? Math.round((m.internalEdges / all) * 1000) / 1000 : 0;
    }

    const pairs = [...weights.keys()].sort(cmp).map((k) => k.split('\0') as [string, string]);
    const comp = sccIndex(groupIds, pairs);
    const groupEdges: GroupEdge[] = pairs.map(([from, to]) => ({ from, to, weight: weights.get(`${from}\0${to}`)!, inCycle: comp.get(from) === comp.get(to) }));
    for (const e of groupEdges) {
        metrics.get(e.from)!.dependsOn++;
        metrics.get(e.to)!.dependedOnBy++;
    }
    return { metrics, groupEdges };
}

/** Tarjan's strongly connected components (iterative). Returns node -> component index. */
export function sccIndex(nodes: string[], edges: [string, string][]): Map<string, number> {
    const succ = new Map<string, string[]>(nodes.map((n) => [n, []]));
    for (const [a, b] of edges) succ.get(a)!.push(b);
    const index = new Map<string, number>();
    const low = new Map<string, number>();
    const onStack = new Set<string>();
    const stack: string[] = [];
    const comp = new Map<string, number>();
    let next = 0;
    let compNo = 0;
    for (const start of nodes) {
        if (index.has(start)) continue;
        const work: [string, number][] = [[start, 0]];
        index.set(start, next); low.set(start, next); next++;
        stack.push(start); onStack.add(start);
        while (work.length) {
            const top = work[work.length - 1];
            const [v, i] = top;
            const s = succ.get(v)!;
            if (i < s.length) {
                top[1]++;
                const w = s[i];
                if (!index.has(w)) {
                    index.set(w, next); low.set(w, next); next++;
                    stack.push(w); onStack.add(w);
                    work.push([w, 0]);
                } else if (onStack.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
                continue;
            }
            work.pop();
            if (work.length) {
                const u = work[work.length - 1][0];
                low.set(u, Math.min(low.get(u)!, low.get(v)!));
            }
            if (low.get(v) === index.get(v)) {
                let w: string;
                do { w = stack.pop()!; onStack.delete(w); comp.set(w, compNo); } while (w !== v);
                compNo++;
            }
        }
    }
    return comp;
}

/** Strongly connected components with more than one member, each sorted, sorted by first member. */
export function cycles(groupIds: string[], groupEdges: GroupEdge[]): string[][] {
    const comp = sccIndex(groupIds, groupEdges.map((e) => [e.from, e.to]));
    const by = new Map<number, string[]>();
    for (const id of groupIds) (by.get(comp.get(id)!) ?? by.set(comp.get(id)!, []).get(comp.get(id)!)!).push(id);
    return [...by.values()].filter((c) => c.length > 1).map((c) => c.sort(cmp)).sort((a, b) => cmp(a[0], b[0]));
}
