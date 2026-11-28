/**
 * Deterministic impact, score and stable ids for findings: no LLM ranks anything.
 *
 * A finding's score is what fixing it is worth, from depgraph's metrics only:
 *
 *   dependency (one finding per forbidden target file):  w x log2(1 + importing files) x (1 + hotspot(target))
 *   cycle (one finding per unit pair):                   w x level x log2(1 + imports kept) x (1 + 1 / imports to cut)
 *   content (one finding per file):                      w x log2(1 + matching lines) x (1 + hotspot(file))
 *   review (a reviewer's confirmed problem):             w x confidence x log2(2 + fan-in(primary)) x (1 + hotspot(primary)) x (1 + 0.25 x (modules - 1))
 *
 * w is the weight of the rule's origin (declared 1, rubric 0.6, inferred 0.4; review findings 1, scaled by confidence),
 * level is 1 for module cycles and 0.5 for package cycles, hotspot is depgraph's 0..1 churn x complexity score.
 * Ties are broken by id, so the same commit, registry and review findings give the same order.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { Analysis } from './analysis.ts';

export const ORIGIN_WEIGHT: Record<string, number> = { declared: 1, rubric: 0.6, inferred: 0.4 };

export interface Impact {
    /** Files that import the location's target (dependency) or the primary file (others). */
    dependents: number;
    /** Distinct modules the finding's locations and targets span. */
    modules: number;
    /** depgraph hotspot (0..1) of the file the fix touches first. */
    hotspot: number;
    /** Code lines of that file. */
    loc: number;
    /** Imports, lines or places to change. */
    effort: number;
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;

export function stableId(prefix: string, ...parts: (string | number | undefined)[]): string {
    return `${prefix}-${createHash('sha1').update(parts.map((p) => String(p ?? '')).join('\u0000')).digest('hex').slice(0, 8)}`;
}

/** Makes ids unique in order (a second finding with the same key gets -2, -3, ...). */
export function uniqueIds(findings: { id: string }[]): void {
    const seen = new Map<string, number>();
    for (const f of findings) {
        const n = (seen.get(f.id) ?? 0) + 1;
        seen.set(f.id, n);
        if (n > 1) f.id = `${f.id}-${n}`;
    }
}

function fileImpact(a: Analysis, primary: string | undefined, paths: string[]) {
    const f = primary ? a.file(primary) : undefined;
    const mods = new Set(paths.map((p) => a.file(p)?.module).filter(Boolean));
    return {
        dependents: f ? new Set(a.inc[f.i].map((e) => e.from)).size : 0,
        modules: mods.size,
        hotspot: f ? +(a.metric('hotspot', f.i) ?? 0) : 0,
        loc: f?.loc ?? 0,
    };
}

/** Impact and score of one finding (rule-check or review); sets finding.impact and finding.score. */
export function scoreFinding(a: Analysis, f: any): void {
    const locs: any[] = f.locations ?? [];
    const paths = [...locs.map((l) => l.path), ...locs.map((l) => l.target_path).filter(Boolean)];
    let impact: Impact, score: number;
    if (f.origin === 'rule-check' && f.kind === 'cycle') {
        const p = f.pair;
        const fi = fileImpact(a, locs[0]?.target_path ?? locs[0]?.path, paths);
        impact = { ...fi, modules: 2, effort: p.cutCount };
        score = (ORIGIN_WEIGHT[f.rule_origin] ?? 0.5) * (f.level === 'package' ? 0.5 : 1) * Math.log2(1 + p.keepCount) * (1 + 1 / p.cutCount);
    } else if (f.origin === 'rule-check' && f.kind === 'forbidden_dependency') {
        const target = locs[0]?.target_path;
        const fi = fileImpact(a, target, paths);
        const importers = new Set(locs.map((l) => l.path)).size;
        impact = { ...fi, effort: importers };
        score = (ORIGIN_WEIGHT[f.rule_origin] ?? 0.5) * Math.log2(1 + importers) * (1 + fi.hotspot);
    } else if (f.origin === 'rule-check') {
        const fi = fileImpact(a, locs[0]?.path, paths);
        impact = { ...fi, effort: locs.length };
        score = (ORIGIN_WEIGHT[f.rule_origin] ?? 0.5) * Math.log2(1 + locs.length) * (1 + fi.hotspot);
    } else {
        const fi = fileImpact(a, locs[0]?.path, paths);
        impact = { ...fi, effort: locs.length };
        score = (f.confidence ?? 0.5) * Math.log2(2 + fi.dependents) * (1 + fi.hotspot) * (1 + 0.25 * Math.max(0, fi.modules - 1));
    }
    f.impact = { ...impact, hotspot: r3(impact.hotspot) };
    f.score = r3(score);
}

/** Ranks findings in place by score (then id) and sets finding.rank (1-based). */
export function rank(a: Analysis, findings: any[]): any[] {
    for (const f of findings) scoreFinding(a, f);
    findings.sort((x, y) => y.score - x.score || x.id.localeCompare(y.id));
    findings.forEach((f, k) => { f.rank = k + 1; });
    return findings;
}

/** Links of a location: the code on the forge at the analysed commit, and the file in depgraph's viewer. */
export function links(a: Analysis, outDir: string, l: { path: string; start_line?: number; end_line?: number }) {
    const base = a.arch?.sourceBase as string | undefined;
    const range = l.start_line ? `#L${l.start_line}${l.end_line && l.end_line !== l.start_line ? `-L${l.end_line}` : ''}` : '';
    const viewer = path.relative(outDir, path.join(a.graphDir, 'index.html')).split(path.sep).join('/');
    return {
        code_url: base ? `${base}${l.path}${range}` : null,
        graph_url: `${viewer}#lens=arch&sel=f:${l.path}`,
    };
}

/** depgraph viewer link that opens one module (feature group) in the architecture lens. */
export function moduleLink(a: Analysis, outDir: string, module: string): string {
    const viewer = path.relative(outDir, path.join(a.graphDir, 'index.html')).split(path.sep).join('/');
    return `${viewer}#lens=arch&open=${encodeURIComponent(module)}&sel=g:${encodeURIComponent(module)}`;
}
