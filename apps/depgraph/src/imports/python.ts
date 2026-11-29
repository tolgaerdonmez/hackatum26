import path from 'node:path';
import type { FileNode } from '../types.js';
import { closest, cmp, Collector, readRepoFile } from './common.js';

/**
 * Python imports, from a small tokenizer rather than a parser: strings (with prefixes, triple quotes), comments,
 * bracket depth and backslash continuations are tracked, so `import x` inside a docstring or a code template
 * held in a string is not read as an import, and a parenthesised `from a import (b,\n c)` is one statement.
 * Imports anywhere in the file count (also inside functions and `if TYPE_CHECKING:` blocks).
 *
 * Resolution (no interpreter, no sys.path): every directory that holds the first package or module of a dotted name
 * is a candidate source root, so the repository root, `src/` layouts and application folders that are run from
 * their own directory (`functions/` of a Firebase codebase importing `domain.x`) all resolve. When several
 * files match, the one under the closest source root that contains the importer wins, then the one nearest to the
 * importer in the directory tree. `from a.b import c` resolves to the submodule `a/b/c` when it exists, else to
 * the module `a/b` (c is an attribute). Relative imports (`from . import x`, `from ..a import b`) resolve
 * against the importer's package. A dotted name whose first part matches no file in the repository is external
 * (standard library or a third-party package); one whose first part exists but whose rest does not is unresolved.
 * Two cases are external although the first part names a repository file: a dotted name below a plain module (a
 * `.py` file has no submodules, so `langfuse.callback` next to `config/langfuse.py` is the third-party package),
 * and a name that resolves only to the importer itself (`config/langfuse.py` importing `langfuse`).
 */

export interface PyImport {
    /** 1-based line of the statement. */
    line: number;
    /** Leading dots of a relative import (0 = absolute). */
    level: number;
    /** Dotted module after `from` / `import` ('' for `from . import x`). */
    module: string;
    /** For `from m import a, b`: the imported names (`*` for a star import); empty for `import m`. */
    names: string[];
    /** True for `import m` (one PyImport per module of the statement). */
    plain: boolean;
}

/** Logical lines of Python source with strings blanked and comments removed; each keeps its first physical line. */
export function logicalLines(text: string): { line: number; text: string }[] {
    const out: { line: number; text: string }[] = [];
    let cur = '', start = 1, line = 1, depth = 0, i = 0;
    const n = text.length;
    const flush = () => { if (cur.trim()) out.push({ line: start, text: cur }); cur = ''; };
    while (i < n) {
        const c = text[i];
        if (c === '#') { while (i < n && text[i] !== '\n') i++; continue; }
        if (c === '\\' && text[i + 1] === '\n') { cur += ' '; i += 2; line++; continue; }
        if (c === '\n') {
            line++; i++;
            if (depth > 0) { cur += ' '; continue; }
            flush(); start = line; continue;
        }
        // String literal, with an optional prefix (r, b, u, f and combinations) just before it.
        if (c === '"' || c === "'") {
            const triple = text.startsWith(c.repeat(3), i);
            const q = triple ? c.repeat(3) : c;
            i += q.length;
            while (i < n) {
                if (text[i] === '\\') { if (text[i + 1] === '\n') line++; i += 2; continue; }
                if (text.startsWith(q, i)) { i += q.length; break; }
                if (text[i] === '\n') { line++; if (!triple) break; }
                i++;
            }
            cur += '""';
            continue;
        }
        if (c === '(' || c === '[' || c === '{') depth++;
        else if ((c === ')' || c === ']' || c === '}') && depth > 0) depth--;
        cur += c;
        i++;
    }
    flush();
    return out;
}

const NAME = /^[A-Za-z_][\w]*$/;
const DOTTED = /^[A-Za-z_][\w]*(\.[A-Za-z_][\w]*)*$/;

/** The import statements of a Python file, in source order. */
export function parsePythonImports(text: string): PyImport[] {
    const out: PyImport[] = [];
    for (const ll of logicalLines(text)) {
        // Simple statements separated by ';' (strings are blanked, so a ';' here is a separator).
        for (const raw of ll.text.split(';')) {
            let s = raw.trim();
            // A compound statement header on the same line: `if x: import y`, `try: import y`.
            const colon = /^(?:if|elif|else|try|except|finally|with|for|while)\b[^:]*:\s*(.*)$/.exec(s);
            if (colon) s = colon[1].trim();
            let m = /^import\s+(.+)$/.exec(s);
            if (m) {
                for (const part of m[1].split(',')) {
                    const mod = part.trim().split(/\s+as\s+/)[0].trim();
                    if (DOTTED.test(mod)) out.push({ line: ll.line, level: 0, module: mod, names: [], plain: true });
                }
                continue;
            }
            m = /^from\s+(\.*)\s*([A-Za-z_][\w.]*)?\s+import\s+(.+)$/.exec(s);
            if (!m) continue;
            const level = m[1].length, mod = m[2] ?? '';
            if (mod && !DOTTED.test(mod)) continue;
            if (!level && !mod) continue;
            const list = m[3].replace(/[()]/g, ' ').trim();
            const names = list === '*' ? ['*'] : list.split(',').map((p) => p.trim().split(/\s+as\s+/)[0].trim()).filter((x) => NAME.test(x));
            out.push({ line: ll.line, level, module: mod, names, plain: false });
        }
    }
    return out;
}

/** Index of the repository's Python modules: dotted suffixes of every .py file mapped to the files. */
class PyModules {
    /** "a/b/c" (module path without .py, packages without /__init__) -> files whose path ends with it at a directory boundary. */
    private readonly bySuffix = new Map<string, string[]>();
    /** First dotted component -> true when some file or package in the repository has that name. */
    private readonly heads = new Set<string>();
    /** Names of directories (packages or namespace packages) anywhere in the repository. */
    private readonly dirs = new Set<string>();

    constructor(files: string[]) {
        for (const id of files) {
            const noExt = id.replace(/\.pyi?$/, '');
            const modPath = noExt.endsWith('/__init__') ? noExt.slice(0, -'/__init__'.length) : noExt;
            const parts = modPath.split('/');
            for (let k = 0; k < parts.length; k++) {
                const suffix = parts.slice(k).join('/');
                (this.bySuffix.get(suffix) ?? this.bySuffix.set(suffix, []).get(suffix)!).push(id);
                this.heads.add(parts[k]);
            }
            for (const d of id.split('/').slice(0, -1)) this.dirs.add(d);
        }
        for (const v of this.bySuffix.values()) v.sort(cmp);
    }

    hasHead(name: string): boolean {
        return this.heads.has(name);
    }

    /** True when some directory has this name, so a dotted name below it can be a submodule. */
    hasDir(name: string): boolean {
        return this.dirs.has(name);
    }

    /** Files that are the module `dotted` under some source root; best candidate for `from` first. */
    find(dotted: string, from: string): string | undefined {
        const rel = dotted.replace(/\./g, '/');
        const hits = this.bySuffix.get(rel);
        if (!hits?.length) return undefined;
        if (hits.length === 1) return hits[0];
        // Source root of a hit = the path before the dotted name. Prefer a root that contains the importer (the
        // deepest such root), then a .py module over a package (same name), then the closest file in the tree.
        const rootOf = (h: string) => {
            const noExt = h.replace(/\.pyi?$/, '').replace(/\/__init__$/, '');
            return noExt.slice(0, noExt.length - rel.length).replace(/\/$/, '');
        };
        const containing = hits.filter((h) => { const r = rootOf(h); return r === '' || from.startsWith(r + '/'); });
        const pool = containing.length ? containing : hits;
        const depth = (h: string) => { const r = rootOf(h); return r === '' ? 0 : r.split('/').length; };
        const best = Math.max(...pool.map(depth));
        const top = pool.filter((h) => depth(h) === best);
        return containing.length ? closest(from, top) : closest(from, pool);
    }

    /** The file of a module path relative to the repository ("a/b/c" -> a/b/c.py or a/b/c/__init__.py). */
    exact(rel: string, ids: Set<string>): string | undefined {
        for (const p of [rel + '.py', rel + '/__init__.py', rel + '.pyi', rel + '/__init__.pyi']) if (ids.has(p)) return p;
        return undefined;
    }
}

/** Adds the import edges of the Python files to `out`. */
export function extractPython(repoRoot: string, files: FileNode[], out: Collector): void {
    const ids = files.map((f) => f.id);
    const idSet = new Set(ids);
    const mods = new PyModules(ids);
    for (const f of files) {
        const text = readRepoFile(repoRoot, f.id);
        if (text === undefined) { out.fail(f.id, 'unreadable'); continue; }
        let imports: PyImport[];
        try { imports = parsePythonImports(text); } catch (e) { out.fail(f.id, `parse error: ${(e as Error).message}`); continue; }
        for (const imp of imports) {
            const spec = imp.plain ? imp.module : `${'.'.repeat(imp.level)}${imp.module}${imp.names.length ? ` import ${imp.names.join(', ')}` : ''}`;
            const targets = resolvePython(f.id, imp, mods, idSet);
            if (targets.to.length) for (const to of targets.to) out.edge({ from: f.id, to, kind: 'import', line: imp.line, spec });
            else out.miss({ from: f.id, spec, line: imp.line, external: targets.external });
        }
    }
}

function resolvePython(from: string, imp: PyImport, mods: PyModules, ids: Set<string>): { to: string[]; external: boolean } {
    if (imp.level > 0) {
        // The importer's package: its directory; each further dot goes one directory up.
        let base = path.posix.dirname(from);
        for (let k = 1; k < imp.level; k++) base = path.posix.dirname(base);
        if (base === '.') base = '';
        const join = (...p: string[]) => p.filter(Boolean).join('/');
        const modRel = join(base, imp.module.replace(/\./g, '/'));
        const to: string[] = [];
        for (const name of imp.names) {
            const sub = name !== '*' ? mods.exact(join(modRel, name), ids) : undefined;
            if (sub) to.push(sub);
        }
        const own = modRel ? mods.exact(modRel, ids) : undefined;
        if (to.length < imp.names.length || !imp.names.length) { if (own) to.push(own); }
        return { to: [...new Set(to)], external: false };
    }
    const parts = imp.module.split('.');
    const head = parts[0];
    if (!mods.hasHead(head)) return { to: [], external: true };
    if (parts.length > 1 && !mods.hasDir(head)) return { to: [], external: true };
    // A module never imports itself: a hit on the importer is a third-party package of the same name.
    const find = (dotted: string) => { const hit = mods.find(dotted, from); return hit === from ? undefined : hit; };
    let self = false;
    const note = (dotted: string) => { if (mods.find(dotted, from) === from) self = true; return find(dotted); };
    if (imp.plain) {
        // `import a.b.c` binds a and loads a.b.c: the deepest module that exists.
        for (let k = parts.length; k > 0; k--) {
            const hit = note(parts.slice(0, k).join('.'));
            if (hit) return { to: [hit], external: false };
        }
        return { to: [], external: self };
    }
    const to: string[] = [];
    let attrs = false;
    for (const name of imp.names) {
        const sub = name !== '*' ? note(`${imp.module}.${name}`) : undefined;
        if (sub) to.push(sub); else attrs = true;
    }
    if (attrs || !imp.names.length) {
        const own = note(imp.module);
        if (own) to.push(own);
    }
    return { to: [...new Set(to)], external: !to.length && self };
}
