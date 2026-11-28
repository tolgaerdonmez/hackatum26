/**
 * Joins a lint aggregator result file (`findings.json`, schema_version 1) to the dependency graph.
 *
 * Findings attach to graph files by repo-relative path (both tools use posix paths relative to the checkout root).
 * Per graph file we also record which lint aggregator runs analysed it, so the viewer can tell "no findings" apart
 * from "not analysed". findings.json has no per-file list of analysed files, so coverage is derived:
 *
 * 1. The files the lint aggregator discovered: the `file_metrics` paths when they account for every discovered file
 *    (`sum(source_files)`, true whenever lizard ran), otherwise lintagg's own discovery rules (language by extension,
 *    excluded directories and globs) mirrored below. Any file with a finding counts as discovered.
 * 2. A run (backend + ruleset) with status `ok` analysed a discovered file when the file's lintagg language is one of
 *    the backend's languages (mirrors `languages` in apps/lint-aggregator/src/lintagg/backends/*.py). A file with a
 *    finding from a run is always covered by that run; for backends without a known language table that is the only
 *    evidence.
 * 3. A run whose `files_analyzed` is lower than the number of discovered files in its languages is marked `partial`:
 *    it analysed only some of them (for example a repository config's scope) and findings.json does not say which.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { FindingsFile, Graph, LintFinding, LintRun, LintSeverity } from './types.js';

export const SEVERITIES: readonly LintSeverity[] = ['error', 'warning', 'note'];
/** Same weights as the lint aggregator (aggregate.py WEIGHTS). */
export const WEIGHTS: readonly number[] = [5, 2, 0.5];

/** apps/lint-aggregator/src/lintagg/files.py LANGUAGE_BY_EXT. */
const LINT_LANGUAGE_BY_EXT: Record<string, string> = {
    '.java': 'java', '.kt': 'kotlin', '.ts': 'typescript', '.tsx': 'typescript', '.mts': 'typescript', '.cts': 'typescript',
    '.js': 'javascript', '.jsx': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript', '.py': 'python', '.go': 'go',
    '.rs': 'rust', '.c': 'c', '.h': 'c', '.cc': 'cpp', '.cpp': 'cpp', '.hpp': 'cpp', '.cxx': 'cpp', '.hh': 'cpp', '.hxx': 'cpp',
    '.inl': 'cpp', '.cs': 'csharp', '.rb': 'ruby',
    '.php': 'php', '.swift': 'swift', '.scala': 'scala', '.dart': 'dart',
};
/** files.py EXCLUDED_DIRS and EXCLUDED_GLOBS. Graph files are tracked, so files.py BUILD_OUTPUT_DIRS (applied only outside a git checkout) do not apply. */
const LINT_EXCLUDED_DIRS = new Set(['.git', 'node_modules', 'bower_components', 'vendor', 'generated', 'gen']);
/** files.py THIRD_PARTY_DIRS, which do not count inside a JVM source root. */
const LINT_THIRD_PARTY_DIRS = new Set(['third_party', 'third-party', 'thirdparty', '3rdparty']);
const LINT_JVM_ROOTS = new Set(['java', 'kotlin', 'scala', 'groovy']);
const LINT_EXCLUDED_NAME = /\.min\.js$|\.min\.mjs$|\.d\.ts$|\.bundle\.js$|_pb2\.py$|\.generated\./;
/** backends/*.py `languages`. */
export const BACKEND_LANGUAGES: Record<string, readonly string[]> = {
    eslint: ['typescript', 'javascript'],
    pmd: ['java'],
    checkstyle: ['java'],
    lizard: ['c', 'cpp', 'csharp', 'dart', 'go', 'java', 'javascript', 'kotlin', 'php', 'python', 'ruby', 'rust', 'scala', 'swift', 'typescript'],
    ruff: ['python'],
    dart: ['dart'],
};

export function lintLanguageOf(p: string): string | undefined {
    return LINT_LANGUAGE_BY_EXT[path.posix.extname(p).toLowerCase()];
}

export function lintExcluded(p: string): boolean {
    const parts = p.split('/');
    let jvm = false;
    for (let i = 0; i < parts.length - 1; i++) {
        if (LINT_EXCLUDED_DIRS.has(parts[i]) || (!jvm && LINT_THIRD_PARTY_DIRS.has(parts[i]))) return true;
        jvm ||= LINT_JVM_ROOTS.has(parts[i]);
    }
    return LINT_EXCLUDED_NAME.test(parts[parts.length - 1]);
}

/**
 * The optional `findings` block of the viewer data (v2). Column-oriented; strings are interned in tables and the
 * columns hold indexes. Decoded and analysed in the browser by viewer/assets/quality.js.
 */
export interface ViewerFindings {
    target: FindingsFile['target'];
    /** Commit of the findings file vs. the scanned checkout; `match` is null when either is unknown. */
    commit: { findings: string | null; graph: string | null; match: boolean | null };
    severities: readonly LintSeverity[];
    weights: readonly number[];
    backends: string[];
    rulesets: string[];
    /** Index into `rulesets` of the ruleset the lint aggregator scores (baseline when present). */
    scoring: number;
    categories: string[];
    runs: {
        backend: number;
        ruleset: number;
        status: LintRun['status'];
        tool: string;
        version: string;
        reason: string;
        /** files_analyzed as reported by the lint aggregator. */
        files: number;
        findings: number;
        /** Lint aggregator languages the backend analyses; null when unknown to depgraph. */
        languages: readonly string[] | null;
        /** Discovered files in those languages (from source_files); null when unknown. */
        expected: number | null;
        /** Graph files marked as covered by this run. */
        covered: number;
        /** True when the run analysed fewer files than were discovered in its languages. */
        partial: boolean;
    }[];
    /** How the discovered file set was determined, see the module comment. */
    discovery: 'file_metrics' | 'rules';
    /** Per graph file (same order as files.path): bitmask over `runs`, bit r set when run r analysed the file. */
    coverage: number[];
    /** Rule table; a rule is identified by (backend, rule). */
    rules: { backend: number[]; rule: string[]; category: number[]; url: string[] };
    messages: string[];
    /** One entry per attached finding, sorted by file, line, rule, ruleset, message. */
    items: { file: number[]; rule: number[]; severity: number[]; ruleset: number[]; line: number[]; end: number[]; message: number[]; test: number[] };
    /** Findings on files the graph does not have; `ignored` counts those on files the ignore file left out, which are not in `findings`. */
    unmatched: { findings: number; files: number; top: { path: string; count: number }[]; ignored: number };
}

export interface JoinResult {
    block: ViewerFindings;
    attached: number;
    attachedFiles: number;
    warnings: string[];
}

const fail = (msg: string): never => { throw new Error(`findings.json: ${msg}`); };
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Checks the fields depgraph relies on and returns the typed file; throws an Error naming the first problem. */
export function validateFindings(raw: unknown): FindingsFile {
    if (!isObj(raw)) fail('not a JSON object');
    const d = raw as Record<string, unknown>;
    if (d.schema_version !== 1) fail(`unsupported schema_version ${JSON.stringify(d.schema_version)} (expected 1)`);
    if (!isObj(d.target)) fail('target missing');
    if (!Array.isArray(d.runs)) fail('runs missing');
    if (!Array.isArray(d.findings)) fail('findings missing');
    if (d.file_metrics !== undefined && !Array.isArray(d.file_metrics)) fail('file_metrics is not a list');
    if (d.source_files !== undefined && !isObj(d.source_files)) fail('source_files is not an object');
    (d.runs as unknown[]).forEach((r, i) => {
        if (!isObj(r)) fail(`runs[${i}] is not an object`);
        const run = r as Record<string, unknown>;
        for (const k of ['backend', 'ruleset', 'status'] as const) if (typeof run[k] !== 'string') fail(`runs[${i}].${k} must be a string`);
        if (!['ok', 'skipped', 'failed'].includes(run.status as string)) fail(`runs[${i}].status must be ok, skipped or failed`);
    });
    (d.findings as unknown[]).forEach((f, i) => {
        if (!isObj(f)) fail(`findings[${i}] is not an object`);
        const x = f as Record<string, unknown>;
        for (const k of ['backend', 'ruleset', 'rule', 'path', 'message'] as const) if (typeof x[k] !== 'string') fail(`findings[${i}].${k} must be a string`);
        if (!SEVERITIES.includes(x.severity as LintSeverity)) fail(`findings[${i}].severity must be one of ${SEVERITIES.join(', ')}`);
        if (x.start_line != null && typeof x.start_line !== 'number') fail(`findings[${i}].start_line must be a number`);
    });
    return {
        schema_version: 1,
        target: {
            name: String((d.target as Record<string, unknown>).name ?? ''),
            commit: ((d.target as Record<string, unknown>).commit as string | null | undefined) || null,
            remote_url: ((d.target as Record<string, unknown>).remote_url as string | null | undefined) || null,
        },
        source_files: (d.source_files as Record<string, number> | undefined) ?? {},
        runs: d.runs as LintRun[],
        file_metrics: (d.file_metrics as FindingsFile['file_metrics'] | undefined) ?? [],
        findings: d.findings as LintFinding[],
    };
}

export function readFindings(file: string): FindingsFile {
    let raw: unknown;
    try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { throw new Error(`findings.json: cannot read ${file}: ${(e as Error).message}`); }
    return validateFindings(raw);
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function interner(table: string[]): (s: string) => number {
    const index = new Map<string, number>(table.map((s, i) => [s, i]));
    return (s) => {
        let i = index.get(s);
        if (i === undefined) { i = table.length; table.push(s); index.set(s, i); }
        return i;
    };
}

/**
 * Attaches findings to graph files and builds the viewer block. Pure: the caller prints `warnings`.
 * Findings on paths `isIgnored` accepts (files the ignore file left out of the graph) are dropped and counted, never unmatched.
 */
export function joinFindings(graph: Graph, input: FindingsFile, isIgnored: (path: string) => boolean = () => false): JoinResult {
    const warnings: string[] = [];
    const findings = input.findings.filter((f) => !isIgnored(f.path));
    const data: FindingsFile = { ...input, findings, file_metrics: input.file_metrics.filter((m) => !isIgnored(m.path)) };
    const ignoredFindings = input.findings.length - findings.length;
    const fileIndex = new Map<string, number>();
    graph.files.forEach((f, i) => fileIndex.set(f.id, i));

    // ---- tables
    const backends: string[] = [];
    for (const r of data.runs) if (!backends.includes(r.backend)) backends.push(r.backend);
    for (const b of [...new Set(data.findings.map((f) => f.backend))].sort(cmp)) if (!backends.includes(b)) backends.push(b);
    const rulesetSet = new Set([...data.runs.map((r) => r.ruleset), ...data.findings.map((f) => f.ruleset)]);
    const rulesets = [...rulesetSet].sort((a, b) => (a === 'baseline' ? -1 : b === 'baseline' ? 1 : cmp(a, b)));
    const scoringName = rulesetSet.has('baseline') ? 'baseline' : rulesets[0] ?? 'baseline';
    if (!rulesets.includes(scoringName)) rulesets.push(scoringName);
    const categories = [...new Set(data.findings.map((f) => f.category || 'other'))].sort(cmp);
    const bIdx = new Map(backends.map((b, i) => [b, i]));
    const rsIdx = new Map(rulesets.map((r, i) => [r, i]));
    const cIdx = new Map(categories.map((c, i) => [c, i]));

    const ruleKeys = [...new Set(data.findings.map((f) => `${f.backend}\0${f.rule}`))].sort(cmp);
    const ruleIdx = new Map(ruleKeys.map((k, i) => [k, i]));
    const rules: ViewerFindings['rules'] = { backend: [], rule: [], category: [], url: [] };
    for (const k of ruleKeys) {
        const [b, r] = k.split('\0');
        rules.backend.push(bIdx.get(b)!);
        rules.rule.push(r);
        rules.category.push(-1);
        rules.url.push('');
    }
    const ruleCategories = new Map<number, Set<string>>();
    for (const f of data.findings) {
        const ri = ruleIdx.get(`${f.backend}\0${f.rule}`)!;
        const c = f.category || 'other';
        if (rules.category[ri] < 0) rules.category[ri] = cIdx.get(c)!;
        if (!rules.url[ri] && f.rule_url) rules.url[ri] = f.rule_url;
        (ruleCategories.get(ri) ?? ruleCategories.set(ri, new Set()).get(ri)!).add(c);
    }
    // A rule with several categories keeps the alphabetically first one; never seen in lintagg output, but say so.
    for (const [ri, cats] of ruleCategories) if (cats.size > 1) {
        const first = [...cats].sort(cmp)[0];
        rules.category[ri] = cIdx.get(first)!;
        warnings.push(`rule ${backends[rules.backend[ri]]}/${rules.rule[ri]} has several categories (${[...cats].sort(cmp).join(', ')}); using ${first}`);
    }

    // ---- attach
    const attachedRows: { file: number; f: LintFinding }[] = [];
    const unmatchedByPath = new Map<string, number>();
    for (const f of data.findings) {
        const fi = fileIndex.get(f.path);
        if (fi === undefined) unmatchedByPath.set(f.path, (unmatchedByPath.get(f.path) ?? 0) + 1);
        else attachedRows.push({ file: fi, f });
    }
    attachedRows.sort((a, b) => a.file - b.file || (a.f.start_line ?? 0) - (b.f.start_line ?? 0)
        || ruleIdx.get(`${a.f.backend}\0${a.f.rule}`)! - ruleIdx.get(`${b.f.backend}\0${b.f.rule}`)!
        || cmp(a.f.ruleset, b.f.ruleset) || cmp(a.f.message, b.f.message) || (a.f.end_line ?? 0) - (b.f.end_line ?? 0));

    const messages: string[] = [];
    const msg = interner(messages);
    const items: ViewerFindings['items'] = { file: [], rule: [], severity: [], ruleset: [], line: [], end: [], message: [], test: [] };
    for (const { file, f } of attachedRows) {
        const line = f.start_line ?? 0;
        items.file.push(file);
        items.rule.push(ruleIdx.get(`${f.backend}\0${f.rule}`)!);
        items.severity.push(SEVERITIES.indexOf(f.severity));
        items.ruleset.push(rsIdx.get(f.ruleset)!);
        items.line.push(line);
        items.end.push(Math.max(line, f.end_line ?? line));
        items.message.push(msg(f.message));
        items.test.push(f.is_test ? 1 : 0);
    }
    const attachedFiles = new Set(items.file).size;

    // ---- coverage
    if (data.runs.length > 30) fail(`too many runs (${data.runs.length}); coverage bitmask holds 30`);
    const metricPaths = new Set(data.file_metrics.map((m) => m.path));
    const sourceTotal = Object.values(data.source_files).reduce((s, n) => s + (Number(n) || 0), 0);
    // Decided on the unfiltered metrics: source_files counts what the lint aggregator discovered, ignored files included when it had no ignore file.
    const allMetricPaths = new Set(input.file_metrics.map((m) => m.path));
    const discovery: ViewerFindings['discovery'] = sourceTotal > 0 && allMetricPaths.size === sourceTotal ? 'file_metrics' : 'rules';
    if (discovery === 'rules') warnings.push('file_metrics do not list every discovered file (lizard did not run?); coverage follows the lint aggregator discovery rules and may be approximate');
    const withFindings = new Map<number, Set<string>>(); // run index -> paths with a finding from that run
    const runIndex = new Map(data.runs.map((r, i) => [`${r.backend}\0${r.ruleset}`, i]));
    for (const f of data.findings) {
        const ri = runIndex.get(`${f.backend}\0${f.ruleset}`);
        if (ri === undefined) continue;
        (withFindings.get(ri) ?? withFindings.set(ri, new Set()).get(ri)!).add(f.path);
    }
    const findingPaths = new Set(data.findings.map((f) => f.path));
    const discovered = (p: string): boolean => findingPaths.has(p)
        || (discovery === 'file_metrics' ? metricPaths.has(p) : lintLanguageOf(p) !== undefined && !lintExcluded(p));

    const coverage = new Array<number>(graph.files.length).fill(0);
    const runs: ViewerFindings['runs'] = data.runs.map((r, ri) => {
        const languages = BACKEND_LANGUAGES[r.backend] ?? null;
        const expected = languages ? languages.reduce((s, l) => s + (Number(data.source_files[l]) || 0), 0) : null;
        const evidence = withFindings.get(ri) ?? new Set<string>();
        let covered = 0;
        if (r.status === 'ok') {
            graph.files.forEach((g, fi) => {
                const lang = lintLanguageOf(g.id);
                const yes = evidence.has(g.id) || (languages !== null && lang !== undefined && languages.includes(lang) && discovered(g.id));
                if (yes) { coverage[fi] |= 1 << ri; covered++; }
            });
        }
        const partial = r.status === 'ok' && expected !== null && (r.files_analyzed ?? 0) < expected;
        if (r.status === 'ok' && languages === null) warnings.push(`backend ${r.backend} is unknown to depgraph; only files with its findings count as analysed by it`);
        if (partial) warnings.push(`run ${r.backend}/${r.ruleset} analysed ${r.files_analyzed} of ${expected} discovered files; findings.json does not say which, all are marked as covered`);
        return {
            backend: bIdx.get(r.backend)!, ruleset: rsIdx.get(r.ruleset)!, status: r.status, tool: r.tool ?? r.backend,
            version: r.tool_version ?? '', reason: r.reason ?? '', files: r.files_analyzed ?? 0, findings: r.finding_count ?? 0,
            languages, expected, covered, partial,
        };
    });

    // ---- commit
    const fc = data.target.commit, gc = graph.repo.commit;
    const match = fc && gc ? fc === gc : null;
    if (match === false) warnings.push(`findings.json describes commit ${fc} but the checkout is at ${gc}; findings may not line up with the files`);
    else if (match === null) warnings.push(`cannot check that findings.json and the checkout describe the same commit (findings: ${fc ?? 'unknown'}, checkout: ${gc ?? 'unknown'})`);

    const top = [...unmatchedByPath].sort((a, b) => b[1] - a[1] || cmp(a[0], b[0])).slice(0, 20).map(([p, count]) => ({ path: p, count }));
    const unmatchedCount = data.findings.length - items.file.length;

    return {
        block: {
            target: data.target,
            commit: { findings: fc, graph: gc, match },
            severities: SEVERITIES,
            weights: WEIGHTS,
            backends,
            rulesets,
            scoring: rsIdx.get(scoringName)!,
            categories,
            runs,
            discovery,
            coverage,
            rules,
            messages,
            items,
            unmatched: { findings: unmatchedCount, files: unmatchedByPath.size, top, ignored: ignoredFindings },
        },
        attached: items.file.length,
        attachedFiles,
        warnings,
    };
}
