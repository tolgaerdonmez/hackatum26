/**
 * The reference projected onto today's code: every current source file (and, where a file holds parts of several target
 * modules, its top-level symbols) assigned to the target module it becomes. Deterministic first: a current module that
 * maps to one target module gives it all its files; for a split module, a file or symbol goes to the target module whose
 * owned concepts, public interface or name it matches. What stays unassigned goes to the assign agent, which records
 * the rest with record_assignment. The result is written into reference.json as current_files and current_symbols per
 * target module (the reduce agent may already fill them), so depgraph's Reference page can draw the current code in
 * the same units as the reference.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Analysis, FileRec } from '../../arch-agent/src/analysis.ts';
import { moduleOf, scopeFiles } from './graph.ts';
import type { Reference } from './reference.ts';

export interface Sym { name: string; line: number }
export interface UnitFile { path: string; module: string; symbols: Sym[] }
export interface Assignment { path: string; symbol?: string; target: string; how: 'reduce' | 'single' | 'name' | 'agent' | 'imports' }

const PY = /^(?:async\s+def|def|class)\s+([A-Za-z_]\w*)/;
/** A module-level assignment in a Python script (app = FastAPI(), model = ...): wiring that belongs to a target module too. */
const PY_ASSIGN = /^([A-Za-z_]\w*)\s*(?::[^=]+)?=(?!=)/;
const JAVA = /^(?:public\s+|protected\s+|private\s+)?(?:abstract\s+|final\s+|sealed\s+|static\s+)*(?:class|interface|enum|record|@interface)\s+([A-Za-z_]\w*)/;
const TS = /^(?:export\s+)?(?:default\s+)?(?:abstract\s+)?(?:class|interface|enum|function|const|type)\s+([A-Za-z_$][\w$]*)/;
const DART = /^(?:abstract\s+)?(?:class|mixin|enum|extension)\s+([A-Za-z_]\w*)/;

/** Top-level declarations of a source file (no indentation), by language. */
export function symbolsOf(text: string, lang: string): Sym[] {
    const re = lang === 'Python' ? PY : lang === 'Java' || lang === 'Kotlin' ? JAVA : lang === 'TypeScript' || lang === 'JavaScript' ? TS : lang === 'Dart' ? DART : null;
    if (!re) return [];
    const out: Sym[] = [];
    const seen = new Set<string>();
    text.split('\n').forEach((l, i) => {
        const m = re.exec(l) ?? (lang === 'Python' && !/^__\w+__\s*=/.test(l) ? PY_ASSIGN.exec(l) : null);
        if (m && !seen.has(m[1])) { seen.add(m[1]); out.push({ name: m[1], line: i + 1 }); }
    });
    return out;
}

const words = (s: string): string[] => s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'its', 'service', 'services', 'module', 'support', 'api', 'apis', 'main', 'index', 'init', 'java', 'src', 'test', 'util', 'utils', 'core', 'common', 'impl', 'base', 'type', 'types']);
/** Identifiers (CamelCase or snake_case names of two or more parts) named in a target module's description. */
const identifiers = (s: string): string[] => (s.match(/\b[A-Za-z_][A-Za-z0-9_]*\b/g) ?? []).filter((w) => /[a-z][A-Z]|_[a-z]/.test(w));

/** The target modules each current module becomes (mapping targets and modules that name it as current). */
export function targetsOf(ref: Reference): Map<string, string[]> {
    const t = new Map<string, string[]>();
    const add = (c: string, m: string) => { const xs = t.get(c) ?? t.set(c, []).get(c)!; if (!xs.includes(m)) xs.push(m); };
    for (const m of ref.mapping) for (const x of m.target) add(m.current, x);
    for (const m of ref.modules) for (const c of m.current) add(c, m.name);
    const known = new Set(ref.modules.map((m) => m.name));
    for (const [c, xs] of t) t.set(c, xs.filter((x) => known.has(x)));
    return t;
}

/** The units of the analysed part: production files of the modules the reference maps, with their top-level symbols. */
export function units(a: Analysis, part: string | null, ref: Reference): UnitFile[] {
    const mapped = targetsOf(ref);
    return scopeFiles(a, part).filter((f) => mapped.has(moduleOf(a, f)!)).map((f: FileRec) => {
        let text = '';
        try { text = readFileSync(path.resolve(a.repoDir, f.path), 'utf8'); } catch { /* unreadable: no symbols */ }
        return { path: f.path, module: moduleOf(a, f)!, symbols: symbolsOf(text, f.lang) };
    }).sort((x, y) => x.path.localeCompare(y.path));
}

/**
 * Deterministic assignment: explicit current_files/current_symbols from the reduce agent, then one-target modules, then
 * name matches (a symbol or file name that equals an identifier a target module names counts 3, shared words 1; the
 * best target must win by a margin). Returns the assignments and the files left for the agent.
 */
export function assignDeterministic(ref: Reference & { modules: (Reference['modules'][number] & { current_files?: string[]; current_symbols?: { path: string; symbol: string }[] })[] }, files: UnitFile[]): { done: Assignment[]; open: UnitFile[] } {
    const mapped = targetsOf(ref);
    const explicitFile = new Map<string, string>(), explicitSym = new Map<string, string>();
    for (const m of ref.modules) {
        for (const p of m.current_files ?? []) explicitFile.set(p, m.name);
        for (const s of m.current_symbols ?? []) explicitSym.set(s.path + '#' + s.symbol, m.name);
    }
    const prof = new Map(ref.modules.map((m) => {
        const text = [m.name, ...m.owns, ...m.public_interface].join(' ');
        return [m.name, { ids: new Set(identifiers(text + ' ' + m.responsibility).map((w) => w.toLowerCase())), words: new Set(words(text).filter((w) => !STOP.has(w))) }];
    }));
    const done: Assignment[] = [], open: UnitFile[] = [];
    for (const f of files) {
        const ts = mapped.get(f.module) ?? [];
        if (explicitFile.has(f.path) && ts.includes(explicitFile.get(f.path)!)) { done.push({ path: f.path, target: explicitFile.get(f.path)!, how: 'reduce' }); continue; }
        const symHits = f.symbols.filter((s) => explicitSym.has(f.path + '#' + s.name));
        if (symHits.length) { for (const s of symHits) done.push({ path: f.path, symbol: s.name, target: explicitSym.get(f.path + '#' + s.name)!, how: 'reduce' }); if (symHits.length === f.symbols.length) continue; }
        if (ts.length === 1) { done.push({ path: f.path, target: ts[0], how: 'single' }); continue; }
        if (!ts.length) continue;
        // only exact identifiers count (a class or function a target module names, or the file named after one); shared
        // words are too weak for a split module and go to the agent
        const base = path.basename(f.path).replace(/\.\w+$/, '');
        const hitsOf = (n: string) => ts.filter((t) => prof.get(t)!.ids.has(n.toLowerCase()));
        const hit = new Set<string>([base, ...f.symbols.map((s) => s.name)].flatMap(hitsOf));
        // a file of several symbols goes by name only when every symbol names that one target module
        const whole = f.symbols.length <= 1 || f.symbols.every((s) => { const h = hitsOf(s.name); return h.length === 1 && hit.has(h[0]); });
        if (hit.size === 1 && whole) { done.push({ path: f.path, target: [...hit][0], how: 'name' }); continue; }
        open.push(f);
    }
    return { done, open };
}

/** Checks the agent's assignments: known open files, a target the file's current module maps to, a symbol of the file. */
export function validateAssignments(items: { path: string; symbol?: string; target: string }[], open: Map<string, UnitFile>, mapped: Map<string, string[]>): string[] {
    const errors: string[] = [];
    for (const it of items ?? []) {
        const f = open.get(it.path);
        if (!f) { errors.push(it.path + ': not one of the files to assign'); continue; }
        const ts = mapped.get(f.module) ?? [];
        if (!ts.includes(it.target)) errors.push(it.path + ': ' + it.target + ' is not a target module of ' + f.module + ' (' + ts.join(', ') + ')');
        if (it.symbol && !f.symbols.some((s) => s.name === it.symbol)) errors.push(it.path + ': ' + it.symbol + ' is not a top-level symbol of the file');
    }
    return errors;
}

/** Files nothing assigned: the target most of their in-module import neighbours went to (deterministic, by path). */
export function assignByImports(a: Analysis, rest: UnitFile[], done: Assignment[]): Assignment[] {
    const at = new Map<string, string>();
    for (const d of done) if (!d.symbol || !at.has(d.path)) at.set(d.path, d.target);
    const idx = new Map(a.files.map((f) => [f.path, f.i]));
    const byIndex = new Map(a.files.map((f) => [f.i, f.path]));
    const nb = new Map<string, string[]>();
    for (const e of a.edges) {
        const x = byIndex.get(e.from)!, y = byIndex.get(e.to)!;
        (nb.get(x) ?? nb.set(x, []).get(x)!).push(y);
        (nb.get(y) ?? nb.set(y, []).get(y)!).push(x);
    }
    const out: Assignment[] = [];
    let left = rest.slice();
    for (let round = 0; round < 4 && left.length; round++) {
        const next: UnitFile[] = [];
        for (const f of left) {
            if (!idx.has(f.path)) continue;
            const count = new Map<string, number>();
            for (const n of nb.get(f.path) ?? []) { const t = at.get(n); if (t) count.set(t, (count.get(t) ?? 0) + 1); }
            const best = [...count].sort((p, q) => q[1] - p[1] || p[0].localeCompare(q[0]))[0];
            if (best) { out.push({ path: f.path, target: best[0], how: 'imports' }); at.set(f.path, best[0]); } else next.push(f);
        }
        left = next;
    }
    return out;
}

/** current_files and current_symbols per target module from the assignments (a file with symbol assignments is listed by symbol). */
export function toReferenceFields(ref: Reference, all: Assignment[]): Map<string, { current_files: string[]; current_symbols: { path: string; symbol: string }[] }> {
    const out = new Map(ref.modules.map((m) => [m.name, { current_files: [] as string[], current_symbols: [] as { path: string; symbol: string }[] }]));
    const bySymbol = new Set(all.filter((x) => x.symbol).map((x) => x.path));
    for (const x of all) {
        const o = out.get(x.target);
        if (!o) continue;
        if (x.symbol) o.current_symbols.push({ path: x.path, symbol: x.symbol });
        else if (!bySymbol.has(x.path) && !o.current_files.includes(x.path)) o.current_files.push(x.path);
    }
    for (const o of out.values()) { o.current_files.sort(); o.current_symbols.sort((p, q) => p.path.localeCompare(q.path) || p.symbol.localeCompare(q.symbol)); }
    return out;
}
