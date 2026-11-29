import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { buildGroups, GROUP_DEFAULTS, importGroupLoader, LoaderError, type GroupLoader, type GroupTuning } from '../src/groups/index.js';
import type { FileNode } from '../src/types.js';
import { assignment, deps, group, MIRRORED, MIRRORED_EXPECTED, nodes, shape, shuffled } from './fixtures/groups.js';

const J = 'src/main/java/app';
const W = 'web/app';
const LABEL = 'test-loader.js (sha256 00000000)';

const run = (loader?: GroupLoader, declared?: Parameters<typeof buildGroups>[2], o: { tuning?: GroupTuning; ids?: string[]; pkgs?: string[] } = {}) => {
    const files = nodes(o.ids ?? MIRRORED.files);
    const result = buildGroups(files, deps(MIRRORED.edges), declared, o.pkgs ?? [], {
        ...(loader ? { loader: { fn: loader, label: LABEL, repo: 'mirrored' } } : {}),
        ...(o.tuning ? { tuning: o.tuning } : {}),
    });
    return { files, result, by: assignment(files), node: (id: string) => files.find((f) => f.id === id)! };
};

/** Plugins by string, admin by object with reasons, two files excluded, everything else undecided. */
const loader: GroupLoader = (f) => {
    if (f.path.startsWith('plugins/')) return 'Plugins';
    if (f.path.startsWith(`${W}/admin/`)) {
        if (f.path.endsWith('stats.ts')) return false;
        return { group: 'admin', reason: f.path.includes('admin.') ? 'admin.* file' : 'admin folder' };
    }
    if (f.path === `${W}/exam/exam.model.ts`) return false;
    return null;
};

const expectLoaderError = (fn: () => unknown, ...parts: (string | RegExp)[]) =>
    assert.throws(fn, (e: unknown) => {
        assert.ok(e instanceof LoaderError, `expected a LoaderError, got ${String(e)}`);
        for (const p of parts) typeof p === 'string' ? assert.ok(e.message.includes(p), `"${e.message}" lacks "${p}"`) : assert.match(e.message, p);
        return true;
    });

test('loader: assigns by string and by object, with source "loader" and provenance evidence', () => {
    const { result, by } = run(loader);
    for (let i = 0; i < 8; i++) assert.equal(by[`plugins/gen/step${i}.ts`], 'plugins');
    for (const f of ['admin.component.ts', 'admin.helper.ts', 'banner.ts', 'lonely.ts', 'mixed.ts']) assert.equal(by[`${W}/admin/${f}`], 'admin', f);
    const plugins = group(result, 'plugins');
    assert.equal(plugins.name, 'Plugins');
    assert.equal(plugins.source, 'loader');
    assert.deepEqual(plugins.evidence, [`assigned by ${LABEL}: 8 files`]);
    const admin = group(result, 'admin');
    assert.equal(admin.source, 'loader');
    assert.deepEqual(admin.evidence, [`assigned by ${LABEL}: 5 files`, 'reason: admin folder (3 files)', 'reason: admin.* file (2 files)']);
    assert.deepEqual(result.loader, { assigned: 13, excluded: 2 });
});

test('loader: evidence keeps the top three reasons, ties broken by reason text', () => {
    const ids = ['x/a.ts', 'x/b.ts', 'x/c.ts', 'x/d.ts', 'x/e.ts', 'x/f.ts'];
    const reasons: Record<string, string> = { 'x/a.ts': 'r-d', 'x/b.ts': 'r-c', 'x/c.ts': 'r-b', 'x/d.ts': 'r-a', 'x/e.ts': 'r-a', 'x/f.ts': 'r-z' };
    const { result } = run((f) => ({ group: 'x', reason: reasons[f.path] }), undefined, { ids });
    assert.deepEqual(group(result, 'x').evidence, [`assigned by ${LABEL}: 6 files`, 'reason: r-a (2 files)', 'reason: r-b (1 files)', 'reason: r-c (1 files)', '+2 more reasons']);
});

test('loader: false keeps a file out of every group; it lands in a bucket, never in the import-graph attachment', () => {
    const { by, node, result } = run(loader);
    // stats.ts would join quiz through its imports, exam.model.ts would be in exam by its directory
    assert.equal(MIRRORED_EXPECTED[`${W}/admin/stats.ts`], 'quiz');
    assert.equal(MIRRORED_EXPECTED[`${W}/exam/exam.model.ts`], 'exam');
    for (const f of [`${W}/admin/stats.ts`, `${W}/exam/exam.model.ts`]) {
        assert.equal(by[f], null, f);
        assert.equal(node(f).bucket, 'other', f);
        assert.ok(result.unassigned.includes(f));
    }
    // a features file cannot claim an excluded file either
    const d = run(loader, { groups: { everything: { include: ['**'] } } });
    assert.equal(d.by[`${W}/admin/stats.ts`], null);
    assert.equal(d.by[`${W}/quiz/quiz.model.ts`], 'everything');
});

test('loader: undecided files fall through to the features file, then to inference', () => {
    const { by, result } = run(loader, { groups: { quizzes: { include: ['**/quiz/**', 'plugins/**'] } } });
    for (const f of MIRRORED.files.filter((x) => x.includes('/quiz/'))) assert.equal(by[f], 'quizzes', f);
    assert.equal(group(result, 'quizzes').source, 'declared');
    // the loader decided first: plugins/ stays with the loader group although the features file matches it
    assert.equal(by['plugins/gen/step0.ts'], 'plugins');
    for (const f of MIRRORED.files.filter((x) => x.includes('/exam/') && !x.endsWith('exam.model.ts'))) assert.equal(by[f], 'exam', f);
    assert.equal(group(result, 'exam').source, 'inferred');
    assert.equal(group(result, 'tutorial-group').source, 'inferred');
});

test('loader: files arrive in cmp order as frozen plain objects, with the package and a frozen ctx', () => {
    const seen: string[] = [];
    const ids = shuffled(MIRRORED.files, 3);
    run((f, ctx) => {
        assert.ok(Object.isFrozen(f) && Object.isFrozen(ctx) && Object.isFrozen(ctx.packages));
        assert.deepEqual(Object.keys(f), ['path', 'lang', 'test', 'loc', 'package']);
        assert.deepEqual(ctx, { repo: 'mirrored', packages: ['plugins', 'web'] });
        assert.equal(f.package, f.path.startsWith('web/') ? 'web' : f.path.startsWith('plugins/') ? 'plugins' : null);
        assert.equal(f.loc, 10);
        seen.push(f.path);
        return null;
    }, undefined, { ids, pkgs: ['web', 'plugins'] });
    const sorted = [...MIRRORED.files].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    assert.deepEqual(seen, [...sorted, ...sorted]); // called twice over all files
});

test('loader: generated files are never passed to it', () => {
    const files: FileNode[] = nodes(MIRRORED.files);
    files.find((f) => f.id === 'plugins/gen/step0.ts')!.generated = true;
    const seen = new Set<string>();
    const r = buildGroups(files, deps(MIRRORED.edges), undefined, [], { loader: { fn: (f) => { seen.add(f.path); return 'all'; }, label: LABEL, repo: 'r' } });
    assert.ok(!seen.has('plugins/gen/step0.ts'));
    assert.equal(files.find((f) => f.id === 'plugins/gen/step0.ts')!.bucket, 'generated');
    assert.equal(group(r, 'all').files.length, MIRRORED.files.length - 1);
});

test('loader: a group whose id is a features file key is an error naming the file', () => {
    expectLoaderError(() => run((f) => (f.path.startsWith('plugins/') ? 'Quizzes' : null), { groups: { quizzes: { include: ['**/quiz/**'] } } }),
        LABEL, 'plugins/gen/step0.ts', '"quizzes"');
    // two spellings of one id
    expectLoaderError(() => run((f) => (f.path.startsWith('plugins/gen/step0') ? 'a b' : f.path.startsWith('plugins/') ? 'a-b' : null)), 'plugins/gen/step1.ts', '"a-b"');
});

test('loader: Promise, throw and bad group names are errors naming the file', () => {
    const at = 'web/app/quiz/quiz.model.ts';
    const only = (v: unknown): GroupLoader => (f) => (f.path === at ? (v as string) : null);
    expectLoaderError(() => run(only(Promise.resolve('quiz'))), LABEL, at, 'Promise');
    expectLoaderError(() => run(only(Promise.reject(new Error('late')))), at, 'Promise');
    expectLoaderError(() => run((f) => { if (f.path === at) throw new Error('boom'); return null; }), at, 'boom');
    expectLoaderError(() => run(only(42)), at, 'string');
    expectLoaderError(() => run(only(true)), at, 'string');
    expectLoaderError(() => run(only({ group: 7 })), at, 'string');
    expectLoaderError(() => run(only({ group: 'x', reason: 3 })), at, 'reason');
    expectLoaderError(() => run(only('')), at, 'empty');
    expectLoaderError(() => run(only('   ')), at, 'empty');
    expectLoaderError(() => run(only('x'.repeat(81))), at, '80');
    assert.doesNotThrow(() => run(only('x'.repeat(80))));
});

test('loader: a loader that answers differently on the second call is rejected', () => {
    let calls = 0;
    expectLoaderError(() => run(() => (calls++ < MIRRORED.files.length ? 'a' : 'b')), 'group-loader is not deterministic', 'docs/README.md');
    let n = 0;
    expectLoaderError(() => run((f) => ({ group: 'a', reason: f.path === 'docs/README.md' ? `call ${n++}` : undefined })), 'not deterministic');
});

test('loader: shuffled input files and edges give identical output', () => {
    const base = run(loader, { groups: { quizzes: { include: ['**/quiz/**'] } } });
    for (const seed of [1, 2, 3]) {
        const files = shuffled(nodes(MIRRORED.files), seed);
        const r = buildGroups(files, shuffled(deps(MIRRORED.edges), seed + 100), { groups: { quizzes: { include: ['**/quiz/**'] } } }, [], { loader: { fn: loader, label: LABEL, repo: 'mirrored' } });
        assert.deepEqual(shape(r), shape(base.result));
        assert.deepEqual(assignment(files), base.by);
        assert.deepEqual(r.buckets, base.result.buckets);
        assert.deepEqual(r.loader, base.result.loader);
    }
});

test('tuning: removing a generic name and lowering the attachment thresholds change inference', () => {
    // stats.ts imports quiz twice and core four times; core is generic (weight 0.25 each), so quiz wins by default
    const noCore = run(undefined, undefined, { tuning: { ...GROUP_DEFAULTS, genericNames: { add: [], remove: ['Core'] } } });
    assert.equal(noCore.by[`${W}/admin/stats.ts`], 'core');
    assert.ok(!group(noCore.result, 'core').evidence.some((e) => e.startsWith('generic name')));
    // adding a generic name flags the group
    const quizGeneric = run(undefined, undefined, { tuning: { ...GROUP_DEFAULTS, genericNames: { add: ['quiz'], remove: [] } } });
    assert.ok(group(quizGeneric.result, 'quiz').evidence.some((e) => e.startsWith('generic name')));
    // mixed.ts is pulled one edge each way: clear only once both thresholds drop
    assert.equal(MIRRORED_EXPECTED[`${W}/admin/mixed.ts`], null);
    const loose = run(undefined, undefined, { tuning: { ...GROUP_DEFAULTS, minShare: 0.5, minAffinity: 1 } });
    assert.equal(loose.by[`${W}/admin/mixed.ts`], 'exam');
    assert.ok(group(loose.result, 'exam').evidence.some((e) => e.includes('>= 50% of their import edges')));
    // structural names: a folder listed there never names an import-graph group (`plugins` is one by default)
    const gen = run(undefined, undefined, { tuning: { ...GROUP_DEFAULTS, structuralNames: { add: ['gen'], remove: ['plugins'] } } });
    assert.equal(gen.by['plugins/gen/step0.ts'], 'plugins');
});

test('omitting opts, empty opts and the default tuning all give the old result', () => {
    const plain = (() => { const files = nodes(MIRRORED.files); return { r: buildGroups(files, deps(MIRRORED.edges)), by: assignment(files) }; })();
    assert.deepEqual(plain.by, MIRRORED_EXPECTED);
    assert.ok(!('loader' in plain.r));
    for (const opts of [{}, { tuning: GROUP_DEFAULTS }, { tuning: structuredClone(GROUP_DEFAULTS) }]) {
        const files = nodes(MIRRORED.files);
        const r = buildGroups(files, deps(MIRRORED.edges), undefined, [], opts);
        assert.equal(JSON.stringify(r), JSON.stringify(plain.r));
        assert.deepEqual(assignment(files), plain.by);
    }
    // a loader that decides nothing changes nothing but adds the counts
    const files = nodes(MIRRORED.files);
    const { loader: counts, ...rest } = buildGroups(files, deps(MIRRORED.edges), undefined, [], { loader: { fn: () => undefined, label: LABEL, repo: 'r' } });
    assert.deepEqual(counts, { assigned: 0, excluded: 0 });
    assert.equal(JSON.stringify(rest), JSON.stringify(plain.r));
});

test('importGroupLoader: imports the default export of an ESM file; anything but a function is a LoaderError', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'group-loader-'));
    try {
        const good = path.join(dir, 'group-loader.js');
        writeFileSync(good, "export default function groupOf(file) { return file.path.startsWith('plugins/') ? { group: 'plugins', reason: 'convention' } : null; }\n");
        const fn = await importGroupLoader(good);
        assert.equal(typeof fn, 'function');
        assert.equal(group(run(fn).result, 'plugins').files.length, 8);

        const bad = path.join(dir, 'bad.js');
        writeFileSync(bad, 'export default { groupOf() { return null; } };\n');
        await assert.rejects(importGroupLoader(bad), (e: unknown) => e instanceof LoaderError && e.message.includes(bad) && /function/.test(e.message));
        const none = path.join(dir, 'none.js');
        writeFileSync(none, 'export const groupOf = () => null;\n');
        await assert.rejects(importGroupLoader(none), (e: unknown) => e instanceof LoaderError && e.message.includes(none));
        const broken = path.join(dir, 'broken.js');
        writeFileSync(broken, 'export default function (\n');
        await assert.rejects(importGroupLoader(broken), (e: unknown) => e instanceof LoaderError && e.message.includes(broken));
        await assert.rejects(importGroupLoader(path.join(dir, 'missing.js')), LoaderError);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
