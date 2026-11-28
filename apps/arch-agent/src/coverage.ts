/**
 * Review coverage: which production code the reviewers actually read.
 *
 * Every read_file / read_source call records its line range. A file's read share is the fraction of its lines read.
 * Coverage of a unit (a module, or a slice of a large module) is reported two ways:
 *   - lines: lines read / lines in scope;
 *   - weighted: sum(weight x read share) / sum(weight), where a file's weight is its structural importance
 *       weight = sqrt(LOC) x (1 + log2(1 + fan-in)) x (1 + hotspot)
 *     sqrt(LOC) so big files count more without dominating, fan-in = how many files depend on it, hotspot = depgraph's
 *     churn x complexity score (0..1). Reading the files the module is built around reaches the target first.
 * A unit is done when its weighted coverage reaches the target (default 0.4).
 */
import type { Analysis, FileRec } from './analysis.ts';

export function fileWeight(a: Analysis, f: FileRec): number {
    const fanIn = a.metric('fanIn', f.i) ?? 0, hotspot = a.metric('hotspot', f.i) ?? 0;
    return Math.sqrt(Math.max(1, f.loc)) * (1 + Math.log2(1 + fanIn)) * (1 + hotspot);
}

export class Coverage {
    /** path -> read line flags (index = line - 1). */
    private read = new Map<string, Uint8Array>();
    private totals = new Map<string, number>();

    constructor(private a: Analysis) {}

    record(path: string, start: number, end: number): void {
        const n = this.a.lineCount(path);
        if (n === undefined) return;
        let flags = this.read.get(path);
        if (!flags) { flags = new Uint8Array(n); this.read.set(path, flags); this.totals.set(path, n); }
        for (let i = Math.max(1, start); i <= Math.min(n, end); i++) flags[i - 1] = 1;
    }

    /** Fraction of the file's lines read (0..1). */
    share(path: string): number {
        const flags = this.read.get(path);
        if (!flags) return 0;
        let k = 0;
        for (const x of flags) k += x;
        return k / flags.length;
    }

    readPaths(): string[] { return [...this.read.keys()]; }

    /** Coverage of a set of files. */
    of(files: FileRec[]) {
        let w = 0, wr = 0, lines = 0, linesRead = 0, filesRead = 0, filesFull = 0;
        for (const f of files) {
            const weight = fileWeight(this.a, f), s = this.share(f.path), n = this.a.lineCount(f.path) ?? 0;
            w += weight; wr += weight * s; lines += n; linesRead += n * s;
            if (s > 0) filesRead++;
            if (s >= 0.9) filesFull++;
        }
        return {
            files: files.length, filesRead, filesFull, lines, linesRead: Math.round(linesRead),
            lineShare: lines ? +(linesRead / lines).toFixed(3) : 0, weighted: w ? +(wr / w).toFixed(3) : 0,
        };
    }

    /** The heaviest files of a set that are not yet read, with each one's share of the set's total weight. */
    nextToRead(files: FileRec[], limit: number) {
        const total = files.reduce((s, f) => s + fileWeight(this.a, f), 0) || 1;
        return files.map((f) => ({ f, w: fileWeight(this.a, f) / total, s: this.share(f.path) }))
            .filter((x) => x.s < 0.9).sort((x, y) => y.w * (1 - y.s) - x.w * (1 - x.s)).slice(0, limit);
    }
}
