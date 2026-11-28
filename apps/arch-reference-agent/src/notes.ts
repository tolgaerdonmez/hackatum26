/**
 * Map notes: what one subagent records about its modules, read from the code (no metrics). Written to
 * <run>/notes/<group>.json by record_notes and record_proposal; the orchestrator never sees them.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Analysis } from '../../arch-agent/src/analysis.ts';
import { normalise } from '../../arch-agent/src/analysis.ts';
import type { Group, SessionState } from './state.ts';

export const CATEGORIES = ['responsibility', 'dependency', 'misplaced_responsibility', 'interface_contract', 'duplication', 'other'] as const;
export const INTENDED = ['needed', 'remove', 'invert', 'via_api', 'unclear'] as const;

export interface Loc { path: string; line: number; end_line?: number }

export interface NoteItem {
    id: string;
    group: string;
    category: (typeof CATEGORIES)[number] | 'proposal';
    module: string;
    title: string;
    detail: string;
    /** dependency: the two modules, whether the dependency should exist, and what the code does. */
    from_module?: string;
    to_module?: string;
    intended?: (typeof INTENDED)[number];
    actual?: string;
    /** misplaced_responsibility: the module (or module/layer) the code belongs to. */
    should_be_in?: string;
    /** duplication: the other modules with the same logic. */
    other_modules?: string[];
    evidence: Loc[];
    /** Set by the filter phase. */
    jev?: { relevant: number; why: string; whyConfidence: number };
}

/** The subagent's proposal for the ideal shape of one of its modules. */
export interface Proposal {
    id: string;
    group: string;
    module: string;
    purpose: string;
    responsibilities: string[];
    should_not_own: string[];
    public_interface: string[];
    allowed_dependencies: string[];
    moves: { what: string; to: string; why: string }[];
    rationale: string;
    evidence: Loc[];
}

export const MAX_EVIDENCE_LINES = 80;

/** Validates one evidence location: in the scope, inside the file, short, and shown to this session by a reading tool. */
export function checkLoc(a: Analysis, s: SessionState, l: Loc, errors: string[], what: string) {
    const rel = normalise(String(l?.path ?? ''));
    const n = a.lineCount(rel);
    if (n === undefined || a.isHidden(rel)) { errors.push(what + ': ' + rel + ' is not a file in the scope'); return; }
    const start = Number(l.line), end = Number(l.end_line ?? l.line);
    if (!(start >= 1 && end >= start && end <= n)) { errors.push(what + ': ' + rel + ':' + start + '-' + end + ' is outside the file (1-' + n + ')'); return; }
    if (end - start + 1 > MAX_EVIDENCE_LINES) { errors.push(what + ': ' + rel + ':' + start + '-' + end + ' spans ' + (end - start + 1) + ' lines; cite the lines that show it (at most ' + MAX_EVIDENCE_LINES + ')'); return; }
    let shown = false;
    for (let i = start; i <= end && !shown; i++) shown = s.seen.has(rel + ':' + i);
    if (!shown) errors.push(what + ': ' + rel + ':' + start + (end !== start ? '-' + end : '') + ' was not shown to you by read_file or a search; read those lines first');
    l.path = rel;
}

/** Validates a note item recorded by a mapper; known: every module of the graph. Returns the errors (empty: valid). */
export function validateItem(a: Analysis, s: SessionState, g: Group, known: Set<string>, it: any): string[] {
    const errors: string[] = [];
    const what = '"' + String(it?.title ?? '').slice(0, 60) + '"';
    if (!CATEGORIES.includes(it?.category)) errors.push(what + ': category must be one of ' + CATEGORIES.join(', '));
    if (!g.modules.includes(it?.module)) errors.push(what + ': module must be one of your modules (' + g.modules.join(', ') + ')');
    if (String(it?.title ?? '').trim().length < 8) errors.push(what + ': title too short');
    if (String(it?.detail ?? '').trim().length < 30) errors.push(what + ': detail must say what you saw and why it matters (30+ characters)');
    if (it?.category === 'dependency') {
        if (!known.has(it.from_module) || !known.has(it.to_module)) errors.push(what + ': a dependency note needs from_module and to_module, both modules of the graph');
        else if (!g.modules.includes(it.from_module) && !g.modules.includes(it.to_module)) errors.push(what + ': one of from_module/to_module must be your module');
        if (!INTENDED.includes(it.intended)) errors.push(what + ': a dependency note needs intended (' + INTENDED.join(', ') + ')');
    }
    if (it?.category === 'misplaced_responsibility' && !String(it.should_be_in ?? '').trim()) errors.push(what + ': a misplaced_responsibility note needs should_be_in');
    if (it?.category === 'duplication') {
        const om = (it.other_modules ?? []).filter((m: string) => known.has(m));
        if (!om.length) errors.push(what + ': a duplication note needs other_modules (modules of the graph)');
    }
    if (!Array.isArray(it?.evidence) || !it.evidence.length) errors.push(what + ': needs evidence (path, line)');
    else it.evidence.forEach((l: Loc, k: number) => checkLoc(a, s, l, errors, what + ' evidence ' + (k + 1)));
    return errors;
}

export function validateProposal(a: Analysis, s: SessionState, g: Group, known: Set<string>, p: any): string[] {
    const errors: string[] = [];
    if (!g.modules.includes(p?.module)) errors.push('module must be one of your modules (' + g.modules.join(', ') + ')');
    if (String(p?.purpose ?? '').trim().length < 20) errors.push('purpose: one or two sentences on what the module is for');
    if (!Array.isArray(p?.responsibilities) || !p.responsibilities.length) errors.push('responsibilities: at least one');
    const unknown = (p?.allowed_dependencies ?? []).filter((m: string) => !known.has(m));
    if (unknown.length) errors.push('allowed_dependencies must be modules of the graph; unknown: ' + unknown.join(', ') + ' (put a proposed new module into moves)');
    if (String(p?.rationale ?? '').trim().length < 30) errors.push('rationale: why this shape, from what you read');
    if (!Array.isArray(p?.evidence) || !p.evidence.length) errors.push('evidence: at least one location you read');
    else p.evidence.forEach((l: Loc, k: number) => checkLoc(a, s, l, errors, 'evidence ' + (k + 1)));
    return errors;
}

export interface NotesFile { group: string; modules: string[]; brief: string; items: NoteItem[]; proposals: Proposal[]; reads: number; searches: number; written_at: string }

export function writeNotes(dir: string, g: Group, s: SessionState): string {
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, g.id + '.json');
    const data: NotesFile = { group: g.id, modules: g.modules, brief: g.brief, items: s.items, proposals: s.proposals, reads: s.reads.size, searches: s.searches, written_at: new Date().toISOString() };
    writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
    return file;
}

/** A proposal as a note item, so the filter judges it like every other note. */
export function proposalItem(p: Proposal): NoteItem {
    const detail = [
        'Purpose: ' + p.purpose,
        'Responsibilities: ' + p.responsibilities.join('; '),
        p.should_not_own.length ? 'Should not own: ' + p.should_not_own.join('; ') : '',
        p.public_interface.length ? 'Public interface: ' + p.public_interface.join('; ') : '',
        'Allowed dependencies: ' + (p.allowed_dependencies.join(', ') || 'none'),
        p.moves.length ? 'Moves: ' + p.moves.map((m) => m.what + ' -> ' + m.to + ' (' + m.why + ')').join('; ') : '',
        'Rationale: ' + p.rationale,
    ].filter(Boolean).join('\n');
    return { id: p.id, group: p.group, category: 'proposal', module: p.module, title: 'Proposed shape of ' + p.module, detail, evidence: p.evidence };
}

/** Every item of a notes file, proposals included. */
export const allItems = (n: NotesFile): NoteItem[] => [...n.items, ...n.proposals.map(proposalItem)];

/** One line per item for an agent's prompt (reduce). */
export function itemLine(it: NoteItem): string {
    const extra = it.category === 'dependency' ? ' [' + it.from_module + ' -> ' + it.to_module + ', intended: ' + it.intended + (it.actual ? ', actual: ' + it.actual : '') + ']'
        : it.category === 'misplaced_responsibility' ? ' [belongs in ' + it.should_be_in + ']'
            : it.category === 'duplication' ? ' [also in ' + (it.other_modules ?? []).join(', ') + ']' : '';
    const ev = it.evidence.slice(0, 4).map((l) => l.path + ':' + l.line + (l.end_line && l.end_line !== l.line ? '-' + l.end_line : '')).join(', ');
    return '- ' + it.id + ' (' + it.category + ', ' + it.module + ')' + extra + ' ' + it.title + ': ' + it.detail.replace(/\s+/g, ' ') + ' {' + ev + '}';
}
