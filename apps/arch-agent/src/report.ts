/**
 * Writes a run's files. Every finding gets a deterministic impact, score and rank (src/rank.ts); the report opens with
 * the findings to fix first, and every location links to the code at the analysed commit and to depgraph's viewer.
 *
 *   findings.json   every finding, ranked: registry violations (origin rule-check: one per forbidden target file,
 *                   per cycle pair, per file for content rules) and reviewer findings (origin review)
 *   rules.json      per registry rule: what was checked and how many violations
 *   coverage.json   per unit and module: weighted and line coverage (not written with --no-review)
 *   findings.md     the same, readable: fix first, modules, review findings, rule-check findings, registry, coverage
 *   cost.json, evidence.json, rejected.json, run.json
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { totals, writeJson, type RunState } from './run-state.ts';
import type { RuleResult, Violation } from './registry.ts';
import { links, moduleLink, rank, stableId, uniqueIds } from './rank.ts';

export function costSummary(run: RunState) {
    const t = totals(run);
    const byAgent: Record<string, any> = {};
    for (const c of run.llmCalls) {
        const key = c.agent.endsWith('(compaction)') ? 'compaction' : c.agent.startsWith('reviewer:') ? 'reviewers' : c.agent;
        const s = (byAgent[key] ??= { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: 0, cost: 0, ms: 0 });
        s.calls++; s.input += c.input; s.output += c.output; s.cacheRead += c.cacheRead; s.cacheWrite += c.cacheWrite; s.reasoning += c.reasoning;
        s.totalTokens += c.totalTokens; s.cost += c.cost; s.ms += c.ms;
    }
    const toolCalls: Record<string, number> = {};
    for (const e of run.evidence.values()) toolCalls[e.tool] = (toolCalls[e.tool] ?? 0) + 1;
    return {
        note: 'Cost is computed by pi from its model catalog prices (usage.cost), not billed amounts from the provider.',
        budget: run.budget, budgetExceeded: run.budgetExceeded ?? null,
        wallSeconds: Math.round((Date.now() - run.startedAt) / 1000),
        total: t, byAgent, toolCalls, compactions: run.compactions ?? [], llmCalls: run.llmCalls,
    };
}

const KIND: Record<string, string> = { dependency: 'forbidden_dependency', cycle: 'cycle', content: 'forbidden_content' };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * Registry violations as findings, one per thing to fix: a dependency rule's violations grouped by the forbidden target
 * file (one fix: expose it properly or move it), a cycle rule's per unit pair (cut the weaker direction), a content
 * rule's per file.
 */
export function ruleFindings(run: RunState, results: RuleResult[]) {
    const out: any[] = [];
    const a = run.analysis;
    const mod = (p?: string) => (p ? a.file(p)?.module ?? null : null);
    const base = (r: RuleResult) => ({ origin: 'rule-check', kind: KIND[r.rule.kind] ?? 'other', rule_id: r.rule.id, rule_origin: r.rule.origin, rule_source: r.rule.source, rule_statement: r.rule.statement, confidence: 1 });
    for (const r of results) {
        if (r.rule.kind === 'cycle') {
            for (const v of r.violations) {
                const p = v.pair!;
                out.push({
                    id: stableId('C', r.rule.id, ...p.units), ...base(r), level: r.rule.level ?? 'module', pair: p,
                    title: v.text,
                    explanation: `${p.units[0]} and ${p.units[1]} depend on each other: ${plural(p.keepCount, 'import')} ${p.keep[0]} → ${p.keep[1]} and ${plural(p.cutCount, 'import')} ${p.cut[0]} → ${p.cut[1]}. Either can no longer change or be tested without the other.`,
                    suggested_fix: `Remove the ${plural(p.cutCount, 'import')} ${p.cut[0]} → ${p.cut[1]} (move the used type into ${p.cut[1]}'s api/dto or invert the dependency with an interface or event).`,
                    locations: v.cut!.map((c) => ({ path: c.path, start_line: c.line, end_line: c.line, target_path: c.target, import_line: c.line })),
                    modules: [...new Set(v.cut!.flatMap((c) => [mod(c.path), mod(c.target)]).filter(Boolean))],
                });
            }
        } else if (r.rule.kind === 'dependency') {
            const byTarget = new Map<string, Violation[]>();
            for (const v of r.violations) (byTarget.get(v.target!) ?? byTarget.set(v.target!, []).get(v.target!)!).push(v);
            for (const [t, vs] of byTarget) {
                const importers = [...new Set(vs.map((v) => v.path))];
                const tm = mod(t);
                const from = [...new Set(importers.map(mod).filter(Boolean))].sort();
                out.push({
                    id: stableId('D', r.rule.id, t), ...base(r),
                    title: `${plural(importers.length, 'file')} import ${path.basename(t)}${tm ? ` (${tm})` : ''} against ${r.rule.id}`,
                    explanation: `${r.rule.statement} ${path.basename(t)} is imported ${plural(vs.length, 'time')} by ${plural(importers.length, 'file')}${from.length ? ` in ${from.join(', ')}` : ''}.`,
                    suggested_fix: `Make ${path.basename(t)} reachable the allowed way (for module boundaries: an api or dto type of ${tm ?? 'its module'}), then switch the importers to it.`,
                    locations: [...vs].sort((x, y) => x.path.localeCompare(y.path) || x.line - y.line).map((v) => ({ path: v.path, start_line: v.line, end_line: v.line, target_path: t, import_line: v.line })),
                    modules: [...new Set([tm, ...from].filter(Boolean))],
                });
            }
        } else {
            const byFile = new Map<string, Violation[]>();
            for (const v of r.violations) (byFile.get(v.path) ?? byFile.set(v.path, []).get(v.path)!).push(v);
            for (const [p, vs] of byFile) {
                out.push({
                    id: stableId('T', r.rule.id, p), ...base(r),
                    title: `${path.basename(p)}: ${plural(vs.length, 'line')} against ${r.rule.id}`,
                    explanation: `${r.rule.statement} ${vs[0].text ? `First match: \`${vs[0].text}\`.` : ''}`.trim(),
                    suggested_fix: r.rule.review ?? `Change the file so that it follows ${r.rule.id}.`,
                    locations: vs.map((v) => ({ path: v.path, start_line: v.line, end_line: v.line, ...(v.text ? { text: v.text } : {}) })),
                    modules: [mod(p)].filter(Boolean),
                });
            }
        }
    }
    uniqueIds(out);
    return out;
}

export function coverageSummary(run: RunState) {
    if (!run.coverage) return null;
    const units = [...new Map([...run.units.values()].map((u) => [u.id, u])).values()];
    const perUnit = units.map((u) => ({ unit: u.id, module: u.module, layers: u.layers, ...run.coverage!.of(u.files), reached: run.coverage!.of(u.files).weighted >= run.coverageTarget }));
    const modules = [...new Set(units.map((u) => u.module))];
    const perModule = modules.map((m) => ({ module: m, ...run.coverage!.of(units.filter((u) => u.module === m).flatMap((u) => u.files)) }));
    const all = run.coverage.of(units.flatMap((u) => u.files));
    return { target: run.coverageTarget, weighting: 'sqrt(LOC) x (1 + log2(1 + fan-in)) x (1 + hotspot)', total: all, unitsReached: perUnit.filter((u) => u.reached).length, units: perUnit, modules: perModule };
}

/** Ranks every finding and adds the links of each location; idempotent. */
function finish(run: RunState) {
    rank(run.analysis, run.findings);
    for (const f of run.findings) for (const l of f.locations ?? []) Object.assign(l, links(run.analysis, run.outDir, l));
}

export function writeReport(run: RunState, extra: Record<string, unknown> = {}): void {
    finish(run);
    writeJson(run, 'findings.json', run.findings);
    writeJson(run, 'rules.json', run.ruleResults.map((r) => ({ id: r.rule.id, kind: r.rule.kind, origin: r.rule.origin, source: r.rule.source, statement: r.rule.statement, checked: r.checked, checkedUnit: checkedUnit(r), checkedFiles: r.checkedFiles, checkedFilesUnit: r.rule.kind === 'cycle' ? `${r.rule.level ?? 'module'}s` : 'files', violations: r.violations.length, findings: run.findings.filter((f) => f.rule_id === r.rule.id && f.origin === 'rule-check').length, error: r.error ?? null })));
    const cov = coverageSummary(run);
    if (cov) writeJson(run, 'coverage.json', cov);
    writeJson(run, 'cost.json', costSummary(run));
    writeJson(run, 'evidence.json', [...run.evidence.values()].map((e) => ({ id: e.id, tool: e.tool, args: e.args, session: run.sessions.get(e.sessionId)?.agent ?? e.sessionId, paths: e.paths.size, locations: e.lines.size, chars: e.chars })));
    writeJson(run, 'rejected.json', run.rejected);
    writeJson(run, 'run.json', {
        runId: run.runId, mode: run.mode, repo: run.analysis.repoName, commit: run.analysis.commit, scope: run.scope,
        // Relative to this run directory, so a moved checkout of this repository can still be scored.
        graphDir: path.relative(run.outDir, run.analysis.graphDir).split(path.sep).join('/'),
        ignore: run.analysis.ignore?.source ?? null, registry: run.registry ? `${run.registry.repo} (${run.registry.rules.length} rules)` : null,
        budgetExceeded: run.budgetExceeded ?? null, ...extra,
        counts: { findings: run.findings.length, ruleCheckFindings: run.findings.filter((f) => f.origin === 'rule-check').length, ruleViolations: run.ruleResults.reduce((s, r) => s + r.violations.length, 0), reviewFindings: run.findings.filter((f) => f.origin === 'review').length, rejectedWrites: run.rejected.length, evidence: run.evidence.size },
        top10: run.findings.slice(0, 10).map((f) => f.id),
    });
    writeFileSync(path.join(run.outDir, 'findings.md'), markdown(run, cov, extra));
}

function checkedUnit(r: RuleResult) {
    return r.rule.kind === 'content' ? 'lines' : r.rule.kind === 'cycle' ? 'cross-unit imports' : r.rule.kind === 'manual' ? null : 'dependencies';
}

const esc = (s: string) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n+/g, ' ');

function loc(l: any) {
    const range = l.end_line && l.end_line !== l.start_line ? `${l.start_line}-${l.end_line}` : `${l.start_line}`;
    const where = l.code_url ? `[\`${l.path}:${range}\`](${l.code_url})` : `\`${l.path}:${range}\``;
    return `${where}${l.target_path ? ` → \`${l.target_path.split('/').pop()}\`` : ''} · [graph](${l.graph_url})`;
}

function locList(f: any, max: number): string[] {
    const ls = f.locations ?? [];
    const out = ls.slice(0, max).map((l: any) => `- ${loc(l)}`);
    if (ls.length > max) out.push(`- … ${ls.length - max} more in findings.json (\`${f.id}\`)`);
    return out;
}

function impactText(f: any) {
    const i = f.impact ?? {};
    if (f.kind === 'cycle' && f.pair) return `cut ${plural(f.pair.cutCount, 'import')}, ${f.pair.keepCount} the other way`;
    const parts = [];
    if (f.kind === 'forbidden_dependency') parts.push(`${plural(i.effort, 'importing file')}`, `${i.dependents} dependents of the target`);
    else parts.push(`${i.dependents} dependents`, `${i.loc} LOC`);
    if (i.modules > 1) parts.push(`${i.modules} modules`);
    if (i.hotspot > 0) parts.push(`hotspot ${i.hotspot.toFixed(2)}`);
    return parts.join(', ');
}

function findingBlock(f: any, maxLocs: number): string[] {
    const L = [`#### ${f.rank}. ${esc(f.title)}`, ''];
    L.push(`\`${f.id}\` · ${f.origin} · ${f.kind}${f.rule_id ? ` · rule \`${f.rule_id}\`${f.rule_origin ? ` (${f.rule_origin})` : ''}` : ''} · score ${f.score} (${impactText(f)})${f.origin === 'review' ? ` · confidence ${f.confidence}` : ''}`, '');
    L.push(f.explanation, '', ...locList(f, maxLocs), '', `**Fix:** ${f.suggested_fix}`, '');
    return L;
}

/** Modules in scope: size, how they connect, what the run found in them. */
function moduleRows(run: RunState) {
    const a = run.analysis;
    const scoped = new Set<string>();
    const unitMods = [...run.units.values()].map((u) => u.module);
    if (unitMods.length) unitMods.forEach((m) => scoped.add(m));
    else for (const f of a.visibleFiles()) if (f.module && run.scope.startsWith(f.part)) scoped.add(f.module);
    const rows = [...scoped].sort().map((m) => {
        const files = a.visibleFiles().filter((f) => f.module === m);
        const outM = new Map<string, number>(), inM = new Map<string, number>();
        for (const f of files) {
            for (const e of a.out[f.i]) { const t = a.files[e.to].module; if (t && t !== m) outM.set(t, (outM.get(t) ?? 0) + 1); }
            for (const e of a.inc[f.i]) { const s = a.files[e.from].module; if (s && s !== m) inM.set(s, (inM.get(s) ?? 0) + 1); }
        }
        const top = (x: Map<string, number>) => [...x].sort((p, q) => q[1] - p[1] || p[0].localeCompare(q[0])).slice(0, 3).map(([k, n]) => `${k} ${n}`).join(', ') || '-';
        const mine = run.findings.filter((f) => (f.locations?.[0] && a.file(f.locations[0].path)?.module === m));
        return {
            module: m, files: files.length, loc: files.reduce((s, f) => s + f.loc, 0), dependsOn: outM.size, usedBy: inM.size, topOut: top(outM), topIn: top(inM),
            cycles: run.findings.filter((f) => f.kind === 'cycle' && f.level === 'module' && f.pair?.units.includes(m)).length,
            ruleFindings: mine.filter((f) => f.origin === 'rule-check').length, reviewFindings: mine.filter((f) => f.origin === 'review').length,
            best: mine[0]?.rank ?? null,
        };
    });
    return rows;
}

function markdown(run: RunState, cov: ReturnType<typeof coverageSummary>, extra: Record<string, any>): string {
    const a = run.analysis;
    const c = costSummary(run).total;
    const L: string[] = [];
    const review = run.findings.filter((f) => f.origin === 'review');
    const checks = run.findings.filter((f) => f.origin === 'rule-check');
    const violations = run.ruleResults.reduce((s, r) => s + r.violations.length, 0);
    const reviewed = run.units.size > 0;
    const status = String(extra.status ?? 'finished');
    L.push(`# Architecture findings: ${a.repoName} @ ${a.commit.slice(0, 10)}`, '');
    L.push(`Run \`${run.runId}\`, scope: ${run.scope}. **${run.findings.length} findings**: ${checks.length} from the rule registry (grouping ${violations} rule violations: one finding per forbidden target file, per cycle pair, per file for content rules) and ${reviewed ? `${review.length} from the code review` : 'none from the code review (review skipped)'}. LLM calls ${c.calls}, ${c.totalTokens} tokens, $${c.cost.toFixed(4)} (catalog price).`);
    L.push('', `Findings are ranked deterministically from depgraph's metrics (rule origin, importing files, cycle cut size, fan-in, hotspot; formula in \`src/rank.ts\`); no model ranks them. Every location links to the code at ${a.commit.slice(0, 10)} and to the file in depgraph's viewer.`);
    if (status !== 'finished') L.push('', `**Run status: ${status}.** The findings below are what was recorded before it stopped.`);
    const failed = ((extra.review ?? []) as any[]).filter((r) => r.status !== 'done');
    if (failed.length) L.push('', `**Units not reviewed completely:** ${failed.map((r) => `${r.unit} (${r.status})`).join(', ')}.`);

    L.push('', '## Fix first', '', '| # | Finding | Kind | Impact | Where |', '| ---: | --- | --- | --- | --- |');
    for (const f of run.findings.slice(0, 10)) {
        // A forbidden dependency is fixed at its target; everything else at its primary location.
        const l0 = f.locations?.[0];
        const l = f.kind === 'forbidden_dependency' && l0?.target_path ? { path: l0.target_path, start_line: 1, ...links(a, run.outDir, { path: l0.target_path }) } : l0;
        L.push(`| ${f.rank} | ${esc(f.title)} (\`${f.id}\`) | ${f.origin === 'review' ? 'review: ' : ''}${f.kind} | ${esc(impactText(f))} | ${l ? `[${esc(l.path.split('/').pop())}:${l.start_line}](${l.code_url ?? l.graph_url}) · [graph](${l.graph_url})` : '-'} |`);
    }
    L.push('');
    for (const f of run.findings.slice(0, 10)) L.push(...findingBlock(f, 5));

    const rows = moduleRows(run);
    if (rows.length) {
        L.push('## Modules in scope', '', 'Imports between modules count graph edges (static imports, Angular templates, matched HTTP calls). "Best" is the rank of the module\'s highest finding.', '');
        L.push('| Module | Files | LOC | Depends on (top 3, imports) | Used by (top 3, imports) | Module cycles | Rule findings | Review findings | Best |', '| --- | ---: | ---: | --- | --- | ---: | ---: | ---: | ---: |');
        for (const r of rows) L.push(`| [${r.module}](${moduleLink(a, run.outDir, r.module)}) | ${r.files} | ${r.loc} | ${r.dependsOn}: ${r.topOut} | ${r.usedBy}: ${r.topIn} | ${r.cycles} | ${r.ruleFindings} | ${r.reviewFindings} | ${r.best ?? '-'} |`);
        L.push('');
    }

    if (reviewed) {
        L.push('## Review findings, ranked', '', `${review.length} problems reviewers confirmed in the code, ranked by the same deterministic score.`, '');
        for (const f of review.slice(0, 40)) L.push(...findingBlock(f, 6));
        if (review.length > 40) L.push(`… ${review.length - 40} more in findings.json.`, '');
    }

    L.push('## Rule-check findings by rule', '', 'The five highest-ranked findings of each rule; all of them are in findings.json (origin rule-check).', '');
    for (const r of run.ruleResults.filter((x) => x.violations.length)) {
        const fs = checks.filter((f) => f.rule_id === r.rule.id);
        const byMod = new Map<string, number>();
        for (const v of r.violations) for (const m of new Set(r.rule.kind === 'cycle' ? v.pair!.units.map((u) => (r.rule.level === 'package' ? a.file(v.path)?.module ?? '-' : u)) : [a.file(v.path)?.module ?? '-'])) byMod.set(m, (byMod.get(m) ?? 0) + 1);
        L.push(`### \`${r.rule.id}\` (${r.rule.origin}): ${plural(r.violations.length, r.rule.kind === 'cycle' ? 'pair' : 'violation')}, ${plural(fs.length, 'finding')}`, '');
        L.push(`${r.rule.statement}`, '', `By module (${r.rule.kind === 'cycle' ? 'pairs a module is part of' : 'violating files\' module'}): ${[...byMod].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).map(([k, v]) => `${k} ${v}`).join(', ')}`, '');
        for (const f of fs.slice(0, 5)) {
            const l = f.locations[0];
            L.push(`- **${f.rank}.** ${esc(f.title)} (score ${f.score}) · ${loc(l)}${f.locations.length > 1 ? ` · +${f.locations.length - 1} locations` : ''}`);
        }
        if (fs.length > 5) L.push(`- … ${fs.length - 5} more in findings.json`);
        L.push('');
    }

    L.push('## Rule registry', '', `${run.registry ? `\`analysis/rules/${a.repoName}.yml\`${run.registry.reviewed ? '' : ' (not yet reviewed by the team)'}: ` : ''}${plural(run.ruleResults.length, 'rule')}. Dependency, cycle and content rules are checked over the whole scope without an LLM; manual rules are judged by the reviewers.`, '');
    L.push('| Rule | Kind | Origin | Statement | Checked | Violations | Findings |', '| --- | --- | --- | --- | --- | ---: | ---: |');
    const sorted = [...run.ruleResults].sort((x, y) => Number(x.rule.kind === 'manual') - Number(y.rule.kind === 'manual'));
    for (const r of sorted) {
        const nf = run.findings.filter((f) => f.rule_id === r.rule.id).length;
        L.push(`| \`${r.rule.id}\` | ${r.rule.kind} | ${r.rule.origin} | ${esc(r.rule.statement)} | ${r.rule.kind === 'manual' ? 'by review' : `${r.checked} ${checkedUnit(r)}`} | ${r.rule.kind === 'manual' ? '-' : r.violations.length} | ${nf}${r.rule.kind === 'manual' ? ' (review)' : ''} |`);
    }
    if (cov) {
        L.push('', `## Review coverage (target ${(cov.target * 100).toFixed(0)}% weighted)`, '', `Weighted ${(cov.total.weighted * 100).toFixed(1)}%, lines ${(cov.total.lineShare * 100).toFixed(1)}% (${cov.total.linesRead} of ${cov.total.lines}), files read ${cov.total.filesRead} of ${cov.total.files}; ${cov.unitsReached} of ${cov.units.length} units reached the target. Weight: ${cov.weighting}.`, '', '| Unit | Files read | Weighted | Lines | Findings |', '| --- | ---: | ---: | ---: | ---: |');
        for (const u of cov.units) L.push(`| ${u.unit} | ${u.filesRead}/${u.files} | ${(u.weighted * 100).toFixed(0)}% | ${(u.lineShare * 100).toFixed(0)}% | ${review.filter((f) => f.unit === u.unit).length} |`);
    }
    if (run.registry) {
        L.push('', '## Architecture styles', '');
        for (const s of run.registry.styles) L.push(`- **${s.name}** (\`${s.id}\`, ${s.part}): ${s.description}`);
    }
    return L.join('\n') + '\n';
}
