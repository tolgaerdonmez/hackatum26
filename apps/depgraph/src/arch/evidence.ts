/**
 * Evidence for the Fix-first items: the lines to open and the code at them. Runs after the ranking, on the listed items
 * only, because it reads git (blame) and the files.
 *
 *   hotspot   besides the most complex function (or the class declaration), the block of lines that keeps changing:
 *             the run of at most BLOCK_SPAN lines whose last changes come from the most distinct commits of the window
 *             (then the most such lines, then the earliest). A hotspot without a function or class line opens at that
 *             block instead of line 1.
 *   coupling  per file, the block of lines whose last change is one of the commits the file shares with the other files
 *             of the item; without one, the block that changed most in the window.
 *   all       the code at the first locations of every item: a range from its first line (at most SNIPPET_MAX lines),
 *             or a single line with one line of context on each side.
 *
 * Blame attributes every line to the last commit that touched it, so a line a shared commit changed and a later commit
 * changed again counts for the later one. Everything is read at HEAD, so a run on the same commit gives the same result.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Graph } from '../types.js';
import type { ArchResult, FixItem, Location } from './types.js';

/** Longest block of lines a hotspot or coupling location spans. */
export const BLOCK_SPAN = 30;
/** Most lines of code shown per location. */
export const SNIPPET_MAX = 15;
/** Locations per item that get their code. */
export const SNIPPET_LOCATIONS = 2;
const LINE_CHARS = 240;

/**
 * Commit per line (index 0 = line 1) from `git blame --incremental`, null for a line whose last change is before the
 * window (the boundary commit).
 */
export function parseBlame(text: string): (string | null)[] {
    const out: (string | null)[] = [];
    const boundary = new Set<string>();
    let group: { sha: string; line: number; count: number } | null = null;
    const flush = (): void => {
        if (!group) return;
        for (let k = 0; k < group.count; k++) out[group.line - 1 + k] = boundary.has(group.sha) ? null : group.sha;
        group = null;
    };
    for (const l of text.split('\n')) {
        const m = /^([0-9a-f]{40}) \d+ (\d+) (\d+)$/.exec(l);
        if (m) { flush(); group = { sha: m[1], line: +m[2], count: +m[3] }; continue; }
        if (l === 'boundary' && group) boundary.add(group.sha);
        else if (l.startsWith('filename ')) flush();
    }
    flush();
    for (let i = 0; i < out.length; i++) if (out[i] === undefined) out[i] = null;
    return out;
}

/**
 * The block of at most `span` lines whose commits (null = not counted) are the most distinct, then the most lines with a
 * commit, then the earliest; trimmed to lines with a commit. Lines are 1-based in the result.
 */
export function busiest(shas: (string | null)[], span = BLOCK_SPAN): { start: number; end: number; count: number; commits: number } | null {
    const inWindow = new Map<string, number>();
    let lines = 0, best: { at: number; commits: number; count: number } | null = null;
    for (let i = 0; i < shas.length; i++) {
        const s = shas[i];
        if (s !== null) { inWindow.set(s, (inWindow.get(s) ?? 0) + 1); lines++; }
        const o = i >= span ? shas[i - span] : null;
        if (o !== null) { const c = inWindow.get(o)! - 1; if (c) inWindow.set(o, c); else inWindow.delete(o); lines--; }
        if (lines && (!best || inWindow.size > best.commits || (inWindow.size === best.commits && lines > best.count))) best = { at: i, commits: inWindow.size, count: lines };
    }
    if (!best) return null;
    let start = Math.max(0, best.at - span + 1), end = best.at;
    while (shas[start] === null) start++;
    while (shas[end] === null) end--;
    return { start: start + 1, end: end + 1, count: best.count, commits: best.commits };
}

/** Lines `start`.. of the file for a location: the range (capped), or the line with one line of context around it. */
export function snippetOf(lines: string[], loc: Pick<Location, 'line' | 'end'>): { start: number; lines: string[] } | null {
    if (loc.line <= 1 && !loc.end) return null;
    const start = loc.end ? loc.line : Math.max(1, loc.line - 1);
    const stop = Math.min(lines.length, loc.end ? Math.min(loc.end, loc.line + SNIPPET_MAX - 1) : loc.line + 1);
    if (start > stop) return null;
    return { start, lines: lines.slice(start - 1, stop).map((l) => (l.length > LINE_CHARS ? l.slice(0, LINE_CHARS) + '…' : l.replace(/\s+$/, ''))) };
}

export interface EvidenceSource {
    /** Commit per line of a file at HEAD (null = changed before the window), or null when git cannot blame it. */
    blame(file: string): (string | null)[] | null;
    /** Commits in the window that changed the file. */
    commits(file: string): Set<string>;
    /** The file's lines, or null when unreadable. */
    lines(file: string): string[] | null;
}

/** Reads the evidence from the checkout at HEAD; `since` is the window start (ISO date), null without history. */
export function gitEvidence(repoRoot: string, since: string | null): EvidenceSource {
    const git = (args: string[]): string | null => {
        try { return execFileSync('git', ['-C', repoRoot, ...args], { maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] }).toString(); } catch { return null; }
    };
    const memo = <T>(fn: (f: string) => T): ((f: string) => T) => { const m = new Map<string, T>(); return (f) => { if (!m.has(f)) m.set(f, fn(f)); return m.get(f)!; }; };
    // a shallow clone's boundary commits show every line as added: they count as before the window
    const shallowFile = since ? git(['rev-parse', '--git-path', 'shallow'])?.trim() : undefined;
    let shallow = new Set<string>();
    if (shallowFile) { try { shallow = new Set(readFileSync(path.resolve(repoRoot, shallowFile), 'utf8').split('\n').filter(Boolean)); } catch { /* not shallow */ } }
    return {
        blame: memo((f) => {
            if (!since) return null;
            const t = git(['blame', '-w', '--incremental', `--since=${since}`, 'HEAD', '--', f]);
            return t === null ? null : parseBlame(t).map((s) => (s !== null && shallow.has(s) ? null : s));
        }),
        commits: memo((f) => new Set(since ? (git(['log', `--since=${since}`, '--format=%H', 'HEAD', '--', f]) ?? '').split('\n').filter((s) => s && !shallow.has(s)) : [])),
        lines: memo((f) => { try { return readFileSync(path.join(repoRoot, f), 'utf8').split(/\r?\n/); } catch { return null; } }),
    };
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

function changedBlock(src: EvidenceSource, file: string, keep: (sha: string) => boolean): { start: number; end: number; count: number; commits: number } | null {
    const b = src.blame(file);
    if (!b) return null;
    const block = busiest(b.map((s) => (s !== null && keep(s) ? s : null)));
    return block && block.count >= 2 ? block : null;
}

function hotspotEvidence(graph: Graph, it: FixItem, src: EvidenceSource): void {
    const f = it.file!;
    const block = changedBlock(src, graph.files[f].id, () => true);
    if (!block) return;
    const loc: Location = { from: f, to: f, line: block.start, end: block.end, note: `${plural(block.count, 'line')} here last changed in the window, in ${plural(block.commits, 'commit')}` };
    if (it.at[0] && it.at[0].line <= 1 && !it.at[0].note) it.at[0] = loc;
    else if (!it.at[0] || it.at[0].line > block.end || (it.at[0].end ?? it.at[0].line) < block.start) it.at.push(loc);
    else it.at[0].note = `${it.at[0].note ? it.at[0].note + '; ' : ''}also where it changed most in the window`;
}

function couplingEvidence(graph: Graph, it: FixItem, src: EvidenceSource): void {
    const files = it.at.map((v) => v.from);
    it.at = it.at.map((v) => {
        const id = graph.files[v.from].id;
        const others = new Set<string>();
        for (const o of files) if (o !== v.from) for (const s of src.commits(graph.files[o].id)) others.add(s);
        const shared = new Set([...src.commits(id)].filter((s) => others.has(s)));
        const block = shared.size ? changedBlock(src, id, (s) => shared.has(s)) : null;
        if (block) return { ...v, line: block.start, end: block.end, note: `${plural(block.count, 'line')} last changed by ${plural(block.commits, 'commit')} it shares with the others` };
        const any = changedBlock(src, id, () => true);
        return any ? { ...v, line: any.start, end: any.end, note: `${plural(any.count, 'line')} here last changed in the window; the shared commits left no line of their own` } : v;
    });
}

/** Adds lines, ranges, notes and code to the Fix-first items in place; returns how many locations got code. */
export function addEvidence(graph: Graph, arch: Pick<ArchResult, 'fixFirst'>, src: EvidenceSource): { snippets: number } {
    let snippets = 0;
    for (const it of arch.fixFirst) {
        // the locations of rule, cycle and drift items are the objects of those results: copy before adding to them
        it.at = it.at.map((v) => ({ ...v }));
        if (it.kind === 'hotspot' && it.file !== undefined) hotspotEvidence(graph, it, src);
        else if (it.kind === 'coupling') couplingEvidence(graph, it, src);
        for (const loc of it.at.slice(0, SNIPPET_LOCATIONS)) {
            const lines = src.lines(graph.files[loc.from].id);
            const s = lines && snippetOf(lines, loc);
            if (s) { loc.snippet = s; snippets++; }
        }
    }
    return { snippets };
}
