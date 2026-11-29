/**
 * Golden-set check (location match, as arch-agent eval: same file, lines within 10 of a golden item's range) of the
 * ranked findings, the reference gaps, the map notes before and after the filter and, for comparison, the arch-agent run.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Analysis } from '../../arch-agent/src/analysis.ts';
import { evaluate, loadGoldens, type EvalFinding } from '../../arch-agent/src/goldens.ts';
import { allItems } from './notes.ts';
import { loadNotes } from './filter.ts';
import { selectArch } from './compare.ts';

const fromFindings = (fs: any[]): EvalFinding[] => fs.map((f) => ({ id: f.id, title: f.title, kind: f.kind, locations: (f.locations ?? []).map((l: any) => ({ path: l.path, start: l.start_line, end: l.end_line ?? l.start_line })) }));
const fromNotes = (dir: string): EvalFinding[] => (existsSync(dir) ? loadNotes(dir).flatMap(allItems) : []).map((it) => ({ id: it.id, title: it.title, kind: it.category, locations: it.evidence.map((l) => ({ path: l.path, start: l.line, end: l.end_line ?? l.line })) }));

export function evalRun(a: Analysis, outDir: string, archRun: string | undefined, goldensDir: string) {
    const goldens = loadGoldens(goldensDir);
    const moduleOf = (p: string) => a.file(p)?.module ?? null;
    const j = (f: string) => (existsSync(path.join(outDir, f)) ? JSON.parse(readFileSync(path.join(outDir, f), 'utf8')) : null);
    const ranked: any[] = j('ranked.json') ?? [];
    // synthesis's ranked.json also carries the arch-agent findings no curated item cites (for depgraph's Fix first)
    const curated = ranked.some((f) => f.synthesis_score !== undefined) ? ranked.filter((f) => f.synthesis_score !== undefined) : ranked;
    const ref = j('reference.json');
    const sets: Record<string, EvalFinding[]> = {
        ranked: fromFindings(ranked),
        rankedReferenceOnly: fromFindings(ranked.filter((f) => f.source === 'reference')),
        rankedWithReference: fromFindings(ranked.filter((f) => f.source !== 'arch-agent')),
        rankedArchOnly: fromFindings(ranked.filter((f) => f.source === 'arch-agent')),
        rankedTop15: fromFindings(ranked.filter((f) => f.rank <= 15)),
        curated: fromFindings(curated),
        referenceGaps: fromFindings(ref?.gaps ?? []),
        referenceFindings: fromFindings(j('findings-reference.json') ?? []),
        notes: fromNotes(path.join(outDir, 'notes')),
        notesFiltered: fromNotes(path.join(outDir, 'filtered')),
    };
    if (archRun && existsSync(path.join(archRun, 'findings.json'))) {
        const af = JSON.parse(readFileSync(path.join(archRun, 'findings.json'), 'utf8'));
        sets.archAgent = fromFindings(af);
        sets.archAgentReview = fromFindings(af.filter((f: any) => f.origin !== 'rule-check'));
        // What the compare agent was shown (selectArch): the ceiling of the ranked list's arch-agent side.
        sets.archAgentShown = fromFindings(selectArch(af));
    }
    const results: Record<string, any> = {};
    for (const [k, fs] of Object.entries(sets)) results[k] = evaluate(goldens, fs, moduleOf);
    const found = (k: string) => new Set<string>((results[k]?.modules ?? []).flatMap((m: any) => m.detail.filter((d: any) => d.found).map((d: any) => d.id)));
    const arch = found('archAgent');
    const refSide = new Set([...found('referenceGaps'), ...found('rankedWithReference')]);
    const summary = {
        goldens: goldens.map((g) => g.module + ' ' + g.items.length),
        recall: Object.fromEntries(Object.entries(results).map(([k, r]) => [k, { recall: r.recall, found: r.found, items: r.items, nonProblemHits: r.modules.reduce((s: number, m: any) => s + m.nonProblemHits.length, 0), findings: sets[k].length }])),
        referenceAdds: [...refSide].filter((id) => !arch.has(id)).sort(),
        archOnly: [...arch].filter((id) => !refSide.has(id)).sort(),
        // Golden items the ranked list or the gaps hold only through the reference side: not among the arch-agent findings the compare agent was shown.
        referenceAddsBeyondShown: [...refSide].filter((id) => !found('archAgentShown').has(id)).sort(),
        notesFoundButFilteredOut: [...found('notes')].filter((id) => !found('notesFiltered').has(id)).sort(),
    };
    return { summary, results };
}
