/**
 * The reference architecture: the optimal target structure of the codebase, written by the reduce agent with
 * record_reference and validated here. reference.json is the record, reference.md is rendered from it.
 */
import type { Analysis } from '../../arch-agent/src/analysis.ts';
import { normalise } from '../../arch-agent/src/analysis.ts';
import type { NoteItem } from './notes.ts';

export const MODULE_KINDS = ['feature', 'shared-kernel', 'platform', 'integration', 'application', 'peripheral'] as const;
export const ACTIONS = ['keep', 'split', 'merge', 'move-parts', 'rename', 'extract', 'dissolve'] as const;
export const GAP_KINDS = ['boundary', 'dependency', 'placement', 'interface', 'duplication', 'layering', 'cycle'] as const;
export const SEVERITY = ['high', 'medium', 'low'] as const;

export interface TargetModule {
    name: string; kind: (typeof MODULE_KINDS)[number]; responsibility: string; owns: string[]; public_interface: string[];
    may_depend_on: string[]; current: string[];
}
export interface Gap {
    id: string; title: string; kind: (typeof GAP_KINDS)[number]; modules: string[]; current: string; target: string; fix: string;
    severity: (typeof SEVERITY)[number]; notes: string[]; locations: { path: string; start_line: number; end_line?: number }[];
}
export const EXTERNAL_KINDS = ['database', 'message-broker', 'cloud-service', 'external-service', 'identity-provider', 'file-storage', 'other'] as const;
export interface External { name: string; kind: (typeof EXTERNAL_KINDS)[number]; purpose: string; used_by: string[] }

export interface Reference {
    paradigm: string; summary: string; principles: string[];
    /** External systems the code runs against (datastores, brokers, cloud and third-party services) and the target modules that use them. */
    externals?: External[];
    layers: { name: string; responsibility: string; may_depend_on: string[] }[];
    modules: TargetModule[];
    rules: { id: string; statement: string; kind: string; rationale: string }[];
    mapping: { current: string; target: string[]; action: (typeof ACTIONS)[number]; detail: string }[];
    gaps: Gap[];
    rationale: string;
}

/** A cycle in the target modules' may_depend_on, or null. */
export function findCycle(mods: { name: string; may_depend_on: string[] }[]): string[] | null {
    const adj = new Map(mods.map((m) => [m.name, m.may_depend_on]));
    const state = new Map<string, number>();
    const stack: string[] = [];
    const visit = (v: string): string[] | null => {
        state.set(v, 1); stack.push(v);
        for (const w of adj.get(v) ?? []) {
            if (!adj.has(w)) continue;
            if (state.get(w) === 1) return [...stack.slice(stack.indexOf(w)), w];
            if (!state.get(w)) { const c = visit(w); if (c) return c; }
        }
        state.set(v, 2); stack.pop();
        return null;
    };
    for (const m of [...adj.keys()].sort()) if (!state.get(m)) { const c = visit(m); if (c) return c; }
    return null;
}

/** Validates (and normalises) a recorded reference; returns the errors. Gap ids are assigned in order (G1, G2, ...). */
export function validateReference(a: Analysis, ref: any, current: string[], notes: Map<string, NoteItem>): string[] {
    const errors: string[] = [];
    const mods: TargetModule[] = ref?.modules ?? [];
    const names = new Set<string>();
    if (!mods.length) errors.push('modules: the target architecture needs its modules');
    for (const m of mods) {
        if (names.has(m.name)) errors.push('modules: ' + m.name + ' twice');
        names.add(m.name);
        if (!MODULE_KINDS.includes(m.kind as any)) errors.push('module ' + m.name + ': kind must be one of ' + MODULE_KINDS.join(', '));
        if (String(m.responsibility ?? '').length < 20) errors.push('module ' + m.name + ': responsibility needs a sentence');
    }
    for (const m of mods) {
        const bad = (m.may_depend_on ?? []).filter((d) => !names.has(d) || d === m.name);
        if (bad.length) errors.push('module ' + m.name + ': may_depend_on names no other target module: ' + bad.join(', '));
        const badCur = (m.current ?? []).filter((c) => !current.includes(c));
        if (badCur.length) errors.push('module ' + m.name + ': current names unknown current modules: ' + badCur.join(', '));
    }
    for (const x of ref?.externals ?? []) {
        if (names.has(x.name)) errors.push('external ' + x.name + ' has the name of a target module');
        const bad = (x.used_by ?? []).filter((m: string) => !names.has(m));
        if (bad.length || !(x.used_by ?? []).length) errors.push('external ' + x.name + ': used_by must name the target modules that use it' + (bad.length ? '; unknown: ' + bad.join(', ') : ''));
    }
    const cyc = findCycle(mods);
    if (cyc) errors.push('the target module dependencies have a cycle: ' + cyc.join(' -> ') + '; an optimal structure is acyclic (move the shared part into a module both depend on, or invert one direction through an interface)');
    const layers = new Set((ref?.layers ?? []).map((l: any) => l.name));
    for (const l of ref?.layers ?? []) {
        const bad = (l.may_depend_on ?? []).filter((d: string) => !layers.has(d));
        if (bad.length) errors.push('layer ' + l.name + ': may_depend_on names unknown layers: ' + bad.join(', '));
    }
    const mapped = new Map<string, number>();
    for (const m of ref?.mapping ?? []) {
        if (!current.includes(m.current)) errors.push('mapping: ' + m.current + ' is not a current module');
        mapped.set(m.current, (mapped.get(m.current) ?? 0) + 1);
        const bad = (m.target ?? []).filter((t: string) => !names.has(t));
        if (bad.length || !(m.target ?? []).length) errors.push('mapping ' + m.current + ': target must name target modules' + (bad.length ? '; unknown: ' + bad.join(', ') : ''));
        if (!ACTIONS.includes(m.action)) errors.push('mapping ' + m.current + ': action must be one of ' + ACTIONS.join(', '));
    }
    const missing = current.filter((c) => !mapped.has(c));
    if (missing.length) errors.push('mapping: every current module needs one entry; missing: ' + missing.join(', '));
    const twice = [...mapped].filter(([, n]) => n > 1).map(([c]) => c);
    if (twice.length) errors.push('mapping: one entry per current module; twice: ' + twice.join(', '));
    const gaps: Gap[] = ref?.gaps ?? [];
    if (!gaps.length) errors.push('gaps: list where the current code differs from the target');
    gaps.forEach((g, k) => {
        g.id = 'G' + (k + 1);
        const w = 'gap ' + g.id + ' "' + String(g.title ?? '').slice(0, 50) + '"';
        if (!GAP_KINDS.includes(g.kind as any)) errors.push(w + ': kind must be one of ' + GAP_KINDS.join(', '));
        if (!SEVERITY.includes(g.severity as any)) errors.push(w + ': severity must be high, medium or low');
        const unknown = (g.notes ?? []).filter((n) => !notes.has(n));
        if (!(g.notes ?? []).length || unknown.length) errors.push(w + ': notes must cite the note ids it rests on' + (unknown.length ? '; unknown: ' + unknown.join(', ') : ''));
        const evPaths = new Set((g.notes ?? []).flatMap((n) => notes.get(n)?.evidence.map((l) => l.path) ?? []));
        if (!(g.locations ?? []).length) errors.push(w + ': locations: the code lines that show the gap, from its notes\' evidence');
        for (const l of g.locations ?? []) {
            const rel = normalise(String(l.path ?? ''));
            l.path = rel;
            const n = a.lineCount(rel);
            if (n === undefined) { errors.push(w + ': ' + rel + ' is not a file in the scope'); continue; }
            if (!evPaths.has(rel)) errors.push(w + ': ' + rel + ' is not in the evidence of the notes it cites');
            const e = l.end_line ?? l.start_line;
            if (!(l.start_line >= 1 && e >= l.start_line && e <= n)) errors.push(w + ': ' + rel + ':' + l.start_line + '-' + e + ' is outside the file (1-' + n + ')');
        }
        const badM = (g.modules ?? []).filter((m) => !current.includes(m) && !names.has(m));
        if (badM.length) errors.push(w + ': modules must be current or target modules; unknown: ' + badM.join(', '));
    });
    return errors;
}

/** Target module dependencies the current code has in the opposite or a forbidden direction (deterministic check). */
export function forbiddenCurrentDeps(ref: Reference, edges: { from: string; to: string; imports: number }[]) {
    const target = new Map<string, string[]>();
    for (const m of ref.mapping) target.set(m.current, m.target);
    const allowed = new Map(ref.modules.map((m) => [m.name, new Set(m.may_depend_on)]));
    const out: { from: string; to: string; imports: number; targetFrom: string; targetTo: string }[] = [];
    for (const e of edges) {
        const tf = target.get(e.from), tt = target.get(e.to);
        if (!tf || !tt || tf.length !== 1 || tt.length !== 1) continue; // split modules: not decidable at module level
        if (tf[0] === tt[0] || allowed.get(tf[0])?.has(tt[0])) continue;
        out.push({ ...e, targetFrom: tf[0], targetTo: tt[0] });
    }
    return out;
}

export function referenceMarkdown(ref: Reference, meta: { repo: string; commit: string; model: string }, forbidden: ReturnType<typeof forbiddenCurrentDeps>): string {
    const L: string[] = [];
    L.push('# Reference architecture of ' + meta.repo, '', 'Commit ' + meta.commit.slice(0, 10) + ', written by arch-reference-agent (reduce, ' + meta.model + ') from the filtered map notes, the architecture style and the rule registry.', '');
    L.push('**Paradigm:** ' + ref.paradigm, '', ref.summary, '', '## Principles', '', ...ref.principles.map((p) => '- ' + p), '');
    if (ref.layers?.length) {
        L.push('## Layers inside a module', '', '| Layer | Responsibility | May depend on |', '| --- | --- | --- |');
        for (const l of ref.layers) L.push('| ' + l.name + ' | ' + l.responsibility + ' | ' + (l.may_depend_on.join(', ') || '-') + ' |');
        L.push('');
    }
    L.push('## Target modules', '', '| Module | Kind | Responsibility | Public interface | May depend on | From current |', '| --- | --- | --- | --- | --- | --- |');
    for (const m of ref.modules) L.push('| ' + [m.name, m.kind, m.responsibility, m.public_interface.join('; ') || '-', m.may_depend_on.join(', ') || '-', m.current.join(', ') || 'new'].map((x) => String(x).replace(/\|/g, '/')).join(' | ') + ' |');
    if (ref.externals?.length) {
        L.push('', '## External systems', '', '| System | Kind | Purpose | Used by |', '| --- | --- | --- | --- |');
        for (const x of ref.externals) L.push('| ' + x.name + ' | ' + x.kind + ' | ' + x.purpose.replace(/\|/g, '/') + ' | ' + x.used_by.join(', ') + ' |');
    }
    L.push('', '## Rules', '', ...ref.rules.map((r) => '- **' + r.id + '** (' + r.kind + '): ' + r.statement + ' ' + r.rationale), '');
    L.push('## Current to target', '', '| Current | Action | Target | Detail |', '| --- | --- | --- | --- |');
    for (const m of ref.mapping) L.push('| ' + m.current + ' | ' + m.action + ' | ' + m.target.join(', ') + ' | ' + m.detail.replace(/\|/g, '/') + ' |');
    L.push('', '## Gaps between the current code and the target', '');
    for (const g of ref.gaps) {
        L.push('### ' + g.id + ' ' + g.title + ' (' + g.kind + ', ' + g.severity + ')', '', '- Modules: ' + g.modules.join(', '), '- Now: ' + g.current, '- Target: ' + g.target, '- Fix: ' + g.fix,
            '- Where: ' + g.locations.map((l) => l.path + ':' + l.start_line + (l.end_line && l.end_line !== l.start_line ? '-' + l.end_line : '')).join(', '), '- Notes: ' + g.notes.join(', '), '');
    }
    if (forbidden.length) {
        L.push('## Current module dependencies the target forbids (deterministic check)', '', 'Imports between current modules that map to target modules the reference does not let depend on each other.', '', '| From | To | Imports | Target |', '| --- | --- | ---: | --- |');
        for (const f of forbidden.slice(0, 40)) L.push('| ' + f.from + ' | ' + f.to + ' | ' + f.imports + ' | ' + f.targetFrom + ' -> ' + f.targetTo + ' |');
        if (forbidden.length > 40) L.push('', '... ' + (forbidden.length - 40) + ' more in reference.json');
        L.push('');
    }
    L.push('## Rationale', '', ref.rationale, '');
    return L.join('\n');
}
