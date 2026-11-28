/**
 * "Fix first": one ranked list over the kinds of root cause, each scored activity x badness (each 0..1): where the
 * problem sits. `reach` (how widely the code is used, fan-in for files and Ca for modules) is the impact of fixing it;
 * it is reported next to the priority and not multiplied in, because fan-in does not locate problems: on Artemis it
 * ranked the files of the golden problems below average, and a hotspot multiplied by it found 7 of 19 golden items in
 * 20 files where the form below finds 15 (metrics study, 2026-11-28).
 *
 * Percentiles are repo-relative: pct(x) = share of the population with a value <= x; pctPos is the same but 0 for 0,
 * so "never changed" or "no findings" contributes nothing. The formulas per kind are in the README table.
 */
import picomatch from 'picomatch';
import type { Graph } from '../types.js';
import type { AgentSummary, CouplingPair, FixItem, FixKind, MutualPair, RuleResult, Violation } from './types.js';
import type { GroupingDrift } from '../drift/index.js';
import { shortNames } from './names.js';
import type { ArchTuning } from './tuning.js';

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

export interface FixInputs {
    prod: boolean[];
    fileGroup: number[];
    fanIn: number[];
    /** Distinct production files each file imports; with the rule violations it makes the hotspot's badness. Without it
     *  (or without any rule violation in the repository) the badness is complexity and lint score. */
    fanOut?: number[];
    /** Rule-violating imports per file, as importer and as target. */
    violationsOut?: number[];
    violationsIn?: number[];
    revisions: number[];
    complexity: number[];
    complexityLabel: string;
    findingsScore: number[] | null;
    /** Most complex function per file (lizard), named in the hotspot item. */
    worst: ({ line: number; name: string; ccn: number } | null)[];
    /** God class findings (PMD), whose line is the hotspot's evidence when no function is reported. */
    godClasses?: { file: number; line: number; wmc: number | null }[];
    groupCa: number[];
    rules: RuleResult[];
    mutual: MutualPair[];
    coupling: CouplingPair[];
    months: number | null;
    /** Drift of the primary intended grouping, with Ca per group of that grouping; null without clustering. */
    drift?: GroupingDrift | null;
    driftCa?: number[] | null;
    /** Findings imported from arch-agent's findings.json (--agent-findings). */
    agent?: AgentSummary | null;
    limit?: number;
    /** Per kind enabled / max / minScore, the overall limit (when `limit` is not given) and the suppressions. */
    tuning?: ArchTuning['fixFirst'];
    /** Called once per suppressed item with the reason of the first suppression that matched it. */
    onSuppressed?: (reason: string) => void;
}

/** Repository-relative paths of an item's files: its target file and both ends of its code locations. */
function itemPaths(graph: Graph, it: FixItem): string[] {
    const fs = new Set<number>();
    if (it.file !== undefined) fs.add(it.file);
    for (const v of it.at) { fs.add(v.from); fs.add(v.to); }
    return [...fs].filter((f) => f >= 0 && f < graph.files.length).map((f) => graph.files[f].id);
}

export function fixFirst(graph: Graph, x: FixInputs): FixItem[] {
    const short = shortNames(graph.files.map((f) => f.id));
    const base = (_: Graph, f: number): string => short(f);
    const isProd = (i: number): boolean => x.prod[i];
    const pRev = percentiles(x.revisions, isProd, true);
    const pCx = percentiles(x.complexity, isProd, false);
    const pFan = percentiles(x.fanIn, isProd, false);
    const pScore = x.findingsScore ? percentiles(x.findingsScore, isProd, true) : null;
    const pCa = percentiles(x.groupCa, () => true, false);
    const gname = (g: number): string => (g >= 0 ? graph.groups[g].name : 'unassigned');
    const window = x.months ? `${x.months} months` : 'the window';
    let items: FixItem[] = [];
    /** Rule id of boundary items, for suppressions naming a rule. */
    const ruleOf = new Map<FixItem, string>();
    // first god class finding per file (lowest line), the fallback evidence line of a hotspot
    const godAt = new Map<number, { line: number; wmc: number | null }>();
    for (const gc of x.godClasses ?? []) { const o = godAt.get(gc.file); if (!o || gc.line < o.line) godAt.set(gc.file, { line: gc.line, wmc: gc.wmc }); }

    // hotspots: active files that reach for a lot and take part in rule violations (as importer or as target). A
    // repository without rule violations falls back to complexity (and lint score) as the badness.
    const viol = graph.files.map((_, f) => (x.violationsOut?.[f] ?? 0) + (x.violationsIn?.[f] ?? 0));
    const architectural = !!x.fanOut && viol.some((v, f) => x.prod[f] && v > 0);
    const pOut = percentiles(x.fanOut ?? [], isProd, false), pViol = percentiles(viol, isProd, true);
    graph.files.forEach((_, f) => {
        if (!x.prod[f] || !x.revisions[f]) return;
        const activity = pRev[f];
        const badness = architectural ? pOut[f] * pViol[f] : pScore ? (pCx[f] + pScore[f]) / 2 : pCx[f];
        const reach = pFan[f];
        const score = activity * badness;
        if (score <= 0) return;
        // the line to open: the most complex function when lizard reports one, else the god class declaration
        const w = x.worst[f], gc = godAt.get(f);
        const where = w ? `; most complex: ${w.name}, line ${w.line}` : gc ? `; god class${gc.wmc !== null ? ` (weighted method count ${gc.wmc})` : ''}, line ${gc.line}` : '';
        items.push({
            kind: 'hotspot', score: r4(score), activity: r4(activity), badness: r4(badness), reach: r4(reach), file: f,
            title: base(graph, f),
            why: `${x.revisions[f]} changes in ${window}${architectural ? `, imports ${x.fanOut![f]} files, ${viol[f]} rule-breaking ${viol[f] === 1 ? 'import' : 'imports'} (${x.violationsOut![f]} made, ${x.violationsIn![f]} received)` : ''}, ${x.complexityLabel} ${x.complexity[f]}${pScore && x.findingsScore![f] ? `, lint score ${x.findingsScore![f]}` : ''}; impact: ${x.fanIn[f]} files depend on it${where}`,
            at: [{ from: f, to: f, line: w ? w.line : gc ? gc.line : 1 }],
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
            const score = activity * badness;
            if (score <= 0) return;
            const fromG = x.fileGroup[p.violations[0].from], toG = x.fileGroup[p.violations[0].to];
            const item: FixItem = {
                kind: 'boundary', score: r4(score), activity: r4(activity), badness: r4(badness), reach: r4(reach),
                ...(fromG >= 0 && toG >= 0 && fromG !== toG ? { pair: [fromG, toG] as [number, number] } : { file: p.violations[0].from }),
                title: `${p.from} → ${p.to}: ${p.imports} ${p.imports === 1 ? 'import breaks' : 'imports break'} ${r.id}`,
                why: `${p.filePairs} file pairs reach into ${targets.length} internal ${targets.length === 1 ? 'file' : 'files'} of ${p.to}${p.enforced === false ? '; no enforcing check covers ' + p.to : ''}`,
                at: p.violations.slice(0, 5),
            };
            ruleOf.set(item, r.id);
            items.push(item);
        });
    }

    // mutual group dependencies: cutting the weaker direction breaks the cycle; fewer imports to cut ranks higher
    for (const m of x.mutual) {
        const activity = mean(uniq(m.cut.map((v) => v.from)).map((f) => pRev[f]));
        const badness = 1 / (1 + Math.log2(m.cut.length));
        const reach = (pCa[m.a] + pCa[m.b]) / 2;
        const score = activity * badness;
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
        const score = activity * badness;
        if (score <= 0) return;
        items.push({
            kind: 'coupling', score: r4(score), activity: r4(activity), badness: r4(badness), reach: r4(reach), file: c.a,
            ...(x.fileGroup[c.a] >= 0 && x.fileGroup[c.b] >= 0 ? { pair: [x.fileGroup[c.a], x.fileGroup[c.b]] as [number, number] } : {}),
            title: `${base(graph, c.a)} ↔ ${base(graph, c.b)} change together`,
            why: `${c.shared} shared commits (${Math.round(c.degree * 100)}% of their changes) across modules ${gname(x.fileGroup[c.a])} and ${gname(x.fileGroup[c.b])}, no import between them`,
            at: [{ from: c.a, to: c.b, line: 1 } as Violation, { from: c.b, to: c.a, line: 1 } as Violation],
        });
    });

    // grouping drift: a static disagreement between the intended and the actual structure, so activity only lifts it
    // (0.5 + 0.5 x changes percentile) and never removes it
    if (x.drift) {
        const d = x.drift;
        const dg = (g: number | undefined): number => (g !== undefined && g >= 0 ? d.viewGroup[g] : -1);
        const lift = (fs: number[]): number => 0.5 + 0.5 * mean(fs.filter((f) => x.prod[f]).map((f) => pRev[f]));
        const pDCa = percentiles(x.driftCa ?? d.groups.map(() => 0), () => true, false);
        const refClusters = d.clusters.find((t) => d.findings.some((it) => it.cluster && it.cluster.algorithm === t.algorithm && it.type === 'fused'));
        const pSize = refClusters ? percentiles(refClusters.clusters.map((c) => c.size), () => true, false) : [];
        const groupFiles = d.groups.map(() => [] as number[]);
        d.files.own.forEach((g, f) => { if (g >= 0 && d.files.away[f] >= 0) groupFiles[g].push(f); });
        d.findings.forEach((it, index) => {
            let activity: number, reach: number;
            if (it.type === 'misplaced') { activity = lift([it.file!]); reach = pFan[it.file!]; }
            else if (it.type === 'split') { activity = lift(groupFiles[it.group!]); reach = pDCa[it.group!]; }
            else {
                activity = lift(it.files);
                const ci = refClusters ? refClusters.clusters.findIndex((c) => c.cluster === it.cluster!.cluster) : -1;
                reach = ci >= 0 ? pSize[ci] : 0;
            }
            const badness = it.badness * it.stability;
            const score = activity * badness;
            if (score <= 0) return;
            const a = dg(it.group), b = dg(it.target);
            items.push({
                kind: 'drift', score: r4(score), activity: r4(activity), badness: r4(badness), reach: r4(reach),
                ...(it.file !== undefined ? { file: it.file } : {}),
                ...(it.type === 'split' && a >= 0 ? { group: a } : {}),
                ...(it.type !== 'split' && a >= 0 && b >= 0 && a !== b ? { pair: [a, b] as [number, number] } : {}),
                title: it.title, why: it.why, at: it.at.slice(0, 5), drift: { type: it.type, index },
            });
        });
    }

    // arch-agent findings (rule-check + LLM review): activity lifts the score, badness follows arch-agent's score,
    // and reach uses a floor so leaf entry points (e.g. controllers with fanIn 0) still rank.
    if (x.agent?.findings.length) {
        const afs = x.agent.findings;
        const pAgent = percentiles(afs.map((af) => af.score), () => true, false);
        afs.forEach((af, index) => {
            const locs = uniq([af.file, ...af.at.map((v) => v.from)].filter((f): f is number => f !== undefined && x.prod[f]));
            const activity = 0.5 + 0.5 * mean(locs.map((f) => pRev[f]));
            const badness = af.score > 0 ? pAgent[index] : 1 / (1 + Math.log2(Math.max(1, af.rank || index + 1)));
            const reachRaw = af.file !== undefined && x.prod[af.file] ? pFan[af.file] : mean(locs.map((f) => pFan[f]));
            const reach = 0.2 + 0.8 * reachRaw;
            const score = activity * badness;
            if (score <= 0) return;
            items.push({
                kind: 'agent', score: r4(score), activity: r4(activity), badness: r4(badness), reach: r4(reach),
                ...(af.file !== undefined ? { file: af.file } : {}),
                ...(af.group !== undefined ? { group: af.group } : {}),
                ...(af.pair ? { pair: af.pair } : {}),
                title: af.title,
                why: af.explanation,
                at: af.at.slice(0, 5),
                agent: {
                    id: af.id, origin: af.origin, kind: af.kind,
                    ...(af.ruleId ? { ruleId: af.ruleId } : {}),
                    rank: af.rank,
                    ...(af.origin !== 'rule-check' ? { confidence: af.confidence } : {}),
                    explanation: af.explanation,
                    suggestedFix: af.suggestedFix,
                    ...(af.confirmedBy?.length ? { confirmedBy: af.confirmedBy } : {}),
                    ...(af.confirms?.length ? { confirms: af.confirms } : {}),
                    ...(af.candidate ? { candidate: af.candidate } : {}),
                    ...(af.verdict ? { verdict: af.verdict } : {}),
                    ...(af.signals?.length ? { signals: af.signals } : {}),
                    ...(af.source ? { source: af.source } : {}),
                    ...(af.impact ? { impact: af.impact } : {}),
                    ...(af.effort ? { effort: af.effort } : {}),
                },
            });
        });
    }

    // tuning: disabled kinds, items below their kind's minimum score and suppressed items leave before the ranking
    const t = x.tuning;
    if (t) {
        const sup = t.suppress.map((s) => ({ s, match: picomatch(s.paths, { dot: true }) }));
        items = items.filter((it) => {
            const k = t.kinds[it.kind];
            if (k && (!k.enabled || it.score < k.minScore)) return false;
            if (!sup.length) return true;
            const rule = it.kind === 'boundary' ? ruleOf.get(it) : it.agent?.ruleId;
            const paths = itemPaths(graph, it);
            const hit = sup.find(({ s, match }) => (s.kind === undefined || s.kind === it.kind) && (s.rule === undefined || s.rule === rule) && paths.some((p) => match(p)));
            if (!hit) return true;
            x.onSuppressed?.(hit.s.reason);
            return false;
        });
    }

    // Interleave the kinds so that one kind cannot crowd out the others: the best item of every kind first (in score
    // order), then the second best of every kind, and so on. Scores of different kinds are not on one scale.
    const byScore = (a: FixItem, b: FixItem): number => b.score - a.score || a.kind.localeCompare(b.kind) || a.title.localeCompare(b.title);
    const byKind = new Map<string, FixItem[]>();
    for (const it of items.sort(byScore)) (byKind.get(it.kind) ?? byKind.set(it.kind, []).get(it.kind)!).push(it);
    const interleaveSub = (kind: string, keyOf: (it: FixItem) => string) => {
        const list = byKind.get(kind);
        if (!list) return;
        const sub = new Map<string, FixItem[]>();
        for (const it of list) { const k = keyOf(it); (sub.get(k) ?? sub.set(k, []).get(k)!).push(it); }
        const mixed: FixItem[] = [];
        for (let r = 0; mixed.length < list.length; r++) mixed.push(...[...sub.values()].filter((l) => l.length > r).map((l) => l[r]).sort(byScore));
        byKind.set(kind, mixed);
    };
    // the same inside drift (misplaced, split, fused) and agent (review, rule-check)
    interleaveSub('drift', (it) => it.drift!.type);
    interleaveSub('agent', (it) => it.agent!.origin);
    if (t) for (const [kind, list] of byKind) { const max = t.kinds[kind as FixKind]?.max; if (max !== null && max !== undefined) byKind.set(kind, list.slice(0, Math.max(0, max))); }
    const limit = x.limit ?? t?.limit ?? 100;
    const out: FixItem[] = [];
    for (let r = 0; out.length < limit; r++) {
        const round = [...byKind.values()].filter((l) => l.length > r).map((l) => l[r]);
        if (!round.length) break;
        out.push(...round.sort(byScore));
    }
    return out.slice(0, limit);
}
