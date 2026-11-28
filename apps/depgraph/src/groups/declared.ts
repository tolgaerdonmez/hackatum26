import picomatch from 'picomatch';
import { isMap, isNode, isScalar, parseDocument } from 'yaml';
import type { FeaturesFile, FileNode } from '../types.js';
import { cmp, nameKey, slug, uniqueId, type State } from './util.js';

/** One declared feature group, under its key in the features file. */
export interface DeclaredGroup { key: string; name?: string; include: string[]; exclude?: string[] }

/**
 * Declared groups in a defined order. A `FeaturesFile` object cannot carry the file order: JavaScript lists
 * integer-like keys (`"2024"`) before all others, so a features file read from YAML goes through `parseFeatures`,
 * which keeps the order of the file. A plain object (tests, `suggestFeatures` output) is taken in `Object.entries`
 * order; its groups are disjoint when it comes from `suggestFeatures`, so their order does not matter there.
 */
export type Declared = FeaturesFile | DeclaredGroup[];

/** Reads a features file (YAML text) into its groups in file order. Throws on YAML errors such as duplicate keys. */
export function parseFeatures(text: string): DeclaredGroup[] {
    const doc = parseDocument(text);
    if (doc.errors.length) throw doc.errors[0];
    const groups = isMap(doc.contents) ? doc.contents.get('groups', true) : undefined;
    if (groups == null || (isScalar(groups) && groups.value == null)) return [];
    if (!isMap(groups)) throw new Error('features file: "groups" must be a map of group key to { name, include, exclude }');
    return groups.items.map((pair) => {
        const key = String(isScalar(pair.key) ? pair.key.value : pair.key);
        const def = (isNode(pair.value) ? pair.value.toJS(doc) : pair.value) as FeaturesFile['groups'][string] | null;
        return toGroup(key, def);
    });
}

function toGroup(key: string, def: FeaturesFile['groups'][string] | null | undefined): DeclaredGroup {
    return {
        key,
        ...(def?.name == null ? {} : { name: String(def.name) }),
        include: (def?.include ?? []).map(String),
        exclude: (def?.exclude ?? []).map(String),
    };
}

function ordered(declared: Declared | undefined): DeclaredGroup[] {
    if (!declared) return [];
    if (Array.isArray(declared)) return declared;
    return Object.entries(declared.groups ?? {}).map(([key, def]) => toGroup(key, def));
}

/** Ids the declared groups would take on an empty state (slug of their key), mapped to the key, in file order. */
export function declaredIds(declared: Declared | undefined): Map<string, string> {
    const out = new Map<string, string>();
    for (const g of ordered(declared)) if (!out.has(slug(g.key))) out.set(slug(g.key), g.key);
    return out;
}

/**
 * Applies `features.yml`: every file goes to the first declared group (in file order) whose `include` matches and
 * whose `exclude` does not. Overlaps are reported in the evidence of both the winning and the losing group.
 */
export function applyDeclared(files: FileNode[], declared: Declared | undefined, state: State): void {
    const opts = { dot: true };
    const groups = ordered(declared).map(({ key, name: declaredName, include, exclude = [] }) => {
        const id = uniqueId(slug(key), state.drafts);
        const name = declaredName ?? key;
        state.drafts.set(id, {
            id,
            name,
            source: 'declared',
            evidence: [
                `declared in features file as "${key}"`,
                `include: ${include.join(', ') || '(none)'}`,
                ...(exclude.length ? [`exclude: ${exclude.join(', ')}`] : []),
            ],
            generic: state.tuned.generic.has(nameKey(name)),
        });
        return {
            id,
            inc: include.length ? picomatch(include, opts) : () => false,
            exc: exclude.length ? picomatch(exclude, opts) : () => false,
        };
    });
    if (!groups.length) return;

    // overlaps.get(winner).get(loser) = number of files that matched both
    const overlaps = new Map<string, Map<string, number>>();
    for (const f of files) {
        let winner: string | undefined;
        for (const g of groups) {
            if (!g.inc(f.id) || g.exc(f.id)) continue;
            if (winner === undefined) {
                winner = g.id;
                state.assign.set(f.id, g.id);
            } else {
                const m = overlaps.get(winner) ?? new Map<string, number>();
                overlaps.set(winner, m);
                m.set(g.id, (m.get(g.id) ?? 0) + 1);
            }
        }
    }
    for (const [winner, losers] of [...overlaps].sort((a, b) => cmp(a[0], b[0]))) {
        for (const [loser, n] of [...losers].sort((a, b) => cmp(a[0], b[0]))) {
            state.drafts.get(winner)!.evidence.push(`overlap: ${n} file(s) also match later group "${loser}"; kept here (first match wins)`);
            state.drafts.get(loser)!.evidence.push(`overlap: ${n} file(s) also match earlier group "${winner}" and went there`);
        }
    }
    const counts = new Map<string, number>();
    for (const g of state.assign.values()) counts.set(g, (counts.get(g) ?? 0) + 1);
    for (const g of groups) if (!counts.get(g.id)) state.drafts.get(g.id)!.evidence.push('matched no files');
}
