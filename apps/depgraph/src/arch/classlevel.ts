/**
 * Class-level size, complexity, god classes and duplication, reused from the lint aggregator's findings.json
 * (lizard file metrics, PMD GodClass, CPD-style duplication findings) instead of being recomputed.
 */
import type { FindingsFile, Graph } from '../types.js';
import type { GodClass } from './types.js';

export interface ClassLevel {
    /** Sum of cyclomatic complexity over the file's functions (lizard avg_ccn x functions); null without metrics. */
    ccn: (number | null)[];
    maxCcn: number[];
    functions: number[];
    godClasses: GodClass[];
    duplication: { file: number; count: number }[];
    /** Baseline finding score per file (5 x error + 2 x warning + 0.5 x note), 0 without findings. */
    score: number[];
    /** The file's most complex function above lizard's threshold (from its high-complexity findings), or null. */
    worst: ({ line: number; end?: number; name: string; ccn: number } | null)[];
}

/** Duplication findings: a CPD-style backend, or a rule named for duplicated code. */
const DUP_BACKEND = /^(j?s?cpd|jscpd|duplication)$/i;
const DUP_RULE = /^(cpd|jscpd|duplicat(e|ed|ion)([-_ ]?(code|block|lines))?s?)$/i;
const W: Record<string, number> = { error: 5, warning: 2, note: 0.5 };

export function classLevel(graph: Graph, lint: FindingsFile | undefined): ClassLevel {
    const n = graph.files.length;
    const index = new Map<string, number>(graph.files.map((f, i) => [f.id, i]));
    const ccn = new Array<number | null>(n).fill(null), maxCcn = new Array<number>(n).fill(0), functions = new Array<number>(n).fill(0);
    const score = new Array<number>(n).fill(0);
    const godClasses: GodClass[] = [];
    const dup = new Map<number, number>();
    const worst = new Array<{ line: number; end?: number; name: string; ccn: number } | null>(n).fill(null);
    if (!lint) return { ccn, maxCcn, functions, godClasses, duplication: [], score, worst };
    for (const m of lint.file_metrics as (FindingsFile['file_metrics'][number] & { functions?: number; avg_ccn?: number; max_ccn?: number })[]) {
        const i = index.get(m.path);
        if (i === undefined || m.functions == null || m.avg_ccn == null) continue;
        ccn[i] = Math.round(m.avg_ccn * m.functions);
        maxCcn[i] = m.max_ccn ?? 0;
        functions[i] = m.functions;
    }
    const scoring = lint.runs.some((r) => r.ruleset === 'baseline') ? 'baseline' : lint.runs[0]?.ruleset;
    for (const f of lint.findings) {
        const i = index.get(f.path);
        if (i === undefined) continue;
        if (f.ruleset === scoring) score[i] += W[f.severity] ?? 0;
        if (f.rule === 'GodClass') {
            const num = (k: string): number | null => { const m = new RegExp(`${k}=([0-9.]+)`).exec(f.message); return m ? +m[1] : null; };
            godClasses.push({ file: i, line: f.start_line ?? 1, wmc: num('WMC'), atfd: num('ATFD'), tcc: num('TCC') });
        } else if (f.backend === 'lizard' && f.rule === 'high-complexity') {
            const m = /^(?:Function `([^`]*)`|(Anonymous function)) has cyclomatic complexity (\d+)/.exec(f.message);
            if (m && f.start_line != null) {
                const c = +m[3], w = worst[i];
                if (!w || c > w.ccn || (c === w.ccn && f.start_line < w.line)) worst[i] = { line: f.start_line, ...(f.end_line != null && f.end_line > f.start_line ? { end: f.end_line } : {}), name: m[1] ?? 'anonymous function', ccn: c };
            }
        } else if (DUP_BACKEND.test(f.backend) || DUP_RULE.test(f.rule)) dup.set(i, (dup.get(i) ?? 0) + 1);
    }
    godClasses.sort((a, b) => (b.wmc ?? 0) - (a.wmc ?? 0) || a.file - b.file || a.line - b.line);
    const duplication = [...dup].map(([file, count]) => ({ file, count })).sort((a, b) => b.count - a.count || a.file - b.file);
    return { ccn, maxCcn, functions, godClasses, duplication, score, worst };
}
