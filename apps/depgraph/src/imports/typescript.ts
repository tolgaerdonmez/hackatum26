import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import Parser from 'tree-sitter';
import TS from 'tree-sitter-typescript';
import type { FileNode } from '../types.js';
import { Collector, parseText, readRepoFile, stringValue } from './common.js';
import { tsHttpCalls, type ClientCall } from './http.js';
import { TsConfigs, type ResolveConfig } from './tsconfig.js';

const MODULE_QUERY = `
(import_statement source: (string) @src) @stmt
(export_statement source: (string) @src) @stmt
(import_require_clause source: (string) @src) @stmt
(call_expression function: (import) arguments: (arguments . [(string) (template_string)] @src)) @stmt
(call_expression function: (identifier) @fn arguments: (arguments . [(string) (template_string)] @src) (#eq? @fn "require")) @stmt
(pair key: (property_identifier) @key value: [(string) @tpl (array (string) @tpl)])
`;
// Filtered in JS: node tree-sitter 0.21.1's `#any-of?` keeps its values in an undeclared (global) variable, so
// every query compiled later overwrites the values of earlier ones.
const TEMPLATE_KEYS = new Set(['templateUrl', 'styleUrl', 'styleUrls']);

/** Extensions tried, in order, for an extensionless specifier. */
const EXTS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte', '.astro'];
/** Single-file component formats whose script blocks (and Astro frontmatter) are parsed as TypeScript. */
const SFC_EXT = new Set(['.astro', '.vue', '.svelte']);
/** `./foo.js` in TS sources usually means `./foo.ts`. */
const JS_TO_TS: Record<string, string[]> = { '.js': ['.ts', '.tsx'], '.jsx': ['.tsx'], '.mjs': ['.mts'], '.cjs': ['.cts'] };

export function extractTs(repoRoot: string, files: FileNode[], fileIds: Set<string>, out: Collector): ClientCall[] {
    const ts = new Parser();
    ts.setLanguage(TS.typescript);
    const tsx = new Parser();
    tsx.setLanguage(TS.tsx);
    const queries = new Map<unknown, Parser.Query>([
        [TS.typescript, new Parser.Query(TS.typescript, MODULE_QUERY)],
        [TS.tsx, new Parser.Query(TS.tsx, MODULE_QUERY)],
    ]);
    const configs = new TsConfigs(repoRoot);
    const calls: ClientCall[] = [];

    const tryFile = (p: string): string | undefined => {
        p = p.replace(/\/+$/, ''); // `./` and `../dir/` name a directory: try its index file
        if (p.startsWith('../') || p === '..') return undefined;
        if (p === '' || p === '.') p = '';
        if (p && fileIds.has(p)) return p;
        const ext = path.posix.extname(p);
        for (const alt of JS_TO_TS[ext] ?? []) {
            const q = p.slice(0, -ext.length) + alt;
            if (fileIds.has(q)) return q;
        }
        if (p) for (const e of EXTS) if (fileIds.has(p + e)) return p + e;
        const dir = p ? `${p}/` : '';
        for (const e of EXTS) if (fileIds.has(`${dir}index${e}`)) return `${dir}index${e}`;
        return undefined;
    };
    /** A repo file that is no source file of the scan (`./data.json`, `./style.svg`): an asset import, not a broken one. */
    const isAsset = (p: string): boolean => {
        const n = path.posix.normalize(p);
        return !n.startsWith('..') && path.posix.extname(n) !== '' && !EXTS.includes(path.posix.extname(n)) && existsSync(path.join(repoRoot, n));
    };

    const workspace = new WorkspacePackages(repoRoot, fileIds, tryFile);

    /**
     * Resolves a specifier; `external` tells unresolved npm-style specifiers apart from broken internal ones, `asset`
     * marks imports of repo files that are no source files (JSON, Markdown, images), which are neither.
     */
    const resolve = (from: string, rawSpec: string, cfg: ResolveConfig | null): { to?: string; external: boolean; asset?: boolean } => {
        // Bundler query and fragment suffixes (`./x.md?raw`, `./icon.svg?url`) select a loader, not a file.
        const spec = rawSpec.startsWith('#') ? rawSpec : rawSpec.replace(/[?#].*$/, '');
        const local = (p: string): { to?: string; external: boolean; asset?: boolean } => {
            const to = tryFile(p);
            return to ? { to, external: false } : isAsset(p) ? { external: false, asset: true } : { external: false };
        };
        if (spec.startsWith('./') || spec.startsWith('../') || spec === '.' || spec === '..') {
            return local(path.posix.normalize(path.posix.join(path.posix.dirname(from), spec)));
        }
        if (spec.startsWith('/')) {
            // Root-relative: the repository root, else the importing file's package (Vite and other dev servers
            // serve `/src/x.ts` from the package directory).
            const fromRoot = local(path.posix.normalize(spec.slice(1)));
            if (fromRoot.to || fromRoot.asset) return fromRoot;
            const pkg = workspace.packageDirOf(from);
            return pkg ? local(path.posix.normalize(`${pkg}${spec}`)) : fromRoot;
        }
        if (cfg) {
            const mapped = matchPaths(spec, cfg.paths);
            if (mapped) {
                for (const t of mapped) {
                    const p = path.posix.normalize(path.posix.join(cfg.pathsBase, t));
                    const hit = local(p);
                    if (hit.to || hit.asset) return hit;
                }
                // Aliases often point at a workspace package's build output; map to its sources instead.
                return { to: workspace.resolve(spec)?.to, external: false };
            }
            if (cfg.baseUrl !== undefined) {
                const hit = tryFile(path.posix.normalize(path.posix.join(cfg.baseUrl, spec)));
                if (hit) return { to: hit, external: false };
            }
        }
        const ws = workspace.resolve(spec);
        return ws ? { to: ws.to, external: false, asset: ws.asset } : { external: true };
    };

    for (const f of files) {
        const text = readRepoFile(repoRoot, f.id);
        if (text === undefined) {
            out.fail(f.id, 'unreadable');
            continue;
        }
        const ext = path.posix.extname(f.id);
        const lang = ext === '.ts' || ext === '.mts' || ext === '.cts' || SFC_EXT.has(ext) ? TS.typescript : TS.tsx;
        let tree: Parser.Tree;
        try {
            tree = parseText(lang === TS.typescript ? ts : tsx, SFC_EXT.has(ext) ? scriptRegions(text) : text);
        } catch (e) {
            out.fail(f.id, `parse error: ${(e as Error).message}`);
            continue;
        }
        if (tree.rootNode.hasError) out.withErrors.push(f.id);
        const cfg = configs.forFile(f.id);
        for (const m of queries.get(lang)!.matches(tree.rootNode)) {
            const src = m.captures.find((c) => c.name === 'src')?.node;
            if (src) {
                const spec = stringValue(src);
                if (spec === undefined || spec === '') continue;
                const stmt = m.captures.find((c) => c.name === 'stmt')!.node;
                const line = stmt.startPosition.row + 1;
                const { to, external, asset } = resolve(f.id, spec, cfg);
                if (to) out.edge({ from: f.id, to, kind: 'import', line, spec });
                else if (!asset) out.miss({ from: f.id, spec, line, external });
                continue;
            }
            const key = m.captures.find((c) => c.name === 'key')?.node;
            if (!key || !TEMPLATE_KEYS.has(key.text) || !insideDecorator(key)) continue;
            for (const c of m.captures) {
                if (c.name !== 'tpl') continue;
                const spec = stringValue(c.node);
                if (!spec) continue;
                const line = c.node.startPosition.row + 1;
                // Angular resolves these relative to the component file; fall back to the alias rules.
                const rel = spec.startsWith('.') || spec.startsWith('/') ? spec : `./${spec}`;
                let to = resolve(f.id, rel, cfg).to;
                if (!to) to = resolve(f.id, spec, cfg).to;
                if (to) out.edge({ from: f.id, to, kind: 'template', line, spec });
                else out.miss({ from: f.id, spec, line, external: false });
            }
        }
        calls.push(...tsHttpCalls(f.id, tree.rootNode, lang === TS.tsx));
    }
    return calls;
}

/**
 * The script parts of a single-file component (Astro, Vue, Svelte) as TypeScript source: the Astro frontmatter (between
 * the leading `---` fences) and the contents of every `<script>` element. Everything else becomes spaces, newlines are
 * kept, so line numbers stay those of the original file.
 */
export function scriptRegions(text: string): string {
    const keep: [number, number][] = [];
    const front = /^\uFEFF?\s*---[ \t]*\r?\n/.exec(text);
    if (front) {
        const m = /^---[ \t]*\r?$/m.exec(text.slice(front[0].length));
        if (m) keep.push([front[0].length, front[0].length + m.index]);
    }
    const script = /<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi;
    for (let m = script.exec(text); m; m = script.exec(text)) {
        const start = m.index + m[0].indexOf('>') + 1;
        keep.push([start, start + m[1].length]);
    }
    let out = '';
    let at = 0;
    const blank = (s: string) => s.replace(/[^\n]/g, ' ');
    for (const [a, b] of keep.sort((x, y) => x[0] - y[0])) {
        if (a < at) continue;
        out += blank(text.slice(at, a)) + text.slice(a, b);
        at = b;
    }
    return out + blank(text.slice(at));
}

/**
 * Targets of a package.json `exports` field for the subpath `sub` (`.` or `./x`), most preferred first, relative to the
 * package directory. Follows Node's rules where they matter for finding source files: an exact key wins, then the
 * `*` pattern with the longest prefix, then a legacy trailing-slash folder key; conditions are tried in object order
 * (every string leaf is a candidate, the caller keeps the first that exists); `null` excludes a subpath.
 */
export function exportTargets(exports: unknown, sub: string): string[] {
    if (exports === null || exports === undefined) return [];
    const isMap = typeof exports === 'object' && !Array.isArray(exports) && Object.keys(exports as object).some((k) => k.startsWith('.'));
    const map = (isMap ? exports : { '.': exports }) as Record<string, unknown>;
    let value: unknown;
    let star: string | undefined;
    if (Object.prototype.hasOwnProperty.call(map, sub)) value = map[sub];
    else {
        let bestLen = -1;
        for (const [key, v] of Object.entries(map)) {
            const i = key.indexOf('*');
            if (i >= 0) {
                const prefix = key.slice(0, i), suffix = key.slice(i + 1);
                if (sub.length >= prefix.length + suffix.length && sub.startsWith(prefix) && sub.endsWith(suffix) && prefix.length > bestLen) {
                    bestLen = prefix.length;
                    value = v;
                    star = sub.slice(prefix.length, sub.length - suffix.length);
                }
            } else if (key.endsWith('/') && sub.startsWith(key) && key.length > bestLen) {
                // legacy folder mapping: `"./utils/": "./src/utils/"`
                bestLen = key.length;
                star = undefined;
                const leaves: string[] = [];
                collectLeaves(v, leaves);
                value = leaves.map((l) => (l.endsWith('/') ? l + sub.slice(key.length) : l));
            }
        }
    }
    const leaves: string[] = [];
    collectLeaves(value, leaves);
    return leaves.map((l) => (star === undefined ? l : l.split('*').join(star)));
}

function collectLeaves(v: unknown, out: string[]): void {
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) for (const x of v) collectLeaves(x, out);
    else if (v && typeof v === 'object') for (const x of Object.values(v)) collectLeaves(x, out);
}

function insideDecorator(node: Parser.SyntaxNode): boolean {
    for (let n: Parser.SyntaxNode | null = node.parent, i = 0; n && i < 6; n = n.parent, i++) if (n.type === 'decorator') return true;
    return false;
}

/** TypeScript `paths` matching: an exact pattern wins, then the wildcard pattern with the longest prefix. */
function matchPaths(spec: string, paths: [string, string[]][]): string[] | undefined {
    let best: { prefixLen: number; targets: string[] } | undefined;
    for (const [pattern, targets] of paths) {
        const star = pattern.indexOf('*');
        if (star < 0) {
            if (pattern === spec) return targets;
            continue;
        }
        const prefix = pattern.slice(0, star);
        const suffix = pattern.slice(star + 1);
        if (spec.length < prefix.length + suffix.length || !spec.startsWith(prefix) || !spec.endsWith(suffix)) continue;
        if (best && best.prefixLen >= prefix.length) continue;
        const middle = spec.slice(prefix.length, spec.length - suffix.length);
        best = { prefixLen: prefix.length, targets: targets.map((t) => t.replace('*', middle)) };
    }
    return best?.targets;
}

/**
 * Packages of a monorepo (directories with a package.json `name`), so `@scope/pkg/sub` resolves to the package's
 * sources. Tries the package's `exports` map first (declaration targets `x.d.ts` map to `x.ts`), then its source-ish
 * entry fields, then `<pkg>/<sub>`, `src/<sub>`, `src/lib/<sub>`, `lib/<sub>`, each also with `public-api`/`public_api`
 * (Angular library convention) or `index`.
 */
class WorkspacePackages {
    private packages?: { name: string; dir: string; entries: string[]; exports?: unknown }[];

    constructor(
        private readonly repoRoot: string,
        private readonly fileIds: Set<string>,
        private readonly tryFile: (p: string) => string | undefined,
    ) {}

    /**
     * Undefined when `spec` names no workspace package; `{ to: undefined }` when it does but nothing matched;
     * `asset` when an `exports` target is a repo file that is no source file (a stylesheet or Markdown export).
     */
    resolve(spec: string): { to?: string; asset?: boolean } | undefined {
        const pkg = this.list().find((p) => spec === p.name || spec.startsWith(`${p.name}/`));
        if (!pkg) return undefined;
        const sub = spec.slice(pkg.name.length + 1);
        const join = (...parts: string[]) => path.posix.normalize(parts.filter(Boolean).join('/'));
        if (pkg.exports !== undefined) {
            for (const t of exportTargets(pkg.exports, sub ? `./${sub}` : '.')) {
                const p = join(pkg.dir, t.replace(/\.d\.([cm]?ts)$/, '.$1'));
                const hit = this.tryFile(p) ?? this.tryFile(p.replace(/\.[cm]?[jt]sx?$/, ''));
                if (hit) return { to: hit };
                if (path.posix.extname(p) && !p.startsWith('..') && existsSync(path.join(this.repoRoot, p)) && !/\.[cm]?[jt]sx?$/.test(p)) return { asset: true };
            }
        }
        const bases = sub
            ? [join(pkg.dir, sub), join(pkg.dir, 'src', sub), join(pkg.dir, 'src/lib', sub), join(pkg.dir, 'lib', sub)]
            : [...pkg.entries, join(pkg.dir, 'src'), join(pkg.dir, 'src/lib'), pkg.dir];
        for (const b of bases) {
            const hit = this.tryFile(b) ?? this.tryFile(`${b}/public-api`) ?? this.tryFile(`${b}/public_api`);
            if (hit) return { to: hit };
        }
        return { to: undefined };
    }

    /** Directory of the nearest package (a package.json with a `name`) holding `file`, or undefined. */
    packageDirOf(file: string): string | undefined {
        const dirs = new Set(this.list().map((p) => p.dir).filter(Boolean));
        for (let d = path.posix.dirname(file); d !== '.' && d !== ''; d = path.posix.dirname(d)) if (dirs.has(d)) return d;
        return undefined;
    }

    private list(): { name: string; dir: string; entries: string[]; exports?: unknown }[] {
        if (this.packages) return this.packages;
        const dirs = new Set<string>(['.']);
        for (const id of this.fileIds) for (let d = path.posix.dirname(id); d !== '.' && !dirs.has(d); d = path.posix.dirname(d)) dirs.add(d);
        this.packages = [];
        for (const dir of [...dirs].sort()) {
            const file = path.join(this.repoRoot, dir, 'package.json');
            if (!existsSync(file)) continue;
            try {
                const json = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
                if (typeof json.name !== 'string' || !json.name) continue;
                const entries = ['source', 'types', 'typings', 'module', 'main']
                    .map((k) => json[k])
                    .filter((v): v is string => typeof v === 'string')
                    .map((v) => path.posix.normalize(path.posix.join(dir, v)).replace(/\.(d\.ts|[cm]?[jt]sx?)$/, ''));
                this.packages.push({ name: json.name, dir: dir === '.' ? '' : dir, entries, ...(json.exports !== undefined ? { exports: json.exports } : {}) });
            } catch {
                /* unreadable package.json: not a workspace package */
            }
        }
        // Longest name first so `@a/b-c` is not shadowed by `@a/b`.
        this.packages.sort((a, b) => b.name.length - a.name.length || (a.name < b.name ? -1 : 1));
        return this.packages;
    }
}
