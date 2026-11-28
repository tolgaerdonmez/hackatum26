/**
 * Feature groups: links files that belong to one feature across layers and languages.
 *
 * Order of trust: declared groups (features file) > directory-name correspondence across feature roots (dirtree.ts) >
 * import-graph placement of leftovers (attach.ts). Each step only sees files the earlier steps left unclaimed.
 * Generated files (FileNode.generated) never get a group.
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
    // Generated files never get a group; the inference steps see only the edges between the files they may place.
    applyDeclared(files.filter((f) => !f.generated), declared, state);
    const inferable = files.filter((f) => !f.generated);
    const inferableIds = new Set(inferable.map((f) => f.id));
    const roots = inferFromDirectories(inferable, state);
    attachLeftovers(inferable, edges.filter((e) => inferableIds.has(e.from) && inferableIds.has(e.to)), state, roots.map((r) => r.path));

    const ids = [...state.drafts.keys()].sort(cmp);
    const { metrics, groupEdges } = computeMetrics(ids, files, edges, state.assign);
    const members = new Map<string, string[]>(ids.map((id) => [id, []]));
    const unassigned: string[] = [];
    for (const f of files) {
        const g = state.assign.get(f.id);
        if (g === undefined) {
            delete f.group;
            if (f.generated) f.bucket = 'generated'; else delete f.bucket;
            unassigned.push(f.id);
        } else {
            f.group = g;
            delete f.bucket;
            members.get(g)!.push(f.id);
        }
    }
    const groups: Group[] = ids.map((id) => {
        const d = state.drafts.get(id)!;
        return { id, name: d.name, source: d.source, files: members.get(id)!.sort(cmp), evidence: d.evidence, metrics: metrics.get(id)! };
    });
    const cyc = cycles(ids, groupEdges);
    // TODO(builder B): buckets for the other unassigned files.
    const gen = files.filter((f) => f.bucket === 'generated');
    const buckets: GroupResult['buckets'] = gen.length ? [{ id: 'generated', files: gen.length, loc: gen.reduce((s, f) => s + f.loc.code, 0) }] : [];
    return { groups, groupEdges, cycles: cyc, largestCycle: { groups: Math.max(0, ...cyc.map((c) => c.length)), of: ids.length }, unassigned: unassigned.sort(cmp), buckets };
}
