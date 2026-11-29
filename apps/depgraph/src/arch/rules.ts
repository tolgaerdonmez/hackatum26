/**
 * Repo-declared rules: checks the dependency graph against the rules a repository states itself
 * (`rules/<repo>.yml`, see rules/README.md). Deterministic; every violation keeps its importing file and line.
 */
import picomatch from 'picomatch';
import type { Graph } from '../types.js';
import type { ForbiddenRule, ModuleAccessRule, RuleResult, RuleSpec, RulesFile, Violation, ViolationPair } from './types.js';
import { tr } from '../trace.js';

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Validates a parsed rules file; throws with a readable message. */
export function validateRules(raw: unknown): RulesFile {
    const r = raw as RulesFile;
    if (!r || !Array.isArray(r.rules)) throw new Error('rules file: expected a top-level `rules:` list');
    const ids = new Set<string>();
    for (const [i, rule] of r.rules.entries()) {
        const at = `rules[${i}]${rule && (rule as RuleSpec).id ? ` (${(rule as RuleSpec).id})` : ''}`;
        if (!rule || typeof rule.id !== 'string' || !rule.id) throw new Error(`${at}: needs an id`);
        if (ids.has(rule.id)) throw new Error(`${at}: duplicate id`);
        ids.add(rule.id);
        if (typeof rule.name !== 'string') throw new Error(`${at}: needs a name`);
        if (rule.kind === 'module-access') {
            if (!Array.isArray(rule.scope) || !rule.scope.length) throw new Error(`${at}: module-access needs scope globs`);
            if (typeof rule.module !== 'string') throw new Error(`${at}: module-access needs a module regex`);
            let re: RegExp;
            try { re = new RegExp(rule.module); } catch (e) { throw new Error(`${at}: invalid module regex: ${(e as Error).message}`); }
            if (!re.source.includes('?<module>')) throw new Error(`${at}: the module regex needs a named group (?<module>...)`);
            if (!Array.isArray(rule.allow)) throw new Error(`${at}: module-access needs an allow list of layers`);
        } else if (rule.kind === 'forbidden') {
            if (!Array.isArray(rule.from) || !Array.isArray(rule.to)) throw new Error(`${at}: forbidden needs from and to globs`);
        } else throw new Error(`${at}: unknown kind ${(rule as { kind: unknown }).kind} (module-access or forbidden)`);
    }
    return r;
}

function edgeFilter(rule: RuleSpec): Set<string> {
    return new Set(rule.edgeKinds ?? ['import']);
}

function pairsFrom(byPair: Map<string, Violation[]>, enforcedFor: Set<string> | null): ViolationPair[] {
    const pairs: ViolationPair[] = [];
    for (const [k, vs] of byPair) {
        const [from, to] = k.split('\0');
        vs.sort((a, b) => a.from - b.from || a.line - b.line || a.to - b.to);
        const filePairs = new Set(vs.map((v) => v.from * 1e7 + v.to)).size;
        pairs.push({ from, to, filePairs, imports: vs.length, enforced: enforcedFor ? enforcedFor.has(to) : null, violations: vs });
    }
    return pairs.sort((a, b) => b.filePairs - a.filePairs || b.imports - a.imports || cmp(a.from, b.from) || cmp(a.to, b.to));
}

function checkModuleAccess(graph: Graph, rule: ModuleAccessRule): RuleResult {
    const inScope = picomatch(rule.scope, { dot: true });
    const re = new RegExp(rule.module);
    const allow = new Set(rule.allow);
    const shared = new Set(rule.shared ?? []);
    const kinds = edgeFilter(rule);
    const index = new Map<string, number>(graph.files.map((f, i) => [f.id, i]));
    // module and layer per file in scope; null = out of scope; module '' = in scope but in no module (e.g. the root package)
    const where = graph.files.map((f) => {
        if (!inScope(f.id)) return null;
        const m = re.exec(f.id);
        return m?.groups?.module ? { module: m.groups.module, layer: m.groups.layer ?? '' } : { module: '', layer: '' };
    });
    const modules = new Set<string>();
    let files = 0;
    for (const w of where) if (w) { files++; if (w.module) modules.add(w.module); }
    const byPair = new Map<string, Violation[]>();
    for (const e of graph.edges) {
        if (!kinds.has(e.kind)) continue;
        const a = index.get(e.from), b = index.get(e.to);
        if (a === undefined || b === undefined) continue;
        const wa = where[a], wb = where[b];
        if (!wa || !wb || !wb.module) continue;
        if (wa.module === wb.module || shared.has(wb.module) || allow.has(wb.layer)) continue;
        const k = `${wa.module || '(root)'}\0${wb.module}`;
        (byPair.get(k) ?? byPair.set(k, []).get(k)!).push({ from: a, to: b, line: e.line });
    }
    const enforcedFor = rule.enforcedFor ? new Set(rule.enforcedFor) : null;
    const pairs = pairsFrom(byPair, enforcedFor);
    return {
        id: rule.id, name: rule.name, kind: rule.kind, source: rule.source ?? null, note: rule.note ?? null,
        allows: `other modules may use only ${rule.allow.join(', ')}${shared.size ? `; shared kernel: ${[...shared].sort(cmp).join(', ')}` : ''}`,
        files, modules: modules.size,
        filePairs: pairs.reduce((s, p) => s + p.filePairs, 0),
        imports: pairs.reduce((s, p) => s + p.imports, 0),
        unenforcedImports: enforcedFor ? pairs.filter((p) => !p.enforced).reduce((s, p) => s + p.imports, 0) : null,
        enforcedFor: rule.enforcedFor ? [...rule.enforcedFor].sort(cmp) : null,
        pairs,
    };
}

function checkForbidden(graph: Graph, rule: ForbiddenRule): RuleResult {
    const isFrom = picomatch(rule.from, { dot: true });
    const isTo = picomatch(rule.to, { dot: true });
    const except = rule.except?.length ? picomatch(rule.except, { dot: true }) : () => false;
    const kinds = edgeFilter(rule);
    const index = new Map<string, number>(graph.files.map((f, i) => [f.id, i]));
    const fromOk = graph.files.map((f) => isFrom(f.id) && !except(f.id));
    const byPair = new Map<string, Violation[]>();
    const key = `${rule.from.join(', ')}\0${rule.to.join(', ')}`;
    for (const e of graph.edges) {
        if (!kinds.has(e.kind)) continue;
        const a = index.get(e.from), b = index.get(e.to);
        if (a === undefined || b === undefined || a === b) continue;
        if (!fromOk[a] || !isTo(e.to)) continue;
        (byPair.get(key) ?? byPair.set(key, []).get(key)!).push({ from: a, to: b, line: e.line });
    }
    const pairs = pairsFrom(byPair, null);
    return {
        id: rule.id, name: rule.name, kind: rule.kind, source: rule.source ?? null, note: rule.note ?? null,
        allows: `${rule.from.join(', ')} must not depend on ${rule.to.join(', ')}`,
        files: fromOk.filter(Boolean).length, modules: 0,
        filePairs: pairs.reduce((s, p) => s + p.filePairs, 0),
        imports: pairs.reduce((s, p) => s + p.imports, 0),
        unenforcedImports: null, enforcedFor: null, pairs,
    };
}

export function checkRules(graph: Graph, rules: RulesFile): RuleResult[] {
    return rules.rules.map((r) => tr.span('architecture', 'rule.check', { target: r.id, targetKind: 'rule', args: { kind: r.kind } }, () => {
        const res = r.kind === 'module-access' ? checkModuleAccess(graph, r) : checkForbidden(graph, r);
        if (tr.enabled) for (const p of res.pairs) for (const v of p.violations) {
            tr.point('architecture', 'rule.violation', { target: graph.files[v.from].id, targetKind: 'file', args: { rule: r.id, to: graph.files[v.to].id, line: v.line, from_module: p.from, to_module: p.to } });
        }
        return res;
    }, (res) => ({ files: res.files, imports: res.imports, filePairs: res.filePairs, pairs: res.pairs.length })));
}
