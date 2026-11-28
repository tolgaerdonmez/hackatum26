import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { FileNode } from '../types.js';
import { Collector, readRepoFile } from './common.js';

/**
 * Dart directives: `import`, `export` (also with `if (dart.library.x) 'other.dart'` configurations, each
 * alternative an edge), `part` and `part of`. Directives precede every declaration, so the scan reads the
 * file's leading statements only (comments removed, `library` and annotations skipped) and stops at the first
 * declaration; a string in the code that looks like a directive is never read.
 *
 * Resolution: `package:<name>/<path>` resolves to `<package dir>/lib/<path>` when a tracked `pubspec.yaml`
 * in the repository declares `name: <name>`; other packages and `dart:` libraries are external. A relative URI
 * resolves against the importing file's directory.
 * A part and its library are one library: `part 'x.dart'` is an edge from the library to the part, and
 * `part of 'lib.dart'` (or `part of lib.name;`) adds the same edge from the library's side when the library does
 * not list the part, so a part never forms a two-file cycle with its library. Parts declare no imports of their own;
 * what a part uses comes in through its library's imports.
 */

export interface DartDirective {
    kind: 'import' | 'export' | 'part' | 'part-of';
    /** URIs of the directive: the main one, then the configuration alternatives. For `part of name;` the dotted library name. */
    uris: string[];
    /** True for `part of a.b.c;` (a library name, not a URI). */
    byName?: boolean;
    line: number;
}

/** Removes line comments and (nested) block comments, keeping strings and line breaks, so line numbers stay. */
export function stripDartComments(text: string): string {
    let out = '', i = 0;
    const n = text.length;
    while (i < n) {
        const c = text[i];
        if (c === '/' && text[i + 1] === '/') { while (i < n && text[i] !== '\n') i++; continue; }
        if (c === '/' && text[i + 1] === '*') {
            let depth = 1; i += 2;
            while (i < n && depth) {
                if (text[i] === '/' && text[i + 1] === '*') { depth++; i += 2; continue; }
                if (text[i] === '*' && text[i + 1] === '/') { depth--; i += 2; continue; }
                if (text[i] === '\n') out += '\n';
                i++;
            }
            out += ' ';
            continue;
        }
        if (c === '"' || c === "'") {
            const triple = text.startsWith(c.repeat(3), i);
            const q = triple ? c.repeat(3) : c;
            const raw = i > 0 && text[i - 1] === 'r';
            const s = i;
            i += q.length;
            while (i < n && !text.startsWith(q, i)) { if (text[i] === '\\' && !raw) i++; if (!triple && text[i] === '\n') break; i++; }
            i += q.length;
            out += text.slice(s, i);
            continue;
        }
        out += c;
        i++;
    }
    return out;
}

const STRING = /^r?(?:'''([\s\S]*?)'''|"""([\s\S]*?)"""|'([^'\n]*)'|"([^"\n]*)")/;

/** The directives at the top of a Dart file, in source order. */
export function parseDartDirectives(text: string): DartDirective[] {
    const src = stripDartComments(text);
    const out: DartDirective[] = [];
    let i = 0;
    const lineAt = (k: number) => src.slice(0, k).split('\n').length;
    const skipWs = () => { while (i < src.length && /\s/.test(src[i])) i++; };
    const str = (): string | undefined => {
        const m = STRING.exec(src.slice(i, i + 4096));
        if (!m) return undefined;
        i += m[0].length;
        return m[1] ?? m[2] ?? m[3] ?? m[4];
    };
    while (i < src.length) {
        skipWs();
        if (src.startsWith('#!', i)) { while (i < src.length && src[i] !== '\n') i++; continue; }
        if (src[i] === '@') {
            // Library-level annotation: @name, @a.b, optionally with a balanced argument list.
            const m = /^@[A-Za-z_$][\w$.]*/.exec(src.slice(i, i + 256));
            if (!m) break;
            i += m[0].length;
            skipWs();
            if (src[i] === '(') { let d = 0; do { if (src[i] === '(') d++; else if (src[i] === ')') d--; i++; } while (i < src.length && d > 0); }
            continue;
        }
        const kw = /^(library|import|export|part\s+of|part)\b/.exec(src.slice(i, i + 16));
        if (!kw) break;
        const start = i;
        i += kw[0].length;
        const kind = kw[1].startsWith('part') ? (kw[1] === 'part' ? 'part' : 'part-of') : kw[1];
        skipWs();
        const end = src.indexOf(';', i);
        if (end < 0) break;
        if (kind === 'library') { i = end + 1; continue; }
        const first = str();
        const d: DartDirective = { kind: kind as DartDirective['kind'], uris: [], line: lineAt(start) };
        if (first !== undefined) d.uris.push(first);
        else if (kind === 'part-of') { d.uris.push(src.slice(i, end).trim()); d.byName = true; }
        // Configurations: if (cond) 'uri' ...; collect every further string before the ';'.
        if (kind === 'import' || kind === 'export') {
            const rest = src.slice(i, end);
            for (const m of rest.matchAll(/\bif\s*\([^)]*\)\s*r?(?:'([^'\n]*)'|"([^"\n]*)")/g)) d.uris.push(m[1] ?? m[2]);
        }
        i = end + 1;
        if (d.uris.length) out.push(d);
    }
    return out;
}

interface Pubspec { name: string; dir: string }

/** Packages of the repository: tracked pubspec.yaml files with a `name`. */
export function dartPackages(repoRoot: string, tracked: readonly string[]): Pubspec[] {
    const out: Pubspec[] = [];
    for (const p of tracked) {
        if (p !== 'pubspec.yaml' && !p.endsWith('/pubspec.yaml')) continue;
        const text = readRepoFile(repoRoot, p);
        if (text === undefined) continue;
        let name: unknown;
        try { name = (parseYaml(text) as Record<string, unknown> | null)?.name; } catch { continue; }
        if (typeof name === 'string' && name) out.push({ name, dir: path.posix.dirname(p) === '.' ? '' : path.posix.dirname(p) });
    }
    return out.sort((a, b) => (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0));
}

/** Adds the directive edges of the Dart files to `out`. `tracked` lists every tracked path (pubspec.yaml is no source file). */
export function extractDart(repoRoot: string, files: FileNode[], tracked: readonly string[], out: Collector): void {
    const ids = new Set(files.map((f) => f.id));
    const packages = new Map<string, Pubspec>();
    for (const p of dartPackages(repoRoot, tracked)) if (!packages.has(p.name)) packages.set(p.name, p);

    const resolve = (from: string, uri: string): { to?: string; external: boolean } => {
        if (uri.startsWith('dart:')) return { external: true };
        const pkg = /^package:([^/]+)\/(.+)$/.exec(uri);
        if (pkg) {
            const p = packages.get(pkg[1]);
            if (!p) return { external: true };
            const target = path.posix.normalize([p.dir, 'lib', pkg[2]].filter(Boolean).join('/'));
            return { to: ids.has(target) ? target : undefined, external: false };
        }
        if (/^[a-z][a-z0-9+.-]*:/i.test(uri)) return { external: true };
        const target = path.posix.normalize(path.posix.join(path.posix.dirname(from), uri));
        if (target.startsWith('../')) return { external: false };
        return { to: ids.has(target) ? target : undefined, external: false };
    };

    const parsed = new Map<string, DartDirective[]>();
    const libraryName = new Map<string, string>();
    for (const f of files) {
        const text = readRepoFile(repoRoot, f.id);
        if (text === undefined) { out.fail(f.id, 'unreadable'); continue; }
        try { parsed.set(f.id, parseDartDirectives(text)); } catch (e) { out.fail(f.id, `parse error: ${(e as Error).message}`); continue; }
        const lib = /^\s*library\s+([\w.]+)\s*;/m.exec(stripDartComments(text).slice(0, 8192));
        if (lib && !libraryName.has(lib[1])) libraryName.set(lib[1], f.id);
    }
    /** library -> parts it lists (resolved). */
    const listed = new Map<string, Set<string>>();
    for (const [id, ds] of parsed) {
        for (const d of ds) {
            if (d.kind === 'part-of') continue;
            for (const uri of d.uris) {
                const { to, external } = resolve(id, uri);
                const spec = d.kind === 'part' ? `part '${uri}'` : uri;
                if (to) {
                    out.edge({ from: id, to, kind: 'import', line: d.line, spec });
                    if (d.kind === 'part') (listed.get(id) ?? listed.set(id, new Set()).get(id)!).add(to);
                } else out.miss({ from: id, spec, line: d.line, external });
            }
        }
    }
    for (const [id, ds] of parsed) {
        for (const d of ds) {
            if (d.kind !== 'part-of') continue;
            const lib = d.byName ? libraryName.get(d.uris[0]) : resolve(id, d.uris[0]).to;
            if (!lib) { out.miss({ from: id, spec: `part of ${d.uris[0]}`, line: d.line, external: false }); continue; }
            if (listed.get(lib)?.has(id)) continue;
            out.edge({ from: lib, to: id, kind: 'import', line: 1, spec: `part '${path.posix.relative(path.posix.dirname(lib), id)}' (from part of)` });
        }
    }
}
