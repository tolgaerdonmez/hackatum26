/**
 * Architecture layer: repo-declared rules (rules.ts), layer 1 graph metrics (metrics.ts), git history (history.ts),
 * class-level metrics from the lint aggregator (classlevel.ts) and the "Fix first" ranking (fixfirst.ts).
 * Pure given its inputs; the CLI reads the rules file, findings and git history and passes them in.
 */
import { execFileSync } from 'node:child_process';
import type { FindingsFile, Graph } from '../types.js';
import { joinAgentFindings, type RawAgentFinding } from './agent.js';
import { classLevel } from './classlevel.js';
import { fixFirst, percentiles } from './fixfirst.js';
import { historyMetrics, type Commit, type WindowMeta } from './history.js';
import { fileGroups, graphMetrics, groupArch, productionCode } from './metrics.js';
import { computeDrift, type DriftInputs } from '../drift/index.js';
import { checkRules } from './rules.js';
import type { ArchTuning } from './tuning.js';
import type { ArchResult, RulesFile } from './types.js';
import { tr } from '../trace.js';

export interface ArchInputs {
    rules?: RulesFile;
    lint?: FindingsFile;
    /** Git history in the window, or null when unavailable (not a git checkout, or --history-months 0). */
    history?: { commits: Commit[]; meta: WindowMeta; starts: number[] } | null;
    /** Declarations per file (typed = has a type declaration, abstract = only interfaces / abstract classes). */
    declarations: { typed: boolean[]; abstract: boolean[] };
    sourceBase: string | null;
    /** Seed runs and intended groupings for the grouping drift (src/drift/); absent without clustering. */
    drift?: DriftInputs | null;
    /** Parsed arch-agent findings.json (--agent-findings). */
    agentFindings?: RawAgentFinding[];
    /** Ignore predicate so findings on ignored paths are counted as ignored rather than unmatched. */
    isIgnored?: (path: string) => boolean;
    /** `.tnil/config.yml` knobs (history thresholds, drift options, Fix first); absent = the built-ins (ARCH_DEFAULTS). */
    tuning?: ArchTuning;
}

export function buildArch(graph: Graph, inp: ArchInputs): ArchResult {
    const n = graph.files.length;
    const prod = productionCode(graph);
    const index = new Map<string, number>(graph.files.map((f, i) => [f.id, i]));
    const fg = fileGroups(graph, index);
    const gm = tr.span('architecture', 'arch.metrics', { targetKind: 'repo' }, () => graphMetrics(graph, prod, inp.declarations), (r) => ({ propagationCost: r.propagationCost, largestCycle: r.largestCycle, mutualPairs: r.mutual.length }));
    const rules = inp.rules ? tr.span('architecture', 'arch.rules', { targetKind: 'repo', args: { rules: inp.rules.rules.length } }, () => checkRules(graph, inp.rules!), (r) => ({ violations: r.reduce((s, x) => s + x.imports, 0) })) : [];
    const violationsOut = new Array<number>(n).fill(0), violationsIn = new Array<number>(n).fill(0);
    for (const r of rules) for (const p of r.pairs) for (const v of p.violations) { violationsOut[v.from]++; violationsIn[v.to]++; }

    const hist = inp.history ? tr.span('architecture', 'arch.history', { targetKind: 'repo', args: { commits: inp.history.commits.length } }, () => historyMetrics(graph, inp.history!.commits, inp.history!.meta, prod, fg, { months: inp.history!.meta.months, starts: inp.history!.starts, ...(inp.tuning ? inp.tuning.history : {}) }), (r) => ({ couplings: r.coupling.length })) : null;
    const zeros = (): number[] => new Array<number>(n).fill(0);
    const revisions = hist ? hist.revisions : zeros();

    const cl = tr.span('architecture', 'arch.classlevel', { targetKind: 'repo' }, () => classLevel(graph, inp.lint), (r) => ({ godClasses: r.godClasses.length }));
    const lizard = cl.ccn.some((c) => c !== null);
    const complexity = graph.files.map((f, i) => (lizard ? cl.ccn[i] ?? 0 : f.loc.code));

    const isProd = (i: number): boolean => prod[i];
    const pRev = percentiles(revisions, isProd, true), pCx = percentiles(complexity, isProd, false);
    const hotspot = graph.files.map((_, i) => (prod[i] && revisions[i] ? Math.round(pRev[i] * pCx[i] * 1000) / 1000 : 0));

    // layer 1 group metrics over the developers' modules, as for the feature groups
    let modules: ArchResult['modules'] = null;
    if (graph.modules) {
        const idx = new Map(graph.modules.modules.map((m, i) => [m, i]));
        const mg = graph.modules.assignment.map((a) => (a === null ? -1 : idx.get(a)!));
        const ma = groupArch(graph, prod, inp.declarations, mg, graph.modules.modules.length);
        modules = { names: graph.modules.modules, groups: ma.groups, mutual: ma.mutual.map((m) => ({ ...m, cut: m.cut.slice(0, 20) })), cutImports: ma.mutual.reduce((s, m) => s + m.cut.length, 0) };
    }
    const drift = inp.drift ? tr.span('drift', 'drift.compute', { targetKind: 'repo', args: { runs: inp.drift.runs.length } }, () => computeDrift(graph, inp.tuning ? { ...inp.drift!, options: { ...inp.tuning.drift, ...(inp.drift!.options ?? {}) } } : inp.drift!), (r) => {
        const g = r.groupings.find((x) => x.id === r.primary);
        return { primary: r.primary, misplaced: g?.summary.misplaced ?? null, splitGroups: g?.summary.splitGroups ?? null, fusedClusters: g?.summary.fusedClusters ?? null };
    }) : null;
    const suppressedBy = new Map<string, number>();
    const joinedAgent = inp.agentFindings ? tr.span('agent-findings', 'agent-findings.join', { targetKind: 'repo', args: { findings: inp.agentFindings.length } }, () => joinAgentFindings(graph, inp.agentFindings!, fg, inp.isIgnored), (r) => ({ ...r.summary.counts })) : null;
    if (joinedAgent && tr.enabled) {
        for (const f of joinedAgent.summary.findings) {
            const target = f.file !== undefined ? graph.files[f.file].id : f.group !== undefined ? graph.groups[f.group]?.id : undefined;
            tr.point('agent-findings', 'agent.finding', { target, targetKind: f.file !== undefined ? 'file' : 'group', result: { id: f.id, origin: f.origin, kind: f.kind, rank: f.rank, verdict: f.verdict ?? null, candidate: f.candidate ?? null, title: f.title.slice(0, 160) } });
        }
    }

    const fix = tr.span('fixfirst', 'fixfirst.rank', { targetKind: 'repo' }, () => fixFirst(graph, {
        prod, fileGroup: fg, fanIn: gm.fanIn, fanOut: gm.fanOut, violationsOut, violationsIn, revisions, complexity, complexityLabel: lizard ? 'complexity' : 'lines of code',
        findingsScore: inp.lint ? cl.score : null, worst: cl.worst, godClasses: cl.godClasses, groupCa: gm.groups.map((g) => g.ca), rules, mutual: gm.mutual,
        coupling: hist ? hist.coupling : [], months: hist ? hist.meta.months : null,
        drift: drift ? drift.groupings.find((g) => g.id === drift.primary)! : null,
        driftCa: drift ? (drift.primary === 'modules' && modules ? modules.groups.map((g) => g.ca) : gm.groups.map((g) => g.ca)) : null,
        agent: joinedAgent?.summary ?? null,
        ...(inp.tuning ? { tuning: inp.tuning.fixFirst, onSuppressed: (reason: string) => suppressedBy.set(reason, (suppressedBy.get(reason) ?? 0) + 1) } : {}),
    }), (r) => ({ items: r.length }));
    if (tr.enabled) fix.slice(0, 25).forEach((it, k) => {
        const target = it.file !== undefined ? graph.files[it.file].id : it.group !== undefined ? graph.groups[it.group]?.id : it.pair ? it.pair.map((g) => graph.groups[g]?.id).join('|') : undefined;
        tr.point('fixfirst', 'fixfirst.item', { target, targetKind: it.file !== undefined ? 'file' : it.group !== undefined ? 'group' : 'group-pair', result: { rank: k + 1, kind: it.kind, score: it.score, title: it.title.slice(0, 160) } });
    });
    const suppressedCount = [...suppressedBy.values()].reduce((s, c) => s + c, 0);
    const fixRank = new Array<number>(n).fill(-1);
    fix.forEach((it, i) => { if (it.kind === 'hotspot' && it.file !== undefined) fixRank[it.file] = i; });

    return {
        sourceBase: inp.sourceBase,
        codeFiles: prod.filter(Boolean).length,
        files: {
            prod, fanIn: gm.fanIn, fanOut: gm.fanOut, hub: gm.hub, abstract: inp.declarations.abstract, cycle: gm.cycle,
            revisions, churn: hist ? hist.churn : zeros(), added: hist ? hist.added : zeros(), deleted: hist ? hist.deleted : zeros(), created: hist ? hist.created : zeros(), churnScore: hist ? hist.churnScore : zeros(),
            churnSeries: hist ? hist.churnSeries : new Array<number[] | null>(n).fill(null), authors: hist ? hist.authors : zeros(), mainShare: hist ? hist.mainShare : zeros(),
            complexity, maxCcn: cl.maxCcn, functions: cl.functions, hotspot, violationsOut, violationsIn, fixRank,
        },
        complexitySource: lizard ? 'lizard' : 'loc',
        groups: gm.groups,
        repo: {
            propagationCost: gm.propagationCost, byLanguage: gm.byLanguage, largestCycle: gm.largestCycle, filesInCycles: gm.filesInCycles,
            mutualPairs: gm.mutual.length, cutImports: gm.mutual.reduce((s, m) => s + m.cut.length, 0),
        },
        mutual: gm.mutual,
        rules,
        history: hist ? hist.meta : null,
        coupling: hist ? hist.coupling.slice(0, 300) : [],
        godClasses: cl.godClasses,
        duplication: cl.duplication,
        fixFirst: fix,
        modules,
        drift,
        agent: joinedAgent?.summary ?? null,
        ...(suppressedCount > 0 ? {
            suppressed: {
                count: suppressedCount,
                byReason: [...suppressedBy].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count || (a.reason < b.reason ? -1 : a.reason > b.reason ? 1 : 0)),
            },
        } : {}),
    };
}

/** `https://host/owner/repo/blob/<commit>/` from the findings target or the checkout's origin remote, or null. */
export function sourceBase(repoRoot: string, commit: string | null, remote: string | null): string | null {
    let url = remote;
    if (!url) { try { url = execFileSync('git', ['-C', repoRoot, 'remote', 'get-url', 'origin'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { url = null; } }
    if (!url || !commit) return null;
    const ssh = /^git@([^:]+):(.+?)(\.git)?$/.exec(url);
    if (ssh) url = `https://${ssh[1]}/${ssh[2]}`;
    url = url.replace(/\.git$/, '').replace(/\/$/, '');
    if (!/^https:\/\//.test(url)) return null;
    return `${url}/blob/${commit}/`;
}
