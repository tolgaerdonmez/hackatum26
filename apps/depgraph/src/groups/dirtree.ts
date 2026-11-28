/**
 * Directory-name correspondence: the first and most trusted inference signal.
 *
 * 1. Build the directory tree of all scanned files.
 * 2. Layer names: a name that repeats inside >= LAYER_SIBLINGS sibling directories (e.g. `domain`, `service`, `web`
 *    inside `artemis/exam`, `artemis/quiz`, ...) names a layer within features, not a feature. Detected from the data.
 * 3. Candidate feature roots: directories that fan out into >= MIN_FANOUT "significant" subdirectories (>= sigMin files
 *    each) without one subdirectory dominating (largest < MAX_DOMINANCE of the files).
 * 4. Each candidate is scored by how many of its non-layer, non-generic subdirectory names also occur as a
 *    subdirectory of another candidate in a different branch (neither ancestor nor descendant). Candidates are accepted
 *    greedily by score, then fan-out, then shallowness; a candidate nested in (or containing) an accepted root is
 *    skipped. This keeps `src/main/java/.../app/` and `src/main/webapp/app/` and rejects the repository root (its
 *    children `src`, `docs` match nothing) and the per-feature directories below a root (their children are layers).
 * 5. Roots are strong when their score is >= STRONG_SHARE of the best score (all roots are strong when no root
 *    scores >= 4, e.g. a repo without mirrored trees). Weak roots (`.github/`, `scripts/`, template folders) only add
 *    files to names that a strong root also has; they never start a group.
 * 6. Same-named subdirectories of different roots form one group. A name under a single strong root forms a group only
 *    when it is substantial (>= minSingle files). Unmatched directories are left for the import-graph step.
 *    Generic and structural names (`utils`, `layout`, `state`; GENERIC_NAMES and STRUCTURAL_NAMES) match only within one
 *    package (`packageOf`): `apps/admin/src/components/layout/` and `libs/editor/src/layout/` stay apart, and each part
 *    then needs minSingle files on its own unless it spans several roots of its package.
 */
import type { FileNode } from '../types.js';
import { cmp, GENERIC_NAMES, nameKey, packageOf, slug, topCounts, uniqueId, type State } from './util.js';

export const MIN_FANOUT = 4;
export const MAX_DOMINANCE = 0.6;
export const LAYER_SIBLINGS = 3;
export const STRONG_SHARE = 0.25;

interface Dir {
    path: string;
    name: string;
    depth: number;
    parent?: Dir;
    children: Map<string, Dir>;
    total: number;
}

export interface Root {
    path: string;
    /** Significant subdirectories. */
    fanout: number;
    /** Subdirectory names shared with other roots/candidates. */
    score: number;
    strong: boolean;
}

function buildTree(files: FileNode[]): Map<string, Dir> {
    const root: Dir = { path: '', name: '', depth: 0, children: new Map(), total: 0 };
    const dirs = new Map<string, Dir>([['', root]]);
    for (const f of files) {
        const parts = f.id.split('/');
        let d = root;
        d.total++;
        for (let i = 0; i < parts.length - 1; i++) {
            let c = d.children.get(parts[i]);
            if (!c) {
                const p = d.path ? `${d.path}/${parts[i]}` : parts[i];
                c = { path: p, name: parts[i], depth: d.depth + 1, parent: d, children: new Map(), total: 0 };
                d.children.set(parts[i], c);
                dirs.set(p, c);
            }
            c.total++;
            d = c;
        }
    }
    return dirs;
}

/** Name keys that repeat inside >= LAYER_SIBLINGS sibling directories, with the strongest example for evidence. */
function layerNames(dirs: Map<string, Dir>): Map<string, string> {
    const best = new Map<string, { n: number; where: string }>();
    for (const g of dirs.values()) {
        const counts = new Map<string, number>();
        for (const p of g.children.values()) for (const k of new Set([...p.children.keys()].map(nameKey))) counts.set(k, (counts.get(k) ?? 0) + 1);
        for (const [k, n] of counts) {
            const b = best.get(k);
            if (n >= LAYER_SIBLINGS && (!b || n > b.n || (n === b.n && cmp(g.path, b.where) < 0))) best.set(k, { n, where: g.path });
        }
    }
    return new Map([...best].map(([k, b]) => [k, `repeats inside ${b.n} sibling directories of ${b.where || '.'}/`]));
}

function isAncestor(a: string, b: string): boolean {
    return a === '' || b.startsWith(`${a}/`);
}

export function detectRoots(files: FileNode[], generic: ReadonlySet<string> = GENERIC_NAMES): { roots: Root[]; layers: Map<string, string>; dirs: Map<string, Dir> } {
    const dirs = buildTree(files);
    const layers = layerNames(dirs);
    const sigMin = Math.max(3, Math.round(files.length * 0.0002));
    const cands: { dir: Dir; fanout: number; keys: Set<string>; score: number }[] = [];
    for (const d of dirs.values()) {
        const sig = [...d.children.values()].filter((c) => c.total >= sigMin);
        if (sig.length < MIN_FANOUT) continue;
        const largest = Math.max(...[...d.children.values()].map((c) => c.total));
        if (largest > MAX_DOMINANCE * d.total) continue;
        cands.push({ dir: d, fanout: sig.length, keys: new Set(sig.map((c) => nameKey(c.name))), score: 0 });
    }
    // key -> candidate paths having a child with that key (any size)
    const byKey = new Map<string, string[]>();
    for (const c of cands) for (const k of new Set([...c.dir.children.keys()].map(nameKey))) (byKey.get(k) ?? byKey.set(k, []).get(k)!).push(c.dir.path);
    for (const c of cands) {
        for (const k of c.keys) {
            if (layers.has(k) || generic.has(k)) continue;
            if ((byKey.get(k) ?? []).some((p) => p !== c.dir.path && !isAncestor(p, c.dir.path) && !isAncestor(c.dir.path, p))) c.score++;
        }
    }
    cands.sort((a, b) => b.score - a.score || b.fanout - a.fanout || a.dir.depth - b.dir.depth || cmp(a.dir.path, b.dir.path));
    const accepted: Root[] = [];
    const maxScore = cands.length ? cands[0].score : 0;
    const strongMin = maxScore >= 4 ? STRONG_SHARE * maxScore : 0;
    for (const c of cands) {
        if (accepted.some((r) => isAncestor(r.path, c.dir.path) || isAncestor(c.dir.path, r.path))) continue;
        accepted.push({ path: c.dir.path, fanout: c.fanout, score: c.score, strong: c.score >= strongMin });
    }
    accepted.sort((a, b) => cmp(a.path, b.path));
    return { roots: accepted, layers, dirs };
}

interface Unit {
    root: string;
    dir: string;
    name: string;
    files: string[];
}

/**
 * Forms directory groups from the files no declared group claimed, writing into `state`. Returns the feature roots.
 * `pkgRoots` are the package roots (`packageRoots` in buckets.ts).
 */
export function inferFromDirectories(files: FileNode[], state: State, pkgRoots: ReadonlySet<string> = new Set()): Root[] {
    const { generic: genericNames, structural } = state.tuned;
    const { roots } = detectRoots(files, genericNames);
    if (!roots.length) return roots;
    const minSingle = Math.max(10, Math.round(files.length * 0.001));
    const rootByPath = new Map(roots.map((r) => [r.path, r]));

    // Units: (root, child dir) with their unclaimed files.
    const units = new Map<string, Unit>();
    for (const f of files) {
        if (state.assign.has(f.id)) continue;
        // Nearest enclosing root: walk up the path. Roots never nest, so the first hit is the only one.
        const parts = f.id.split('/');
        for (let i = parts.length - 2; i >= 0; i--) {
            const rp = parts.slice(0, i).join('/');
            if (!rootByPath.has(rp)) continue;
            const dir = parts.slice(0, i + 1).join('/');
            const u = units.get(dir) ?? units.set(dir, { root: rp, dir, name: parts[i], files: [] }).get(dir)!;
            u.files.push(f.id);
            break;
        }
    }

    // Group units by name key; fold a plural key into its singular when both exist (`exams` -> `exam`).
    const byKey = new Map<string, Unit[]>();
    for (const u of [...units.values()].sort((a, b) => cmp(a.dir, b.dir))) {
        const k = nameKey(u.name);
        (byKey.get(k) ?? byKey.set(k, []).get(k)!).push(u);
    }
    const merged = new Map<string, string>();
    for (const k of [...byKey.keys()].sort(cmp)) {
        if (k.length > 3 && k.endsWith('s') && byKey.has(k.slice(0, -1))) {
            byKey.get(k.slice(0, -1))!.push(...byKey.get(k)!);
            byKey.delete(k);
            merged.set(k.slice(0, -1), k);
        }
    }

    // Generic and structural names match within one package only.
    const parts: [string, Unit[], string?][] = [];
    for (const k of [...byKey.keys()].sort(cmp)) {
        const us = byKey.get(k)!;
        if (!genericNames.has(k) && !structural.has(k)) { parts.push([k, us]); continue; }
        const byPkg = new Map<string, Unit[]>();
        for (const u of us) { const p = packageOf(u.dir, pkgRoots) ?? ''; (byPkg.get(p) ?? byPkg.set(p, []).get(p)!).push(u); }
        for (const p of [...byPkg.keys()].sort(cmp)) parts.push([k, byPkg.get(p)!, byPkg.size > 1 ? p : undefined]);
    }

    for (const [k, us, pkg] of parts) {
        const nFiles = us.reduce((s, u) => s + u.files.length, 0);
        const rootsHere = [...new Set(us.map((u) => u.root))].sort(cmp);
        const strongRoots = rootsHere.filter((r) => rootByPath.get(r)!.strong);
        if (!strongRoots.length) continue; // weak roots never start a group
        if (rootsHere.length < 2 && nFiles < minSingle) continue; // leftovers for the import-graph step
        // Display name: the spelling with most files, ties by code order.
        const spell = new Map<string, number>();
        for (const u of us) spell.set(u.name, (spell.get(u.name) ?? 0) + u.files.length);
        const name = [...spell].sort((a, b) => b[1] - a[1] || cmp(a[0], b[0]))[0][0];
        let id = slug(name);
        if (state.drafts.has(id)) id = uniqueId(`${id}-inferred`, state.drafts);
        const evidence = [
            rootsHere.length > 1
                ? `directory name "${name}" occurs under ${rootsHere.length} feature roots`
                : `directory name "${name}" occurs under 1 feature root and is substantial (${nFiles} files >= ${minSingle})`,
            `directories: ${topCounts(new Map(us.map((u) => [`${u.dir}/`, u.files.length])), 12)}`,
            `feature roots: ${rootsHere.map((r) => { const x = rootByPath.get(r)!; return `${r || '.'}/ (${x.strong ? 'strong' : 'weak'}; fan-out ${x.fanout}, ${x.score} subdirectory names shared with other roots)`; }).join('; ')}`,
        ];
        if (merged.has(k)) evidence.push(`plural spelling "${merged.get(k)}" folded in`);
        if (pkg !== undefined) evidence.push(`structural name: "${name}" directories are matched within one package only (${pkg || 'outside packages'}${pkg ? '/' : ''})`);
        // Only the fixed list flags a group: a feature name can also repeat as a subfolder elsewhere (test helpers
        // per feature), so the data-driven layer names are used for root scoring only.
        const generic = genericNames.has(k);
        if (generic) evidence.push(`generic name: "${name}" usually holds infrastructure, not a feature`);
        state.drafts.set(id, { id, name, source: 'inferred', evidence, generic });
        for (const u of us) for (const f of u.files) state.assign.set(f, id);
    }
    return roots;
}
