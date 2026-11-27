import picomatch from 'picomatch';
import type { FeaturesFile, FileNode } from '../types.js';
import { cmp, nameKey, GENERIC_NAMES, slug, uniqueId, type State } from './util.js';

/**
 * Applies `features.yml`: every file goes to the first declared group (in file order) whose `include` matches and
 * whose `exclude` does not. Overlaps are reported in the evidence of both the winning and the losing group.
 */
export function applyDeclared(files: FileNode[], declared: FeaturesFile | undefined, state: State): void {
    const entries = Object.entries(declared?.groups ?? {});
    const opts = { dot: true };
    const groups = entries.map(([key, def]) => {
        const include = (def?.include ?? []).map(String);
        const exclude = (def?.exclude ?? []).map(String);
        const id = uniqueId(slug(key), state.drafts);
        const name = def?.name ?? key;
        state.drafts.set(id, {
            id,
            name,
            source: 'declared',
            evidence: [
                `declared in features file as "${key}"`,
                `include: ${include.join(', ') || '(none)'}`,
                ...(exclude.length ? [`exclude: ${exclude.join(', ')}`] : []),
            ],
            generic: GENERIC_NAMES.has(nameKey(name)),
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
