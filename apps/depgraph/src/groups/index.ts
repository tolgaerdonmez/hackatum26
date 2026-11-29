/**
 * Feature groups: links files that belong to one feature across layers and languages.
 *
 * Order of trust: group loader (`.tnil/group-loader.js`, loader.ts; optional) > declared groups (features file, in file
 * order: `parseFeatures`) > directory-name correspondence across feature roots (dirtree.ts) > import-graph placement of
 * leftovers (attach.ts). Each step only sees files the earlier steps left unclaimed; files the loader excludes (`false`)
 * are claimed by no step and go to a bucket. Group tuning (`GroupTuning`) adjusts the generic and structural name lists
 * and the attachment thresholds of the inference steps.
 * Generated files never get a group. The inference steps (directory and import graph) also skip the other files that
 * `nonFeature` (buckets.ts) names: templates and the CI, scripts, docs and config directories at the top level or
 * directly below a package root (`packageRoots`, from the tracked build manifests); they see only
 * the edges between the files they may place. A declared group may still claim those files.
 * Every file left without a group gets a non-feature bucket (buckets.ts).
 * Workspace packages (`packageRoots`) shape the inference: generic and structural directory names match only within a
 * package (dirtree.ts), leftover files join only groups of their own package and leftover clusters are named after it
 * (attach.ts), and an inferred group that lies (almost) entirely in one package carries the package in its name
 * (`qualifyByPackage`: `canva-editor/text`), so same-named features of different packages are told apart.
 */
import type { Edge, FileNode, Group, GroupResult } from '../types.js';
import { attachLeftovers } from './attach.js';
import { bucketOf, bucketTotals, nonFeature, pythonPackages } from './buckets.js';
import { applyDeclared, declaredIds, type Declared } from './declared.js';
import { inferFromDirectories } from './dirtree.js';
import { applyLoader, resolveTuning, type GroupLoader, type GroupTuning } from './loader.js';
import { computeMetrics, cycles } from './metrics.js';
import { cmp, packageLabel, packageOf, slug, topCounts, uniqueId, type Draft, type State } from './util.js';

export { packageRoots } from './buckets.js';
export { parseFeatures, type Declared, type DeclaredGroup } from './declared.js';
export { suggestFeatures } from './suggest.js';
export { GROUP_DEFAULTS, importGroupLoader, LoaderError, type GroupLoader, type GroupTuning, type LoaderCtx, type LoaderFile, type LoaderResult } from './loader.js';

/** Optional inputs of `buildGroups`: a group loader (loader.ts) and group tuning; absent, the result is as before. */
export interface BuildGroupsOptions {
    /** `label` names the loader in evidence and errors (the CLI passes e.g. `.tnil/group-loader.js (sha256 1a2b3c4d)`). */
    loader?: { fn: GroupLoader; label: string; repo: string };
    tuning?: GroupTuning;
}

/**
 * `packageRoots` are the repository's package roots (`packageRoots` in buckets.ts over all tracked paths).
 * With `opts.loader`, the loader decides first (applyLoader): the files it assigns or excludes are out of reach of the
 * features file and the inference; excluded files also leave the import graph the attachment step sees. Throws a
 * LoaderError when the loader fails. The result then carries `loader: { assigned, excluded }` (file counts).
 */
export function buildGroups(
    files: FileNode[],
    edges: Edge[],
    declared?: Declared,
    packageRoots: string[] = [],
    opts?: BuildGroupsOptions,
): GroupResult & { loader?: { assigned: number; excluded: number } } {
    const state: State = { drafts: new Map(), assign: new Map(), tuned: resolveTuning(opts?.tuning) };
    const pkgRoots = new Set(packageRoots);
    const handwritten = files.filter((f) => !f.generated);
    let loaderStats: { assigned: number; excluded: number } | undefined;
    let excluded = new Set<string>();
    if (opts?.loader) {
        const { fn, label, repo } = opts.loader;
        const ran = applyLoader(handwritten, fn, { repo, packages: [...pkgRoots] }, label, state, declaredIds(declared));
        excluded = ran.excluded;
        loaderStats = { assigned: ran.assigned, excluded: ran.excluded.size };
    }
    // The steps below only see files the loader left undecided (all files without a loader).
    const loaderDecided = state.assign.size || excluded.size ? new Set([...state.assign.keys(), ...excluded]) : undefined;
    applyDeclared(loaderDecided ? handwritten.filter((f) => !loaderDecided.has(f.id)) : handwritten, declared, state);
    const inferable = files.filter((f) => !nonFeature(f, pkgRoots) && !excluded.has(f.id));
    const inferableIds = new Set(inferable.map((f) => f.id));
    const roots = inferFromDirectories(inferable, state, pkgRoots);
    attachLeftovers(inferable, edges.filter((e) => inferableIds.has(e.from) && inferableIds.has(e.to)), state, roots.map((r) => r.path), pkgRoots);
    qualifyByPackage(state, pkgRoots);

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
        ...(loaderStats ? { loader: loaderStats } : {}),
    };
}

/** Share of an inferred group's files that must lie in one package for the group to carry the package's name. */
export const PACKAGE_SHARE = 0.9;

/**
 * Prefixes the name of every inferred group that lies in one workspace package (>= PACKAGE_SHARE of its files) with the
 * package (`packageLabel`), unless the name already is the package's: `text` under `libs/canva-editor/` becomes
 * `canva-editor/text` (id `canva-editor-text`). Groups spanning packages (a feature with API and client parts) keep
 * their plain name. Declared groups keep the name the features file gives them.
 */
function qualifyByPackage(state: State, pkgRoots: ReadonlySet<string>): void {
    if (!pkgRoots.size) return;
    const filesOf = new Map<string, string[]>();
    for (const [f, g] of state.assign) (filesOf.get(g) ?? filesOf.set(g, []).get(g)!).push(f);
    const renames = new Map<string, string>();
    const taken = new Set([...state.drafts.keys()]);
    for (const id of [...state.drafts.keys()].sort(cmp)) {
        const d = state.drafts.get(id)!;
        const files = filesOf.get(id) ?? [];
        if (d.source !== 'inferred' || !files.length) continue;
        const counts = new Map<string, number>();
        for (const f of files) { const p = packageOf(f, pkgRoots) ?? ''; counts.set(p, (counts.get(p) ?? 0) + 1); }
        const [pkg, n] = [...counts].sort((a, b) => b[1] - a[1] || cmp(a[0], b[0]))[0];
        if (!pkg || n < PACKAGE_SHARE * files.length) continue;
        const label = packageLabel(pkg, state.tuned.generic);
        if (slug(d.name) === slug(label) || slug(d.name).startsWith(`${slug(label)}-`)) continue;
        const name = `${label}/${d.name}`;
        taken.delete(id);
        const newId = uniqueId(slug(name), taken);
        taken.add(newId);
        d.evidence.push(`named after its package: ${n} of ${files.length} files are in ${pkg}/ (${topCounts(counts, 3)})`);
        renames.set(id, newId);
        state.drafts.set(id, { ...d, id: newId, name });
    }
    if (!renames.size) return;
    const drafts = new Map<string, Draft>();
    for (const [id, d] of state.drafts) drafts.set(renames.get(id) ?? id, d);
    state.drafts.clear();
    for (const [id, d] of drafts) state.drafts.set(id, d);
    for (const [f, g] of state.assign) if (renames.has(g)) state.assign.set(f, renames.get(g)!);
}
