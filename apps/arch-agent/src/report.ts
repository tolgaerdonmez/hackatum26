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
 * True when the importer uses the imported type only on comment lines (Javadoc {@link}, // or block comments), never
 * in code: the import then exists only for documentation, which bytecode-based architecture tests do not count.
 */
function commentOnlyImport(run: RunState) {
    const a = run.analysis;
    const cache = new Map<string, boolean>();
    return (importer: string, target: string): boolean => {
        const key = `${importer}\u0000${target}`;
        if (cache.has(key)) return cache.get(key)!;
        const name = path.basename(target).replace(/\.[^.]+$/, '');
        const n = a.lineCount(importer);
        let result = false;
        if (n !== undefined && /\.java$/.test(importer)) {
            const re = new RegExp(`\\b${name.replace(/[$]/g, '\\$')}\\b`);
            let inBlock = false, inComment = false, inCode = false;
            for (const raw of a.readLines(importer, 1, n)!) {
                const t = raw.trim();
                const comment = inBlock || t.startsWith('//') || t.startsWith('/*') || t.startsWith('*');
                if (t.startsWith('/*')) inBlock = !t.includes('*/');
                else if (inBlock && t.includes('*/')) inBlock = false;
                if (/^(import|package)\s/.test(t) || !re.test(t)) continue;
                if (comment) inComment = true; else { inCode = true; break; }
            }
            result = inComment && !inCode;
        }
        cache.set(key, result);
        return result;
    };
}

/** Modules a finding belongs to: a forbidden target's module, both modules of a cycle, else the primary location's. */
export function ownerModules(run: RunState, f: any): string[] {
    const a = run.analysis;
    const m = (p?: string) => (p ? a.file(p)?.module ?? null : null);
    const l0 = f.locations?.[0];
    if (f.kind === 'cycle' && f.pair && f.level !== 'package') return [...f.pair.units];
    if (f.kind === 'cycle') return [...new Set((f.locations ?? []).flatMap((l: any) => [m(l.path), m(l.target_path)]).filter(Boolean))] as string[];
    if (f.origin === 'rule-check' && f.kind === 'forbidden_dependency') return [m(l0?.target_path)].filter(Boolean) as string[];
    return [m(l0?.path)].filter(Boolean) as string[];
}

/**
 * Registry violations as findings, one per thing to fix: a dependency rule's violations grouped by the forbidden target
 * file (one fix: expose it properly or move it), a cycle rule's per unit pair (cut the weaker direction), a content
 * rule's per file.
 */
export function ruleFindings(run: RunState, results: RuleResult[]) {
    const out: any[] = [];
    const a = run.analysis;
    const commentOnly = commentOnlyImport(run);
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
                    locations: v.cut!.map((c) => ({ path: c.path, start_line: c.line, end_line: c.line, target_path: c.target, import_line: c.line, ...(commentOnly(c.path, c.target) ? { comment_only: true } : {}) })),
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
                const who = `${plural(importers.length, 'file')}${from.length && !from.includes(tm!) ? ` in ${from.length === 1 ? from[0] : plural(from.length, 'other module')}` : ''}`;
                const verb = importers.length === 1 ? 'imports' : 'import';
                const locations = [...vs].sort((x, y) => x.path.localeCompare(y.path) || x.line - y.line).map((v) => ({ path: v.path, start_line: v.line, end_line: v.line, target_path: t, import_line: v.line, ...(commentOnly(v.path, t) ? { comment_only: true } : {}) }));
                const onlyComments = locations.every((l) => l.comment_only);
                out.push({
                    id: stableId('D', r.rule.id, t), ...base(r),
                    title: r.rule.relation === 'cross_module' && tm
                        ? `${who} ${verb} ${tm}'s internal ${path.basename(t)} instead of its api`
                        : `${who} ${verb} ${path.basename(t)}${tm ? ` (${tm})` : ''}, which ${r.rule.id} forbids`,
                    ...(onlyComments ? { comment_only: true } : {}),
                    explanation: `${r.rule.statement} ${path.basename(t)} is imported ${plural(vs.length, 'time')} by ${plural(importers.length, 'file')}${from.length ? ` in ${from.join(', ')}` : ''}.${onlyComments ? ' Every one of these imports is used only in comments (Javadoc), so this is likely a false positive: remove the imports or use fully qualified {@link} references.' : locations.some((l) => l.comment_only) ? ` ${locations.filter((l) => l.comment_only).length} of them are used only in comments and do not count.` : ''}`,
                    suggested_fix: `Make ${path.basename(t)} reachable the allowed way (for module boundaries: an api or dto type of ${tm ?? 'its module'}), then switch the importers to it.`,
                    locations,
                    modules: [...new Set([tm, ...from].filter(Boolean))],
                });
            }
        } else {
            const byFile = new Map<string, Violation[]>();
            for (const v of r.violations) (byFile.get(v.path) ?? byFile.set(v.path, []).get(v.path)!).push(v);
            for (const [p, vs] of byFile) {
                out.push({
                    id: stableId('T', r.rule.id, p), ...base(r),
                    title: `${path.basename(p)}: ${plural(vs.length, 'line')} ${vs.length === 1 ? 'breaks' : 'break'} ${r.rule.id}`,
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
        top10: fixFirst(run).picked.map((f) => f.id),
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

function findingBlock(run: RunState, f: any, maxLocs: number): string[] {
    const L = [`#### ${f.rank}. ${esc(f.title)}`, ''];
    L.push(`\`${f.id}\` · ${f.origin} · ${f.kind}${f.rule_id ? ` · rule \`${f.rule_id}\`${f.rule_origin ? ` (${f.rule_origin})` : ''}` : ''} · score ${f.score} (${impactText(f)})${f.origin === 'review' ? ` · confidence ${f.confidence}` : ''}`, '');
    L.push(f.explanation, '', ...locList(f, maxLocs), '', `**Fix:** ${f.suggested_fix}`, '');
    for (const id of f.confirmed_by ?? []) {
        const r = run.findings.find((x) => x.id === id);
        if (r) L.push(`**Confirmed in the code by a reviewer** (\`${r.id}\`, confidence ${r.confidence}): ${esc(r.title)}. ${r.explanation}`, '', ...locList(r, 3), '');
    }
    return L;
}

/** Modules in scope: size and connections within the analysed part, and what the run found in them. */
function moduleRows(run: RunState) {
    const a = run.analysis;
    const inPart = (f: { part: string }) => f.part === run.part;
    const scoped = new Set<string>(run.modules ?? []);
    if (!scoped.size) for (const f of a.visibleFiles()) if (f.module && inPart(f)) scoped.add(f.module);
    const owned = new Map<string, any[]>();
    for (const f of run.findings) if (!f.comment_only) for (const m of ownerModules(run, f)) (owned.get(m) ?? owned.set(m, []).get(m)!).push(f);
    return [...scoped].sort().map((m) => {
        const files = a.visibleFiles().filter((f) => f.module === m && inPart(f));
        const outM = new Map<string, number>(), inM = new Map<string, number>();
        for (const f of files) {
            for (const e of a.out[f.i]) { const t = a.files[e.to]; if (t.module && t.module !== m && inPart(t)) outM.set(t.module, (outM.get(t.module) ?? 0) + 1); }
            for (const e of a.inc[f.i]) { const s = a.files[e.from]; if (s.module && s.module !== m && inPart(s)) inM.set(s.module, (inM.get(s.module) ?? 0) + 1); }
        }
        const top = (x: Map<string, number>) => [...x].sort((p, q) => q[1] - p[1] || p[0].localeCompare(q[0])).slice(0, 3).map(([k, n]) => `${k} ${n}`).join(', ') || '-';
        const mine = owned.get(m) ?? [];
        return {
            module: m, link: moduleLink(a, run.outDir, m, run.part), files: files.length, loc: files.reduce((s, f) => s + f.loc, 0), dependsOn: outM.size, usedBy: inM.size, topOut: top(outM), topIn: top(inM),
            cycles: mine.filter((f) => f.kind === 'cycle' && f.level === 'module').length,
            ruleFindings: mine.filter((f) => f.origin === 'rule-check').length, reviewFindings: mine.filter((f) => f.origin === 'review').length,
            best: mine.length ? Math.min(...mine.map((f) => f.rank)) : null,
        };
    });
}

/** Fix first: the highest-ranked findings, at most three per rule, review findings already shown under a rule finding left out. */
function fixFirst(run: RunState, n = 10) {
    const scope = run.modules ? new Set(run.modules) : null;
    const perRule = new Map<string, number>();
    const picked: any[] = [], capped = new Map<string, number>();
    for (const f of run.findings) {
        if (f.comment_only || f.confirms?.length) continue;
        if (scope && !(f.modules ?? []).some((m: string) => scope.has(m))) continue;
        const key = f.rule_id && f.origin === 'rule-check' ? f.rule_id : null;
        if (key && (perRule.get(key) ?? 0) >= 3) { if (picked.length < n) capped.set(key, (capped.get(key) ?? 0) + 1); continue; }
        if (picked.length >= n) break;
        picked.push(f);
        if (key) perRule.set(key, (perRule.get(key) ?? 0) + 1);
    }
    return { picked, capped };
}

function markdown(run: RunState, cov: ReturnType<typeof coverageSummary>, extra: Record<string, any>): string {
    const a = run.analysis;
    const c = costSummary(run).total;
    const L: string[] = [];
    const review = run.findings.filter((f) => f.origin === 'review');
    const checks = run.findings.filter((f) => f.origin === 'rule-check');
    const commentOnly = checks.filter((f) => f.comment_only);
    const violations = run.ruleResults.reduce((s, r) => s + r.violations.length, 0);
    const reviewed = run.units.size > 0;
    const status = String(extra.status ?? 'finished');
    L.push(`# Architecture findings: ${a.repoName} @ ${a.commit.slice(0, 10)}`, '');
    L.push(`Run \`${run.runId}\`. Rule checks: the whole ${run.part} part. Review: ${reviewed ? (run.modules ? `modules ${run.modules.join(', ')}` : `every ${run.part} module`) : 'skipped'}. **${run.findings.length} findings**: ${checks.length} from the rule registry (grouping ${violations} rule violations into one finding per forbidden target file, per cycle pair and per file for content rules) and ${reviewed ? `${review.length} from the code review` : 'none from the code review'}. LLM calls ${c.calls}, ${c.totalTokens} tokens, $${c.cost.toFixed(4)} (catalog price).`);
    L.push('', `Findings are ranked deterministically from depgraph's metrics (rule origin, importing files, cycle cut size, fan-in and fan-out, hotspot; formula in \`src/rank.ts\`). Reviewers only report problems and a confidence; they do not order them. Every location links to the code at ${a.commit.slice(0, 10)} and to the file in depgraph's viewer.`);
    if (status !== 'finished') L.push('', `**Run status: ${status}.** The findings below are what was recorded before it stopped.`);
    const failed = ((extra.review ?? []) as any[]).filter((r) => r.status !== 'done');
    if (failed.length) L.push('', `**Units not reviewed completely:** ${failed.map((r) => `${r.unit} (${r.status})`).join(', ')}.`);

    const { picked, capped } = fixFirst(run);
    L.push('', '## Fix first', '', `The ${picked.length} highest-ranked findings${run.modules ? ` that involve ${run.modules.join(', ')}` : ''}, at most three per rule.`, '', '| # | Finding | Kind | Impact | Where |', '| ---: | --- | --- | --- | --- |');
    for (const f of picked) {
        // A forbidden dependency is fixed at its target; everything else at its primary location.
        const l0 = f.locations?.[0];
        const dep = f.kind === 'forbidden_dependency' && l0?.target_path;
        const l = dep ? { path: l0.target_path, ...links(a, run.outDir, { path: l0.target_path }) } : l0;
        const label = l ? `${l.path.split('/').pop()}${dep ? '' : `:${l.start_line}`}` : '';
        L.push(`| ${f.rank} | ${esc(f.title)} (\`${f.id}\`)${f.confirmed_by?.length ? ' ✔ confirmed by review' : ''} | ${f.origin === 'review' ? 'review: ' : ''}${f.kind} | ${esc(impactText(f))} | ${l ? `[${esc(label)}](${l.code_url ?? l.graph_url}) · [graph](${l.graph_url})` : '-'} |`);
    }
    for (const [rule, k] of capped) L.push(`| | … ${plural(k, 'more finding')} of \`${rule}\` in this range, see its section below | | | |`);
    L.push('');
    for (const f of picked) L.push(...findingBlock(run, f, 5));

    const rows = moduleRows(run);
    if (rows.length) {
        L.push(`## Modules in scope (${run.part})`, '', `Size and imports count ${run.part} files only (static imports, Angular templates, matched HTTP calls). A finding belongs to the module of its forbidden target, to both modules of a cycle, else to the module of its primary location; "Best" is the rank of the module's highest finding. The module link selects its most depended-on file in depgraph's viewer.`, '');
        L.push('| Module | Files | LOC | Depends on: modules (top 3, imports) | Used by: modules (top 3, imports) | Module cycles | Rule findings | Review findings | Best |', '| --- | ---: | ---: | --- | --- | ---: | ---: | ---: | ---: |');
        for (const r of rows) L.push(`| ${r.link ? `[${r.module}](${r.link})` : r.module} | ${r.files} | ${r.loc} | ${r.dependsOn}: ${r.topOut} | ${r.usedBy}: ${r.topIn} | ${r.cycles} | ${r.ruleFindings} | ${r.reviewFindings} | ${r.best ?? '-'} |`);
        L.push('');
    }

    if (reviewed) {
        const shown = new Set(picked.map((f) => f.id));
        L.push('## Review findings, ranked', '', `${review.length} problems reviewers confirmed in the code, ranked by the same deterministic score. Findings already in Fix first, or shown under the rule-check finding they confirm, are listed in one line.`, '');
        for (const f of review.slice(0, 40)) {
            if (shown.has(f.id)) L.push(`- **${f.rank}.** ${esc(f.title)} (\`${f.id}\`): in Fix first above`, '');
            else if (f.confirms?.length) L.push(`- **${f.rank}.** ${esc(f.title)} (\`${f.id}\`): confirms ${f.confirms.map((id: string) => { const x = run.findings.find((y) => y.id === id); return `\`${id}\` (rank ${x?.rank ?? '?'})`; }).join(', ')} · ${loc(f.locations[0])}`, '');
            else L.push(...findingBlock(run, f, 6));
        }
        if (review.length > 40) L.push(`… ${review.length - 40} more in findings.json.`, '');
    }

    L.push('## Rule-check findings by rule', '', 'The five highest-ranked findings of each rule; all of them are in findings.json (origin rule-check).', '');
    for (const r of run.ruleResults.filter((x) => x.violations.length)) {
        const fs = checks.filter((f) => f.rule_id === r.rule.id && !f.comment_only);
        const nComment = checks.filter((f) => f.rule_id === r.rule.id && f.comment_only).length;
        const byMod = new Map<string, number>();
        for (const f of fs) for (const m of ownerModules(run, f)) byMod.set(m, (byMod.get(m) ?? 0) + 1);
        L.push(`### \`${r.rule.id}\` (${r.rule.origin}): ${plural(r.violations.length, r.rule.kind === 'cycle' ? 'pair' : 'violation')}, ${plural(fs.length, 'finding')}${nComment ? ` (+${nComment} only in comments)` : ''}`, '');
        L.push(`${r.rule.statement}`, '');
        if (byMod.size) L.push(`Findings by module: ${[...byMod].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).map(([k, v]) => `${k} ${v}`).join(', ')}`, '');
        for (const f of fs.slice(0, 5)) {
            const l = f.locations[0];
            L.push(`- **${f.rank}.** ${esc(f.title)} (score ${f.score})${f.confirmed_by?.length ? ' ✔ confirmed by review' : ''} · ${loc(l)}${f.locations.length > 1 ? ` · +${f.locations.length - 1} locations` : ''}`);
        }
        if (fs.length > 5) L.push(`- … ${fs.length - 5} more in findings.json`);
        L.push('');
    }
    if (commentOnly.length) {
        L.push('## Likely false positives: imports used only in comments', '', `${plural(commentOnly.length, 'rule-check finding')} consist only of imports the importing file uses in comments (Javadoc \`{@link}\`), not in code; bytecode-based architecture tests such as ArchUnit do not see them. They are not ranked. Removing the import (or using a fully qualified \`{@link}\`) clears them.`, '');
        for (const f of commentOnly) L.push(`- \`${f.rule_id}\`: ${esc(f.title)} · ${loc(f.locations[0])}`);
        L.push('');
    }

    L.push('## Rule registry', '', `${run.registry ? `\`analysis/rules/${a.repoName}.yml\`${run.registry.reviewed ? '' : ' (not yet reviewed by the team)'}: ` : ''}${plural(run.ruleResults.length, 'rule')}. Dependency, cycle and content rules are checked over the whole ${run.part} part without an LLM; manual rules are judged by the reviewers.`, '');
    L.push('| Rule | Kind | Origin | Statement | Checked | Violations | Rule-check findings | Review findings |', '| --- | --- | --- | --- | --- | ---: | ---: | ---: |');
    const sorted = [...run.ruleResults].sort((x, y) => Number(x.rule.kind === 'manual') - Number(y.rule.kind === 'manual'));
    for (const r of sorted) {
        const nc = checks.filter((f) => f.rule_id === r.rule.id).length, nr = review.filter((f) => f.rule_id === r.rule.id).length;
        L.push(`| \`${r.rule.id}\` | ${r.rule.kind} | ${r.rule.origin} | ${esc(r.rule.statement)} | ${r.rule.kind === 'manual' ? 'by review' : `${r.checked} ${checkedUnit(r)}`} | ${r.rule.kind === 'manual' ? '-' : r.violations.length} | ${r.rule.kind === 'manual' ? '-' : nc} | ${nr} |`);
    }
    if (cov) {
        L.push('', `## Review coverage (target ${(cov.target * 100).toFixed(0)}% weighted)`, '', `Weighted ${(cov.total.weighted * 100).toFixed(1)}%, lines ${(cov.total.lineShare * 100).toFixed(1)}% (${cov.total.linesRead} of ${cov.total.lines}), files read ${cov.total.filesRead} of ${cov.total.files}; ${cov.unitsReached} of ${cov.units.length} units reached the target. Weight: ${cov.weighting}.`, '', '| Unit | Files read | Weighted | Lines | Findings |', '| --- | ---: | ---: | ---: | ---: |');
        for (const u of cov.units) L.push(`| ${u.unit} | ${u.filesRead}/${u.files} | ${(u.weighted * 100).toFixed(0)}% | ${(u.lineShare * 100).toFixed(0)}% | ${review.filter((f) => f.unit === u.unit).length} |`);
    }
    if (run.registry) {
        L.push('', '## Architecture styles', '');
        for (const st of run.registry.styles) L.push(`- **${st.name}** (\`${st.id}\`, ${st.part}): ${st.description}`);
    }
    return L.join('\n') + '\n';
}
