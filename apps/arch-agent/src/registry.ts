/**
 * The rule registry: a repository's architecture styles and rules, derived once (`arch-agent rules`), reviewed by a
 * person and stored as analysis/rules/<repo>.yml. Every later run checks the stored rules; nothing is re-derived.
 *
 * `dependency`, `content` and `cycle` rules are checked here, deterministically, over the whole scope (no LLM).
 * `manual` rules are judged by the reviewers that read the code.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { globRegex } from '../../depgraph/src/ignore.ts';
import type { Analysis, FileRec } from './analysis.ts';

/** Selects files. Every field that is set must match (AND); the values inside one field are alternatives (OR). */
export interface Selector {
    /** Repository-relative globs (the ignore files' glob syntax). */
    paths?: string[];
    /** Declared module entry ("server", "client"). */
    parts?: string[];
    modules?: string[];
    /** Package or folder directly below the module root ("web", "service", "repository", "domain", "api", "dto", ...). */
    layers?: string[];
    /** Annotations on the file's main type, Angular decorators or Python class decorators, without @ ("Repository",
     *  "Service", "RestController"; Dart "injectable", "LazySingleton"; Python "dataclass"). */
    annotations?: string[];
    /** Regex on the class name (file base name without extension). */
    name?: string;
}

export interface RegistryStyle { id: string; part: string; name: string; description: string; sources: string[] }

export interface RegistryRule {
    id: string;
    style: string;
    /** declared = the repository states it (architecture test, lint config, docs); rubric = the style's standard rule; inferred = observed convention. */
    origin: 'declared' | 'rubric' | 'inferred';
    /** Where the rule comes from: "path:line" for declared rules, the rubric entry for rubric rules. */
    source: string;
    statement: string;
    rationale?: string;
    kind: 'dependency' | 'content' | 'cycle' | 'manual';
    /** dependency: files matching `from` must not depend on files matching `to`, except targets matching any `allow`. */
    from?: Selector;
    to?: Selector;
    allow?: Selector[];
    /** Only dependencies between different modules, or within one. Default any. */
    relation?: 'any' | 'cross_module' | 'same_module';
    /** Importers and targets the repository exempts (its getIgnoredClasses() and the like): path globs. */
    except_from?: string[];
    except_to?: string[];
    edge_kinds?: string[];
    /** content: files matching `files` must not contain a line matching `forbid` / must contain a line matching `require`. */
    files?: Selector;
    forbid?: string;
    require?: string;
    /** cycle: no two modules (or packages = directories) of the selected files depend on each other. */
    level?: 'module' | 'package';
    /** manual: what a reviewer looks for. */
    review?: string;
}

export interface Registry { version: 1; repo: string; commit: string; derived_by?: string; reviewed?: boolean; notes?: string; styles: RegistryStyle[]; rules: RegistryRule[] }

export interface Violation {
    rule: string; path: string; line: number; target?: string; text?: string;
    /** cycle rules: the two units (modules or packages), the weaker direction first, and the import counts each way. */
    pair?: { cut: [string, string]; keep: [string, string]; cutCount: number; keepCount: number; units: [string, string] };
    /** cycle rules: every import of the weaker direction (the cheapest cut), sorted by path and line. */
    cut?: { path: string; line: number; target: string }[];
}
export interface RuleResult { rule: RegistryRule; checked: number; checkedFiles: number; violations: Violation[]; error?: string }

export const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..');
export const defaultRegistryPath = (repo: string) => path.join(REPO_ROOT, 'analysis', 'rules', `${repo.toLowerCase()}.yml`);

/** Fields each rule kind uses; the rest is dropped by normaliseRule. */
const KIND_FIELDS: Record<string, string[]> = {
    dependency: ['from', 'to', 'allow', 'relation', 'except_from', 'except_to', 'edge_kinds'],
    content: ['files', 'forbid', 'require', 'except_from'],
    cycle: ['files', 'level', 'except_from'],
    manual: ['review'],
};
const COMMON = ['id', 'style', 'origin', 'source', 'statement', 'rationale', 'kind'];
const empty = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);

function normaliseSelector(s: any): any {
    if (!isObj(s)) return s;
    return Object.fromEntries(Object.entries(s).filter(([, v]) => !empty(v)));
}

/** Drops empty values and the fields the rule's kind does not use (models tend to fill every optional field). */
export function normaliseRule(r: any): any {
    if (!isObj(r)) return r;
    const keep = [...COMMON, ...(KIND_FIELDS[r.kind] ?? [])];
    const out: any = {};
    for (const k of keep) {
        let v = r[k];
        if (['from', 'to', 'files'].includes(k)) v = normaliseSelector(v);
        if (k === 'allow' && Array.isArray(v)) v = v.map(normaliseSelector).filter((x: any) => isObj(x) && Object.keys(x).length);
        if (k === 'relation' && v === 'any') continue;
        if (k === 'edge_kinds' && Array.isArray(v) && v.length === 1 && v[0] === 'import') continue;
        if (!empty(v) && !(isObj(v) && !Object.keys(v).length && k !== 'from' && k !== 'to' && k !== 'files')) out[k] = v;
    }
    return out;
}

export function loadRegistry(file: string): Registry {
    const raw = parseYaml(readFileSync(file, 'utf8'));
    if (Array.isArray(raw?.rules)) raw.rules = raw.rules.map(normaliseRule);
    const errors = validateRegistry(raw);
    if (errors.length) throw new Error(`${path.basename(file)}:\n- ${errors.join('\n- ')}`);
    return raw as Registry;
}

export function toYaml(r: Registry, header: string): string {
    return header + stringifyYaml(r, { lineWidth: 140 });
}

const isObj = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);
const SEL_KEYS = ['paths', 'parts', 'modules', 'layers', 'annotations', 'name'];
const RULE_KEYS = ['id', 'style', 'origin', 'source', 'statement', 'rationale', 'kind', 'from', 'to', 'allow', 'relation', 'except_from', 'except_to', 'edge_kinds', 'files', 'forbid', 'require', 'level', 'review'];

function checkSelector(s: unknown, where: string, errors: string[]) {
    if (!isObj(s)) { errors.push(`${where} must be a mapping`); return; }
    const unknown = Object.keys(s).filter((k) => !SEL_KEYS.includes(k));
    if (unknown.length) errors.push(`${where}: unknown key(s) ${unknown.join(', ')}`);
    if (!Object.keys(s).length) errors.push(`${where}: empty selector matches everything; say what it selects`);
    for (const k of ['paths', 'parts', 'modules', 'layers', 'annotations']) {
        if (s[k] !== undefined && (!Array.isArray(s[k]) || !s[k].every((x: unknown) => typeof x === 'string' && x))) errors.push(`${where}.${k} must be a list of strings`);
    }
    for (const g of s.paths ?? []) { try { globRegex(g); } catch (e) { errors.push(`${where}.paths: ${(e as Error).message}`); } }
    if (s.name !== undefined) { try { new RegExp(s.name); } catch (e) { errors.push(`${where}.name: ${(e as Error).message}`); } }
}

/** Problems with a registry (or with rules a model wants to record); empty when valid. */
export function validateRegistry(raw: any): string[] {
    const errors: string[] = [];
    if (!isObj(raw)) return ['not a mapping'];
    if (raw.version !== 1) errors.push('version must be 1');
    if (typeof raw.repo !== 'string') errors.push('repo is required');
    if (!Array.isArray(raw.styles) || !raw.styles.length) errors.push('styles must be a non-empty list');
    if (!Array.isArray(raw.rules) || !raw.rules.length) errors.push('rules must be a non-empty list');
    const styles = new Set<string>((raw.styles ?? []).map((s: any) => s?.id));
    for (const s of raw.styles ?? []) for (const k of ['id', 'part', 'name', 'description']) if (typeof s?.[k] !== 'string' || !s[k]) errors.push(`style ${s?.id ?? '?'}: ${k} is required`);
    const ids = new Set<string>();
    for (const r of raw.rules ?? []) errors.push(...validateRule(r, styles, ids));
    return errors;
}

export function validateRule(r: any, styles: Set<string>, ids: Set<string>): string[] {
    const errors: string[] = [];
    const w = `rule ${r?.id ?? '?'}`;
    if (!isObj(r)) return [`${w} must be a mapping`];
    const unknown = Object.keys(r).filter((k) => !RULE_KEYS.includes(k));
    if (unknown.length) errors.push(`${w}: unknown key(s) ${unknown.join(', ')}`);
    if (typeof r.id !== 'string' || !r.id) errors.push(`${w}: id is required`);
    else if (ids.has(r.id)) errors.push(`${w}: duplicate id`);
    ids.add(r.id);
    if (!styles.has(r.style)) errors.push(`${w}: unknown style ${r.style}`);
    if (!['declared', 'rubric', 'inferred'].includes(r.origin)) errors.push(`${w}: origin must be declared, rubric or inferred`);
    for (const k of ['source', 'statement']) if (typeof r[k] !== 'string' || !r[k]) errors.push(`${w}: ${k} is required`);
    if (r.kind === 'dependency') {
        if (!r.from || !r.to) errors.push(`${w}: dependency rules need from and to`);
        if (r.from) checkSelector(r.from, `${w}.from`, errors);
        if (r.to) checkSelector(r.to, `${w}.to`, errors);
        if (r.allow !== undefined) {
            if (!Array.isArray(r.allow)) errors.push(`${w}.allow must be a list of selectors`);
            else r.allow.forEach((s: unknown, k: number) => checkSelector(s, `${w}.allow[${k}]`, errors));
        }
        if (r.relation !== undefined && !['any', 'cross_module', 'same_module'].includes(r.relation)) errors.push(`${w}: relation must be any, cross_module or same_module`);
    } else if (r.kind === 'content') {
        if (!r.files) errors.push(`${w}: content rules need files`);
        else checkSelector(r.files, `${w}.files`, errors);
        if (!r.forbid === !r.require) errors.push(`${w}: content rules need exactly one of forbid and require`);
        for (const k of ['forbid', 'require']) if (r[k]) { try { new RegExp(r[k]); } catch (e) { errors.push(`${w}.${k}: ${(e as Error).message}`); } }
    } else if (r.kind === 'cycle') {
        if (!r.files) errors.push(`${w}: cycle rules need files (the code whose modules or packages must not depend on each other)`);
        else checkSelector(r.files, `${w}.files`, errors);
        if (!['module', 'package'].includes(r.level)) errors.push(`${w}: cycle rules need level module or package`);
    } else if (r.kind === 'manual') {
        if (typeof r.review !== 'string' || !r.review) errors.push(`${w}: manual rules need review (what a reviewer looks for)`);
    } else errors.push(`${w}: kind must be dependency, content, cycle or manual`);
    for (const k of ['except_from', 'except_to']) {
        if (r[k] === undefined) continue;
        if (!Array.isArray(r[k])) { errors.push(`${w}.${k} must be a list of globs`); continue; }
        for (const g of r[k]) { try { globRegex(g); } catch (e) { errors.push(`${w}.${k}: ${(e as Error).message}`); } }
    }
    return errors;
}

type Matcher = (f: FileRec) => boolean;

function globsRe(globs?: string[]): RegExp | null {
    return globs?.length ? new RegExp(globs.map((g) => globRegex(g).source).join('|')) : null;
}

export function selectorMatcher(a: Analysis, s: Selector): Matcher {
    const paths = globsRe(s.paths), name = s.name ? new RegExp(s.name) : null;
    return (f) => (!paths || paths.test(f.path))
        && (!s.parts?.length || s.parts.includes(f.part))
        && (!s.modules?.length || (!!f.module && s.modules.includes(f.module)))
        && (!s.layers?.length || (!!f.layer && s.layers.includes(f.layer)))
        && (!name || name.test(a.className(f)))
        && (!s.annotations?.length || a.annotations(f).some((x) => s.annotations!.includes(x)));
}

/** Checks one dependency or content rule over every file the agent scope shows (manual rules return no violations). */
export function checkRule(a: Analysis, r: RegistryRule): RuleResult {
    const res: RuleResult = { rule: r, checked: 0, checkedFiles: 0, violations: [] };
    try {
        if (r.kind === 'dependency') {
            const from = selectorMatcher(a, r.from!), to = selectorMatcher(a, r.to!);
            const allow = (r.allow ?? []).map((s) => selectorMatcher(a, s));
            const exFrom = globsRe(r.except_from), exTo = globsRe(r.except_to);
            const kinds = r.edge_kinds?.length ? r.edge_kinds : ['import'];
            const files = new Set<number>();
            const fromCache = new Map<number, boolean>();
            for (const e of a.edges) {
                if (!kinds.includes(e.kind)) continue;
                const s = a.files[e.from], t = a.files[e.to];
                if (s.i === t.i) continue;
                let isFrom = fromCache.get(s.i);
                if (isFrom === undefined) fromCache.set(s.i, isFrom = from(s) && !exFrom?.test(s.path));
                if (!isFrom) continue;
                if (r.relation === 'cross_module' && (!s.module || !t.module || s.module === t.module)) continue;
                if (r.relation === 'same_module' && (!s.module || s.module !== t.module)) continue;
                res.checked++;
                files.add(s.i);
                if (to(t) && !exTo?.test(t.path) && !allow.some((m) => m(t))) res.violations.push({ rule: r.id, path: s.path, line: e.line, target: t.path });
            }
            res.checkedFiles = files.size;
        } else if (r.kind === 'cycle') {
            const sel = selectorMatcher(a, r.files!), ex = globsRe(r.except_from);
            const unit = (f: FileRec) => (r.level === 'module' ? f.module : path.dirname(f.path));
            const pairs = new Map<string, { path: string; line: number; target: string }[]>();
            const inSel = new Map<number, boolean>();
            const ok = (f: FileRec) => { let v = inSel.get(f.i); if (v === undefined) inSel.set(f.i, v = sel(f) && !ex?.test(f.path)); return v; };
            for (const e of a.edges) {
                if (e.kind !== 'import') continue;
                const s2 = a.files[e.from], t = a.files[e.to];
                if (!ok(s2) || !ok(t)) continue;
                const u = unit(s2), v = unit(t);
                if (!u || !v || u === v) continue;
                res.checked++;
                const k = `${u}\u0000${v}`;
                (pairs.get(k) ?? pairs.set(k, []).get(k)!).push({ path: s2.path, line: e.line, target: t.path });
            }
            const units = new Set<string>();
            // Package units are directories: show them without the prefix all of them share (src/main/java/<org>/...).
            const dirs = [...new Set([...pairs.keys()].flatMap((k) => k.split('\u0000')))];
            const prefix = r.level === 'package' && dirs.length > 1 ? dirs.reduce((p, d) => { while (p && !(d + '/').startsWith(p)) p = p.slice(0, p.lastIndexOf('/', p.length - 2) + 1); return p; }, dirs[0] + '/') : '';
            const short = (u: string) => (prefix && u.startsWith(prefix) ? u.slice(prefix.length) : u);
            const byLoc = (x: { path: string; line: number }, y: { path: string; line: number }) => x.path.localeCompare(y.path) || x.line - y.line;
            for (const [k, uv] of pairs) {
                const [u, v] = k.split('\u0000');
                units.add(u); units.add(v);
                const vu = pairs.get(`${v}\u0000${u}`);
                if (!vu || u > v) continue;
                // One violation per pair, located at the weaker direction: the imports to cut (ties: the alphabetically second unit's).
                const [cut, keep, cutFrom, cutTo] = uv.length < vu.length ? [uv, vu, u, v] : [vu, uv, v, u];
                const sorted = [...cut].sort(byLoc);
                res.violations.push({
                    rule: r.id, path: sorted[0].path, line: sorted[0].line, target: sorted[0].target,
                    text: `Cut ${cut.length} import${cut.length === 1 ? '' : 's'} ${short(cutFrom)} → ${short(cutTo)} (${cut.length} vs ${keep.length} the other way)`,
                    pair: { cut: [short(cutFrom), short(cutTo)], keep: [short(cutTo), short(cutFrom)], cutCount: cut.length, keepCount: keep.length, units: [u, v] },
                    cut: sorted,
                });
            }
            res.checkedFiles = units.size;
        } else if (r.kind === 'content') {
            const sel = selectorMatcher(a, r.files!), ex = globsRe(r.except_from);
            const re = new RegExp(r.forbid || r.require!);
            for (const f of a.visibleFiles()) {
                if (!sel(f) || ex?.test(f.path)) continue;
                const n = a.lineCount(f.path);
                if (n === undefined) continue;
                res.checkedFiles++;
                const lines = a.readLines(f.path, 1, n)!;
                res.checked += lines.length;
                if (r.forbid) lines.forEach((l, k) => { if (re.test(l)) res.violations.push({ rule: r.id, path: f.path, line: k + 1, text: l.trim().slice(0, 200) }); });
                else if (!lines.some((l) => re.test(l))) res.violations.push({ rule: r.id, path: f.path, line: 1, text: `no line matches ${r.require}` });
            }
        }
    } catch (e) { res.error = (e as Error).message; }
    return res;
}
