/**
 * Compare phase: the arch-agent findings of a dossier run next to the reference architecture's gaps. The compare agent
 * groups them into curated findings (record_ranking: the sources each merges, the best fix, impact, effort,
 * confidence); origin, locations, score and rank are computed here, deterministically, from those judgments.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { Gap } from './reference.ts';

export const IMPACT = { high: 3, medium: 2, low: 1 } as const;
export const EFFORT = { small: 1, medium: 1.25, large: 1.6 } as const;

export interface ArchRun { dir: string; findings: any[]; verdicts: any | null; run: any | null }

export function loadArchRun(dir: string): ArchRun {
    const j = (f: string) => (existsSync(path.join(dir, f)) ? JSON.parse(readFileSync(path.join(dir, f), 'utf8')) : null);
    const findings = j('findings.json');
    if (!Array.isArray(findings)) throw new Error('no findings.json in ' + dir);
    return { dir, findings, verdicts: j('verdicts.json'), run: j('run.json') };
}

const isReview = (f: any) => f.origin === 'review' || f.origin === 'agent-discovered';

const moduleOfFinding = (f: any) => f.locations?.find((l: any) => l.module)?.module ?? '-';

/** Takes up to n findings round-robin over modules (each module's best first, modules in order of their best finding), so
 *  every module is represented, not only the large ones the global rank favours. Deterministic. */
export function roundRobin(fs: any[], n: number): any[] {
    const by = new Map<string, any[]>();
    for (const f of fs) (by.get(moduleOfFinding(f)) ?? by.set(moduleOfFinding(f), []).get(moduleOfFinding(f))!).push(f);
    const queues = [...by.values()];
    const out: any[] = [];
    for (let k = 0; out.length < n && queues.some((q) => q.length > k); k++) for (const q of queues) if (q[k] && out.length < n) out.push(q[k]);
    return out;
}

/** The arch-agent findings the compare agent sees: review findings and the best rule-check findings, by rank. A per-module
 *  quota (roundRobin) was measured on Artemis and lowered the golden items shown from 8 to 7 of 19, so the global rank stays. */
export function selectArch(findings: any[], maxReview = 60, maxRule = 40): any[] {
    const byRank = [...findings].filter((f) => !f.comment_only).sort((a, b) => (a.rank || 1e9) - (b.rank || 1e9) || a.id.localeCompare(b.id));
    return [...byRank.filter(isReview).slice(0, maxReview), ...byRank.filter((f) => !isReview(f)).slice(0, maxRule)]
        .sort((a, b) => (a.rank || 1e9) - (b.rank || 1e9) || a.id.localeCompare(b.id));
}

const locText = (l: any) => l.path + ':' + l.start_line + (l.end_line && l.end_line !== l.start_line ? '-' + l.end_line : '') + (l.target_path ? ' -> ' + l.target_path : '');

export function archLine(f: any): string {
    const mods = [...new Set((f.locations ?? []).map((l: any) => l.module).filter(Boolean))].join(', ');
    return '- ' + f.id + ' (' + f.origin + ', ' + f.kind + (f.rule_id ? ', rule ' + f.rule_id : '') + ', rank ' + f.rank + ', score ' + (f.score ?? 0).toFixed?.(2) + ') ' + f.title +
        (f.suggested_fix ? ' | fix: ' + String(f.suggested_fix).replace(/\s+/g, ' ').slice(0, 220) : '') + ' {' + (f.locations ?? []).slice(0, 3).map(locText).join(', ') + ((f.locations ?? []).length > 3 ? ', +' + (f.locations.length - 3) : '') + '}' + (mods ? ' modules ' + mods : '');
}

export function gapLine(g: Gap): string {
    return '- ' + g.id + ' (' + g.kind + ', ' + g.severity + ', modules ' + g.modules.join(', ') + ') ' + g.title + ' | now: ' + g.current + ' | target: ' + g.target + ' | fix: ' + g.fix + ' {' + g.locations.map((l) => locText(l)).join(', ') + '}';
}

export interface RankInput {
    title: string; kind: string; arch_agent_ids: string[]; gap_ids: string[]; explanation: string; fix: string;
    impact: keyof typeof IMPACT; effort: keyof typeof EFFORT; confidence: number;
}

/** Validates the compare agent's ranking: known ids, each source used once, every gap and every required arch-agent finding used or dropped with a reason. */
export function validateRanking(p: any, arch: Map<string, any>, gaps: Gap[], required: string[]): string[] {
    const errors: string[] = [];
    const gapIds = new Set(gaps.map((g) => g.id));
    const used = new Map<string, number>();
    const items: RankInput[] = p?.items ?? [];
    if (!items.length) errors.push('items: the curated findings, at least one');
    items.forEach((it, k) => {
        const w = 'item ' + (k + 1) + ' "' + String(it.title ?? '').slice(0, 50) + '"';
        const a = it.arch_agent_ids ?? [], g = it.gap_ids ?? [];
        if (!a.length && !g.length) errors.push(w + ': cite the arch-agent finding ids and/or reference gap ids it stands for');
        for (const id of a) { if (!arch.has(id)) errors.push(w + ': unknown arch-agent finding ' + id); used.set(id, (used.get(id) ?? 0) + 1); }
        for (const id of g) { if (!gapIds.has(id)) errors.push(w + ': unknown gap ' + id); used.set(id, (used.get(id) ?? 0) + 1); }
        if (!(it.impact in IMPACT)) errors.push(w + ': impact must be high, medium or low');
        if (!(it.effort in EFFORT)) errors.push(w + ': effort must be small, medium or large');
        if (!(typeof it.confidence === 'number' && it.confidence >= 0 && it.confidence <= 1)) errors.push(w + ': confidence 0..1');
        if (String(it.fix ?? '').length < 30) errors.push(w + ': fix: the best concrete change, consistent with the reference architecture');
    });
    for (const [id, n] of used) if (n > 1) errors.push(id + ' is in ' + n + ' items; merge them into one item or cite it once');
    const dropped = new Map<string, string>((p?.dropped ?? []).map((d: any) => [d.id, String(d.reason ?? '')]));
    for (const [id, r] of dropped) {
        if (used.has(id)) errors.push(id + ' is both in an item and dropped');
        if (r.trim().length < 15) errors.push('dropped ' + id + ': give the reason');
    }
    const must = [...gaps.map((g) => g.id), ...required];
    const open = must.filter((id) => !used.has(id) && !dropped.has(id));
    if (open.length) errors.push('every reference gap and each of the top arch-agent findings must be in an item or in dropped (with the reason); open: ' + open.join(', '));
    return errors;
}

const hash = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 8);

export interface Curated extends RankInput {
    id: string; source: 'arch-agent' | 'reference' | 'both'; score: number; rank: number; locations: any[]; modules: string[]; archBest: number | null;
}

/** Origin, locations, score and rank of the curated findings (deterministic). */
export function rankItems(items: RankInput[], arch: Map<string, any>, gaps: Gap[]): Curated[] {
    const gapBy = new Map(gaps.map((g) => [g.id, g]));
    const sev = { high: 0, medium: 1, low: 2 } as Record<string, number>;
    const out = items.map((it) => {
        const a = [...(it.arch_agent_ids ?? [])].map((id) => arch.get(id)).filter(Boolean).sort((x, y) => (x.rank || 1e9) - (y.rank || 1e9));
        const g = (it.gap_ids ?? []).map((id) => gapBy.get(id)!).filter(Boolean);
        const source: Curated['source'] = a.length && g.length ? 'both' : a.length ? 'arch-agent' : 'reference';
        const seen = new Set<string>();
        const locations: any[] = [];
        for (const l of [...a.flatMap((f) => f.locations ?? []), ...g.flatMap((x) => x.locations)]) {
            const k = l.path + ':' + l.start_line + ':' + (l.target_path ?? '');
            if (seen.has(k)) continue;
            seen.add(k);
            locations.push({ path: l.path, start_line: l.start_line, ...(l.end_line ? { end_line: l.end_line } : {}), ...(l.import_line ? { import_line: l.import_line } : {}), ...(l.target_path ? { target_path: l.target_path } : {}) });
        }
        const modules = [...new Set([...a.flatMap((f) => (f.locations ?? []).map((l: any) => l.module).filter(Boolean)), ...g.flatMap((x) => x.modules)])];
        const score = +(IMPACT[it.impact] * (0.5 + 0.5 * it.confidence) * (source === 'both' ? 1.25 : 1) / EFFORT[it.effort]).toFixed(4);
        const sources = [...(it.arch_agent_ids ?? []), ...(it.gap_ids ?? [])].sort();
        return { ...it, id: 'C-' + hash(sources.join('|')), source, score, rank: 0, locations, modules, archBest: a[0]?.rank ?? null, sevBest: Math.min(3, ...g.map((x) => sev[x.severity] ?? 3)) };
    });
    out.sort((x, y) => y.score - x.score || (x.archBest ?? 1e9) - (y.archBest ?? 1e9) || x.sevBest - y.sevBest || x.id.localeCompare(y.id));
    out.forEach((x, k) => (x.rank = k + 1));
    return out.map(({ sevBest, ...x }) => x);
}

/** ranked.json: the curated findings in the shape depgraph --agent-findings reads. */
export function toDepgraph(cur: Curated[], arch: Map<string, any>): any[] {
    return cur.map((c) => {
        const primary = [...c.arch_agent_ids].map((id) => arch.get(id)).filter(Boolean).sort((x, y) => (x.rank || 1e9) - (y.rank || 1e9))[0];
        return {
            id: c.id, origin: c.source === 'reference' ? 'reference' : primary.origin, source: c.source, kind: c.kind,
            ...(primary?.rule_id ? { rule_id: primary.rule_id } : {}), title: c.title, explanation: c.explanation, suggested_fix: c.fix,
            confidence: c.confidence, score: c.score, rank: c.rank, impact: c.impact, effort: c.effort,
            arch_agent_ids: c.arch_agent_ids, gap_ids: c.gap_ids, modules: c.modules, locations: c.locations,
        };
    });
}

export function rankedMarkdown(cur: Curated[], dropped: { id: string; reason: string }[], meta: { repo: string; commit: string; model: string; archRun: string }, intro?: string): string {
    const L: string[] = [];
    const n = (s: string) => cur.filter((c) => c.source === s).length;
    L.push('# Ranked findings of ' + meta.repo, '', 'Commit ' + meta.commit.slice(0, 10) + '. ' + (intro ?? 'arch-agent findings (' + meta.archRun + ') compared with the reference architecture\'s gaps by the compare agent (' + meta.model + '). Impact, effort and confidence are the agent\'s; the rank is computed: score = impact (3/2/1) x (0.5 + 0.5 x confidence) x 1.25 when both sides found it / effort (1/1.25/1.6).'), '');
    L.push(cur.length + ' findings: ' + n('both') + ' from both sides, ' + n('arch-agent') + ' from arch-agent only, ' + n('reference') + ' from the reference architecture only.', '');
    L.push('| # | Finding | Source | Impact | Effort | Conf. | Where |', '| ---: | --- | --- | --- | --- | ---: | --- |');
    for (const c of cur) L.push('| ' + c.rank + ' | ' + c.title.replace(/\|/g, '/') + ' | ' + c.source + ' | ' + c.impact + ' | ' + c.effort + ' | ' + c.confidence.toFixed(2) + ' | ' + (c.locations[0] ? locText(c.locations[0]) : '-') + ' |');
    L.push('');
    for (const c of cur) {
        L.push('## ' + c.rank + '. ' + c.title, '', '- Source: ' + c.source + ' (arch-agent ' + (c.arch_agent_ids.join(', ') || '-') + '; gaps ' + (c.gap_ids.join(', ') || '-') + '), kind ' + c.kind + ', modules ' + (c.modules.join(', ') || '-'),
            '- Impact ' + c.impact + ', effort ' + c.effort + ', confidence ' + c.confidence.toFixed(2) + ', score ' + c.score, '', c.explanation, '', '**Fix:** ' + c.fix, '',
            'Locations: ' + c.locations.slice(0, 8).map(locText).join(', ') + (c.locations.length > 8 ? ' (+' + (c.locations.length - 8) + ')' : ''), '');
    }
    if (dropped.length) { L.push('## Dropped', '', ...dropped.map((d) => '- ' + d.id + ': ' + d.reason), ''); }
    return L.join('\n');
}
