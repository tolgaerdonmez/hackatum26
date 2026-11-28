/**
 * Per-repository ignore files (`analysis/ignore/<repo>.yml`), shared with the lint aggregator.
 *
 * The format and glob syntax are documented in analysis/ignore/README.md. The lint aggregator reads the same files
 * with apps/lint-aggregator/src/lintagg/ignore.py; both implement the same glob rules and are tested against
 * analysis/ignore/glob-cases.json. Keep CATEGORIES, the validation and `globRegex` in step with that module.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

/** Stable category ids and their labels, in display order (ignore.py CATEGORIES). */
export const CATEGORIES: Record<string, string> = {
    generated: 'Generated code',
    vendored: 'Vendored third-party code',
    minified: 'Minified or bundled code',
    docs: 'Documentation',
    templates: 'Exercise and content templates',
    examples: 'Examples, demos and stories',
    migrations: 'Database migrations',
    i18n: 'Translations',
    fixtures: 'Test data and fixtures',
    assets: 'Static assets',
    data: 'Large data files',
    config: 'Runtime configuration',
    'build-config': 'Build and tool configuration',
    'ci-ops': 'CI, deployment and operations',
    tooling: 'Developer scripts and tooling',
    other: 'Other',
};

export const FORMAT_VERSION = 1;
/** apps/depgraph/src/ignore.ts -> <repository root>/analysis/ignore */
export const IGNORE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'analysis', 'ignore');

export class IgnoreError extends Error {}

export interface IgnoreEntry {
    category: string;
    reason: string;
    globs: string[];
    evidence: string;
    regex: RegExp;
}

export interface IgnoreSpec {
    /** File name, for messages and the viewer. */
    source: string;
    repo: string;
    entries: IgnoreEntry[];
    keep: IgnoreEntry[];
    /** What LLM agents (apps/arch-agent) read, on top of the ignore list; depgraph itself does not use it. */
    agent?: AgentScope;
}

export interface AgentScope {
    reason: string;
    /** "exclude" (default): agents never see test code, except the rule sources. */
    tests: 'exclude' | 'include';
    /** More globs agents skip (content that is not production code but stays in the analysis tools). */
    exclude: string[];
    excludeRegex: RegExp | null;
    /** Files (for example architecture tests) agents may read as sources of the repository's own rules. */
    ruleSources: string[];
    ruleSourcesRegex: RegExp | null;
}

/** `a/{b,c}/*.{ts,js}` -> four brace-free patterns. Braces do not nest. */
export function expandBraces(pattern: string): string[] {
    const start = pattern.indexOf('{');
    if (start < 0) {
        if (pattern.includes('}')) throw new IgnoreError(`unbalanced '}' in glob ${JSON.stringify(pattern)}`);
        return [pattern];
    }
    const end = pattern.indexOf('}', start);
    if (end < 0) throw new IgnoreError(`unbalanced '{' in glob ${JSON.stringify(pattern)}`);
    const inner = pattern.slice(start + 1, end);
    if (inner.includes('{')) throw new IgnoreError(`nested braces are not supported in glob ${JSON.stringify(pattern)}`);
    return inner.split(',').flatMap((alt) => expandBraces(pattern.slice(0, start) + alt + pattern.slice(end + 1)));
}

const escapeRe = (c: string): string => c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** Regex source for one brace-free glob (ignore.py `_glob_regex`). */
function globSource(pattern: string): string {
    const q = JSON.stringify(pattern);
    if (!pattern || pattern.startsWith('/')) throw new IgnoreError(`glob ${q} must be a non-empty repository-relative path`);
    const bad = /[[\]!\\]/.exec(pattern);
    if (bad) throw new IgnoreError(`unsupported character '${bad[0]}' in glob ${q}`);
    if (pattern.endsWith('/')) pattern += '**';
    const segments = pattern.split('/');
    const last = segments.length - 1;
    let out = '';
    segments.forEach((seg, i) => {
        if (seg === '**') {
            out += i === last ? (i === 0 ? '.+' : '/.+') : (i === 0 ? '(?:[^/]+/)*' : '/(?:[^/]+/)*');
            return;
        }
        if (seg.includes('**')) throw new IgnoreError(`'**' must be a whole path segment in glob ${q}`);
        if (seg === '') throw new IgnoreError(`empty path segment in glob ${q}`);
        const part = [...seg].map((c) => (c === '*' ? '[^/]*' : c === '?' ? '[^/]' : escapeRe(c))).join('');
        out += i === 0 || segments[i - 1] === '**' ? part : '/' + part;
    });
    return out;
}

export function globRegex(pattern: string): RegExp {
    return new RegExp(`^(?:${expandBraces(pattern).map(globSource).join('|')})$`);
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function entry(raw: unknown, where: string, keep: boolean): IgnoreEntry {
    if (!isObj(raw)) throw new IgnoreError(`${where} must be a mapping`);
    const allowed = new Set(['reason', 'globs', 'evidence', ...(keep ? [] : ['category'])]);
    const unknown = Object.keys(raw).filter((k) => !allowed.has(k)).sort();
    if (unknown.length) throw new IgnoreError(`${where}: unknown key(s) ${unknown.join(', ')}`);
    const category = keep ? 'keep' : raw.category;
    if (!keep && (typeof category !== 'string' || !(category in CATEGORIES))) {
        throw new IgnoreError(`${where}: category must be one of ${Object.keys(CATEGORIES).join(', ')}, got ${JSON.stringify(category)}`);
    }
    const reason = raw.reason;
    if (typeof reason !== 'string' || !reason.trim()) throw new IgnoreError(`${where}: reason is required`);
    const globs = raw.globs;
    if (!Array.isArray(globs) || !globs.length || !globs.every((g) => typeof g === 'string' && g)) {
        throw new IgnoreError(`${where}: globs must be a non-empty list of strings`);
    }
    const evidence = raw.evidence ?? '';
    if (typeof evidence !== 'string') throw new IgnoreError(`${where}: evidence must be a string`);
    let regex: RegExp;
    try { regex = new RegExp(globs.map((g: string) => globRegex(g).source).join('|')); } catch (e) { throw new IgnoreError(`${where}: ${(e as Error).message}`); }
    return { category: category as string, reason: reason.trim(), globs: globs as string[], evidence, regex };
}

const globList = (v: unknown, where: string): { globs: string[]; regex: RegExp | null } => {
    if (v === undefined || v === null) return { globs: [], regex: null };
    if (!Array.isArray(v) || !v.every((g) => typeof g === 'string' && g)) throw new IgnoreError(`${where} must be a list of globs`);
    try { return { globs: v as string[], regex: v.length ? new RegExp(v.map((g: string) => globRegex(g).source).join('|')) : null }; } catch (e) { throw new IgnoreError(`${where}: ${(e as Error).message}`); }
};

function agentScope(raw: unknown): AgentScope {
    if (!isObj(raw)) throw new IgnoreError('agent must be a mapping');
    const unknown = Object.keys(raw).filter((k) => !['reason', 'tests', 'exclude', 'rule_sources'].includes(k)).sort();
    if (unknown.length) throw new IgnoreError(`agent: unknown key(s) ${unknown.join(', ')}`);
    if (typeof raw.reason !== 'string' || !raw.reason.trim()) throw new IgnoreError('agent: reason is required');
    const tests = raw.tests ?? 'exclude';
    if (tests !== 'exclude' && tests !== 'include') throw new IgnoreError(`agent: tests must be exclude or include, got ${JSON.stringify(tests)}`);
    const ex = globList(raw.exclude, 'agent.exclude'), rs = globList(raw.rule_sources, 'agent.rule_sources');
    return { reason: raw.reason.trim(), tests, exclude: ex.globs, excludeRegex: ex.regex, ruleSources: rs.globs, ruleSourcesRegex: rs.regex };
}

export function validateIgnore(raw: unknown, source: string): IgnoreSpec {
    if (!isObj(raw)) throw new IgnoreError(`${source}: not a mapping`);
    const unknown = Object.keys(raw).filter((k) => !['version', 'repo', 'ignore', 'keep', 'agent'].includes(k)).sort();
    if (unknown.length) throw new IgnoreError(`${source}: unknown key(s) ${unknown.join(', ')}`);
    if (raw.version !== FORMAT_VERSION) throw new IgnoreError(`${source}: version must be ${FORMAT_VERSION}`);
    if (typeof raw.repo !== 'string' || !raw.repo) throw new IgnoreError(`${source}: repo is required`);
    const ignore = raw.ignore ?? [], keep = raw.keep ?? [];
    if (!Array.isArray(ignore) || !Array.isArray(keep)) throw new IgnoreError(`${source}: ignore and keep must be lists`);
    try {
        return {
            source, repo: raw.repo,
            entries: ignore.map((e, i) => entry(e, `ignore[${i}]`, false)),
            keep: keep.map((e, i) => entry(e, `keep[${i}]`, true)),
            ...(raw.agent === undefined ? {} : { agent: agentScope(raw.agent) }),
        };
    } catch (e) { throw new IgnoreError(`${source}: ${(e as Error).message}`); }
}

export function loadIgnore(file: string): IgnoreSpec {
    let text: string;
    try { text = readFileSync(file, 'utf8'); } catch (e) { throw new IgnoreError(`cannot read ${file}: ${(e as Error).message}`); }
    let raw: unknown;
    try { raw = parseYaml(text); } catch (e) { throw new IgnoreError(`${path.basename(file)}: ${(e as Error).message}`); }
    return validateIgnore(raw, path.basename(file));
}

/** `analysis/ignore/<name>.yml`, lower case (ignore.py `default_path`). */
export function defaultIgnorePath(repoName: string): string {
    return path.join(IGNORE_DIR, `${repoName.toLowerCase()}.yml`);
}

/** The entry that ignores `p`, or undefined when it is kept (no entry matches, or a keep glob does). */
export function matchIgnore(spec: IgnoreSpec, p: string): IgnoreEntry | undefined {
    if (spec.keep.some((k) => k.regex.test(p))) return undefined;
    return spec.entries.find((e) => e.regex.test(p));
}

/** What an ignore file left out of the graph: stored as `graph.ignored` and shown by the viewer. */
export interface IgnoreSummary {
    source: string;
    /** Tracked files the ignore file matches, whatever their type. */
    tracked: number;
    /** Files of the graph's languages it left out (they would otherwise be graph nodes). */
    files: number;
    loc: number;
    /** Dependencies from analysed files into ignored files, dropped with them. */
    edges: number;
    categories: { category: string; label: string; tracked: number; files: number; loc: number; reasons: string[]; examples: string[] }[];
}

export function summariseIgnore(
    spec: IgnoreSpec,
    trackedPaths: readonly string[],
    removed: readonly { id: string; loc: number }[],
    edges: number,
): IgnoreSummary {
    const cats = new Map<string, IgnoreSummary['categories'][number]>();
    const cat = (c: string) => cats.get(c) ?? cats.set(c, { category: c, label: CATEGORIES[c], tracked: 0, files: 0, loc: 0, reasons: [], examples: [] }).get(c)!;
    for (const p of trackedPaths) { const e = matchIgnore(spec, p); if (e) cat(e.category).tracked++; }
    let loc = 0;
    for (const f of removed) {
        const c = cat(matchIgnore(spec, f.id)!.category);
        c.files++; c.loc += f.loc; loc += f.loc;
        if (c.examples.length < 3) c.examples.push(f.id);
    }
    for (const e of spec.entries) { const c = cats.get(e.category); if (c && !c.reasons.includes(e.reason)) c.reasons.push(e.reason); }
    const order = Object.keys(CATEGORIES);
    const categories = [...cats.values()].sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category));
    return { source: spec.source, tracked: categories.reduce((s, c) => s + c.tracked, 0), files: removed.length, loc, edges, categories };
}
