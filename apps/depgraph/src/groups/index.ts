/**
 * Feature groups: links files that belong to one feature across layers and languages.
 *
 * Order of trust: declared groups (features file, in file order: `parseFeatures`) > directory-name correspondence across feature roots (dirtree.ts) >
 * import-graph placement of leftovers (attach.ts). Each step only sees files the earlier steps left unclaimed.
 * Generated files never get a group. The inference steps (directory and import graph) also skip the other files that
 * `nonFeature` (buckets.ts) names: templates and the CI, scripts, docs and config directories at the top level or
 * directly below a package root (`packageRoots`, from the tracked build manifests); they see only
 * the edges between the files they may place. A declared group may still claim those files.
 * Every file left without a group gets a non-feature bucket (buckets.ts).
 */
import type { Edge, FileNode, Group, GroupResult } from '../types.js';
import { attachLeftovers } from './attach.js';
import { bucketOf, bucketTotals, nonFeature, pythonPackages } from './buckets.js';
import { applyDeclared, type Declared } from './declared.js';
import { inferFromDirectories } from './dirtree.js';
import { computeMetrics, cycles } from './metrics.js';
import { cmp, type State } from './util.js';

export { packageRoots } from './buckets.js';
export { parseFeatures, type Declared, type DeclaredGroup } from './declared.js';
export { suggestFeatures } from './suggest.js';

/** `packageRoots` are the repository's package roots (`packageRoots` in buckets.ts over all tracked paths). */
export function buildGroups(files: FileNode[], edges: Edge[], declared?: Declared, packageRoots: string[] = []): GroupResult {
    const state: State = { drafts: new Map(), assign: new Map() };
    const pkgRoots = new Set(packageRoots);
    applyDeclared(files.filter((f) => !f.generated), declared, state);
    const inferable = files.filter((f) => !nonFeature(f, pkgRoots));
    const inferableIds = new Set(inferable.map((f) => f.id));
    const roots = inferFromDirectories(inferable, state);
    attachLeftovers(inferable, edges.filter((e) => inferableIds.has(e.from) && inferableIds.has(e.to)), state, roots.map((r) => r.path));

    const ids = [...state.drafts.keys()].sort(cmp);
    const { metrics, groupEdges } = computeMetrics(ids, files, edges, state.assign);
    const members = new Map<string, string[]>(ids.map((id) => [id, []]));
    const unassigned: string[] = [];
    const rootPaths = roots.map((r) => r.path);
    const pyPackages = pythonPackages(files);
    for (const f of files) {
        const g = state.assign.get(f.id);
        if (g === undefined) {
            delete f.group;
            f.bucket = bucketOf(f, rootPaths, pkgRoots, pyPackages);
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
    return {
        groups,
        groupEdges,
        cycles: cyc,
        largestCycle: { groups: Math.max(0, ...cyc.map((c) => c.length)), of: ids.length },
        unassigned: unassigned.sort(cmp),
        buckets: bucketTotals(files),
    };
}
