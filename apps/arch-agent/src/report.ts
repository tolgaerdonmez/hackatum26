/**
 * Writes a run's files. Findings are collected, not ranked: the report orders them by module, kind and path, and
 * leaves ranking and impact to a later step.
 *
 *   findings.json   every finding: registry violations (origin rule-check, one per rule and importing file) and reviewer findings
 *   rules.json      per registry rule: checked count and violations
 *   coverage.json   per unit and module: weighted and line coverage
 *   findings.md     the same, readable
 *   cost.json, evidence.json, rejected.json, run.json
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { totals, writeJson, type RunState } from './run-state.ts';
import type { RuleResult } from './registry.ts';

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

const KIND: Record<string, string> = { dependency: 'forbidden_dependency', cycle: 'cycle', content: 'other' };

/** One finding per rule and importing file (per module pair for cycle rules), carrying every violating line. */
export function ruleFindings(run: RunState, results: RuleResult[], startId: number) {
    const out: any[] = [];
    const a = run.analysis;
    for (const r of results) {
        const byFile = new Map<string, typeof r.violations>();
        for (const v of r.violations) (byFile.get(v.path) ?? byFile.set(v.path, []).get(v.path)!).push(v);
        for (const [p, vs] of [...byFile].sort((x, y) => x[0].localeCompare(y[0]))) {
            const f = a.file(p);
            const targets = vs.map((v) => v.target).filter(Boolean) as string[];
            out.push({
                id: `F${startId + out.length}`, origin: 'rule-check', kind: KIND[r.rule.kind] ?? 'other', rule_id: r.rule.id,
                title: r.rule.kind === 'cycle' ? vs[0].text : `${r.rule.statement} (${vs.length} in this file)`,
                explanation: r.rule.rationale ?? r.rule.statement, rule_origin: r.rule.origin, rule_source: r.rule.source,
                locations: vs.map((v) => ({ path: v.path, start_line: v.line, end_line: v.line, ...(v.target ? { target_path: v.target, import_line: v.line } : {}), ...(v.text ? { text: v.text } : {}) })),
                modules: [...new Set([f?.module, ...targets.map((t) => a.file(t)?.module)].filter(Boolean))],
                confidence: 1,
            });
        }
    }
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

export function writeReport(run: RunState, extra: Record<string, unknown> = {}): void {
    writeJson(run, 'findings.json', run.findings);
    writeJson(run, 'rules.json', run.ruleResults.map((r) => ({ id: r.rule.id, kind: r.rule.kind, origin: r.rule.origin, source: r.rule.source, statement: r.rule.statement, checked: r.checked, checkedFiles: r.checkedFiles, violations: r.violations.length, error: r.error ?? null })));
    const cov = coverageSummary(run);
    if (cov) writeJson(run, 'coverage.json', cov);
    writeJson(run, 'cost.json', costSummary(run));
    writeJson(run, 'evidence.json', [...run.evidence.values()].map((e) => ({ id: e.id, tool: e.tool, args: e.args, session: run.sessions.get(e.sessionId)?.agent ?? e.sessionId, paths: e.paths.size, locations: e.lines.size, chars: e.chars })));
    writeJson(run, 'rejected.json', run.rejected);
    writeJson(run, 'run.json', {
        runId: run.runId, mode: run.mode, repo: run.analysis.repoName, commit: run.analysis.commit, scope: run.scope,
        graphDir: run.analysis.graphDir, ignore: run.analysis.ignore?.source ?? null, registry: run.registry ? `${run.registry.repo} (${run.registry.rules.length} rules)` : null,
        budgetExceeded: run.budgetExceeded ?? null, ...extra,
        counts: { findings: run.findings.length, ruleCheckFindings: run.findings.filter((f) => f.origin === 'rule-check').length, reviewFindings: run.findings.filter((f) => f.origin === 'review').length, rejectedWrites: run.rejected.length, evidence: run.evidence.size },
    });
    writeFileSync(path.join(run.outDir, 'findings.md'), markdown(run, cov));
}

function loc(l: any) {
    const range = l.end_line && l.end_line !== l.start_line ? `${l.start_line}-${l.end_line}` : `${l.start_line}`;
    return `\`${l.path}:${range}\`${l.target_path ? ` → \`${l.target_path}\`` : ''}`;
}

function markdown(run: RunState, cov: ReturnType<typeof coverageSummary>): string {
    const c = costSummary(run).total;
    const L: string[] = [];
    const review = run.findings.filter((f) => f.origin === 'review');
    const checks = run.findings.filter((f) => f.origin === 'rule-check');
    L.push(`# Architecture findings: ${run.analysis.repoName} @ ${run.analysis.commit.slice(0, 10)}`, '');
    L.push(`Run \`${run.runId}\`, scope: ${run.scope}. ${checks.length} findings from the rule registry, ${review.length} from the code review. Findings are collected, not ranked. LLM calls ${c.calls}, ${c.totalTokens} tokens, $${c.cost.toFixed(4)} (catalog price).`);
    if (run.budgetExceeded) L.push('', `**Stopped early:** ${run.budgetExceeded}.`);
    if (run.registry) {
        L.push('', '## Styles', '');
        for (const s of run.registry.styles) L.push(`- **${s.name}** (\`${s.id}\`, ${s.part}): ${s.description}`);
    }
    L.push('', '## Rule registry, checked deterministically', '', '| Rule | Kind | Origin | Statement | Checked | Violations |', '| --- | --- | --- | --- | ---: | ---: |');
    for (const r of run.ruleResults) L.push(`| \`${r.rule.id}\` | ${r.rule.kind} | ${r.rule.origin} | ${r.rule.statement.replace(/\|/g, '\\|')} | ${r.rule.kind === 'manual' ? '-' : r.checked} | ${r.rule.kind === 'manual' ? 'review' : r.violations.length} |`);
    if (cov) {
        L.push('', `## Review coverage (target ${(cov.target * 100).toFixed(0)}% weighted)`, '', `Weighted ${(cov.total.weighted * 100).toFixed(1)}%, lines ${(cov.total.lineShare * 100).toFixed(1)}% (${cov.total.linesRead} of ${cov.total.lines}), files read ${cov.total.filesRead} of ${cov.total.files}; ${cov.unitsReached} of ${cov.units.length} units reached the target. Weight: ${cov.weighting}.`, '', '| Unit | Files | Weighted | Lines | Findings |', '| --- | ---: | ---: | ---: | ---: |');
        for (const u of cov.units) L.push(`| ${u.unit} | ${u.filesRead}/${u.files} | ${(u.weighted * 100).toFixed(0)}% | ${(u.lineShare * 100).toFixed(0)}% | ${review.filter((f) => f.unit === u.unit).length} |`);
    }
    L.push('', '## Review findings by module', '');
    const mods = [...new Set(review.map((f) => f.locations[0]?.module ?? f.modules[0] ?? '-'))].sort();
    for (const m of mods) {
        L.push(`### ${m}`, '');
        for (const f of review.filter((x) => (x.locations[0]?.module ?? x.modules[0] ?? '-') === m).sort((x, y) => x.kind.localeCompare(y.kind) || x.locations[0].path.localeCompare(y.locations[0].path))) {
            L.push(`#### ${f.id} · ${f.kind} · ${f.title}`, '');
            if (f.rule_id) L.push(`Rule \`${f.rule_id}\`. Confidence ${f.confidence}.`, '');
            L.push(f.explanation, '', ...f.locations.slice(0, 8).map((l: any) => `- ${loc(l)}`), '', `Fix: ${f.suggested_fix}`, '');
        }
    }
    L.push('## Registry violations by rule and module', '', 'Every violating file is a finding in findings.json (origin rule-check).', '');
    for (const r of run.ruleResults.filter((x) => x.violations.length)) {
        const byMod = new Map<string, number>();
        for (const v of r.violations) { const m = run.analysis.file(v.path)?.module ?? '-'; byMod.set(m, (byMod.get(m) ?? 0) + 1); }
        L.push(`- \`${r.rule.id}\`: ${[...byMod].sort((x, y) => x[0].localeCompare(y[0])).map(([k, v]) => `${k} ${v}`).join(', ')}`);
    }
    return L.join('\n') + '\n';
}
