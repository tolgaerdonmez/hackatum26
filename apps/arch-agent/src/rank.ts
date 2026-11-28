/**
 * Deterministic impact, score and stable ids for findings: no LLM ranks anything.
 *
 * A finding's score is what fixing it is worth, from depgraph's metrics only:
 *
 *   dependency (one finding per forbidden target file):  w x log2(1 + importing files) x (1 + hotspot(target))
 *   cycle (one finding per unit pair):                   w x level x log2(1 + imports kept) x (1 + 1 / imports to cut)
 *   content (one finding per file):                      w x log2(1 + matching lines) x (1 + hotspot(file))
 *   review (a reviewer's confirmed problem):             c x log2(2 + fan-in + fan-out of primary) x (1 + hotspot(primary)) x (1 + 0.25 x min(4, modules depending on primary - 1))
 *
 * w is the weight of the rule's origin (declared 1, rubric 0.6, inferred 0.4), level is 1 for module cycles and 0.5 for
 * package cycles, hotspot is depgraph's 0..1 churn x complexity score, and c the reviewer's confidence in three buckets
 * (>= 0.8: 1, >= 0.6: 0.8, else 0.6) so that small differences in a model's confidence do not reorder findings.
 * A rule-check finding a reviewer confirmed in the code (same import lines or target) is worth x 1.25 and lists the review
 * finding; that review finding is then shown under it instead of being ranked a second time.
 * Imports used only in comments (Javadoc {@link}) do not count. Ties are broken by id.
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
const confidenceBucket = (c: number | undefined) => ((c ?? 0.5) >= 0.8 ? 1 : (c ?? 0.5) >= 0.6 ? 0.8 : 0.6);

/** Impact and score of one finding (rule-check or review); sets finding.impact and finding.score. */
export function scoreFinding(a: Analysis, f: any): void {
    const locs: any[] = (f.locations ?? []).filter((l: any) => !l.comment_only);
    const all: any[] = f.locations ?? [];
    const paths = [...all.map((l) => l.path), ...all.map((l) => l.target_path).filter(Boolean)];
    let impact: Impact, score: number;
    const w = ORIGIN_WEIGHT[f.rule_origin] ?? 0.5;
    if (f.origin === 'rule-check' && f.kind === 'cycle') {
        const p = f.pair;
        const fi = fileImpact(a, all[0]?.target_path ?? all[0]?.path, paths);
        impact = { ...fi, modules: f.level === 'package' ? fi.modules : 2, effort: p.cutCount };
        score = w * (f.level === 'package' ? 0.5 : 1) * Math.log2(1 + p.keepCount) * (1 + 1 / p.cutCount);
    } else if (f.origin === 'rule-check' && f.kind === 'forbidden_dependency') {
        const target = all[0]?.target_path;
        const fi = fileImpact(a, target, paths);
        const importers = new Set(locs.map((l) => l.path)).size;
        impact = { ...fi, effort: importers };
        score = w * Math.log2(1 + importers) * (1 + fi.hotspot);
    } else if (f.origin === 'rule-check') {
        const fi = fileImpact(a, all[0]?.path, paths);
        impact = { ...fi, effort: locs.length };
        score = w * Math.log2(1 + locs.length) * (1 + fi.hotspot);
    } else {
        const fi = fileImpact(a, all[0]?.path, paths);
        const pf = all[0] ? a.file(all[0].path) : undefined;
        const fanOut = pf ? new Set(a.out[pf.i].map((e) => e.to)).size : 0;
        // Modules that depend on the primary file, from the graph (not the modules a model chose to cite).
        const depMods = pf ? new Set([pf.module, ...a.inc[pf.i].map((e) => a.files[e.from].module)].filter(Boolean)).size : 1;
        impact = { ...fi, modules: Math.max(fi.modules, depMods), effort: all.length };
        score = confidenceBucket(f.confidence) * Math.log2(2 + fi.dependents + fanOut) * (1 + fi.hotspot) * (1 + 0.25 * Math.min(4, Math.max(0, depMods - 1)));
    }
    if (f.confirmed_by?.length) score *= 1.25;
    if (f.comment_only) score = 0;
    f.impact = { ...impact, hotspot: r3(impact.hotspot) };
    f.score = r3(score);
}

/**
 * Links each review finding to the rule-check findings it confirms: a location on the same import line, or the same
 * forbidden target. Sets review.confirms and ruleCheck.confirmed_by (ids); idempotent.
 */
export function relate(findings: any[]): void {
    const byLine = new Map<string, Set<any>>(), byTarget = new Map<string, Set<any>>();
    const add = (m: Map<string, Set<any>>, k: string, f: any) => (m.get(k) ?? m.set(k, new Set()).get(k)!).add(f);
    for (const f of findings) {
        if (f.origin !== 'rule-check') continue;
        f.confirmed_by = [];
        for (const l of f.locations ?? []) {
            if (l.import_line !== undefined) add(byLine, `${l.path}:${l.import_line}`, f);
            if (f.kind === 'forbidden_dependency' && l.target_path) add(byTarget, l.target_path, f);
        }
    }
    for (const r of findings) {
        if (r.origin !== 'review') continue;
        const hits = new Set<any>();
        for (const l of r.locations ?? []) {
            for (const k of [l.import_line, l.start_line]) for (const f of byLine.get(`${l.path}:${k}`) ?? []) if (!l.target_path || f.locations.some((x: any) => x.target_path === l.target_path)) hits.add(f);
            if (l.target_path) for (const f of byTarget.get(l.target_path) ?? []) hits.add(f);
        }
        r.confirms = [...hits].map((f) => f.id).sort();
        for (const f of hits) f.confirmed_by.push(r.id);
    }
    for (const f of findings) if (f.origin === 'rule-check') { f.confirmed_by.sort(); if (!f.confirmed_by.length) delete f.confirmed_by; }
}

/** Ranks findings in place by score (then id) and sets finding.rank (1-based). */
export function rank(a: Analysis, findings: any[]): any[] {
    relate(findings);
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
        code_url: base ? `${base}${encodeURI(l.path)}${range}` : null,
        graph_url: `${encodeURI(viewer)}#lens=arch&sel=f:${encodeURI(l.path)}`,
    };
}

/**
 * depgraph viewer link for one module: selects its most depended-on file, which expands the module's group. (The viewer
 * without a findings layer restores only file selections from the URL, so a group link would do nothing.)
 */
export function moduleLink(a: Analysis, outDir: string, module: string, part?: string): string | null {
    let best: { path: string; n: number } | null = null;
    for (const f of a.visibleFiles()) {
        if (f.module !== module || (part && f.part !== part)) continue;
        const n = a.inc[f.i].length;
        if (!best || n > best.n || (n === best.n && f.path < best.path)) best = { path: f.path, n };
    }
    return best ? links(a, outDir, { path: best.path }).graph_url : null;
}
