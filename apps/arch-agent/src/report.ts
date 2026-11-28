/** Writes the run's files: styles.json, rules.json, findings.json, findings.md, cost.json, evidence.json, run.json. */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { totals, writeJson, type RunState } from './run-state.ts';

const SEV = ['high', 'medium', 'low', 'info'];
const VERDICT = ['violation', 'unclear', 'conformance'];

export function costSummary(run: RunState) {
    const t = totals(run);
    const bySession: Record<string, any> = {};
    for (const c of run.llmCalls) {
        const s = (bySession[c.sessionId] ??= { agent: c.agent, calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: 0, cost: 0, ms: 0 });
        s.calls++; s.input += c.input; s.output += c.output; s.cacheRead += c.cacheRead; s.cacheWrite += c.cacheWrite; s.reasoning += c.reasoning;
        s.totalTokens += c.totalTokens; s.cost += c.cost; s.ms += c.ms;
    }
    const toolCalls: Record<string, number> = {};
    for (const e of run.evidence.values()) toolCalls[e.tool] = (toolCalls[e.tool] ?? 0) + 1;
    return {
        note: 'Cost is computed by pi from its model catalog prices (usage.cost), not billed amounts from the provider.',
        budget: run.budget, budgetExceeded: run.budgetExceeded ?? null,
        wallSeconds: Math.round((Date.now() - run.startedAt) / 1000),
        total: t, bySession, toolCalls, llmCalls: run.llmCalls,
    };
}

export function writeReport(run: RunState): void {
    writeJson(run, 'styles.json', run.styles);
    writeJson(run, 'rules.json', run.rules);
    writeJson(run, 'findings.json', run.findings);
    writeJson(run, 'cost.json', costSummary(run));
    writeJson(run, 'evidence.json', [...run.evidence.values()].map((e) => ({ id: e.id, tool: e.tool, args: e.args, session: run.sessions.get(e.sessionId)?.agent ?? e.sessionId, paths: e.paths.size, locations: e.lines.size, chars: e.chars })));
    writeJson(run, 'rejected.json', run.rejected);
    writeJson(run, 'run.json', {
        runId: run.runId, repo: run.analysis.repoName, commit: run.analysis.commit, scope: run.scope,
        graphDir: run.analysis.graphDir, ignore: run.analysis.ignore?.source ?? null,
        finished: !!run.finalized, budgetExceeded: run.budgetExceeded ?? null,
        counts: { styles: run.styles.length, rules: run.rules.length, findings: run.findings.length, rejectedWrites: run.rejected.length, evidence: run.evidence.size },
    });
    writeFileSync(path.join(run.outDir, 'findings.md'), markdown(run));
}

function loc(l: any) {
    const range = l.end_line && l.end_line !== l.start_line ? `${l.start_line}-${l.end_line}` : `${l.start_line}`;
    return `\`${l.path}:${range}\`${l.target_path ? ` → \`${l.target_path}\`` : ''}`;
}

function markdown(run: RunState): string {
    const c = costSummary(run).total;
    const L: string[] = [];
    L.push(`# Architecture findings: ${run.analysis.repoName} @ ${run.analysis.commit.slice(0, 10)}`, '');
    L.push(`Run \`${run.runId}\`, scope: ${run.scope}. ${run.findings.length} findings for ${run.rules.length} rules. LLM calls ${c.calls}, ${c.totalTokens} tokens, $${c.cost.toFixed(4)} (catalog price).`);
    if (run.budgetExceeded) L.push('', `**Stopped early:** ${run.budgetExceeded}. The report holds what was recorded until then.`);
    if (run.finalized) L.push('', '## Summary', '', run.finalized.summary);
    L.push('', '## Architecture styles', '');
    for (const s of run.styles) L.push(`- **${s.name}** (\`${s.id}\`, ${s.part}, confidence ${s.confidence}): ${s.description}`, ...s.indicators.map((i: string) => `  - ${i}`));
    L.push('', '## Rules', '', '| Rule | Style | Source | Statement | Verdicts |', '| --- | --- | --- | --- | --- |');
    for (const r of run.rules) {
        const fs = run.findings.filter((f) => f.rule_id === r.id);
        const v = VERDICT.map((x) => `${fs.filter((f) => f.verdict === x).length} ${x}`).join(', ');
        L.push(`| \`${r.id}\` | \`${r.style_id}\` | ${r.source}${r.declared_ref ? ` (${r.declared_ref})` : ''} | ${r.statement.replace(/\|/g, '\\|')} | ${v} |`);
    }
    const ordered = [...run.findings].sort((a, b) => VERDICT.indexOf(a.verdict) - VERDICT.indexOf(b.verdict) || SEV.indexOf(a.severity) - SEV.indexOf(b.severity) || b.confidence - a.confidence);
    L.push('', '## Findings (violations first, by severity)', '');
    for (const f of ordered) {
        L.push(`### ${f.id} · ${f.verdict} · ${f.severity} · ${f.title}`, '');
        L.push(`Rule \`${f.rule_id}\`: ${f.rule.statement} (confidence ${f.confidence}; modules ${f.modules.join(', ')})`, '');
        L.push(f.explanation, '');
        if (f.counts) L.push(`Counts: ${Object.entries(f.counts).map(([k, v]) => `${k} ${v}`).join(', ')}`, '');
        L.push('Locations:', ...f.locations.slice(0, 12).map((l: any) => `- ${loc(l)}${l.module ? ` (${l.module}/${l.layer ?? '-'})` : ''}`));
        if (f.locations.length > 12) L.push(`- ... ${f.locations.length - 12} more in findings.json`);
        L.push('', `Fix: ${f.suggested_fix}`, '', `Evidence: ${f.evidence.join(', ')} (${f.evidence_tools.map((e: any) => e.tool).join(', ')})`, '');
    }
    if (run.finalized?.notes) L.push('## Notes', '', run.finalized.notes, '');
    return L.join('\n') + '\n';
}
