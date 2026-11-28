/**
 * pi extension: the agent's read-only analysis tools and its narrow write capabilities.
 *
 * Loaded into every session the CLI starts (the rule-derivation session and each reviewer session); each session
 * activates only the tools its step needs. Every analysis tool result is registered as evidence (id E<n>); records
 * must cite those ids. The only writes are record_registry (rules step: the draft rule registry) and record_finding
 * (review step), which validate their input and write fixed files under the run's output directory.
 */
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { getRun, writeJson, type RunState } from './run-state.ts';
import * as T from './tools.ts';
import { normalise } from './analysis.ts';
import { stableId } from './rank.ts';
import { checkRule, normaliseRule, validateRegistry, validateRule as validateRegistryRule, type RegistryRule } from './registry.ts';

type Exec = (params: any, ctx: any) => T.Out;

function evidenceResult(run: RunState, tool: string, args: unknown, sessionId: string, out: T.Out) {
    const id = `E${run.evidence.size + 1}`;
    const text = out.text();
    run.evidence.set(id, { id, tool, args, sessionId, paths: out.paths, lines: out.locs, chars: text.length });
    return { content: [{ type: 'text' as const, text: `evidence_id: ${id}\n${text}` }], details: { evidenceId: id } };
}

function textResult(text: string, details: Record<string, unknown> = {}) {
    return { content: [{ type: 'text' as const, text }], details };
}

const Str = (description: string) => Type.String({ description });
const OptStr = (description: string) => Type.Optional(Type.String({ description }));
const OptNum = (description: string) => Type.Optional(Type.Number({ description }));
const OptBool = (description: string) => Type.Optional(Type.Boolean({ description }));
const OptStrs = (description: string) => Type.Optional(Type.Array(Type.String(), { description }));

/** Tools both steps use. */
export const ANALYSIS_TOOLS = [
    'repo_overview', 'list_dir', 'list_modules', 'module_summary', 'module_dependencies', 'layer_matrix',
    'file_info', 'rule_violations', 'clusters', 'hotspots', 'read_file', 'search_code', 'ast_search', 'lint_findings',
];
export const RULES_TOOLS = [...ANALYSIS_TOOLS, 'list_rule_sources', 'check_rule', 'record_registry'];
export const REVIEW_TOOLS = [...ANALYSIS_TOOLS, 'rule_hits', 'coverage_status', 'record_finding'];

const SELECTOR = Type.Object({
    paths: OptStrs('repository-relative globs, e.g. ["src/main/java/de/tum/cit/aet/artemis/**"]'),
    parts: OptStrs('declared parts (modules file entry names), e.g. ["server"]'),
    modules: OptStrs('module names'),
    layers: OptStrs('layers: the package/folder directly below the module root, e.g. ["web"]'),
    annotations: OptStrs('annotations on the main type (Java, Dart), Angular decorators or Python class decorators, without @, e.g. ["Repository"], ["injectable"]'),
    name: OptStr('regex on the class name (file name without extension)'),
});

const RULE = Type.Object({
    id: Str('short stable id, e.g. "server-repository-no-service"'),
    style: Str('id of the style this rule belongs to'),
    origin: Type.Union([Type.Literal('declared'), Type.Literal('rubric'), Type.Literal('inferred')]),
    source: Str('declared: "path:line" of the test or config that states it; rubric: "rubric: <style> / <rule>"; inferred: what you observed'),
    statement: Str('the rule in one sentence'),
    rationale: OptStr('why it holds for this repository'),
    kind: Type.Union([Type.Literal('dependency'), Type.Literal('content'), Type.Literal('cycle'), Type.Literal('manual')]),
    from: Type.Optional(SELECTOR), to: Type.Optional(SELECTOR), allow: Type.Optional(Type.Array(SELECTOR)),
    relation: Type.Optional(Type.Union([Type.Literal('any'), Type.Literal('cross_module'), Type.Literal('same_module')])),
    except_from: OptStrs('importer path globs the repository exempts (e.g. its getIgnoredClasses())'),
    except_to: OptStrs('target path globs the repository exempts'),
    edge_kinds: OptStrs('import (default), template, http'),
    files: Type.Optional(SELECTOR),
    forbid: OptStr('content rules: regex no line may match'),
    require: OptStr('content rules: regex some line must match'),
    level: Type.Optional(Type.Union([Type.Literal('module'), Type.Literal('package')])),
    review: OptStr('manual rules: what a reviewer looks for'),
});

export default function archAgentExtension(pi: ExtensionAPI) {
    const analysisTool = (name: string, label: string, description: string, parameters: any, exec: Exec) => {
        pi.registerTool({
            name, label, description, parameters,
            execute: async (_id: string, params: any, _signal: any, _onUpdate: any, ctx: any) => {
                const run = getRun();
                if (run.budgetExceeded) return textResult(`budget exhausted (${run.budgetExceeded}); stop and reply with what you have`);
                return evidenceResult(run, name, params, ctx.sessionManager.getSessionId(), exec(params, ctx));
            },
        } as any);
    };
    const A = () => getRun().analysis;
    const onRead = (p: string, s: number, e: number) => getRun().coverage?.record(p, s, e);

    analysisTool('repo_overview', 'Repo overview',
        'Languages, parts (server/client), declared modules and rules, what is ignored, structure metrics, top directories. Start here.',
        Type.Object({}), () => T.repoOverview(A()));
    analysisTool('list_dir', 'List directory',
        'Subdirectories of a directory with file counts, code LOC and languages (files outside the agent scope left out). Use it to see package structure.',
        Type.Object({ path: Str('repository-relative directory, "" for the root'), depth: OptNum('levels to group by (default 1, max 3)') }),
        (p) => T.listDir(A(), p.path ?? '', Math.min(3, Math.max(1, p.depth ?? 1))));
    analysisTool('list_modules', 'List modules',
        'Declared modules with production file counts, LOC, coupling metrics (Ca, Ce, instability I, abstractness A, distance D) and their layers.',
        Type.Object({ part: OptStr('only this part, e.g. "server"') }), (p) => T.listModules(A(), p.part));
    analysisTool('module_summary', 'Module summary',
        'One module: size, metrics, layers, which modules it depends on and is depended on by, declared-rule violations, clusters, hotspots.',
        Type.Object({ module: Str('module name') }), (p) => T.moduleSummary(A(), p.module));
    analysisTool('module_dependencies', 'Module dependencies',
        'File-level dependencies from one module to another with the import line of each, optionally filtered by layer.',
        Type.Object({ from: Str('importing module'), to: Str('imported module'), from_layer: OptStr('layer of the importing file'), to_layer: OptStr('layer of the imported file'), limit: OptNum('max edges listed (default 20)') }),
        (p) => T.moduleDependencies(A(), p.from, p.to, p));
    analysisTool('layer_matrix', 'Layer matrix',
        'Counts of layer->layer dependencies (e.g. web->service, repository->web): the direction of dependencies between layers.',
        Type.Object({ part: OptStr('only this part'), module: OptStr('only dependencies from this module'), cross_module: OptBool('true: only across modules; false: only within a module') }),
        (p) => T.layerMatrix(A(), p));
    analysisTool('file_info', 'File info',
        'One file: module, layer, Layer 1 metrics (fan-in/out, cycle, churn, complexity, hotspot), god-class data, imports with lines, dependents.',
        Type.Object({ path: Str('repository-relative path') }), (p) => T.fileInfo(A(), p.path));
    analysisTool('rule_violations', 'Declared rule violations (depgraph)',
        "Rules depgraph's rules file declares, checked over their whole scope: counts and module pairs; with module, the violating imports.",
        Type.Object({ rule: OptStr('rule id'), module: OptStr('module to list violations for'), limit: OptNum('max imports listed') }),
        (p) => T.ruleViolations(A(), p));
    analysisTool('clusters', 'Clusters',
        'Community-detection clusters of the dependency graph and how they mix modules. A cross-check of module boundaries, not ground truth.',
        Type.Object({ algorithm: OptStr('louvain (default) or leiden'), limit: OptNum('clusters listed') }),
        (p) => T.clusters(A(), p.algorithm ?? 'louvain', p.limit ?? 15));
    analysisTool('hotspots', 'Hotspots and Fix-first items',
        "depgraph's Fix-first list: hotspots (churn x complexity), boundary pairs, cheapest cycle cuts, hidden change coupling, grouping drift (intended vs actual structure).",
        Type.Object({ kind: OptStr('hotspot | boundary | cycle | coupling | drift'), module: OptStr('only items in this module'), limit: OptNum('items listed') }),
        (p) => T.hotspots(A(), p));
    analysisTool('read_file', 'Read file',
        'A source file, up to 400 lines per call (continue with start). What you read counts toward review coverage. Architecture tests listed by list_rule_sources are readable too.',
        Type.Object({ path: Str('repository-relative path'), start: OptNum('first line (default 1)'), lines: OptNum('lines to return (default 400, max 600)') }),
        (p) => T.readFile(A(), p.path, p.start ?? 1, p.lines ?? 400, onRead));
    analysisTool('search_code', 'Search code (grep)',
        'ripgrep regex over the code in the agent scope: match counts by module and layer plus the first matches with file:line. Good for annotations, naming and framework markers.',
        Type.Object({ pattern: Str('ripgrep regex'), path_glob: OptStr('glob to restrict files, e.g. "src/main/java/**/quiz/**"'), limit: OptNum('matches listed (default 25)') }),
        (p) => T.searchCode(A(), p.pattern, p));
    analysisTool('ast_search', 'Structural search (ast-grep)',
        'ast-grep pattern search (syntax-aware; $X matches one node, $$$ any number), e.g. "@Transactional $$$" or "$REPO.findAll()" in java. Counts by module and layer plus first matches with file:line.',
        Type.Object({ pattern: Str('ast-grep pattern'), lang: Str('java, typescript, html, kotlin, python or dart'), path_glob: OptStr('glob to restrict files'), limit: OptNum('matches listed (default 25)') }),
        (p) => T.astSearch(A(), p.pattern, p.lang, p));
    analysisTool('lint_findings', 'Lint findings (Layer 1)',
        'Findings of the lint aggregator (PMD, Checkstyle, ESLint, lizard) for a file or a module: categories, top rules, locations. design and complexity categories point at god classes and misplaced logic.',
        Type.Object({ path: OptStr('one file'), module: OptStr('a module'), category: OptStr('complexity | design | bug-risk | style | unused | security | performance'), limit: OptNum('findings listed (default 20)') }),
        (p) => T.lintFindings(A(), getRun().lint, p));

    // ---- rules step --------------------------------------------------------------------------------------

    analysisTool('list_rule_sources', 'List rule sources',
        "Files the agent scope allows reading as the repository's own rule sources (for example ArchUnit architecture tests), grouped by directory.",
        Type.Object({ filter: OptStr('substring the path must contain') }), (p) => {
            const o = new T.Out();
            const a = A();
            const files = a.ruleSources().filter((x) => !p.filter || x.includes(p.filter));
            o.push(`${files.length} rule source files${p.filter ? ` matching "${p.filter}"` : ''}:`);
            for (const f of files.slice(0, 300)) o.push(o.ref(f));
            if (files.length > 300) o.push(`... ${files.length - 300} more (filter)`);
            return o;
        });
    analysisTool('check_rule', 'Check a draft rule',
        'Runs one draft registry rule deterministically over the whole scope: dependencies (or lines, or module pairs) checked, violations, the first violations with file:line. Use it to test a rule before recording it; a rule that checks nothing selects the wrong files.',
        Type.Object({ rule: RULE, limit: OptNum('violations listed (default 15)') }), (p) => {
            const o = new T.Out();
            p.rule = normaliseRule(p.rule);
            const errs = validateRule(p.rule);
            if (errs.length) { o.push(`invalid rule:\n- ${errs.join('\n- ')}`); return o; }
            describeResult(o, checkRule(A(), p.rule), p.limit ?? 15);
            return o;
        });

    pi.registerTool({
        name: 'record_registry', label: 'Record the rule registry',
        description: 'Record the complete rule registry draft: the styles (one per part) and every rule. Replaces an earlier draft. Each dependency, content and cycle rule is run once; a rule that checks nothing is rejected. Writes registry.yml and registry-check.json to the run directory for a person to review.',
        parameters: Type.Object({
            styles: Type.Array(Type.Object({
                id: Str('short stable id'), part: Str('part, e.g. "server"'), name: Str('style name from the rubric, or the closest one'),
                description: Str('how the style shows in this repository'), sources: Type.Array(Type.String(), { description: 'rubric entries and repository files that show it' }),
            }), { minItems: 1 }),
            rules: Type.Array(RULE, { minItems: 1 }),
            notes: OptStr('what the registry leaves out and why'),
        }),
        execute: async (_id: string, p: any) => {
            const run = getRun();
            const a = run.analysis;
            p.rules = p.rules.map(normaliseRule);
            const reg = { version: 1 as const, repo: a.repoName, commit: a.commit.slice(0, 10), derived_by: 'arch-agent rules', reviewed: false, notes: p.notes, styles: p.styles, rules: p.rules };
            const errors = validateRegistry(reg);
            const results = errors.length ? [] : p.rules.map((r: RegistryRule) => checkRule(a, r));
            for (const r of results) {
                if (r.error) errors.push(`rule ${r.rule.id}: ${r.error}`);
                else if (r.rule.kind !== 'manual' && r.checked === 0) errors.push(`rule ${r.rule.id}: checks nothing (0 dependencies, lines or module pairs matched its selectors); fix the selectors or make it manual`);
            }
            for (const r of p.rules) if (r.origin === 'declared' && !/:\d+/.test(r.source)) errors.push(`rule ${r.id}: declared rules need source "path:line"`);
            if (errors.length) return reject(run, errors, p);
            run.registry = reg;
            run.ruleResults = results;
            writeJson(run, 'registry-check.json', results.map((r: any) => ({ id: r.rule.id, kind: r.rule.kind, checked: r.checked, files: r.checkedFiles, violations: r.violations.length })));
            return textResult(`recorded ${p.styles.length} styles and ${p.rules.length} rules:\n${results.map((r: any) => `${r.rule.id} (${r.rule.kind}): ${r.violations.length} violations of ${r.checked} checked`).join('\n')}`);
        },
    } as any);

    // ---- review step -------------------------------------------------------------------------------------

    analysisTool('rule_hits', 'Registry violations',
        'Violations of the stored rule registry (checked deterministically before the review) in a file or a module, by rule. They are already recorded as findings; do not record them again.',
        Type.Object({ path: OptStr('one file'), module: OptStr('a module'), limit: OptNum('violations listed (default 20)') }), (p) => {
            const o = new T.Out();
            const run = getRun();
            const a = run.analysis;
            const hit = (path: string) => (p.path ? path === normalise(p.path) : a.file(path)?.module === p.module);
            const vs = run.ruleResults.flatMap((r) => r.violations).filter((v) => hit(v.path));
            const byRule = new Map<string, number>();
            for (const v of vs) byRule.set(v.rule, (byRule.get(v.rule) ?? 0) + 1);
            o.push(`${vs.length} registry violations; by rule: ${[...byRule].map(([k, v]) => `${k}:${v}`).join(' ') || '-'}`);
            for (const v of vs.slice(0, p.limit ?? 20)) o.push(`${v.rule}: ${o.ref(v.path, v.line)}${v.target ? ` -> ${o.ref(v.target)}` : ''}${v.text ? ` ${v.text.slice(0, 120)}` : ''}`);
            return o;
        });
    analysisTool('coverage_status', 'Coverage status',
        'Your review coverage so far (weighted by structural importance, and by lines) against the target, and the most important files you have not read yet.',
        Type.Object({}), (_p, ctx) => {
            const o = new T.Out();
            const run = getRun();
            const unit = run.units.get(ctx.sessionManager.getSessionId());
            if (!unit || !run.coverage) { o.push('no review unit for this session'); return o; }
            const c = run.coverage.of(unit.files);
            o.push(`unit ${unit.id}: weighted coverage ${(c.weighted * 100).toFixed(1)}% (target ${(run.coverageTarget * 100).toFixed(0)}%), lines ${(c.lineShare * 100).toFixed(1)}% (${c.linesRead}/${c.lines}), files read ${c.filesRead}/${c.files}`);
            o.push('next most important unread files (share of the unit\'s weight):');
            for (const x of run.coverage.nextToRead(unit.files, 12)) o.push(`  ${o.ref(x.f.path)} ${(x.w * 100).toFixed(1)}% (${x.f.loc} LOC, layer ${x.f.layer ?? '-'}${x.s > 0 ? `, ${(x.s * 100).toFixed(0)}% read` : ''})`);
            return o;
        });

    pi.registerTool({
        name: 'record_finding', label: 'Record finding',
        description: 'Record one architecture problem you confirmed in the code. The report ranks findings deterministically: record every real problem, without judging its priority. Validated before it is written: evidence ids must exist, every cited path must exist in the scope and appear in a cited tool result, line ranges must be inside the file and overlap lines a cited tool result showed, a target_path must be a file in the scope, an import_line must be a real dependency to target_path, and rule_id (if given) must be a registry rule.',
        parameters: Type.Object({
            kind: Type.Union(['forbidden_dependency', 'cycle', 'misplaced_responsibility', 'god_class', 'leaky_boundary', 'other'].map((k) => Type.Literal(k))),
            rule_id: OptStr('registry rule it breaks, when one does (manual rules included)'),
            title: Str('one line'),
            explanation: Str('what is wrong here and what it costs'),
            suggested_fix: Str('the smallest change that fixes it'),
            confidence: Type.Number({ minimum: 0, maximum: 1 }),
            locations: Type.Array(Type.Object({
                path: Str('repository-relative path'),
                start_line: Type.Number(),
                end_line: Type.Optional(Type.Number()),
                import_line: OptNum('only for dependency problems, together with target_path: the import line in this file'),
                target_path: OptStr('for dependency problems: the imported file'),
            }), { minItems: 1, description: 'the code locations; the primary one first' }),
            modules: Type.Array(Type.String(), { description: 'modules involved' }),
            evidence: Type.Array(Type.String(), { minItems: 1, description: 'evidence ids (E<n>) of the tool results that show it (usually read_file results)' }),
        }),
        execute: async (_id: string, p: any, _s: any, _u: any, ctx: any) => {
            const run = getRun();
            const errors = validateFinding(run, p);
            if (errors.length) return reject(run, errors, p);
            // Stable across concurrency order: kind and primary location (a second finding there gets -2, -3, ...).
            const l0 = p.locations[0];
            let id = stableId('R', p.kind, normalise(l0.path), l0.start_line);
            for (let k = 2; run.findings.some((f) => f.id === id); k++) id = `${stableId('R', p.kind, normalise(l0.path), l0.start_line)}-${k}`;
            const sid = ctx.sessionManager.getSessionId();
            run.findings.push({
                id, origin: 'review', ...p, locations: p.locations.map((l: any) => ({ ...l, path: normalise(l.path), module: run.analysis.file(l.path)?.module ?? null, layer: run.analysis.file(l.path)?.layer ?? null })),
                recorded_by: run.sessions.get(sid)?.agent ?? 'unknown', unit: run.units.get(sid)?.id ?? null,
                evidence_tools: p.evidence.map((e: string) => ({ id: e, tool: run.evidence.get(e)!.tool })),
            });
            writeJson(run, 'findings.json', run.findings);
            return textResult(`recorded ${id} (${p.kind}${p.rule_id ? `, ${p.rule_id}` : ''})`, { findingId: id });
        },
    } as any);
}

function validateRule(r: RegistryRule): string[] {
    return validateRegistryRule(r, new Set([r?.style]), new Set());
}

export function describeResult(o: T.Out, r: any, limit: number) {
    if (r.error) { o.push(`check failed: ${r.error}`); return; }
    const what = r.rule.kind === 'content' ? 'lines' : r.rule.kind === 'cycle' ? 'cross-unit dependencies' : 'dependencies';
    o.push(`${r.rule.id} (${r.rule.kind}): ${r.checked} ${what} checked in ${r.checkedFiles} ${r.rule.kind === 'cycle' ? r.rule.level + 's' : 'files'}; ${r.violations.length} violations`);
    if (r.rule.kind === 'manual') o.push('manual rules are judged by reviewers, not checked here');
    if (r.rule.kind !== 'manual' && !r.checked) o.push('WARNING: nothing matched the selectors, so this says nothing about the rule');
    const byMod = new Map<string, number>();
    for (const v of r.violations) { const k = v.path.split('/').slice(0, 8).join('/'); byMod.set(k, (byMod.get(k) ?? 0) + 1); }
    for (const v of r.violations.slice(0, limit)) o.push(`  ${o.ref(v.path, v.line)}${v.target ? ` -> ${o.ref(v.target)}` : ''}${v.text ? ` ${v.text.slice(0, 160)}` : ''}`);
    if (r.violations.length > limit) o.push(`  ... ${r.violations.length - limit} more`);
}

function reject(run: RunState, errors: string[], input: unknown) {
    run.rejected.push({ at: new Date().toISOString(), errors, input });
    return textResult(`REJECTED, nothing written. Fix and call again:\n- ${errors.join('\n- ')}`, { rejected: true });
}

/** True when some line of [start, end] of `rel` is among the "path:line" locations the cited evidence showed. */
function shows(locs: Set<string>, rel: string, start: number, end: number): boolean {
    for (let i = start; i <= end; i++) if (locs.has(`${rel}:${i}`)) return true;
    return false;
}

export function validateFinding(run: RunState, p: any): string[] {
    const a = run.analysis;
    const errors: string[] = [];
    if (p.rule_id && !(run.registry?.rules ?? []).some((r) => r.id === p.rule_id)) errors.push(`unknown rule_id ${p.rule_id}; leave it out when no registry rule applies`);
    const cited = p.evidence.map((e: string) => run.evidence.get(e));
    p.evidence.forEach((e: string, k: number) => { if (!cited[k]) errors.push(`unknown evidence id ${e}`); });
    const citedPaths = new Set<string>();
    const citedLocs = new Set<string>();
    for (const ev of cited) if (ev) { ev.paths.forEach((x: string) => citedPaths.add(x)); ev.lines.forEach((x: string) => citedLocs.add(x)); }
    for (const l of p.locations) {
        const rel = normalise(l.path);
        const n = a.lineCount(rel);
        if (n === undefined || a.isHidden(rel)) { errors.push(`${rel}: no such file in the scope (missing, ignored or test code)`); continue; }
        const end = l.end_line ?? l.start_line;
        const inFile = l.start_line >= 1 && end >= l.start_line && end <= n;
        if (!inFile) errors.push(`${rel}: lines ${l.start_line}-${end} are outside the file (1-${n})`);
        if (!citedPaths.has(rel)) errors.push(`${rel}: not mentioned in any cited evidence; cite the tool result that shows it`);
        else if (inFile && !shows(citedLocs, rel, l.start_line, end)) {
            errors.push(`${rel}:${l.start_line}${end !== l.start_line ? `-${end}` : ''}: no cited evidence shows any of these lines; cite a read_file result that covers them (or a search, rule or import result listing one of them), or fix the line range`);
        }
        if (l.target_path === '') delete l.target_path;
        const target = l.target_path !== undefined ? a.file(l.target_path) : undefined;
        if (l.target_path !== undefined && !target) errors.push(`target_path ${normalise(l.target_path)}: no such file in the scope (missing, ignored or test code); give the imported file's repository-relative path or leave target_path out`);
        // import_line without target_path is no dependency claim: models fill it on non-dependency findings.
        if (l.import_line !== undefined && !l.target_path) delete l.import_line;
        if (l.import_line !== undefined) {
            const from = a.file(rel);
            const edge = from && target && a.out[from.i].some((e) => e.to === target.i && e.line === l.import_line);
            if (target && !edge) errors.push(`${rel}:${l.import_line} has no dependency on ${normalise(l.target_path)} in the graph`);
            if (!citedLocs.has(`${rel}:${l.import_line}`)) errors.push(`${rel}:${l.import_line}: not shown by any cited evidence; cite the read_file, file_info or rule result that lists this import line`);
        }
    }
    return errors;
}
