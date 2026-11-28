/**
 * Feature groups: links files that belong to one feature across layers and languages.
 *
 * Order of trust: declared groups (features file) > directory-name correspondence across feature roots (dirtree.ts) >
 * import-graph placement of leftovers (attach.ts). Each step only sees files the earlier steps left unclaimed.
 */
import type { Edge, FeaturesFile, FileNode, Group, GroupResult } from '../types.js';
import { attachLeftovers } from './attach.js';
import { applyDeclared } from './declared.js';
import { inferFromDirectories } from './dirtree.js';
import { computeMetrics, cycles } from './metrics.js';
import { cmp, type State } from './util.js';

export { suggestFeatures } from './suggest.js';

export function buildGroups(files: FileNode[], edges: Edge[], declared?: FeaturesFile): GroupResult {
    const state: State = { drafts: new Map(), assign: new Map() };
    applyDeclared(files, declared, state);
    const roots = inferFromDirectories(files, state);
    attachLeftovers(files, edges, state, roots.map((r) => r.path));

    const ids = [...state.drafts.keys()].sort(cmp);
    const { metrics, groupEdges } = computeMetrics(ids, files, edges, state.assign);
    const members = new Map<string, string[]>(ids.map((id) => [id, []]));
    const unassigned: string[] = [];
    for (const f of files) {
        const g = state.assign.get(f.id);
        if (g === undefined) {
            delete f.group;
            unassigned.push(f.id);
        } else {
            f.group = g;
            members.get(g)!.push(f.id);
        }
    }
    const groups: Group[] = ids.map((id) => {
        const d = state.drafts.get(id)!;
        return { id, name: d.name, source: d.source, files: members.get(id)!.sort(cmp), evidence: d.evidence, metrics: metrics.get(id)! };
    });
    const cyc = cycles(ids, groupEdges);
    // TODO(builder B): production-only metrics/edges/cycles, buckets for unassigned files.
    return { groups, groupEdges, cycles: cyc, largestCycle: { groups: Math.max(0, ...cyc.map((c) => c.length)), of: ids.length }, unassigned: unassigned.sort(cmp), buckets: [] };
}
