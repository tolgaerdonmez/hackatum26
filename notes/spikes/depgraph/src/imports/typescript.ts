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
const EXTS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte'];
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
        if (p.startsWith('../') || p === '..') return undefined;
        if (fileIds.has(p)) return p;
        const ext = path.posix.extname(p);
        for (const alt of JS_TO_TS[ext] ?? []) {
            const q = p.slice(0, -ext.length) + alt;
            if (fileIds.has(q)) return q;
        }
        for (const e of EXTS) if (fileIds.has(p + e)) return p + e;
        for (const e of EXTS) if (fileIds.has(`${p}/index${e}`)) return `${p}/index${e}`;
        return undefined;
    };

    const workspace = new WorkspacePackages(repoRoot, fileIds, tryFile);

    /** Resolves a specifier; `external` tells unresolved npm-style specifiers apart from broken internal ones. */
    const resolve = (from: string, spec: string, cfg: ResolveConfig | null): { to?: string; external: boolean } => {
        if (spec.startsWith('./') || spec.startsWith('../') || spec === '.' || spec === '..') {
            return { to: tryFile(path.posix.normalize(path.posix.join(path.posix.dirname(from), spec))), external: false };
        }
        if (spec.startsWith('/')) return { to: tryFile(path.posix.normalize(spec.slice(1))), external: false };
        if (cfg) {
            const mapped = matchPaths(spec, cfg.paths);
            if (mapped) {
                for (const t of mapped) {
                    const hit = tryFile(path.posix.normalize(path.posix.join(cfg.pathsBase, t)));
                    if (hit) return { to: hit, external: false };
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
        return ws ? { to: ws.to, external: false } : { external: true };
    };

    for (const f of files) {
        const text = readRepoFile(repoRoot, f.id);
        if (text === undefined) {
            out.fail(f.id, 'unreadable');
            continue;
        }
        const ext = path.posix.extname(f.id);
        const lang = ext === '.ts' || ext === '.mts' || ext === '.cts' ? TS.typescript : TS.tsx;
        let tree: Parser.Tree;
        try {
            tree = parseText(lang === TS.typescript ? ts : tsx, text);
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
                const { to, external } = resolve(f.id, spec, cfg);
                if (to) out.edge({ from: f.id, to, kind: 'import', line, spec });
                else out.miss({ from: f.id, spec, line, external });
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
 * sources. Tries the package's source-ish entry fields, then `<pkg>/<sub>`, `src/<sub>`, `src/lib/<sub>`, `lib/<sub>`,
 * each also with `public-api`/`public_api` (Angular library convention) or `index`.
 */
class WorkspacePackages {
    private packages?: { name: string; dir: string; entries: string[] }[];

    constructor(
        private readonly repoRoot: string,
        private readonly fileIds: Set<string>,
        private readonly tryFile: (p: string) => string | undefined,
    ) {}

    /** Undefined when `spec` names no workspace package; `{ to: undefined }` when it does but nothing matched. */
    resolve(spec: string): { to?: string } | undefined {
        const pkg = this.list().find((p) => spec === p.name || spec.startsWith(`${p.name}/`));
        if (!pkg) return undefined;
        const sub = spec.slice(pkg.name.length + 1);
        const join = (...parts: string[]) => path.posix.normalize(parts.filter(Boolean).join('/'));
        const bases = sub
            ? [join(pkg.dir, sub), join(pkg.dir, 'src', sub), join(pkg.dir, 'src/lib', sub), join(pkg.dir, 'lib', sub)]
            : [...pkg.entries, join(pkg.dir, 'src'), join(pkg.dir, 'src/lib'), pkg.dir];
        for (const b of bases) {
            const hit = this.tryFile(b) ?? this.tryFile(`${b}/public-api`) ?? this.tryFile(`${b}/public_api`);
            if (hit) return { to: hit };
        }
        return { to: undefined };
    }

    private list(): { name: string; dir: string; entries: string[] }[] {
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
                this.packages.push({ name: json.name, dir: dir === '.' ? '' : dir, entries });
            } catch {
                /* unreadable package.json: not a workspace package */
            }
        }
        // Longest name first so `@a/b-c` is not shadowed by `@a/b`.
        this.packages.sort((a, b) => b.name.length - a.name.length || (a.name < b.name ? -1 : 1));
        return this.packages;
    }
}
