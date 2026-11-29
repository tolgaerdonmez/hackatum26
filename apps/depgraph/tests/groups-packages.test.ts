import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildGroups, packageRoots } from '../src/groups/index.js';
import { packageLabel, packageOf } from '../src/groups/util.js';
import { assignment, deps, group, nodes, type EdgeSpec } from './fixtures/groups.js';

// A bun/turbo style monorepo: apps/* and libs/* are workspace packages with their own package.json.
const MANIFESTS = ['package.json', 'apps/api/package.json', 'apps/admin/package.json', 'libs/editor/package.json', 'libs/ui/package.json'];
const range = (n: number, f: (i: number) => string) => Array.from({ length: n }, (_, i) => f(i + 1));
const dir = (d: string, n: number) => range(n, (i) => `${d}/f${i}.ts`);

const UI = range(8, (i) => `libs/ui/src/c${i}.tsx`);
const FILES = [
    // API modules: a feature root with five modules
    ...['announcements', 'events', 'billing', 'search', 'mail'].flatMap((m) => dir(`apps/api/src/modules/${m}`, 3)),
    // admin components: shares `announcements` and `events` with the API, plus its own `layout`
    ...['announcements', 'events', 'layout', 'dashboard'].flatMap((m) => dir(`apps/admin/src/components/${m}`, 3)),
    // an editor library with big features and its own `layout`
    ...dir('libs/editor/src/features/text', 10), ...dir('libs/editor/src/features/pages', 10), ...dir('libs/editor/src/features/canvas', 10),
    ...dir('libs/editor/src/features/layout', 3),
    // a UI kit without feature folders
    ...UI,
];
const EDGES: EdgeSpec[] = [
    // the admin's announcements feature uses the UI kit heavily; the kit's components use each other
    ...UI.flatMap((u) => dir('apps/admin/src/components/announcements', 3).map((a): EdgeSpec => [a, u])),
    ...UI.slice(1).map((u): EdgeSpec => [u, UI[0]]),
    ...UI.slice(2).map((u): EdgeSpec => [u, UI[1]]),
];
const run = () => {
    const files = nodes(FILES);
    const result = buildGroups(files, deps(EDGES), undefined, packageRoots([...MANIFESTS, ...FILES]));
    return { result, by: assignment(files) };
};

test('packageOf and packageLabel: the deepest package root, named by its folder unless that name says nothing', () => {
    const roots = new Set(['apps/api', 'libs/ui', 'platform/android/java/lib']);
    assert.equal(packageOf('apps/api/src/modules/x/a.ts', roots), 'apps/api');
    assert.equal(packageOf('apps/web/src/a.ts', roots), undefined);
    assert.equal(packageLabel('libs/ui'), 'ui');
    assert.equal(packageLabel('platform/android/java/lib'), 'java-lib');
});

test('packages: a structural folder name (layout) never joins two packages; a feature name (announcements) does', () => {
    const { result, by } = run();
    assert.ok(!result.groups.some((g) => g.files.some((f) => f.includes('/admin/')) && g.files.some((f) => f.includes('/editor/'))), 'no group mixes admin and editor');
    for (const f of [...dir('apps/admin/src/components/layout', 3), ...dir('libs/editor/src/features/layout', 3)]) assert.ok(!/^layout/.test(by[f] ?? ''), f);
    const ann = group(result, 'announcements');
    assert.equal(ann.name, 'announcements', 'a feature spanning packages keeps its plain name');
    assert.ok(ann.files.some((f) => f.startsWith('apps/api/')) && ann.files.some((f) => f.startsWith('apps/admin/')));
});

test('packages: a group inside one package carries the package name', () => {
    const { result } = run();
    const text = group(result, 'editor-text');
    assert.equal(text.name, 'editor/text');
    assert.deepEqual(text.files, dir('libs/editor/src/features/text', 10).sort());
    assert.equal(text.evidence.at(-1), 'named after its package: 10 of 10 files are in libs/editor/ (libs/editor (10))');
    assert.equal(group(result, 'editor-pages').name, 'editor/pages');
});

test('packages: a library is not filed under the app feature that uses it most; its leftovers are named after the package', () => {
    const { result, by } = run();
    for (const u of UI) assert.equal(by[u], 'ui', u);
    const ui = group(result, 'ui');
    assert.equal(ui.evidence[1], '8 of 8 files are under libs/ui/ (the workspace package the group is named after)');
});

test('packages: a leftover group that sits in one folder of its package names that folder too', () => {
    const lib = range(10, (i) => `mobile/editor/src/main/java/com/android/apksig/internal/C${i}.java`);
    const files = nodes(lib);
    const edges = deps(lib.slice(1).map((f): EdgeSpec => [f, lib[0]]));
    const result = buildGroups(files, edges, undefined, packageRoots(['mobile/editor/build.gradle', ...lib]));
    assert.deepEqual(result.groups.map((g) => [g.id, g.name, g.files.length]), [['editor-apksig', 'editor/apksig', 10]]);
});
