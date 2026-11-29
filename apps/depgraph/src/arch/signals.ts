/**
 * Combined signals: the per-file and per-module-pair evidence that located real architecture problems in the metrics
 * study (2026-11-28), computed from one build's graph and architecture layer. Written to `signals.json`.
 *
 * What the study found, and what this file therefore computes:
 *   - most file metrics follow size; what adds information is what a file reaches for (the outgoing coupling profile:
 *     files, other modules and data-access files it imports) and the rule violations it takes part in, counted for
 *     both sides (as importer and as target);
 *   - the layer of a file is a signal by itself, so "large" is judged within the file's role (entry layer: the
 *     controllers / resources of a module);
 *   - fan-in does not locate problems. It is kept as `impact` and never multiplied into a score.
 *
 * Every factor is a percentile within the file's part (the modules file entry, e.g. server or client; the whole
 * production code without a modules file), so a score is 0..1 and has no tuned weight:
 *
 *   hotspot        P+(revisions) x P(fan-out) x P+(rule violations as importer or target)
 *   godClass       P(complexity) x P(fan-out) x P+(other modules imported)
 *   fatController  entry-layer files only: Prole(complexity) x Prole(fan-out), percentiles among the entry-layer files
 *   boundary       per pair of modules: mean of P+(violating imports), P+(min of the imports each way),
 *                  P+(hidden co-change pairs), P+(misplaced files), percentiles among the pairs with any import
 *
 * P = share of the population with a value at or below; P+ = the same, 0 for 0. Pure and deterministic.
 */
import type { Graph } from '../types.js';
import { percentiles } from './fixfirst.js';
import type { ArchTuning } from './tuning.js';
import type { ArchResult } from './types.js';

/** Layers whose files answer requests and should delegate (the role "entry"). */
export const ENTRY_LAYERS = ['web', 'rest', 'controller', 'controllers', 'resource', 'resources', 'handler', 'handlers', 'endpoint', 'endpoints', 'routes', 'views'];
/** Layers whose files are the data access of a module (the role "data"). */
export const DATA_LAYERS = ['repository', 'repositories', 'dao', 'persistence', 'db'];

export type SignalRole = 'entry' | 'data' | 'other';
export type FileSignal = 'hotspot' | 'godClass' | 'fatController';

export interface SignalLine { line: number; to: string }

export interface FileSignals {
    path: string;
    module: string | null;
    part: string | null;
    layer: string | null;
    role: SignalRole;
    /** 0..1 per signal; 0 = the signal does not apply. */
    scores: Record<FileSignal, number>;
    /** The outgoing coupling profile and the other raw numbers behind the scores. */
    profile: {
        loc: number; revisions: number; complexity: number; fanOut: number;
        /** Distinct other modules the file imports from. */
        modulesImported: number;
        /** Imported files that sit in a data-access layer. */
        dataImports: number;
        /** Rule-violating imports the file makes / that target it. */
        violationsOut: number; violationsIn: number;
    };
    /** How widely the file is used. Shown next to a finding; never part of a score. */
    impact: { fanIn: number; modulesImporting: number };
    /** Lines behind the scores: rule-violating imports of the file (first 12) and the god class declaration. */
    evidence: { violations: SignalLine[]; godClass?: { line: number; wmc: number | null; atfd: number | null; tcc: number | null } };
}

export interface PairSignals {
    a: string;
    b: string;
    score: number;
    /** How many of the four components are non-zero. */
    kinds: number;
    /** Rule-violating imports between the two modules, both directions. */
    violations: number;
    /** Imports a -> b and b -> a. */
    ab: number; ba: number;
    /** File pairs across the two that change together without an import either way (history.coupling). */
    hidden: number;
    /** Files of one that the drift analysis places in the other. */
    misplaced: number;
    /** True when one of the two is a shared kernel module. */
    kernel: boolean;
    evidence: { violations: { from: string; line: number; to: string }[]; hidden: { a: string; b: string; shared: number }[]; misplaced: string[] };
}

export interface SignalsFile {
    version: 1;
    repo: string;
    commit: string | null;
    /** What a "module" is in this file: the declared modules, or depgraph's feature groups without a modules file. */
    grouping: 'modules' | 'groups';
    formulas: Record<FileSignal | 'boundary', string>;
    entryLayers: string[];
    dataLayers: string[];
    population: { files: number; parts: Record<string, number>; entryFiles: number; pairs: number; ruleViolations: number };
    /** Production code files with any score or rule violation, by their best score (then path). */
    files: FileSignals[];
    /** Module pairs with any import between them, by score (then name). */
    pairs: PairSignals[];
}

const r4 = (x: number): number => Math.round(x * 10000) / 10000;

export function computeSignals(graph: Graph, arch: ArchResult, tuning?: ArchTuning['signals']): SignalsFile {
    const entryLayers = tuning?.entryLayers ?? ENTRY_LAYERS, dataLayers = tuning?.dataLayers ?? DATA_LAYERS;
    const n = graph.files.length;
    const A = arch.files;
    const index = new Map<string, number>(graph.files.map((f, i) => [f.id, i]));
    const dm = graph.modules;
    const moduleOf = (i: number): string | null => (dm ? dm.assignment[i] : graph.files[i].group ?? null);
    const partOf = (i: number): string | null => (dm ? dm.part[i] : null);
    const layerOf = (i: number): string | null => (dm ? dm.layer?.[i] ?? null : null);
    const role = (i: number): SignalRole => { const l = layerOf(i); return l && entryLayers.includes(l) ? 'entry' : l && dataLayers.includes(l) ? 'data' : 'other'; };

    // distinct production dependencies, with the modules on both ends
    const out: number[][] = Array.from({ length: n }, () => []), inc: number[][] = Array.from({ length: n }, () => []);
    const seen = new Set<number>();
    for (const e of graph.edges) {
        const f = index.get(e.from), t = index.get(e.to);
        if (f === undefined || t === undefined || f === t || !A.prod[f] || !A.prod[t] || seen.has(f * n + t)) continue;
        seen.add(f * n + t); out[f].push(t); inc[t].push(f);
    }
    const others = (i: number, list: number[]): number => new Set(list.map(moduleOf).filter((m) => m !== null && m !== moduleOf(i))).size;
    const modulesImported = graph.files.map((_, i) => others(i, out[i])), modulesImporting = graph.files.map((_, i) => others(i, inc[i]));
    const dataImports = graph.files.map((_, i) => out[i].filter((t) => role(t) === 'data').length);

    // rule violations, both sides, with their lines
    const vLines: SignalLine[][] = Array.from({ length: n }, () => []);
    const pairKey = (x: string, y: string): string => (x < y ? `${x}\u0000${y}` : `${y}\u0000${x}`);
    const pairViol = new Map<string, { n: number; ev: { from: string; line: number; to: string }[] }>();
    let ruleViolations = 0;
    for (const r of arch.rules) for (const p of r.pairs) for (const v of p.violations) {
        ruleViolations++;
        vLines[v.from].push({ line: v.line, to: graph.files[v.to].id });
        const ma = moduleOf(v.from), mb = moduleOf(v.to);
        if (ma !== null && mb !== null && ma !== mb) {
            const e = pairViol.get(pairKey(ma, mb)) ?? pairViol.set(pairKey(ma, mb), { n: 0, ev: [] }).get(pairKey(ma, mb))!;
            e.n++; if (e.ev.length < 8) e.ev.push({ from: graph.files[v.from].id, line: v.line, to: graph.files[v.to].id });
        }
    }
    for (const l of vLines) l.sort((x, y) => x.line - y.line || x.to.localeCompare(y.to));
    const viol = graph.files.map((_, i) => A.violationsOut[i] + A.violationsIn[i]);

    // percentiles within the part
    const parts = [...new Set(graph.files.map((_, i) => (A.prod[i] ? partOf(i) ?? '' : null)).filter((p): p is string => p !== null))].sort();
    const within = (values: number[], positiveOnly: boolean, only: (i: number) => boolean = () => true): number[] => {
        const res = new Array<number>(n).fill(0);
        for (const p of parts) { const inPart = (i: number): boolean => A.prod[i] && (partOf(i) ?? '') === p && only(i); const pp = percentiles(values, inPart, positiveOnly); pp.forEach((v, i) => { if (inPart(i)) res[i] = v; }); }
        return res;
    };
    const isEntry = (i: number): boolean => role(i) === 'entry';
    const pRev = within(A.revisions, true), pOut = within(A.fanOut, false), pViol = within(viol, true), pCx = within(A.complexity, false), pMods = within(modulesImported, true);
    const eCx = within(A.complexity, false, isEntry), eOut = within(A.fanOut, false, isEntry);
    const god = new Map<number, { line: number; wmc: number | null; atfd: number | null; tcc: number | null }>();
    for (const g of arch.godClasses) { const o = god.get(g.file); if (!o || g.line < o.line) god.set(g.file, { line: g.line, wmc: g.wmc, atfd: g.atfd, tcc: g.tcc }); }

    const files: FileSignals[] = [];
    graph.files.forEach((f, i) => {
        if (!A.prod[i]) return;
        const scores = { hotspot: r4(pRev[i] * pOut[i] * pViol[i]), godClass: r4(pCx[i] * pOut[i] * pMods[i]), fatController: isEntry(i) ? r4(eCx[i] * eOut[i]) : 0 };
        if (!scores.hotspot && !scores.godClass && !scores.fatController && !viol[i]) return;
        const g = god.get(i);
        files.push({
            path: f.id, module: moduleOf(i), part: partOf(i), layer: layerOf(i), role: role(i), scores,
            profile: { loc: f.loc.code, revisions: A.revisions[i], complexity: A.complexity[i], fanOut: A.fanOut[i], modulesImported: modulesImported[i], dataImports: dataImports[i], violationsOut: A.violationsOut[i], violationsIn: A.violationsIn[i] },
            impact: { fanIn: A.fanIn[i], modulesImporting: modulesImporting[i] },
            evidence: { violations: vLines[i].slice(0, 12), ...(g ? { godClass: g } : {}) },
        });
    });
    const best = (x: FileSignals): number => Math.max(x.scores.hotspot, x.scores.godClass, x.scores.fatController);
    files.sort((x, y) => best(y) - best(x) || x.path.localeCompare(y.path));

    // module pairs
    const imports = new Map<string, number>(); // "a\0b" directed
    for (let f = 0; f < n; f++) for (const t of out[f]) { const ma = moduleOf(f), mb = moduleOf(t); if (ma !== null && mb !== null && ma !== mb) imports.set(`${ma}\u0000${mb}`, (imports.get(`${ma}\u0000${mb}`) ?? 0) + 1); }
    const hidden = new Map<string, { a: string; b: string; shared: number }[]>();
    for (const c of arch.coupling) { const ma = moduleOf(c.a), mb = moduleOf(c.b); if (ma === null || mb === null || ma === mb) continue; const k = pairKey(ma, mb); (hidden.get(k) ?? hidden.set(k, []).get(k)!).push({ a: graph.files[c.a].id, b: graph.files[c.b].id, shared: c.shared }); }
    const misplaced = new Map<string, string[]>();
    const dg = arch.drift ? arch.drift.groupings.find((x) => x.id === (dm ? 'modules' : 'features')) ?? null : null;
    if (dg) dg.files.misplaced.forEach((m, i) => { if (!m || !A.prod[i]) return; const own = moduleOf(i), to = dg.files.best[i] >= 0 ? dg.names[dg.files.best[i]] : null; if (own === null || to === null || own === to) return; const k = pairKey(own, to); (misplaced.get(k) ?? misplaced.set(k, []).get(k)!).push(graph.files[i].id); });
    const keys = [...new Set([...imports.keys()].map((k) => { const [x, y] = k.split('\u0000'); return pairKey(x, y); }))].sort();
    const rows = keys.map((k) => { const [a, b] = k.split('\u0000'); const ab = imports.get(`${a}\u0000${b}`) ?? 0, ba = imports.get(`${b}\u0000${a}`) ?? 0; return { k, a, b, ab, ba, v: pairViol.get(k)?.n ?? 0, m: Math.min(ab, ba), h: hidden.get(k)?.length ?? 0, d: misplaced.get(k)?.length ?? 0 }; });
    const all = (): boolean => true;
    const P = (pick: (r: (typeof rows)[number]) => number): number[] => percentiles(rows.map(pick), all, true);
    const pv = P((r) => r.v), pm = P((r) => r.m), ph = P((r) => r.h), pd = P((r) => r.d);
    const shared = new Set(dm?.shared ?? []);
    const pairs: PairSignals[] = rows.map((r, j) => ({
        a: r.a, b: r.b, score: r4((pv[j] + pm[j] + ph[j] + pd[j]) / 4), kinds: [r.v, r.m, r.h, r.d].filter((x) => x > 0).length,
        violations: r.v, ab: r.ab, ba: r.ba, hidden: r.h, misplaced: r.d, kernel: shared.has(r.a) || shared.has(r.b),
        evidence: { violations: pairViol.get(r.k)?.ev ?? [], hidden: (hidden.get(r.k) ?? []).slice(0, 5), misplaced: (misplaced.get(r.k) ?? []).slice(0, 5) },
    })).sort((x, y) => y.score - x.score || x.a.localeCompare(y.a) || x.b.localeCompare(y.b));

    const partCounts: Record<string, number> = {};
    graph.files.forEach((_, i) => { if (A.prod[i]) { const p = partOf(i) ?? '(none)'; partCounts[p] = (partCounts[p] ?? 0) + 1; } });
    return {
        version: 1, repo: graph.repo.name, commit: graph.repo.commit, grouping: dm ? 'modules' : 'groups',
        formulas: {
            hotspot: 'P+(revisions) x P(fan-out) x P+(rule violations as importer or target)',
            godClass: 'P(complexity) x P(fan-out) x P+(other modules imported)',
            fatController: 'entry-layer files: Prole(complexity) x Prole(fan-out)',
            boundary: 'mean of P+(violating imports), P+(min of the imports each way), P+(hidden co-change pairs), P+(misplaced files)',
        },
        entryLayers, dataLayers,
        population: { files: arch.codeFiles, parts: partCounts, entryFiles: graph.files.filter((_, i) => A.prod[i] && isEntry(i)).length, pairs: pairs.length, ruleViolations },
        files, pairs,
    };
}
