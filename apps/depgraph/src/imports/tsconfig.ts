import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** Module-resolution settings that matter for mapping specifiers to files. Paths are repo-relative posix. */
export interface ResolveConfig {
    /** Directory non-relative specifiers are tried against, if `baseUrl` is set. */
    baseUrl?: string;
    /** Directory `paths` targets are relative to (baseUrl, else the directory of the config that declared `paths`). */
    pathsBase: string;
    paths: [pattern: string, targets: string[]][];
}

/** Parses JSON with comments and trailing commas (tsconfig flavour). */
export function parseJsonc(text: string): unknown {
    let out = '';
    let i = 0;
    while (i < text.length) {
        const ch = text[i];
        if (ch === '"') {
            let j = i + 1;
            while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
            out += text.slice(i, j + 1);
            i = j + 1;
        } else if (ch === '/' && text[i + 1] === '/') {
            while (i < text.length && text[i] !== '\n') i++;
        } else if (ch === '/' && text[i + 1] === '*') {
            const end = text.indexOf('*/', i + 2);
            i = end < 0 ? text.length : end + 2;
        } else {
            out += ch;
            i++;
        }
    }
    return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

/**
 * Finds the tsconfig.json/jsconfig.json nearest to each source directory (up to the repo root) and resolves
 * its `baseUrl` and `paths`, following `extends` chains.
 */
export class TsConfigs {
    private readonly byDir = new Map<string, ResolveConfig | null>();
    private readonly byFile = new Map<string, RawOptions | null>();

    constructor(private readonly repoRoot: string) {}

    /** Config that applies to the repo-relative file `id`, or null when none exists. */
    forFile(id: string): ResolveConfig | null {
        return this.forDir(path.posix.dirname(id));
    }

    private forDir(dir: string): ResolveConfig | null {
        const cached = this.byDir.get(dir);
        if (cached !== undefined) return cached;
        let result: ResolveConfig | null = null;
        for (const name of ['tsconfig.json', 'jsconfig.json']) {
            const file = dir === '.' ? name : `${dir}/${name}`;
            if (existsSync(path.join(this.repoRoot, file))) {
                const raw = this.load(file, 0);
                if (raw) result = { baseUrl: raw.baseUrl, pathsBase: raw.pathsBase ?? raw.baseUrl ?? dir, paths: raw.paths ?? [] };
                else result = { pathsBase: dir, paths: [] };
                break;
            }
        }
        if (!result && dir !== '.' && dir !== '') result = this.forDir(path.posix.dirname(dir));
        this.byDir.set(dir, result);
        return result;
    }

    /** Effective baseUrl/paths of one config file, with `extends` applied (child options win). */
    private load(file: string, depth: number): RawOptions | null {
        if (this.byFile.has(file)) return this.byFile.get(file)!;
        if (depth > 10) return null;
        let json: { extends?: string | string[]; compilerOptions?: { baseUrl?: string; paths?: Record<string, string[]> } };
        try {
            json = parseJsonc(readFileSync(path.join(this.repoRoot, file), 'utf8')) as typeof json;
        } catch {
            this.byFile.set(file, null);
            return null;
        }
        const dir = path.posix.dirname(file);
        let opts: RawOptions = {};
        const parents = json.extends === undefined ? [] : Array.isArray(json.extends) ? json.extends : [json.extends];
        for (const ext of parents) {
            const parentFile = this.findExtends(dir, ext);
            const parent = parentFile ? this.load(parentFile, depth + 1) : null;
            if (parent) opts = { ...opts, ...defined(parent) };
        }
        const co = json.compilerOptions ?? {};
        if (typeof co.baseUrl === 'string') opts.baseUrl = path.posix.normalize(path.posix.join(dir, co.baseUrl));
        if (co.paths && typeof co.paths === 'object') {
            opts.paths = Object.entries(co.paths).filter(([, t]) => Array.isArray(t)) as [string, string[]][];
            opts.pathsBase = opts.baseUrl ?? dir;
        }
        this.byFile.set(file, opts);
        return opts;
    }

    /** Repo-relative path of an `extends` target, or undefined when it is outside the repo or missing. */
    private findExtends(dir: string, ext: string): string | undefined {
        const candidates: string[] = [];
        if (ext.startsWith('.') || ext.startsWith('/')) {
            const p = path.posix.normalize(path.posix.join(dir, ext));
            candidates.push(p, `${p}.json`);
        } else {
            // Package reference: look in node_modules up the directory chain.
            for (let d = dir; ; d = path.posix.dirname(d)) {
                const base = d === '.' ? `node_modules/${ext}` : `${d}/node_modules/${ext}`;
                candidates.push(base, `${base}.json`, `${base}/tsconfig.json`);
                if (d === '.' || d === '') break;
            }
        }
        return candidates.find((c) => !c.startsWith('..') && existsSync(path.join(this.repoRoot, c)) && c.endsWith('.json'));
    }
}

interface RawOptions {
    baseUrl?: string;
    pathsBase?: string;
    paths?: [string, string[]][];
}

function defined(o: RawOptions): RawOptions {
    return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}
