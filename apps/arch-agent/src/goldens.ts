/**
 * Golden sets: hand-checked architecture problems of one module, used to evaluate a run (analysis/goldens/<repo>/<module>.yml).
 *
 * `checkGolden` verifies every cited location against the checkout (file exists, lines in range, snippet on those lines),
 * `evaluate` matches a run's findings against the golden items.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface GoldenLocation { path: string; lines: [number, number]; snippet?: string }
export interface GoldenItem {
    id: string;
    kind: string;
    summary: string;
    rule?: string;
    rule_source?: string;
    locations: GoldenLocation[];
    rationale?: string;
    fix?: string;
    confidence?: string;
}
export interface NonProblem { summary: string; path?: string; allowed_by?: string }
export interface Golden { module: string; repo: string; commit: string; file: string; items: GoldenItem[]; non_problems: NonProblem[] }

export function loadGoldens(dir: string): Golden[] {
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter((f) => f.endsWith('.yml')).sort().map((f) => {
        const raw = parseYaml(readFileSync(path.join(dir, f), 'utf8'));
        if (!raw?.module || !Array.isArray(raw.items)) throw new Error(`${f}: not a golden file (needs module and items)`);
        return { ...raw, file: f, non_problems: raw.non_problems ?? [] } as Golden;
    });
}

/** Problems with the golden's cited locations; empty when every location is in the checkout as cited. */
export function checkGolden(g: Golden, repoDir: string): string[] {
    const errors: string[] = [];
    const ids = new Set<string>();
    for (const it of g.items) {
        if (ids.has(it.id)) errors.push(`${it.id}: duplicate id`);
        ids.add(it.id);
        if (!it.locations?.length) errors.push(`${it.id}: no locations`);
        for (const l of it.locations ?? []) {
            const abs = path.join(repoDir, l.path);
            if (!existsSync(abs)) { errors.push(`${it.id}: ${l.path} does not exist`); continue; }
            const lines = readFileSync(abs, 'utf8').split('\n');
            const [s, e] = l.lines ?? [];
            if (!(s >= 1 && e >= s && e <= lines.length)) { errors.push(`${it.id}: ${l.path} lines ${s}-${e} outside 1-${lines.length}`); continue; }
            const seg = lines.slice(s - 1, e).join('\n');
            for (const x of String(l.snippet ?? '').split('\n').map((t) => t.trim()).filter((t) => t && !/^(\.\.\.|…)$/.test(t))) {
                if (!seg.includes(x.slice(0, 60))) { errors.push(`${it.id}: snippet "${x.slice(0, 60)}" not at ${l.path}:${s}-${e}`); break; }
            }
        }
    }
    return errors;
}

/** Location of a finding as the evaluation sees it. */
export interface FindingLoc { path: string; start: number; end: number }
export interface EvalFinding { id: string; title: string; kind?: string; locations: FindingLoc[] }

const SLACK = 10;
const overlaps = (a: FindingLoc, g: GoldenLocation) => a.path === g.path && a.start <= g.lines[1] + SLACK && a.end >= g.lines[0] - SLACK;

/**
 * A golden item is found when a finding cites one of its locations (same file, lines within 10 of the cited range).
 * A non-problem is hit when a finding cites its file and nothing in the golden explains it. Goldens are not exhaustive,
 * so findings in a golden module that match no item are "unmatched", not false positives.
 */
export function evaluate(goldens: Golden[], findings: EvalFinding[], moduleOf: (p: string) => string | null) {
    const perModule = goldens.map((g) => {
        const inModule = findings.filter((f) => f.locations.some((l) => moduleOf(l.path) === g.module));
        const items = g.items.map((it) => {
            const by = findings.filter((f) => f.locations.some((l) => it.locations.some((gl) => overlaps(l, gl))));
            return { id: it.id, kind: it.kind, confidence: it.confidence ?? 'high', summary: it.summary, found: by.length > 0, by: by.map((f) => f.id) };
        });
        const matched = new Set(items.flatMap((i) => i.by));
        const goldenPaths = new Set(g.items.flatMap((it) => it.locations.map((l) => l.path)));
        const nonProblemHits = g.non_problems.filter((np) => np.path && !goldenPaths.has(np.path))
            .map((np) => ({ summary: np.summary, path: np.path!, by: findings.filter((f) => f.locations.some((l) => l.path === np.path)).map((f) => f.id) }))
            .filter((x) => x.by.length);
        const found = items.filter((i) => i.found).length;
        return {
            module: g.module, items: items.length, found, recall: items.length ? +(found / items.length).toFixed(3) : null,
            findingsInModule: inModule.length, matchedFindings: matched.size,
            matchedShare: inModule.length ? +(matched.size / inModule.length).toFixed(3) : null,
            nonProblemHits, detail: items,
        };
    });
    const items = perModule.reduce((s, m) => s + m.items, 0), found = perModule.reduce((s, m) => s + m.found, 0);
    return { recall: items ? +(found / items).toFixed(3) : null, items, found, modules: perModule };
}
