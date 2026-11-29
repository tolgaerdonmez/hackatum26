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
import type { AgentSummary, CouplingPair, FixItem, FixKind, Location, MutualPair, RuleResult } from './types.js';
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
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
/** At most KIND_CAP items of one kind in any KIND_WINDOW consecutive places of Fix first. */
export const KIND_CAP = 2, KIND_WINDOW = 5;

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
    worst: ({ line: number; end?: number; name: string; ccn: number } | null)[];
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
        const loc: Location = w
            ? { from: f, to: f, line: w.line, ...(w.end ? { end: w.end } : {}), note: `most complex function \`${w.name}\`, complexity ${w.ccn}` }
            : gc ? { from: f, to: f, line: gc.line, note: `class declaration${gc.wmc !== null ? `, weighted method count ${gc.wmc}` : ''}` }
            : { from: f, to: f, line: 1 };
        const start = w ? ` Start with \`${w.name}\` (line ${w.line}, complexity ${w.ccn}).` : gc ? ` Start at the class declaration, line ${gc.line}.` : '';
        items.push({
            kind: 'hotspot', score: r4(score), activity: r4(activity), badness: r4(badness), reach: r4(reach), file: f,
            title: base(graph, f),
            why: `${x.revisions[f]} changes in ${window}${architectural ? `, imports ${x.fanOut![f]} files, ${viol[f]} rule-breaking ${viol[f] === 1 ? 'import' : 'imports'} (${x.violationsOut![f]} made, ${x.violationsIn![f]} received)` : ''}, ${x.complexityLabel} ${x.complexity[f]}${pScore && x.findingsScore![f] ? `, lint score ${x.findingsScore![f]}` : ''}; impact: ${x.fanIn[f]} files depend on it${where}`,
            action: `Split ${base(graph, f)}: move one responsibility into its own class or module${x.violationsOut?.[f] ? `, and drop the ${plural(x.violationsOut[f], 'rule-breaking import')} it makes` : ''}. It changed ${plural(x.revisions[f], 'time')} in ${window}${x.fanIn[f] ? ` and ${plural(x.fanIn[f], 'file')} depend on it, so every change reaches far` : ''}.${start}`,
            at: [loc],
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
                action: `Route the ${plural(p.imports, 'import')} from ${p.from} into ${p.to}'s internals through ${p.to}'s public API, or move the code they need into ${p.to}; the first is ${base(graph, p.violations[0].from)}:${p.violations[0].line}.`,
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
            action: (() => {
                const from = gname(m.cutFrom), to = gname(m.cutTo), back = m.cutFrom === m.a ? m.ba : m.ab, v = m.cut[0];
                return `Remove or invert ${m.cut.length === 1 ? 'the import' : `the ${m.cut.length} imports`} of ${to} in ${from} (${m.cut.length === 1 ? '' : 'first: '}${base(graph, v.from)}:${v.line}), so ${from} no longer depends on ${to}; the ${plural(back, 'import')} the other way stay.`;
            })(),
            at: m.cut.slice(0, 5),
        });
    }

    // change coupling across groups without a static dependency: a hidden dependency. Pairs that share a file are one
    // item (five runtime modules that change together are one problem, not ten pairs), scored by its strongest pair.
    const pShared = percentiles(x.coupling.map((c) => c.shared), () => true, false);
    const strong = x.coupling.map((c, ci) => ({ c, activity: pShared[ci], badness: Math.min(1, c.degree) })).filter((p) => p.activity * p.badness > 0);
    const parent = new Map<number, number>();
    const find = (f: number): number => { let r = f; while (parent.get(r) !== r) r = parent.get(r)!; parent.set(f, r); return r; };
    for (const { c } of strong) for (const f of [c.a, c.b]) if (!parent.has(f)) parent.set(f, f);
    for (const { c } of strong) { const a = find(c.a), b = find(c.b); if (a !== b) parent.set(Math.max(a, b), Math.min(a, b)); }
    const clusters = new Map<number, typeof strong>();
    for (const p of strong) { const r = find(p.c.a); (clusters.get(r) ?? clusters.set(r, []).get(r)!).push(p); }
    for (const pairs of clusters.values()) {
        pairs.sort((p, q) => q.activity * q.badness - p.activity * p.badness || p.c.a - q.c.a || p.c.b - q.c.b);
        const best = pairs[0], c = best.c;
        // files by how much they share with the others, each with the partner it shares most with
        const shared = new Map<number, { total: number; partner: number; most: number }>();
        for (const { c: q } of pairs) for (const [f, o] of [[q.a, q.b], [q.b, q.a]]) {
            const s = shared.get(f) ?? { total: 0, partner: o, most: -1 };
            s.total += q.shared;
            if (q.shared > s.most) { s.most = q.shared; s.partner = o; }
            shared.set(f, s);
        }
        const files = [...shared].sort((p, q) => q[1].total - p[1].total || p[0] - q[0]).map(([f]) => f);
        const groups = uniq(files.map((f) => x.fileGroup[f]));
        const names = groups.map(gname);
        const score = best.activity * best.badness;
        const title = files.length === 2
            ? `${base(graph, c.a)} ↔ ${base(graph, c.b)} change together`
            : `${files.length} files change together: ${files.slice(0, 2).map((f) => base(graph, f)).join(', ')} and ${plural(files.length - 2, 'more', 'more')}`;
        items.push({
            kind: 'coupling', score: r4(score), activity: r4(best.activity), badness: r4(best.badness), reach: r4(mean(files.map((f) => pFan[f]))), file: files[0],
            ...(x.fileGroup[c.a] >= 0 && x.fileGroup[c.b] >= 0 ? { pair: [x.fileGroup[c.a], x.fileGroup[c.b]] as [number, number] } : {}),
            title,
            why: files.length === 2
                ? `${c.shared} shared commits (${Math.round(c.degree * 100)}% of their changes) across modules ${gname(x.fileGroup[c.a])} and ${gname(x.fileGroup[c.b])}, no import between them`
                : `${plural(pairs.length, 'pair')} of them change together, the strongest ${base(graph, c.a)} and ${base(graph, c.b)} in ${c.shared} shared commits (${Math.round(c.degree * 100)}% of their changes), across ${names.length === 1 ? `module ${names[0]}` : `modules ${names.join(', ')}`}; no import between them`,
            action: `They change together without importing each other, so they share a concept nobody owns: put that logic in one place${files.length > 2 ? ' the others call' : ''}, or make the dependency explicit. Start with the lines they last changed together.`,
            at: files.slice(0, 8).map((f) => ({ from: f, to: shared.get(f)!.partner, line: 1 })),
        });
    }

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
                action: it.type === 'misplaced'
                    ? `Move ${base(graph, it.file!)} to ${b >= 0 ? gname(b) : 'the module it depends on'}, or give that module an API it can use from where it is.`
                    : it.type === 'split'
                        ? `Split ${a >= 0 ? gname(a) : 'the module'} along the parts it falls apart into, or tie them together through one API.`
                        : `Merge ${a >= 0 && b >= 0 ? `${gname(a)} and ${gname(b)}` : 'the two modules'}, or cut the dependencies between them${it.at[0] ? ` (first: ${base(graph, it.at[0].from)}:${it.at[0].line})` : ''}.`,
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
            // the most active cited file: a finding that spans hundreds of files is not diluted by the quiet ones
            const activity = 0.5 + 0.5 * Math.max(0, ...locs.map((f) => pRev[f]));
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
                action: af.suggestedFix.trim() || 'Fix what the finding describes, at the locations below.',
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

    // One problem, one item: items whose first location is the same line of the same file (a depgraph cycle, the rule
    // check and arch-agent's rule checks on one import) are merged into the best-scored one, which lists the others in
    // `also`. Then one ranking on the priority, at two decimals; on a tie, the item more analyses agree on goes first. At
    // most KIND_CAP items of one kind stand in any KIND_WINDOW consecutive places, so one kind cannot crowd out the
    // others (a later item of another kind moves up instead). Measured on the Artemis golden set (2026-11-29), this
    // puts as many or more golden problems in the first 5, 10, 20 and 50 places than the kinds taking turns.
    const byScore = (a: FixItem, b: FixItem): number => b.score - a.score || a.kind.localeCompare(b.kind) || a.title.localeCompare(b.title);
    items.sort(byScore);
    if (t) {
        const seen = new Map<FixKind, number>();
        items = items.filter((it) => { const max = t.kinds[it.kind]?.max, n = seen.get(it.kind) ?? 0; seen.set(it.kind, n + 1); return max === null || max === undefined || n < max; });
    }
    const analysis = (kind: FixKind, origin?: string): string => (kind === 'agent' ? `agent:${origin}` : kind);
    const merged: FixItem[] = [];
    const atLine = new Map<string, FixItem>();
    for (const it of items) {
        const v = it.at[0];
        const key = v && v.line > 1 ? `${v.from}:${v.line}` : null;
        const into = key !== null ? atLine.get(key) : undefined;
        if (into) {
            (into.also ??= []).push({ kind: it.kind, title: it.title, score: it.score, ...(it.agent ? { agentId: it.agent.id, origin: it.agent.origin } : {}) });
            continue;
        }
        if (key !== null) atLine.set(key, it);
        merged.push(it);
    }
    const analyses = (it: FixItem): number => new Set([analysis(it.kind, it.agent?.origin), ...(it.also ?? []).map((a) => analysis(a.kind, a.origin))]).size;
    const cents = (s: number): number => Math.round(s * 100);
    merged.sort((a, b) => cents(b.score) - cents(a.score) || analyses(b) - analyses(a) || byScore(a, b));
    const limit = x.limit ?? t?.limit ?? 100;
    const out: FixItem[] = [];
    const rest = merged;
    while (out.length < limit && rest.length) {
        const recent = new Map<FixKind, number>();
        for (const it of out.slice(-(KIND_WINDOW - 1))) recent.set(it.kind, (recent.get(it.kind) ?? 0) + 1);
        const k = rest.findIndex((it) => (recent.get(it.kind) ?? 0) < KIND_CAP);
        out.push(rest.splice(k < 0 ? 0 : k, 1)[0]);
    }
    return out.slice(0, limit);
}
