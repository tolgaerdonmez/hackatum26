/**
 * Git history metrics: churn (revisions and changed lines), ownership (authors, main author share) and change coupling
 * between files of different groups that have no static dependency.
 *
 * The window ends at the HEAD commit's committer date (not the wall clock), so reruns on the same commit give the
 * same numbers. Paths are matched as they are at HEAD. A rename (git's `-M`, 50% similarity) is credited to the new path
 * with only the lines edited in the move, so moving a file does not count all its lines as churn; the history of the
 * old path is not followed. Merge commits are left out.
 * Changed lines per file are also split into one bucket per month of the window (`churnSeries`), by committer date,
 * the date git's `--since`/`--until` select the window by.
 */
import { execFileSync } from 'node:child_process';
import type { Graph } from '../types.js';
import type { CouplingPair, HistoryMeta } from './types.js';

export interface Commit {
    /** Present when the log was read with subjects (readHistory with detail). */
    hash?: string;
    subject?: string;
    author: string;
    /** Committer date, unix seconds (what `--since`/`--until` filter on). */
    time: number;
    /** `created`: the commit created the file (`create mode` in `--summary`; a rename is not a creation). */
    files: { path: string; added: number; deleted: number; created?: boolean }[];
}

/** The new path of a numstat rename entry (`a/{old => new}/c` or `old => new`); other paths unchanged. */
export function renamedPath(path: string): string {
    const brace = /\{(.*?) => (.*?)\}/.exec(path);
    if (brace) return (path.slice(0, brace.index) + brace[2] + path.slice(brace.index + brace[0].length)).replace(/\/\/+/g, '/');
    const i = path.indexOf(' => ');
    return i < 0 ? path : path.slice(i + 4);
}

/** Parses `git log -M --numstat --summary --format=%x01%ct%x09%aE`, or `--format=%x01%H%x09%ct%x09%aE%x09%s` (with hash and subject). */
export function parseLog(text: string): Commit[] {
    const commits: Commit[] = [];
    for (const chunk of text.split('\x01')) {
        if (!chunk.trim()) continue;
        const lines = chunk.split('\n');
        const head = lines[0].split('\t');
        const detail = /^[0-9a-f]{40}$/.test(head[0]);
        const [hash, time, author, ...subject] = detail ? head : [undefined, ...head];
        const files: Commit['files'] = [];
        for (const l of lines.slice(1)) {
            if (!l) continue;
            const [a, d, ...p] = l.split('\t');
            if (!p.length) {
                const made = /^ create mode \d+ (.+)$/.exec(l);
                const f = made && files.find((x) => x.path === made[1]);
                if (f) f.created = true;
                continue;
            }
            files.push({ path: renamedPath(p.join('\t')), added: a === '-' ? 0 : +a, deleted: d === '-' ? 0 : +d });
        }
        commits.push({ ...(detail ? { hash, subject: subject.join('\t') } : {}), author: (author ?? '').toLowerCase(), time: +(time ?? 0), files });
    }
    return commits;
}

export interface HistoryOptions {
    months: number;
    maxCommitFiles?: number;
    minShared?: number;
    minDegree?: number;
    /** Start times (unix seconds, oldest first) of the window's time buckets for `churnSeries`; none by default. */
    starts?: number[];
}

/** HistoryMeta as read from git, before the metrics add their counts and settings. */
export type WindowMeta = Omit<HistoryMeta, 'commits' | 'authors' | 'maxCommitFiles' | 'minShared' | 'minDegree' | 'buckets' | 'newFileWeight'>;

/** Bucket i starts `months - i` calendar months before `until` (unix seconds); bucket 0 starts at the window's `since`. */
export function bucketStarts(until: number, months: number): number[] {
    return Array.from({ length: months }, (_, i) => {
        const d = new Date(until * 1000);
        d.setUTCMonth(d.getUTCMonth() - (months - i));
        return Math.floor(d.getTime() / 1000);
    });
}

export interface HistoryMetrics {
    meta: HistoryMeta;
    revisions: number[];
    churn: number[];
    added: number[];
    deleted: number[];
    /** Lines added by the commits that created the file in the window (0 for a file older than the window). */
    created: number[];
    /** churn with the creation lines weighted by `NEW_FILE_WEIGHT`: churn - (1 - weight) x created, rounded. */
    churnScore: number[];
    /** Changed lines per bucket of `meta.buckets` (sums to churn), null for files without changes in the window. */
    churnSeries: (number[] | null)[];
    authors: number[];
    mainShare: number[];
    coupling: CouplingPair[];
}

/**
 * Weight of the lines a file is created with in `churnScore`. A new file is written once, not reworked: counted in
 * full it outranks the files that keep changing. Its later edits count in full.
 */
export const NEW_FILE_WEIGHT = 0.25;

/** Files left out of change coupling: translations, generated code. Tests and non-code files are left out by `eligible`. */
export const COUPLING_SKIP = /(^|\/)(i18n|l10n|locales?|generated|gen)\//i;

export function historyMetrics(
    graph: Graph,
    commits: Commit[],
    meta: WindowMeta,
    eligible: boolean[],
    fileGroup: number[],
    opts: HistoryOptions,
): HistoryMetrics {
    const maxCommitFiles = opts.maxCommitFiles ?? 50, minShared = opts.minShared ?? 5, minDegree = opts.minDegree ?? 0.3;
    const n = graph.files.length;
    const index = new Map<string, number>(graph.files.map((f, i) => [f.id, i]));
    const revisions = new Array<number>(n).fill(0), churn = new Array<number>(n).fill(0);
    const added = new Array<number>(n).fill(0), deleted = new Array<number>(n).fill(0), created = new Array<number>(n).fill(0);
    const starts = opts.starts ?? [];
    const churnSeries: (number[] | null)[] = new Array<number[] | null>(n).fill(null);
    const byAuthor: Map<string, number>[] = Array.from({ length: n }, () => new Map());
    const allAuthors = new Set<string>();
    const shared = new Map<number, number>();
    for (const c of commits) {
        allAuthors.add(c.author);
        const touched: number[] = [];
        // the last bucket starting at or before the commit; clamped, so every commit of the window lands in one
        let b = 0;
        while (b + 1 < starts.length && starts[b + 1] <= c.time) b++;
        for (const f of c.files) {
            const i = index.get(f.path);
            if (i === undefined) continue;
            revisions[i]++;
            churn[i] += f.added + f.deleted;
            added[i] += f.added;
            deleted[i] += f.deleted;
            if (f.created) created[i] += f.added;
            if (starts.length && f.added + f.deleted) (churnSeries[i] ??= new Array<number>(starts.length).fill(0))[b] += f.added + f.deleted;
            byAuthor[i].set(c.author, (byAuthor[i].get(c.author) ?? 0) + 1);
            if (eligible[i] && !COUPLING_SKIP.test(f.path)) touched.push(i);
        }
        if (touched.length < 2 || touched.length > maxCommitFiles) continue;
        const t = [...new Set(touched)].sort((a, b) => a - b);
        for (let x = 0; x < t.length; x++) for (let y = x + 1; y < t.length; y++) {
            const k = t[x] * n + t[y];
            shared.set(k, (shared.get(k) ?? 0) + 1);
        }
    }
    const authors = byAuthor.map((m) => m.size);
    const mainShare = byAuthor.map((m, i) => (revisions[i] ? Math.round((Math.max(0, ...m.values()) / revisions[i]) * 1000) / 1000 : 0));

    // static dependencies in either direction, any edge kind
    const linked = new Set<number>();
    for (const e of graph.edges) {
        const a = index.get(e.from), b = index.get(e.to);
        if (a === undefined || b === undefined) continue;
        linked.add(Math.min(a, b) * n + Math.max(a, b));
    }
    const coupling: CouplingPair[] = [];
    for (const [k, s] of shared) {
        if (s < minShared) continue;
        const a = Math.floor(k / n), b = k % n;
        const degree = s / ((revisions[a] + revisions[b]) / 2);
        if (degree < minDegree) continue;
        if (fileGroup[a] === fileGroup[b] && fileGroup[a] >= 0) continue;
        if (linked.has(k)) continue;
        coupling.push({ a, b, shared: s, degree: Math.round(degree * 1000) / 1000 });
    }
    coupling.sort((x, y) => y.shared - x.shared || y.degree - x.degree || x.a - y.a || x.b - y.b);
    return {
        meta: {
            ...meta, buckets: starts.map((t) => new Date(t * 1000).toISOString().slice(0, 10)),
            commits: commits.length, authors: allAuthors.size, maxCommitFiles, minShared, minDegree, newFileWeight: NEW_FILE_WEIGHT,
        },
        revisions, churn, added, deleted, created, churnScore: churn.map((c, i) => Math.round(c - (1 - NEW_FILE_WEIGHT) * created[i])), churnSeries, authors, mainShare, coupling,
    };
}

/** Reads the history window from git. Returns null when the checkout is not a git repository. */
export function readHistory(repoRoot: string, months: number, detail = false): { commits: Commit[]; meta: WindowMeta; starts: number[] } | null {
    const git = (args: string[]): string => execFileSync('git', ['-C', repoRoot, ...args], { maxBuffer: 1 << 30 }).toString();
    let headTime: number;
    try { headTime = +git(['log', '-1', '--format=%ct', 'HEAD']).trim(); } catch { return null; }
    const until = new Date(headTime * 1000);
    const starts = bucketStarts(headTime, months);
    const since = starts[0];
    const sinceDate = new Date(since * 1000);
    const text = git(['log', 'HEAD', `--since=@${since}`, `--until=@${headTime}`, '--no-merges', '-M50%', '-l20000', '--numstat', '--summary', detail ? '--format=%x01%H%x09%ct%x09%aE%x09%s' : '--format=%x01%ct%x09%aE']);
    let truncated = false;
    try {
        if (git(['rev-parse', '--is-shallow-repository']).trim() === 'true') {
            const oldest = git(['log', '--format=%ct', '--reverse', 'HEAD']).split('\n')[0];
            truncated = +oldest > since;
        }
    } catch { /* old git: assume complete */ }
    return {
        commits: parseLog(text),
        meta: { months, since: sinceDate.toISOString().slice(0, 10), until: until.toISOString().slice(0, 10), truncated },
        starts,
    };
}
