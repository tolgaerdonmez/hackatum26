/**
 * "Fix first": one ranked list over four kinds of root cause, each scored activity x badness x reach (each 0..1),
 * the combination rule of the layer 1 research (docs/research/2026-11-27-architecture-analysis/layer-1-rules.md).
 *
 * Percentiles are repo-relative: pct(x) = share of the population with a value <= x; pctPos is the same but 0 for 0,
 * so "never changed" or "no findings" contributes nothing. The formulas per kind are in the README table.
 */
import path from 'node:path';
import type { Graph } from '../types.js';
import type { CouplingPair, FixItem, MutualPair, RuleResult, Violation } from './types.js';

export function percentiles(values: number[], include: (i: number) => boolean, positiveOnly: boolean): number[] {
    const pop: number[] = [];
    values.forEach((v, i) => { if (include(i)) pop.push(v); });
    pop.sort((a, b) => a - b);
    const upper = (x: number): number => { let lo = 0, hi = pop.length; while (lo < hi) { const m = (lo + hi) >> 1; if (pop[m] <= x) lo = m + 1; else hi = m; } return lo; };
    return values.map((v, i) => (!include(i) || !pop.length || (positiveOnly && v <= 0) ? 0 : upper(v) / pop.length));
}

const mean = (xs: number[]): number => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
const r4 = (x: number): number => Math.round(x * 10000) / 10000;
const uniq = (xs: number[]): number[] => [...new Set(xs)];
const base = (graph: Graph, f: number): string => path.posix.basename(graph.files[f].id);

export interface FixInputs {
    prod: boolean[];
    fileGroup: number[];
    fanIn: number[];
    revisions: number[];
    complexity: number[];
    complexityLabel: string;
    findingsScore: number[] | null;
    /** Most complex function per file (lizard), named in the hotspot item. */
    worst: ({ line: number; name: string; ccn: number } | null)[];
    groupCa: number[];
    rules: RuleResult[];
    mutual: MutualPair[];
    coupling: CouplingPair[];
    months: number | null;
    limit?: number;
}

export function fixFirst(graph: Graph, x: FixInputs): FixItem[] {
    const isProd = (i: number): boolean => x.prod[i];
    const pRev = percentiles(x.revisions, isProd, true);
    const pCx = percentiles(x.complexity, isProd, false);
    const pFan = percentiles(x.fanIn, isProd, false);
    const pScore = x.findingsScore ? percentiles(x.findingsScore, isProd, true) : null;
    const pCa = percentiles(x.groupCa, () => true, false);
    const gname = (g: number): string => (g >= 0 ? graph.groups[g].name : 'unassigned');
    const window = x.months ? `${x.months} months` : 'the window';
    const items: FixItem[] = [];

    // hotspots: active, complex (and finding-heavy) files many others depend on
    graph.files.forEach((_, f) => {
        if (!x.prod[f] || !x.revisions[f]) return;
        const activity = pRev[f];
        const badness = pScore ? (pCx[f] + pScore[f]) / 2 : pCx[f];
        const reach = pFan[f];
        const score = activity * badness * reach;
        if (score <= 0) return;
        const w = x.worst[f];
        items.push({
            kind: 'hotspot', score: r4(score), activity: r4(activity), badness: r4(badness), reach: r4(reach), file: f,
            title: `Hotspot ${base(graph, f)}`,
            why: `${x.revisions[f]} changes in ${window}, ${x.complexityLabel} ${x.complexity[f]}${pScore && x.findingsScore![f] ? `, finding score ${x.findingsScore![f]}` : ''}, ${x.fanIn[f]} files depend on it${w ? `; most complex function ${w.name} (CCN ${w.ccn})` : ''}`,
            at: [{ from: f, to: f, line: w ? w.line : 1 }],
        });
    });

    // boundary violations of repo-declared rules, one item per rule and module pair (the root cause)
    for (const r of x.rules) {
        const counts = r.pairs.map((p) => p.imports);
        const pPair = percentiles(counts, () => true, false);
        r.pairs.forEach((p, pi) => {
            const importers = uniq(p.violations.map((v) => v.from));
            const targets = uniq(p.violations.map((v) => v.to));
            const activity = mean(importers.map((f) => pRev[f]));
            const badness = pPair[pi];
            const reach = mean(targets.map((f) => pFan[f]));
            const score = activity * badness * reach;
            if (score <= 0) return;
            const fromG = x.fileGroup[p.violations[0].from], toG = x.fileGroup[p.violations[0].to];
            items.push({
                kind: 'boundary', score: r4(score), activity: r4(activity), badness: r4(badness), reach: r4(reach),
                ...(fromG >= 0 && toG >= 0 && fromG !== toG ? { pair: [fromG, toG] as [number, number] } : { file: p.violations[0].from }),
                title: `${p.from} → ${p.to}: ${p.imports} ${p.imports === 1 ? 'import breaks' : 'imports break'} ${r.id}`,
                why: `${p.filePairs} file pairs reach into ${targets.length} internal ${targets.length === 1 ? 'file' : 'files'} of ${p.to}${p.enforced === false ? '; no enforcing check covers ' + p.to : ''}`,
                at: p.violations.slice(0, 5),
            });
        });
    }

    // mutual group dependencies: cutting the weaker direction breaks the cycle; fewer imports to cut ranks higher
    for (const m of x.mutual) {
        const activity = mean(uniq(m.cut.map((v) => v.from)).map((f) => pRev[f]));
        const badness = 1 / (1 + Math.log2(m.cut.length));
        const reach = (pCa[m.a] + pCa[m.b]) / 2;
        const score = activity * badness * reach;
        if (score <= 0) continue;
        items.push({
            kind: 'cycle', score: r4(score), activity: r4(activity), badness: r4(badness), reach: r4(reach), pair: [m.cutFrom, m.cutTo],
            title: `Cut ${m.cut.length} ${m.cut.length === 1 ? 'import' : 'imports'} ${gname(m.cutFrom)} → ${gname(m.cutTo)}`,
            why: `${gname(m.a)} and ${gname(m.b)} depend on each other (${m.cutFrom === m.a ? m.ab : m.ba} vs ${m.cutFrom === m.a ? m.ba : m.ab} imports); the weaker direction is the cheapest cut`,
            at: m.cut.slice(0, 5),
        });
    }

    // change coupling across groups without a static dependency: a hidden dependency
    const pShared = percentiles(x.coupling.map((c) => c.shared), () => true, false);
    x.coupling.forEach((c, ci) => {
        const activity = pShared[ci];
        const badness = Math.min(1, c.degree);
        const reach = (pFan[c.a] + pFan[c.b]) / 2;
        const score = activity * badness * reach;
        if (score <= 0) return;
        items.push({
            kind: 'coupling', score: r4(score), activity: r4(activity), badness: r4(badness), reach: r4(reach), file: c.a,
            ...(x.fileGroup[c.a] >= 0 && x.fileGroup[c.b] >= 0 ? { pair: [x.fileGroup[c.a], x.fileGroup[c.b]] as [number, number] } : {}),
            title: `${base(graph, c.a)} and ${base(graph, c.b)} change together`,
            why: `${c.shared} shared commits (${Math.round(c.degree * 100)}% coupling) across ${gname(x.fileGroup[c.a])} and ${gname(x.fileGroup[c.b])}, no static dependency`,
            at: [{ from: c.a, to: c.b, line: 1 } as Violation, { from: c.b, to: c.a, line: 1 } as Violation],
        });
    });

    // Interleave the kinds so that one kind cannot crowd out the others: the best item of every kind first (in score
    // order), then the second best of every kind, and so on. Scores of different kinds are not on one scale.
    const byScore = (a: FixItem, b: FixItem): number => b.score - a.score || a.kind.localeCompare(b.kind) || a.title.localeCompare(b.title);
    const byKind = new Map<string, FixItem[]>();
    for (const it of items.sort(byScore)) (byKind.get(it.kind) ?? byKind.set(it.kind, []).get(it.kind)!).push(it);
    const out: FixItem[] = [];
    for (let r = 0; out.length < (x.limit ?? 100); r++) {
        const round = [...byKind.values()].filter((l) => l.length > r).map((l) => l[r]);
        if (!round.length) break;
        out.push(...round.sort(byScore));
    }
    return out.slice(0, x.limit ?? 100);
}
