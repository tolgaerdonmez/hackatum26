/** Small helpers shared by the group stage. */

/** Code-unit string comparison; locale-independent so output is byte-identical everywhere. */
export function cmp(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

export function sortedKeys<V>(m: Map<string, V> | Record<string, V>): string[] {
    return (m instanceof Map ? [...m.keys()] : Object.keys(m)).sort(cmp);
}

/** Stable id from a display name: lowercase, runs of non-alphanumerics become "-". */
export function slug(name: string): string {
    const s = name
        .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
    return s || 'group';
}

/** Matching key for directory names: case and separators ignored, so `tutorial-group`, `tutorialGroup`, `tutorial_group` meet. */
export function nameKey(name: string): string {
    return name.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Directory names that denote infrastructure rather than a product feature, in any language.
 * Such directories still become groups (they are real, often large, parts of the code), but they are flagged in
 * `evidence` and weigh less when leftover files are placed (everything imports them, so importing them says little).
 * Names that the data shows are layers (repeated inside several sibling directories) are flagged too; see dirtree.ts.
 */
export const GENERIC_NAMES = new Set(
    [
        'core', 'shared', 'common', 'commons', 'util', 'utils', 'utilities', 'helper', 'helpers', 'config', 'configuration',
        'lib', 'libs', 'base', 'misc', 'internal', 'infra', 'infrastructure', 'support', 'framework', 'generic', 'global',
        'foundation', 'constants', 'types', 'interfaces', 'assets', 'resources', 'static', 'vendor', 'test', 'tests',
        'testing', 'fixtures', 'mocks', 'src', 'main', 'app', 'pkg', 'cmd',
    ].map(nameKey),
);

/**
 * Names of the folders a code base is organised by rather than its features: framework and layer folders such as
 * `components/`, `pages/`, `layout/`, `state/` or `modules/`. A directory with such a name is a feature inside one
 * package at most: `layout/` of an admin app and `layout/` of an editor library share a name, not a feature, so these
 * names (like GENERIC_NAMES) never form one group across workspace packages, and an import-graph group never takes such
 * a name from its folder. Unlike GENERIC_NAMES they still count when feature roots are scored and do not lower
 * attachment weights: inside one package `pages/` of an editor is a real feature.
 */
export const STRUCTURAL_NAMES = new Set(
    [
        'components', 'modules', 'features', 'pages', 'views', 'screens', 'routes', 'layout', 'layouts', 'state', 'store',
        'stores', 'hooks', 'services', 'ui', 'styles', 'plugins', 'providers', 'contexts', 'controllers', 'middleware',
        'middlewares', 'handlers', 'commands', 'models', 'model', 'schemas', 'entities', 'api', 'widgets', 'containers',
        'packages', 'apps',
    ].map(nameKey),
);

/** Deepest package root (`packageRoots` in buckets.ts) that contains the file or directory `id`, or undefined. */
export function packageOf(id: string, pkgRoots: ReadonlySet<string>): string | undefined {
    if (!pkgRoots.size) return undefined;
    for (let d = parentDir(id); d; d = parentDir(d)) if (pkgRoots.has(d)) return d;
    return undefined;
}

/**
 * Display name of a package: its folder name, prefixed with the parent folder when the name alone says nothing
 * (`platform/android/java/lib` -> `java-lib`, `libs/ui` -> `ui`). `generic` is the tuned GENERIC_NAMES (`Tuned`).
 */
export function packageLabel(dir: string, generic: ReadonlySet<string> = GENERIC_NAMES): string {
    const segs = dir.split('/');
    const base = segs[segs.length - 1];
    return generic.has(nameKey(base)) && segs.length > 1 ? `${segs[segs.length - 2]}-${base}` : base;
}

/** Deterministic PRNG (mulberry32) for Louvain. */
export function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export function parentDir(id: string): string {
    const i = id.lastIndexOf('/');
    return i < 0 ? '' : id.slice(0, i);
}

/** Top `n` entries of a count map as "key (count)", largest first, ties by key. */
export function topCounts(counts: Map<string, number>, n: number): string {
    const all = [...counts].sort((a, b) => b[1] - a[1] || cmp(a[0], b[0]));
    const shown = all.slice(0, n).map(([k, c]) => `${k || '.'} (${c})`);
    if (all.length > n) shown.push(`+${all.length - n} more`);
    return shown.join(', ');
}

/** Internal working state shared by the inference steps. */
export interface Draft {
    id: string;
    name: string;
    source: 'declared' | 'inferred' | 'loader';
    evidence: string[];
    /** Infrastructure rather than a feature (generic or layer name); affects attachment weights only. */
    generic: boolean;
}

export interface State {
    drafts: Map<string, Draft>;
    /** file id -> group id */
    assign: Map<string, string>;
    /** Name lists and attachment thresholds of this run (`resolveTuning` in loader.ts). */
    tuned: Tuned;
}

/**
 * Group tuning of one `buildGroups` run, resolved: GENERIC_NAMES and STRUCTURAL_NAMES with the configured names added
 * and removed (as `nameKey`s), and the attachment thresholds of attach.ts. Passed along in `State`, never module state.
 */
export interface Tuned {
    generic: ReadonlySet<string>;
    structural: ReadonlySet<string>;
    minShare: number;
    minAffinity: number;
}

/** Returns `base` or `base-2`, `base-3`, ... whichever is not taken yet. */
export function uniqueId(base: string, taken: { has(id: string): boolean }): string {
    if (!taken.has(base)) return base;
    for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}
