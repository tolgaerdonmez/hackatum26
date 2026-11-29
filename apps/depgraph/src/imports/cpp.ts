import path from 'node:path';
import type { FileNode } from '../types.js';
import { isSkippedPath } from '../scan.js';
import { closest, cmp, Collector, readRepoFile, sharedPrefix } from './common.js';

/**
 * C, C++ and Objective-C includes: `#include "x"`, `#include <x>` and `#import`. Comments and raw strings are removed
 * first, so a commented-out include is never read. Every branch of a preprocessor conditional is read (the build
 * configuration is not known), and an include written as a macro (`#include HEADER`) is skipped.
 *
 * Compiler include paths are not known either, so a file is looked up in this order:
 *
 *   quoted  "x"  1. relative to the including file's directory  2. from the repository root
 *                3. a file whose path ends in `/x`: the one closest to the includer. A bare file name with several
 *                   such candidates resolves only when one of them is strictly closer than all others.
 *   angled  <x>  1. from the repository root (only for a path with a directory)  2. below an `include/` directory.
 *                Anything else is a system or third-party header.
 *
 * An unresolved include counts as internal when it is a bare quoted name (as generated headers are), a quoted path that
 * starts with a directory of the repository, or an angled path that starts with a top-level one. An include of
 * third-party code the scan leaves out (`thirdparty/`, `vendor/`, ...) is external.
 */

export interface CppInclude {
    spec: string;
    /** True for `<...>`. */
    angled: boolean;
    line: number;
}

/** Removes comments and the content of raw strings, keeping other strings and line breaks, so line numbers stay. */
export function stripCppComments(text: string): string {
    let out = '', i = 0;
    const n = text.length;
    const newlines = (s: string): string => s.replace(/[^\n]/g, '');
    while (i < n) {
        const c = text[i];
        if (c === '/' && text[i + 1] === '/') {
            // A backslash before the line break continues a line comment onto the next line.
            while (i < n && text[i] !== '\n') {
                if (text[i] === '\\' && (text[i + 1] === '\n' || (text[i + 1] === '\r' && text[i + 2] === '\n'))) { i += text[i + 1] === '\r' ? 3 : 2; out += '\n'; continue; }
                i++;
            }
            continue;
        }
        if (c === '/' && text[i + 1] === '*') {
            const end = text.indexOf('*/', i + 2);
            const stop = end < 0 ? n : end + 2;
            out += ' ' + newlines(text.slice(i, stop));
            i = stop;
            continue;
        }
        if (c === 'R' && text[i + 1] === '"') {
            const open = /^R"([^()\\\s]{0,16})\(/.exec(text.slice(i, i + 20));
            if (open) {
                const close = `)${open[1]}"`;
                const end = text.indexOf(close, i + open[0].length);
                const stop = end < 0 ? n : end + close.length;
                out += '""' + newlines(text.slice(i, stop));
                i = stop;
                continue;
            }
        }
        // A quote after a letter or digit is a C++14 digit separator (1'000'000), not a character literal.
        if (c === '"' || (c === "'" && !/[0-9A-Fa-f]/.test(text[i - 1] ?? ''))) {
            const s = i;
            i++;
            while (i < n && text[i] !== c && text[i] !== '\n') { if (text[i] === '\\') i++; i++; }
            if (text[i] === c) i++;
            out += text.slice(s, i);
            continue;
        }
        out += c;
        i++;
    }
    return out;
}

const INCLUDE = /^[ \t]*#[ \t]*(?:include|include_next|import)[ \t]*(?:"([^"\n]+)"|<([^>\n]+)>)/;

export function parseCppIncludes(text: string): CppInclude[] {
    const out: CppInclude[] = [];
    stripCppComments(text).split('\n').forEach((l, i) => {
        const m = INCLUDE.exec(l);
        if (m) out.push({ spec: (m[1] ?? m[2]).trim().replace(/\\/g, '/'), angled: m[2] !== undefined, line: i + 1 });
    });
    return out;
}

const baseName = (p: string): string => p.slice(p.lastIndexOf('/') + 1);

/** Adds the include edges of the C-family files to `out`. `tracked` lists every tracked path. */
export function extractCpp(repoRoot: string, files: FileNode[], tracked: readonly string[], out: Collector): void {
    if (!files.length) return;
    const ids = new Set(files.map((f) => f.id));
    const byName = new Map<string, string[]>();
    for (const f of [...files].sort((a, b) => cmp(a.id, b.id))) {
        const k = baseName(f.id);
        (byName.get(k) ?? byName.set(k, []).get(k)!).push(f.id);
    }
    const dirs = new Set<string>();
    const topDirs = new Set<string>();
    const skippedNames = new Map<string, string[]>();
    for (const p of tracked) {
        if (isSkippedPath(p)) { const k = baseName(p); (skippedNames.get(k) ?? skippedNames.set(k, []).get(k)!).push(p); continue; }
        if (p.includes('/')) topDirs.add(p.slice(0, p.indexOf('/')));
        for (let i = p.indexOf('/'); i >= 0; i = p.indexOf('/', i + 1)) dirs.add(p.slice(p.lastIndexOf('/', i - 1) + 1, i));
    }

    const endingIn = (candidates: string[] | undefined, suffix: string): string[] => (candidates ?? []).filter((c) => c === suffix || c.endsWith(`/${suffix}`));

    const resolve = (from: string, inc: CppInclude): string | undefined => {
        const spec = path.posix.normalize(inc.spec);
        const rooted = spec.replace(/^(\.\.?\/)+/, '');
        if (!inc.angled) {
            const relative = path.posix.normalize(path.posix.join(path.posix.dirname(from), spec));
            if (ids.has(relative)) return relative;
            if (ids.has(spec)) return spec;
            const found = endingIn(byName.get(baseName(rooted)), rooted);
            if (found.length <= 1) return found[0];
            if (rooted.includes('/')) return closest(from, found);
            const scores = found.map((c) => sharedPrefix(from, c));
            const best = Math.max(...scores);
            return best > 0 && scores.filter((s) => s === best).length === 1 ? found[scores.indexOf(best)] : undefined;
        }
        if (spec.includes('/') && ids.has(spec)) return spec;
        const found = endingIn(byName.get(baseName(rooted)), `include/${rooted}`);
        return found.length ? closest(from, found) : undefined;
    };

    for (const f of files) {
        const text = readRepoFile(repoRoot, f.id);
        if (text === undefined) { out.fail(f.id, 'unreadable'); continue; }
        for (const inc of parseCppIncludes(text)) {
            const to = resolve(f.id, inc);
            if (to) { out.edge({ from: f.id, to, kind: 'import', line: inc.line, spec: inc.spec }); continue; }
            const parts = inc.spec.split('/').filter((s) => s !== '.' && s !== '..');
            const thirdParty = isSkippedPath(inc.spec) || endingIn(skippedNames.get(baseName(inc.spec)), parts.join('/')).length > 0;
            const internal = !thirdParty && (parts.length > 1 ? (inc.angled ? topDirs : dirs).has(parts[0]) : !inc.angled);
            out.miss({ from: f.id, spec: inc.spec, line: inc.line, external: !internal });
        }
    }
}
