/**
 * Joins an arch-agent result file (`findings.json`) to the dependency graph so rule-check and LLM review findings
 * appear in Fix first and on file/module panels of the viewer.
 */
import { readFileSync } from 'node:fs';
import type { Graph } from '../types.js';
import type { AgentFinding, AgentFindingOrigin, AgentFindingSource, AgentSummary, Violation } from './types.js';

export interface RawAgentLocation {
    path: string;
    start_line: number;
    end_line?: number;
    import_line?: number;
    target_path?: string;
}

export interface RawAgentFinding {
    id: string;
    origin: AgentFindingOrigin;
    kind: string;
    rule_id?: string;
    rule_origin?: string;
    title: string;
    explanation?: string;
    suggested_fix?: string;
    confidence?: number;
    score?: number;
    rank?: number;
    comment_only?: boolean;
    confirmed_by?: string[];
    confirms?: string[];
    /** Dossier candidate this finding answers (arch-agent's dossier interface), its verdict and the candidate's signals. */
    candidate?: string;
    verdict?: string;
    signals?: string[];
    /** arch-reference-agent ranked.json: which side the finding comes from, and the compare agent's impact and effort. */
    source?: AgentFindingSource;
    impact?: string;
    effort?: string;
    locations: RawAgentLocation[];
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
function fail(msg: string): never { throw new Error(`agent-findings: ${msg}`); }

/** Validates a parsed arch-agent `findings.json` array; throws a descriptive Error on invalid shape. */
export function validateAgentFindings(raw: unknown): RawAgentFinding[] {
    if (!Array.isArray(raw)) return fail('expected a JSON array of findings');
    raw.forEach((item, i) => {
        if (!isObj(item)) return fail(`findings[${i}] is not an object`);
        for (const k of ['id', 'origin', 'kind', 'title'] as const) {
            if (typeof item[k] !== 'string' || !item[k]) fail(`findings[${i}].${k} must be a non-empty string`);
        }
        if (item.origin !== 'rule-check' && item.origin !== 'review' && item.origin !== 'agent-discovered' && item.origin !== 'reference') {
            fail(`findings[${i}].origin must be rule-check, review, agent-discovered or reference`);
        }
        if (item.source !== undefined && item.source !== 'arch-agent' && item.source !== 'reference' && item.source !== 'both') {
            fail(`findings[${i}].source must be arch-agent, reference or both`);
        }
        if (!Array.isArray(item.locations)) return fail(`findings[${i}].locations must be an array`);
        item.locations.forEach((loc, j) => {
            if (!isObj(loc)) return fail(`findings[${i}].locations[${j}] is not an object`);
            if (typeof loc.path !== 'string' || !loc.path) fail(`findings[${i}].locations[${j}].path must be a string`);
            if (typeof loc.start_line !== 'number') fail(`findings[${i}].locations[${j}].start_line must be a number`);
            if (loc.target_path !== undefined && loc.target_path !== null && typeof loc.target_path !== 'string') {
                fail(`findings[${i}].locations[${j}].target_path must be a string`);
            }
        });
    });
    return raw as RawAgentFinding[];
}

export function readAgentFindings(file: string): RawAgentFinding[] {
    let raw: unknown;
    try {
        raw = JSON.parse(readFileSync(file, 'utf8'));
    } catch (e) {
        fail(`cannot read ${file}: ${(e as Error).message}`);
    }
    return validateAgentFindings(raw);
}

const MAX_STORED_LOCATIONS = 12;

/** Maps arch-agent findings onto graph file/group indexes. Comment-only findings are excluded from active counts. */
export function joinAgentFindings(
    graph: Graph,
    rawFindings: RawAgentFinding[],
    fileGroup: number[],
    isIgnored: (path: string) => boolean = () => false,
): { summary: AgentSummary; warnings: string[] } {
    const warnings: string[] = [];
    const fileIndex = new Map<string, number>(graph.files.map((f, i) => [f.id, i]));
    const findings: AgentFinding[] = [];
    const touchedFiles = new Set<number>();
    let ruleCheck = 0;
    let review = 0;
    let discovered = 0;
    let verdicts = 0;
    let unmatched = 0;
    let commentOnly = 0;
    let ignored = 0;
    let reference = 0;

    for (const raw of rawFindings) {
        if (raw.comment_only) {
            commentOnly++;
            continue;
        }
        const matched: Violation[] = [];
        let sawIgnored = false;
        for (const loc of raw.locations) {
            if (isIgnored(loc.path) || (loc.target_path && isIgnored(loc.target_path))) {
                sawIgnored = true;
                continue;
            }
            const from = fileIndex.get(loc.path);
            if (from === undefined) continue;
            const to = loc.target_path ? fileIndex.get(loc.target_path) : undefined;
            if (loc.target_path && to === undefined && isIgnored(loc.target_path)) {
                sawIgnored = true;
                continue;
            }
            matched.push({
                from,
                to: to ?? from,
                line: Math.max(1, loc.import_line ?? loc.start_line ?? 1),
            });
        }
        if (!matched.length) {
            if (sawIgnored) ignored++;
            else unmatched++;
            continue;
        }

        const first = matched[0];
        const file = raw.origin === 'rule-check' && raw.kind === 'forbidden_dependency' && first.to !== first.from
            ? first.to
            : first.from;
        const group = fileGroup[file] >= 0 ? fileGroup[file] : undefined;

        let pair: [number, number] | undefined;
        for (const v of matched) {
            const ga = fileGroup[v.from];
            const gb = fileGroup[v.to];
            if (ga >= 0 && gb >= 0 && ga !== gb) {
                pair = [ga, gb];
                break;
            }
        }

        if (raw.origin === 'rule-check') ruleCheck++;
        else review++;
        if (raw.origin === 'agent-discovered') discovered++;
        if (raw.origin === 'reference') reference++;
        if (raw.origin !== 'rule-check' && raw.candidate) verdicts++;

        touchedFiles.add(file);
        for (const v of matched) {
            touchedFiles.add(v.from);
            touchedFiles.add(v.to);
        }

        const moreLocations = Math.max(0, matched.length - MAX_STORED_LOCATIONS);
        findings.push({
            id: raw.id,
            origin: raw.origin,
            kind: raw.kind,
            ...(raw.rule_id ? { ruleId: raw.rule_id } : {}),
            ...(raw.rule_origin ? { ruleOrigin: raw.rule_origin } : {}),
            title: raw.title,
            explanation: (raw.explanation ?? '').trim() || raw.title,
            suggestedFix: (raw.suggested_fix ?? '').trim(),
            confidence: typeof raw.confidence === 'number' ? raw.confidence : 1,
            score: typeof raw.score === 'number' ? raw.score : 0,
            rank: typeof raw.rank === 'number' ? raw.rank : 0,
            file,
            ...(group !== undefined ? { group } : {}),
            ...(pair ? { pair } : {}),
            at: matched.slice(0, MAX_STORED_LOCATIONS),
            ...(raw.confirmed_by?.length ? { confirmedBy: [...raw.confirmed_by] } : {}),
            ...(raw.confirms?.length ? { confirms: [...raw.confirms] } : {}),
            ...(moreLocations ? { moreLocations } : {}),
            ...(typeof raw.candidate === 'string' && raw.candidate ? { candidate: raw.candidate } : {}),
            ...(typeof raw.verdict === 'string' && raw.verdict ? { verdict: raw.verdict } : {}),
            ...(Array.isArray(raw.signals) && raw.signals.length ? { signals: raw.signals.map(String) } : {}),
            ...(raw.source ? { source: raw.source } : {}),
            ...(typeof raw.impact === 'string' && raw.impact ? { impact: raw.impact } : {}),
            ...(typeof raw.effort === 'string' && raw.effort ? { effort: raw.effort } : {}),
        });
    }

    findings.sort((a, b) => (a.rank || Infinity) - (b.rank || Infinity) || b.score - a.score || a.id.localeCompare(b.id));
    if (unmatched > 0) {
        warnings.push(`agent-findings: ${unmatched} finding(s) did not match any file in the graph`);
    }

    return {
        summary: {
            findings,
            counts: {
                total: findings.length,
                ruleCheck,
                review,
                discovered,
                verdicts,
                files: touchedFiles.size,
                unmatched,
                commentOnly,
                ignored,
                ...(reference ? { reference } : {}),
            },
        },
        warnings,
    };
}
