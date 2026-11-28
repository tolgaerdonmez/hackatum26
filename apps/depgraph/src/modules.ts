/**
 * Declared modules: how the repository's developers split it (`modules/<repo>.yml`, see modules/README.md).
 * Each file gets the module named by the first entry whose scope and regex match it, or none. Deterministic.
 */
import picomatch from 'picomatch';
import type { DeclaredModules, FileNode, ModulesFile } from './types.js';

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Validates a parsed modules file; throws with a readable message. */
export function validateModules(raw: unknown): ModulesFile {
    const m = raw as ModulesFile;
    if (!m || typeof m !== 'object' || !Array.isArray(m.modules) || !m.modules.length) throw new Error('modules file: expected a non-empty top-level `modules:` list');
    m.modules.forEach((e, i) => {
        const at = `modules[${i}]${e && typeof e.name === 'string' ? ` (${e.name})` : ''}`;
        if (!e || typeof e.name !== 'string' || !e.name) throw new Error(`${at}: needs a name`);
        if (!Array.isArray(e.scope) || !e.scope.length || e.scope.some((s) => typeof s !== 'string')) throw new Error(`${at}: needs scope globs`);
        if (typeof e.module !== 'string') throw new Error(`${at}: needs a module regex`);
        let re: RegExp;
        try { re = new RegExp(e.module); } catch (err) { throw new Error(`${at}: invalid module regex: ${(err as Error).message}`); }
        if (!re.source.includes('?<module>')) throw new Error(`${at}: the module regex needs a named group (?<module>...)`);
    });
    if (m.aliases !== undefined && (typeof m.aliases !== 'object' || m.aliases === null || Array.isArray(m.aliases))) throw new Error('modules file: aliases must be a mapping');
    if (m.shared !== undefined && (!Array.isArray(m.shared) || m.shared.some((s) => typeof s !== 'string'))) throw new Error('modules file: shared must be a list of module names');
    return m;
}

/** Module of every file (aligned with `files`), the sorted module names and how many files each entry assigned. */
export function assignModules(files: FileNode[], spec: ModulesFile, file: string): DeclaredModules {
    const entries = spec.modules.map((e) => ({ name: e.name, inScope: picomatch(e.scope, { dot: true }), re: new RegExp(e.module) }));
    const aliases = spec.aliases ?? {};
    const perEntry = new Map<string, number>(entries.map((e) => [e.name, 0]));
    const part: (string | null)[] = [];
    const layer: (string | null)[] = [];
    const assignment = files.map((f) => {
        for (const e of entries) {
            if (!e.inScope(f.id)) continue;
            const m = e.re.exec(f.id);
            const name = m?.groups?.module;
            if (!m || !name) continue;
            perEntry.set(e.name, perEntry.get(e.name)! + 1);
            part.push(e.name);
            // the path below the module root: its first folder is the layer
            const rest = f.id.slice(m.index + m[0].length).replace(/^\/+/, '').split('/');
            layer.push(rest.length > 1 ? rest[0] : '(root)');
            return aliases[name] ?? name;
        }
        part.push(null);
        layer.push(null);
        return null;
    });
    const modules = [...new Set(assignment.filter((m): m is string => m !== null))].sort(cmp);
    return {
        file,
        source: spec.source ?? null,
        note: spec.note ?? null,
        modules,
        assigned: assignment.filter((m) => m !== null).length,
        entries: [...perEntry].map(([name, files]) => ({ name, files })),
        assignment,
        part,
        layer,
        shared: [...new Set(spec.shared ?? [])].sort(cmp),
    };
}
