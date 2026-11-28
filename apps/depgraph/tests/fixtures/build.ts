/** Builders for small hand-made graphs and findings files used by the tests. */
import type { Bucket, Edge, FindingsFile, Graph, Group, LintFinding, LintRun, LintSeverity } from '../../src/types.js';

export interface FileSpec { id: string; group?: string; code?: number; test?: boolean; lang?: string; generated?: boolean; bucket?: Bucket }

const LANG: Record<string, string> = { java: 'Java', ts: 'TypeScript', html: 'HTML', css: 'CSS', js: 'JavaScript' };
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function makeGraph(files: FileSpec[], edges: [string, string, Edge['kind']?][], commit: string | null = 'c0ffee'): Graph {
    const nodes = files.map((f) => ({
        id: f.id,
        lang: f.lang ?? LANG[f.id.split('.').pop()!] ?? 'Other',
        loc: { code: f.code ?? 100, comment: 0, blank: 0 },
        test: !!f.test,
        ...(f.group ? { group: f.group } : {}),
        ...(f.generated ? { generated: true as const } : {}),
        ...(!f.group && f.bucket ? { bucket: f.bucket } : {}),
    })).sort((a, b) => cmp(a.id, b.id));
    const groupIds = [...new Set(files.flatMap((f) => (f.group ? [f.group] : [])))].sort(cmp);
    const metrics = { files: 0, loc: 0, tests: { files: 0, loc: 0 }, languages: {}, internalEdges: 0, outgoingEdges: 0, incomingEdges: 0, cohesion: 0, dependsOn: 0, dependedOnBy: 0 };
    const groups: Group[] = groupIds.map((id) => ({
        id, name: id, source: 'declared', evidence: [], metrics,
        files: nodes.filter((n) => n.group === id).map((n) => n.id),
    }));
    return {
        repo: { name: 'fixture', root: '/tmp/fixture', commit },
        files: nodes,
        edges: edges.map(([from, to, kind], i) => ({ from, to, kind: kind ?? 'import', line: i + 1, spec: to })),
        unresolved: [],
        groups,
        groupEdges: [],
        cycles: [],
        largestCycle: { groups: 0, of: groupIds.length },
        unassigned: nodes.filter((n) => !n.group).map((n) => n.id),
        buckets: [],
        totals: { files: nodes.length, loc: { code: 0, comment: 0, blank: 0 }, languages: {} },
    };
}

export type FindingSpec = [path: string, backend: string, rule: string, severity: LintSeverity, opts?: { ruleset?: string; category?: string; line?: number; message?: string }];

const CATEGORY: Record<string, string> = { pmd: 'bug-risk', checkstyle: 'complexity', eslint: 'unused', lizard: 'complexity' };

export function finding([path, backend, rule, severity, o = {}]: FindingSpec): LintFinding {
    const line = o.line ?? 1;
    return {
        backend, ruleset: o.ruleset ?? 'baseline', rule, severity, category: o.category ?? CATEGORY[backend] ?? 'other', path,
        start_line: line, end_line: line, message: o.message ?? `${rule} in ${path}`, rule_url: backend === 'eslint' ? `https://eslint.org/docs/latest/rules/${rule}` : '',
        is_test: false,
    };
}

export function run(backend: string, ruleset: string, status: LintRun['status'], files_analyzed: number, finding_count = 0): LintRun {
    return { backend, ruleset, status, tool: backend, tool_version: '1', reason: status === 'ok' ? '' : 'test', files_analyzed, finding_count };
}

const LINT_LANG: Record<string, string> = { java: 'java', ts: 'typescript', js: 'javascript', py: 'python' };

/** A findings file whose file_metrics list exactly `discovered` (lizard-style), with source_files counted from them. */
export function makeFindings(discovered: string[], runs: LintRun[], findings: FindingSpec[], commit: string | null = 'c0ffee'): FindingsFile {
    const source_files: Record<string, number> = {};
    for (const p of discovered) { const l = LINT_LANG[p.split('.').pop()!]; if (l) source_files[l] = (source_files[l] ?? 0) + 1; }
    return {
        schema_version: 1,
        target: { name: 'fixture', commit, remote_url: 'https://example.org/acme/fixture' },
        source_files,
        runs,
        file_metrics: discovered.map((path) => ({ path, language: LINT_LANG[path.split('.').pop()!] ?? '', nloc: 100 })),
        findings: findings.map(finding),
    };
}
