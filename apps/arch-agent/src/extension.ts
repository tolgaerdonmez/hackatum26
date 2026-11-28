/**
 * pi extension: the agent's analysis tools and its single narrow write capability.
 *
 * Loaded into the orchestrator session by the CLI and into each rule-checker subagent through its
 * agent file (`.pi/agents/rule-checker.md`), so both see the same tools over the same run state.
 * Every analysis tool result is registered as evidence (id E<n>); findings must cite those ids.
 * The only writes are record_styles / record_rules / record_finding / finalize_report, which validate
 * their input and write fixed files under the run's output directory.
 */
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { getRun, writeJson, type RunState } from './run-state.ts';
import * as T from './tools.ts';
import { normalise } from './analysis.ts';
import { writeReport } from './report.ts';

type Exec = (params: any) => T.Out;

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

export const ANALYSIS_TOOLS = [
    'repo_overview', 'list_dir', 'list_modules', 'module_summary', 'module_dependencies', 'layer_matrix',
    'file_info', 'rule_violations', 'clusters', 'grouping_compare', 'hotspots', 'read_source', 'search_code',
    'check_dependency_rule',
];
export const RECORD_TOOLS = ['record_styles', 'record_rules', 'record_finding', 'finalize_report'];

export default function archAgentExtension(pi: ExtensionAPI) {
    const analysisTool = (name: string, label: string, description: string, parameters: any, exec: Exec) => {
        pi.registerTool({
            name, label, description, parameters,
            execute: async (_id: string, params: any, _signal: any, _onUpdate: any, ctx: any) => {
                const run = getRun();
                if (run.budgetExceeded) return textResult(`budget exhausted (${run.budgetExceeded}); stop and report what you have`);
                return evidenceResult(run, name, params, ctx.sessionManager.getSessionId(), exec(params));
            },
        } as any);
    };
    const A = () => getRun().analysis;

    // Subagents must run in the foreground: a background child runs in a detached runner process that has
    // neither this run's analysis nor its evidence and findings, and the orchestrator has no bg_wait tool.
    pi.on('tool_call', async (e: any) => {
        if (e.toolName === 'subagent' && e.input && typeof e.input === 'object') e.input.async = false;
        return undefined;
    });

    analysisTool('repo_overview', 'Repo overview',
        'Languages, parts (server/client/test), declared modules and rules, ignore summary, structure metrics, top directories. Start here.',
        Type.Object({}), () => T.repoOverview(A()));
    analysisTool('list_dir', 'List directory',
        'Subdirectories of a repository directory with file counts, code LOC and languages (ignored files left out). Use it to read package structure.',
        Type.Object({ path: Str('repository-relative directory, "" for the root'), depth: OptNum('levels to group by (default 1, max 3)') }),
        (p) => T.listDir(A(), p.path ?? '', Math.min(3, Math.max(1, p.depth ?? 1))));
    analysisTool('list_modules', 'List modules',
        'Declared modules with production file counts, LOC, coupling metrics (Ca, Ce, instability I, abstractness A, distance D) and their layers (sub-packages/folders directly below the module root).',
        Type.Object({ part: OptStr('only this part, e.g. "server" or "client"') }), (p) => T.listModules(A(), p.part));
    analysisTool('module_summary', 'Module summary',
        'One module: size, metrics, layers, which modules it depends on and is depended on by, declared-rule violations, clusters, hotspots.',
        Type.Object({ module: Str('module name from list_modules') }), (p) => T.moduleSummary(A(), p.module));
    analysisTool('module_dependencies', 'Module dependencies',
        'File-level dependencies from one module to another with file:line of each import, optionally filtered by layer.',
        Type.Object({ from: Str('importing module'), to: Str('imported module'), from_layer: OptStr('layer of the importing file'), to_layer: OptStr('layer of the imported file'), limit: OptNum('max edges listed (default 20)'), include_tests: OptBool('include test files') }),
        (p) => T.moduleDependencies(A(), p.from, p.to, p));
    analysisTool('layer_matrix', 'Layer matrix',
        'Counts of layer->layer dependencies (e.g. web->service, service->repository, repository->web). The main evidence for layered styles and their direction.',
        Type.Object({ part: OptStr('only this part, e.g. "server"'), module: OptStr('only dependencies from this module'), cross_module: OptBool('true: only across modules; false: only within a module'), include_tests: OptBool('include tests') }),
        (p) => T.layerMatrix(A(), p));
    analysisTool('file_info', 'File info',
        'One file: module, layer, group, cluster, Layer 1 metrics (fan-in/out, cycle, churn, complexity, hotspot, rule violations), god class, imports with lines, dependents.',
        Type.Object({ path: Str('repository-relative path') }), (p) => T.fileInfo(A(), p.path));
    analysisTool('rule_violations', 'Declared rule violations',
        "Rules the repository declares itself (checked by depgraph over their whole scope): source, counts, module pairs; with module, the violating imports with file:line.",
        Type.Object({ rule: OptStr('rule id'), module: OptStr('module to list violations for'), limit: OptNum('max imports listed') }),
        (p) => T.ruleViolations(A(), p));
    analysisTool('clusters', 'Clusters',
        'Community-detection clusters of the dependency graph (Louvain/Leiden) and how they mix modules. A cross-check of module boundaries, not ground truth.',
        Type.Object({ algorithm: OptStr('louvain (default) or leiden'), limit: OptNum('clusters listed') }),
        (p) => T.clusters(A(), p.algorithm ?? 'louvain', p.limit ?? 15));
    analysisTool('grouping_compare', 'Grouping comparison',
        'Agreement (NMI/ARI) between declared modules, feature groups and calculated clusters.', Type.Object({}), () => T.groupingCompare(A()));
    analysisTool('hotspots', 'Fix-first hotspots',
        'depgraph\'s ranked Fix-first list: hotspots (churn x complexity), declared-rule boundary pairs, cheapest cycle cuts, hidden change coupling.',
        Type.Object({ kind: OptStr('hotspot | boundary | cycle | coupling'), module: OptStr('only items in this module'), limit: OptNum('items listed') }),
        (p) => T.hotspots(A(), p));
    analysisTool('read_source', 'Read source',
        'Lines of a source file (max 120 per call). Prefer the structured tools; read source only to confirm a specific finding.',
        Type.Object({ path: Str('repository-relative path'), start: Type.Number({ description: 'first line (1-based)' }), end: Type.Number({ description: 'last line' }) }),
        (p) => T.readSource(A(), p.path, p.start, p.end));
    analysisTool('search_code', 'Search code',
        'ripgrep regex over the checkout (ignored files and tests left out): match counts by module and layer plus the first matches with file:line. Good for annotations, naming conventions and framework markers.',
        Type.Object({ pattern: Str('ripgrep regex'), path_glob: OptStr('glob to restrict files, e.g. "src/main/java/**"'), include_tests: OptBool('include tests'), limit: OptNum('matches listed (default 25)') }),
        (p) => T.searchCode(A(), p.pattern, p));
    analysisTool('check_dependency_rule', 'Check dependency rule',
        'Deterministically checks a rule "files matching from must not depend on files matching to (unless allowed)" over the whole dependency graph. Returns checked and violating dependency counts, breakdowns by module and layer pair, and violating imports with file:line. Use this to check every dependency rule instead of judging by reading code.',
        Type.Object({
            from: Str('regex on the importing file path, e.g. "^src/main/java/"'),
            to: Str('regex on the imported file path ("." for any)'),
            allowed_to: OptStr('regex of imported paths that are allowed even when they match to'),
            part: OptStr('only dependencies with both ends in this part, e.g. "server"'),
            from_layers: OptStrs('only importing files in these layers (e.g. ["repository"])'),
            to_layers: OptStrs('only imported files in these layers (e.g. ["web"])'),
            allowed_to_layers: OptStrs('imported layers that are allowed (e.g. ["api","domain","dto"])'),
            cross_module: OptBool('only dependencies between different modules'),
            same_module: OptBool('only dependencies within one module'),
            include_tests: OptBool('include tests'),
            kinds: OptStrs('edge kinds: import, template, http'),
            limit: OptNum('violations listed (default 15)'),
        }),
        (p) => T.checkDependencyRule(A(), p));

    // ---- the narrow write capability -------------------------------------------------------------

    pi.registerTool({
        name: 'record_styles', label: 'Record architecture styles',
        description: 'Record the inferred architecture style(s), one per part (e.g. server, client). Replaces earlier recorded styles. Writes styles.json.',
        parameters: Type.Object({
            styles: Type.Array(Type.Object({
                id: Str('short stable id, e.g. "server-modular-layered"'),
                part: Str('part it applies to, e.g. "server"'),
                name: Str('style name, e.g. "modular monolith with layered modules"'),
                description: Str('how the style shows in this repository'),
                confidence: Type.Number({ minimum: 0, maximum: 1 }),
                indicators: Type.Array(Type.String(), { description: 'concrete observations that indicate the style' }),
                evidence: Type.Array(Type.String(), { description: 'evidence ids (E<n>) of tool results that show the indicators' }),
            }), { minItems: 1 }),
        }),
        execute: async (_id: string, p: any) => {
            const run = getRun();
            const errors: string[] = [];
            const ids = new Set<string>();
            for (const s of p.styles) {
                if (ids.has(s.id)) errors.push(`duplicate style id ${s.id}`);
                ids.add(s.id);
                for (const e of s.evidence) if (!run.evidence.has(e)) errors.push(`style ${s.id}: unknown evidence id ${e}`);
                if (!s.evidence.length) errors.push(`style ${s.id}: cite at least one evidence id`);
            }
            if (errors.length) return reject(run, errors, p);
            run.styles = p.styles;
            writeJson(run, 'styles.json', run.styles);
            return textResult(`recorded ${p.styles.length} styles: ${p.styles.map((s: any) => s.id).join(', ')}`);
        },
    } as any);

    pi.registerTool({
        name: 'record_rules', label: 'Record rules',
        description: 'Record the checkable rules that follow from the recorded styles (and the rules the repository declares). Replaces earlier recorded rules. Writes rules.json. Every finding must reference one of these rule ids.',
        parameters: Type.Object({
            rules: Type.Array(Type.Object({
                id: Str('short stable id, e.g. "R1-no-web-from-service"'),
                style_id: Str('id of the recorded style this rule comes from'),
                part: Str('part it applies to'),
                statement: Str('checkable statement, e.g. "service classes must not import web classes"'),
                rationale: Str('why the style implies this rule'),
                source: Type.Union([Type.Literal('declared'), Type.Literal('inferred')], { description: 'declared = the repository states it (cite where); inferred = follows from the style' }),
                declared_ref: OptStr('for declared rules: the declared rule id or file:line where the repo states it'),
                check: Type.Object({
                    method: Type.Union([Type.Literal('check_dependency_rule'), Type.Literal('search_code'), Type.Literal('rule_violations'), Type.Literal('manual')]),
                    params: Type.Optional(Type.Any({ description: 'the tool parameters that check this rule' })),
                }),
            }), { minItems: 1 }),
        }),
        execute: async (_id: string, p: any) => {
            const run = getRun();
            const styleIds = new Set(run.styles.map((s) => s.id));
            const errors: string[] = [];
            const ids = new Set<string>();
            for (const r of p.rules) {
                if (ids.has(r.id)) errors.push(`duplicate rule id ${r.id}`);
                ids.add(r.id);
                if (!styleIds.has(r.style_id)) errors.push(`rule ${r.id}: unknown style_id ${r.style_id} (record_styles first)`);
                if (r.source === 'declared' && !r.declared_ref) errors.push(`rule ${r.id}: declared rules need declared_ref`);
            }
            if (errors.length) return reject(run, errors, p);
            run.rules = p.rules;
            writeJson(run, 'rules.json', run.rules);
            return textResult(`recorded ${p.rules.length} rules: ${p.rules.map((r: any) => r.id).join(', ')}`);
        },
    } as any);

    pi.registerTool({
        name: 'record_finding', label: 'Record finding',
        description: 'Record one checked result for one rule: a violation, a conformance or unclear. Validated before it is written to findings.json: the rule id must be recorded, evidence ids must exist, every cited path must exist (not ignored) and appear in a cited tool result, line ranges must be inside the file, and import_line must be a real dependency to target_path. Rejections list what to fix.',
        parameters: Type.Object({
            rule_id: Str('recorded rule id'),
            verdict: Type.Union([Type.Literal('violation'), Type.Literal('conformance'), Type.Literal('unclear')]),
            severity: Type.Union([Type.Literal('high'), Type.Literal('medium'), Type.Literal('low'), Type.Literal('info')]),
            confidence: Type.Number({ minimum: 0, maximum: 1 }),
            title: Str('one line'),
            explanation: Str('short explanation: what breaks or holds and why it matters'),
            suggested_fix: Str('the smallest change that fixes it (for conformance: "none")'),
            locations: Type.Array(Type.Object({
                path: Str('repository-relative path'),
                start_line: Type.Number(),
                end_line: Type.Optional(Type.Number()),
                role: Type.Optional(Type.Union([Type.Literal('source'), Type.Literal('target'), Type.Literal('context')])),
                import_line: OptNum('for dependency violations: the import/call line in this file'),
                target_path: OptStr('for dependency violations: the imported file'),
            }), { minItems: 1, description: 'every code location involved' }),
            modules: Type.Array(Type.String(), { description: 'modules involved' }),
            evidence: Type.Array(Type.String(), { minItems: 1, description: 'evidence ids (E<n>) of the tool results that support this finding' }),
            counts: Type.Optional(Type.Object({
                violating_dependencies: Type.Optional(Type.Number()),
                checked_dependencies: Type.Optional(Type.Number()),
                violating_files: Type.Optional(Type.Number()),
            })),
            root_cause: OptStr('module, layer or file that is the root cause, when one is'),
            related_findings: OptStrs('ids of related findings (F<n>)'),
        }),
        execute: async (_id: string, p: any, _s: any, _u: any, ctx: any) => {
            const run = getRun();
            const errors = validateFinding(run, p);
            if (errors.length) return reject(run, errors, p);
            const a = run.analysis;
            const id = `F${run.findings.length + 1}`;
            const rule = run.rules.find((r) => r.id === p.rule_id);
            const enriched = {
                id, ...p,
                rule: { id: rule.id, statement: rule.statement, style_id: rule.style_id, source: rule.source },
                locations: p.locations.map((l: any) => {
                    const f = a.file(l.path);
                    const i = f?.i;
                    return {
                        ...l, path: normalise(l.path),
                        module: f?.module ?? null, layer: f?.layer ?? null, group: f?.group ?? null, cluster: f?.cluster || null,
                        metrics: i === undefined ? null : {
                            fanIn: a.metric('fanIn', i), fanOut: a.metric('fanOut', i), cycleSize: a.metric('cycle', i),
                            revisions: a.metric('revisions', i), complexity: a.metric('complexity', i), hotspot: a.metric('hotspot', i),
                            fixFirstRank: a.metric('fixRank', i),
                        },
                    };
                }),
                recorded_by: run.sessions.get(ctx.sessionManager.getSessionId())?.agent ?? 'unknown',
                evidence_tools: p.evidence.map((e: string) => ({ id: e, tool: run.evidence.get(e)!.tool, args: run.evidence.get(e)!.args })),
            };
            run.findings.push(enriched);
            writeJson(run, 'findings.json', run.findings);
            return textResult(`recorded ${id} (${p.verdict}, ${p.rule_id})`, { findingId: id });
        },
    } as any);

    pi.registerTool({
        name: 'finalize_report', label: 'Finalize report',
        description: 'Finish the run: give a short summary of the architecture and the most important findings. Writes findings.md and the run summary.',
        parameters: Type.Object({ summary: Str('markdown summary: styles, top findings first, what was not checked'), notes: OptStr('limitations and follow-ups') }),
        execute: async (_id: string, p: any) => {
            const run = getRun();
            run.finalized = { summary: p.summary, notes: p.notes };
            writeReport(run);
            return textResult(`report written to ${run.outDir}`);
        },
    } as any);
}

function reject(run: RunState, errors: string[], input: unknown) {
    run.rejected.push({ at: new Date().toISOString(), errors, input });
    return textResult(`REJECTED, nothing written. Fix and call again:\n- ${errors.join('\n- ')}`, { rejected: true });
}

export function validateFinding(run: RunState, p: any): string[] {
    const a = run.analysis;
    const errors: string[] = [];
    if (!run.rules.some((r) => r.id === p.rule_id)) errors.push(`unknown rule_id ${p.rule_id}; recorded: ${run.rules.map((r) => r.id).join(', ') || 'none (record_rules first)'}`);
    if (p.verdict === 'conformance' && p.counts?.checked_dependencies === 0) {
        errors.push('a conformance needs checked dependencies: 0 were checked, so the check did not test the rule; fix the check parameters or record verdict "unclear"');
    }
    const cited = p.evidence.map((e: string) => run.evidence.get(e));
    p.evidence.forEach((e: string, k: number) => { if (!cited[k]) errors.push(`unknown evidence id ${e}`); });
    const citedPaths = new Set<string>();
    const citedLocs = new Set<string>();
    for (const ev of cited) if (ev) { ev.paths.forEach((x: string) => citedPaths.add(x)); ev.lines.forEach((x: string) => citedLocs.add(x)); }
    for (const l of p.locations) {
        const rel = normalise(l.path);
        const n = a.lineCount(rel);
        if (n === undefined) { errors.push(`${rel}: no such file in the checkout, or it is ignored`); continue; }
        const end = l.end_line ?? l.start_line;
        if (!(l.start_line >= 1 && end >= l.start_line && end <= n)) errors.push(`${rel}: lines ${l.start_line}-${end} are outside the file (1-${n})`);
        if (!citedPaths.has(rel)) errors.push(`${rel}: not mentioned in any cited evidence; cite the tool result that shows it`);
        if (l.import_line !== undefined) {
            if (!l.target_path) errors.push(`${rel}: import_line needs target_path`);
            else {
                const from = a.file(rel), to = a.file(l.target_path);
                const edge = from && to && a.out[from.i].some((e) => e.to === to.i && e.line === l.import_line);
                if (!edge) errors.push(`${rel}:${l.import_line} has no dependency on ${normalise(l.target_path)} in the graph`);
                if (!citedLocs.has(`${rel}:${l.import_line}`)) errors.push(`${rel}:${l.import_line}: not shown by any cited evidence`);
            }
        }
    }
    return errors;
}
