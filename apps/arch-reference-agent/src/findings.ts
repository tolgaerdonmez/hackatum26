/**
 * Reference-side findings: the reference agent's own work (the reference design, its gaps, the filtered map notes and
 * proposals with their file:line evidence) turned into a standalone findings list in the shape of arch-agent's
 * findings.json, written by the finder agent with record_findings and validated here. Every location must lie in the
 * evidence of a note the finding cites (or of the notes of a gap it cites). The synthesis phase merges this list with
 * arch-agent's into the final ranked list (src/compare.ts does the ranking).
 */
import { createHash } from 'node:crypto';
import type { Analysis } from '../../arch-agent/src/analysis.ts';
import { normalise } from '../../arch-agent/src/analysis.ts';
import type { NoteItem } from './notes.ts';
import type { Gap } from './reference.ts';
import { SEVERITY } from './reference.ts';

export const FINDING_KINDS = ['forbidden_dependency', 'cycle', 'misplaced_responsibility', 'leaky_boundary', 'duplication', 'contract_mismatch', 'layering', 'god_class', 'other'] as const;
/** How far (lines) a location may lie outside a cited note's evidence range. */
export const EVIDENCE_SLACK = 10;

export interface RefFindingInput {
    title: string; kind: string; explanation: string; suggested_fix: string; confidence: number; severity: string;
    gap_ids: string[]; note_ids: string[]; locations: { path: string; start_line: number; end_line?: number }[];
}
export interface RefFinding extends RefFindingInput {
    id: string; origin: 'reference'; modules: string[];
    locations: { path: string; start_line: number; end_line?: number; module?: string }[];
}

/** Errors of one record_findings call (known ids, kinds, text, and the evidence rule for every location). */
export function validateFindings(items: RefFindingInput[], notes: Map<string, NoteItem>, gaps: Gap[]): string[] {
    const errors: string[] = [];
    const gapBy = new Map(gaps.map((g) => [g.id, g]));
    if (!items?.length) errors.push('findings: at least one');
    (items ?? []).forEach((f, k) => {
        const w = 'finding ' + (k + 1) + ' "' + String(f?.title ?? '').slice(0, 50) + '"';
        if (!f || String(f.title ?? '').length < 10) errors.push(w + ': title: one line naming the problem');
        if (!FINDING_KINDS.includes(f?.kind as any)) errors.push(w + ': kind must be one of ' + FINDING_KINDS.join(', '));
        if (String(f?.explanation ?? '').length < 40) errors.push(w + ': explanation: what is wrong and what it costs');
        if (String(f?.suggested_fix ?? '').length < 30) errors.push(w + ': suggested_fix: the concrete change toward the reference architecture');
        if (!(typeof f?.confidence === 'number' && f.confidence >= 0 && f.confidence <= 1)) errors.push(w + ': confidence 0..1');
        if (!SEVERITY.includes(f?.severity as any)) errors.push(w + ': severity high, medium or low');
        const noteIds = f?.note_ids ?? [], gapIds = f?.gap_ids ?? [];
        if (!noteIds.length) errors.push(w + ': note_ids: the notes it rests on (at least one)');
        for (const id of noteIds) if (!notes.has(id)) errors.push(w + ': unknown note ' + id);
        for (const id of gapIds) if (!gapBy.has(id)) errors.push(w + ': unknown gap ' + id);
        const ev = [...noteIds, ...gapIds.flatMap((g) => gapBy.get(g)?.notes ?? [])].flatMap((id) => notes.get(id)?.evidence ?? []);
        if (!(f?.locations ?? []).length) errors.push(w + ': locations: the code lines that show it, from the evidence of the notes it cites');
        for (const l of f?.locations ?? []) {
            const rel = normalise(String(l?.path ?? ''));
            const s = Number(l?.start_line), e = Number(l?.end_line ?? l?.start_line);
            const ok = ev.some((x) => normalise(x.path) === rel && s <= (x.end_line ?? x.line) + EVIDENCE_SLACK && e >= x.line - EVIDENCE_SLACK);
            if (!ok) errors.push(w + ': ' + rel + ':' + s + ' is not in the evidence of the notes it cites (same file, within ' + EVIDENCE_SLACK + ' lines)');
        }
    });
    return errors;
}

const hash = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 8);

/** The recorded findings with ids (hash of title and first location, so a rerun keeps them), modules and sorted by severity. */
export function finalizeFindings(a: Analysis, items: RefFindingInput[]): RefFinding[] {
    const sev = { high: 0, medium: 1, low: 2 } as Record<string, number>;
    const seen = new Set<string>();
    return items.map((f) => {
        const locations = f.locations.map((l) => { const rel = normalise(l.path); const m = a.file(rel)?.module ?? undefined; return { path: rel, start_line: l.start_line, ...(l.end_line ? { end_line: l.end_line } : {}), ...(m ? { module: m } : {}) }; });
        let id = 'F-' + hash(f.title + '|' + (locations[0] ? locations[0].path + ':' + locations[0].start_line : ''));
        while (seen.has(id)) id += 'x';
        seen.add(id);
        return { id, origin: 'reference' as const, kind: f.kind, title: f.title, explanation: f.explanation, suggested_fix: f.suggested_fix, confidence: f.confidence, severity: f.severity,
            gap_ids: [...f.gap_ids ?? []], note_ids: [...f.note_ids], modules: [...new Set(locations.map((l) => l.module).filter((m): m is string => !!m))], locations };
    }).sort((x, y) => sev[x.severity] - sev[y.severity] || y.confidence - x.confidence || x.id.localeCompare(y.id));
}

/** Reference findings in the shape the ranking takes for reference-side sources (src/compare.ts). */
export function asSources(fs: RefFinding[]): Gap[] {
    return fs.map((f) => ({ id: f.id, title: f.title, kind: f.kind as any, modules: f.modules, current: f.explanation, target: '', fix: f.suggested_fix, severity: f.severity as any, notes: f.note_ids, locations: f.locations.map((l) => ({ path: l.path, start_line: l.start_line, ...(l.end_line ? { end_line: l.end_line } : {}) })) }));
}

export function findingLine(f: RefFinding): string {
    const loc = (l: RefFinding['locations'][number]) => l.path + ':' + l.start_line + (l.end_line && l.end_line !== l.start_line ? '-' + l.end_line : '');
    return '- ' + f.id + ' (' + f.kind + ', ' + f.severity + ', confidence ' + f.confidence.toFixed(2) + (f.gap_ids.length ? ', gaps ' + f.gap_ids.join(' ') : '') + ', modules ' + (f.modules.join(', ') || '-') + ') ' + f.title + ' | ' + f.explanation.replace(/\s+/g, ' ').slice(0, 260) + ' | fix: ' + f.suggested_fix.replace(/\s+/g, ' ').slice(0, 220) + ' {' + f.locations.slice(0, 4).map(loc).join(', ') + (f.locations.length > 4 ? ', +' + (f.locations.length - 4) : '') + '}';
}

export function findingsMarkdown(fs: RefFinding[], dropped: { id: string; reason: string }[], meta: { repo: string; commit: string; model: string }): string {
    const L = ['# Reference-side findings of ' + meta.repo, '', 'Commit ' + meta.commit.slice(0, 10) + ', finder agent ' + meta.model + ', from the reference architecture, its gaps and the filtered map notes. Every location lies in the evidence of a note the finding cites.', ''];
    const by = (k: string) => fs.filter((f) => f.severity === k).length;
    L.push(fs.length + ' findings: ' + by('high') + ' high, ' + by('medium') + ' medium, ' + by('low') + ' low; ' + fs.filter((f) => !f.gap_ids.length).length + ' from notes no gap covers.', '');
    for (const f of fs) L.push('## ' + f.title, '', '- ' + f.id + ', ' + f.kind + ', ' + f.severity + ', confidence ' + f.confidence.toFixed(2) + '; gaps ' + (f.gap_ids.join(', ') || '-') + '; notes ' + f.note_ids.join(', '), '', f.explanation, '', '**Fix:** ' + f.suggested_fix, '', 'Locations: ' + f.locations.map((l) => l.path + ':' + l.start_line + (l.end_line && l.end_line !== l.start_line ? '-' + l.end_line : '')).join(', '), '');
    if (dropped.length) L.push('## Gaps without a finding', '', ...dropped.map((d) => '- ' + d.id + ': ' + d.reason), '');
    return L.join('\n');
}
