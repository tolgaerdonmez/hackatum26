import assert from 'node:assert/strict';
import { test } from 'node:test';
import picomatch from 'picomatch';
import { parse, stringify } from 'yaml';
import { buildGroups, parseFeatures, suggestFeatures, type Declared } from '../src/groups/index.js';
import { detectRoots } from '../src/groups/dirtree.js';
import { GENERIC_NAMES, nameKey, slug, topCounts, uniqueId } from '../src/groups/util.js';
import type { FeaturesFile, Group } from '../src/types.js';
import { assignment, deps, group, members, MIRRORED, MIRRORED_EXPECTED, nodes, shape, shuffled } from './fixtures/groups.js';

// Assertions stay on assignment, ids, sources and evidence; group metrics, group edges, cycles and buckets belong to
// the metrics stage and are covered elsewhere.

const run = (ids: string[], edges = MIRRORED.edges, declared?: Declared) => {
    const files = nodes(ids);
    const result = buildGroups(files, deps(edges), declared);
    return { files, result, by: assignment(files) };
};

test('util: slug, nameKey, uniqueId, topCounts', () => {
    assert.equal(slug('tutorialGroup'), 'tutorial-group');
    assert.equal(slug('Exam Mode!'), 'exam-mode');
    assert.equal(slug('__init__'), 'init');
    assert.equal(slug('***'), 'group');
    for (const n of ['tutorial-group', 'tutorialGroup', 'tutorial_group', 'TutorialGroup', 'tutorial.group']) assert.equal(nameKey(n), 'tutorialgroup');
    assert.ok(GENERIC_NAMES.has(nameKey('Utils')) && GENERIC_NAMES.has('core') && !GENERIC_NAMES.has('exam'));
    assert.equal(uniqueId('exam', new Set()), 'exam');
    assert.equal(uniqueId('exam', new Set(['exam', 'exam-2'])), 'exam-3');
    assert.equal(topCounts(new Map([['b', 2], ['a', 2], ['', 5], ['c', 1]]), 2), '. (5), a (2), +2 more');
});

test('declared groups: include/exclude globs, first match wins, overlaps and empty groups in evidence', () => {
    const ids = [
        'web/app/exam/exam.service.ts', 'web/app/exam/exam.model.ts', 'web/app/exam/exam.component.ts', 'web/app/quiz/quiz.service.ts',
        'src/main/java/app/exam/ExamService.java', '.github/workflows/ci.yml', 'docs/notes.md',
    ];
    const { result, by } = run(ids, [], {
        groups: {
            Exam: { include: ['**/exam/**'], exclude: ['**/*.model.ts'] },
            web: { name: 'Web client', include: ['web/**'] },
            ci: { include: ['.github/**'] }, // dot files match
            ghost: { include: ['nothing/**'] },
        },
    });
    assert.deepEqual(by, {
        '.github/workflows/ci.yml': 'ci',
        'docs/notes.md': null,
        'src/main/java/app/exam/ExamService.java': 'exam',
        'web/app/exam/exam.component.ts': 'exam',
        'web/app/exam/exam.model.ts': 'web', // excluded from Exam, so the next matching group takes it
        'web/app/exam/exam.service.ts': 'exam',
        'web/app/quiz/quiz.service.ts': 'web',
    });
    assert.deepEqual(result.groups.map((g) => [g.id, g.name, g.source]), [
        ['ci', 'ci', 'declared'], ['exam', 'Exam', 'declared'], ['ghost', 'ghost', 'declared'], ['web', 'Web client', 'declared'],
    ]);
    assert.deepEqual(group(result, 'exam').evidence, [
        'declared in features file as "Exam"',
        'include: **/exam/**',
        'exclude: **/*.model.ts',
        'overlap: 2 file(s) also match later group "web"; kept here (first match wins)',
    ]);
    assert.deepEqual(group(result, 'web').evidence, [
        'declared in features file as "web"',
        'include: web/**',
        'overlap: 2 file(s) also match earlier group "exam" and went there',
    ]);
    assert.deepEqual(group(result, 'ghost').files, []);
    assert.equal(group(result, 'ghost').evidence.at(-1), 'matched no files');
    assert.deepEqual(result.unassigned, ['docs/notes.md']);
});

test('declared groups: keys that slug to the same id get distinct ids', () => {
    const { result, by } = run(['a/x.ts', 'b/y.ts'], [], { groups: { 'Exam Mode': { include: ['a/**'] }, exam_mode: { include: ['b/**'] } } });
    assert.deepEqual(by, { 'a/x.ts': 'exam-mode', 'b/y.ts': 'exam-mode-2' });
    assert.deepEqual(result.groups.map((g) => g.name), ['Exam Mode', 'exam_mode']);
});

test('declared groups: first match follows file order even for integer-like group keys', () => {
    // JavaScript lists integer-like keys first, so a parsed object would put "2024" before "web"; parseFeatures keeps the file order
    const text = 'groups:\n  web:\n    include: ["web/**"]\n  "2024":\n    include: ["**"]\n  10:\n    name: Ten\n    include: ["ten/**"]\n';
    assert.deepEqual(Object.keys((parse(text) as FeaturesFile).groups), ['10', '2024', 'web']);
    const declared = parseFeatures(text);
    assert.deepEqual(declared, [
        { key: 'web', include: ['web/**'], exclude: [] },
        { key: '2024', include: ['**'], exclude: [] },
        { key: '10', name: 'Ten', include: ['ten/**'], exclude: [] },
    ]);
    const { result, by } = run(['web/a.ts', 'other/b.ts', 'ten/c.ts'], [], declared);
    assert.deepEqual(by, { 'other/b.ts': '2024', 'ten/c.ts': '2024', 'web/a.ts': 'web' });
    assert.ok(group(result, 'web').evidence.includes('overlap: 1 file(s) also match later group "2024"; kept here (first match wins)'));
    assert.equal(group(result, '10').evidence.at(-1), 'matched no files');
});

test('parseFeatures: empty file, no groups, YAML errors', () => {
    assert.deepEqual(parseFeatures(''), []);
    assert.deepEqual(parseFeatures('groups:\n'), []);
    assert.throws(() => parseFeatures('groups:\n  a:\n    include: ["x"]\n  a:\n    include: ["y"]\n'), /unique/);
    assert.throws(() => parseFeatures('groups: [a, b]\n'), /must be a map/);
});

test('parseFeatures: a suggested features file round-trips through YAML', () => {
    const first = run(MIRRORED.files);
    const declared = parseFeatures(stringify(suggestFeatures(first.result.groups, first.result.unassigned)));
    assert.deepEqual(run(MIRRORED.files, MIRRORED.edges, declared).by, first.by);
});

test('feature roots: mirrored server and client trees are the roots, not the repository root or per-feature folders', () => {
    const { roots } = detectRoots(nodes(MIRRORED.files));
    assert.deepEqual(roots, [
        { path: 'src/main/java/app', fanout: 4, score: 3, strong: true },
        { path: 'web/app', fanout: 5, score: 3, strong: true },
    ]);
});

test('feature roots: layer folders repeated inside every feature do not make the feature folders roots', () => {
    // each server feature folder fans out into 4 layers, like a root would; its subfolder names are layers, though
    const layers = ['domain', 'repository', 'service', 'web'];
    const features = ['exam', 'quiz', 'lecture', 'tutor'];
    const server = features.flatMap((f) => layers.flatMap((l) => [1, 2, 3].map((i) => `server/app/${f}/${l}/${f}${l}${i}.java`)));
    const client = [...features, 'shared'].flatMap((f) => [1, 2, 3].map((i) => `client/app/${f}/${f}${i}.ts`));
    const { roots, layers: found } = detectRoots(nodes([...server, ...client]));
    assert.deepEqual(roots.map((r) => r.path), ['client/app', 'server/app']);
    for (const l of layers) assert.ok(found.has(l), `${l} is a layer`);
    const { result } = run([...server, ...client], []);
    assert.deepEqual(group(result, 'exam').files, [...client, ...server].filter((f) => f.includes('/exam/')).sort());
    assert.ok(!result.groups.some((g) => layers.includes(g.id)), 'no group per layer');
});

test('directory names: one group per name across feature roots, case and separators ignored, generic names flagged', () => {
    const { result, by } = run(MIRRORED.files);
    assert.deepEqual(result.groups.map((g) => [g.id, g.source]), [
        ['core', 'inferred'], ['exam', 'inferred'], ['gen', 'inferred'], ['quiz', 'inferred'], ['tutorial-group', 'inferred'],
    ]);
    assert.deepEqual(by, MIRRORED_EXPECTED);

    // src/main/java/app/tutorialGroup/ and web/app/tutorial-group/ meet; the spelling with more files names the group
    const tg = group(result, 'tutorial-group');
    assert.equal(tg.name, 'tutorial-group');
    assert.deepEqual(tg.evidence.slice(0, 2), [
        'directory name "tutorial-group" occurs under 2 feature roots',
        'directories: web/app/tutorial-group/ (4), src/main/java/app/tutorialGroup/ (3)',
    ]);
    assert.match(tg.evidence[2], /^feature roots: src\/main\/java\/app\/ \(strong; .*\); web\/app\/ \(strong; /);

    assert.equal(group(result, 'core').evidence.at(-1), 'generic name: "core" usually holds infrastructure, not a feature');
    assert.ok(!group(result, 'exam').evidence.some((e) => e.startsWith('generic name')));
});

test('directory names: plural folded into singular; a name under one root needs enough files', () => {
    const renamed = MIRRORED.files.map((f) => f.replace('web/app/exam/', 'web/app/exams/'));
    const edges = MIRRORED.edges.map(([a, b, k]) => [a.replace('web/app/exam/', 'web/app/exams/'), b.replace('web/app/exam/', 'web/app/exams/'), k] as typeof MIRRORED.edges[number]);
    const editor = Array.from({ length: 10 }, (_, i) => `web/app/editor/part${i}.ts`);
    const { result } = run([...renamed, ...editor], edges);

    const exam = group(result, 'exam');
    assert.equal(exam.files.filter((f) => f.startsWith('web/app/exams/')).length, 3);
    assert.equal(exam.files.filter((f) => f.startsWith('src/main/java/app/exam/')).length, 3);
    assert.ok(exam.evidence.includes('plural spelling "exams" folded in'));

    // 10 files under a single root form a group; admin/ (6 files) does not
    assert.deepEqual(group(result, 'editor').files, editor);
    assert.equal(group(result, 'editor').evidence[0], 'directory name "editor" occurs under 1 feature root and is substantial (10 files >= 10)');
    assert.ok(!result.groups.some((g) => g.id === 'admin'));
});

test('declared groups claim files first; inference sees only the rest', () => {
    const declared = { groups: { 'Exam feature': { include: ['src/main/java/app/exam/**', 'web/app/exam/**'] } } };
    const { result, by } = run(MIRRORED.files, MIRRORED.edges, declared);
    const examFiles = MIRRORED.files.filter((f) => f.includes('/exam/'));
    for (const f of examFiles) assert.equal(by[f], 'exam-feature', f);
    assert.ok(!result.groups.some((g) => g.id === 'exam'), 'no inferred exam group next to the declared one');
    assert.equal(group(result, 'exam-feature').source, 'declared');
    // admin.component and its helper now follow the declared group by imports; everything else is unchanged
    const expected = Object.fromEntries(Object.entries(MIRRORED_EXPECTED).map(([f, g]) => [f, g === 'exam' ? 'exam-feature' : g]));
    assert.deepEqual(by, expected);
});

test('declared groups: an inferred group whose id is taken gets an -inferred id', () => {
    const { result, by } = run(MIRRORED.files, MIRRORED.edges, { groups: { Exam: { include: ['legacy/**'] } } });
    assert.deepEqual(group(result, 'exam').files, []);
    assert.equal(group(result, 'exam').source, 'declared');
    assert.equal(group(result, 'exam-inferred').source, 'inferred');
    assert.equal(group(result, 'exam-inferred').name, 'exam');
    assert.deepEqual(by, Object.fromEntries(Object.entries(MIRRORED_EXPECTED).map(([f, g]) => [f, g === 'exam' ? 'exam-inferred' : g])));
});

test('attach: leftovers follow clear imports, generic groups weigh less, unclear and unconnected files stay unassigned', () => {
    const { result, by } = run(MIRRORED.files);
    // admin.component imports exam twice and is the only user of admin.helper: the pair joins exam as one cluster
    assert.equal(by['web/app/admin/admin.component.ts'], 'exam');
    assert.equal(by['web/app/admin/admin.helper.ts'], 'exam');
    // stats imports quiz twice and core four times; core is generic (weight 0.25 per import), so quiz wins 2 to 1
    assert.equal(by['web/app/admin/stats.ts'], 'quiz');
    // banner is imported by quiz and connected to nothing else
    assert.equal(by['web/app/admin/banner.ts'], 'quiz');
    // mixed imports exam once and quiz once: neither has 60% of its edges
    assert.equal(by['web/app/admin/mixed.ts'], null);
    // no edges at all
    assert.equal(by['web/app/admin/lonely.ts'], null);
    assert.equal(by['docs/README.md'], null);
    assert.deepEqual(result.unassigned, ['docs/README.md', 'web/app/admin/lonely.ts', 'web/app/admin/mixed.ts']);

    assert.deepEqual(group(result, 'exam').evidence.slice(-2), [
        'import-graph attachment: 2 leftover file(s) placed here because >= 60% of their import edges (to groups or other unplaced files) point to or from this group (2 of them as 1 Louvain cluster(s))',
        'attached from: web/app/admin/ (2)',
    ]);
    assert.ok(group(result, 'quiz').evidence.includes('attached from: web/app/admin/ (2)'));
});

test('attach: a leftover import cluster with no group to join becomes its own group, named after its directory', () => {
    const { result } = run(MIRRORED.files);
    const gen = group(result, 'gen');
    assert.deepEqual(gen.files, MIRRORED.files.filter((f) => f.startsWith('plugins/gen/')).sort());
    assert.equal(gen.source, 'inferred');
    assert.match(gen.evidence[0], /^import-graph cluster: 1 Louvain community of leftover files \(seed \d+, resolution 1\), 8 files with 28 internal edges/);
    assert.equal(gen.evidence[1], '8 of 8 files are under plugins/gen/ (the deepest directory holding at least half of each community)');

    // below the minimum cluster size (8 files) the files stay unassigned
    const small = MIRRORED.files.filter((f) => !/step[67]\.ts$/.test(f));
    const edges = MIRRORED.edges.filter(([a, b]) => small.includes(a) && small.includes(b));
    const { result: r2, by } = run(small, edges);
    assert.ok(!r2.groups.some((g) => g.id === 'gen'));
    for (const f of small.filter((x) => x.startsWith('plugins/gen/'))) assert.equal(by[f], null);
});

test('suggestFeatures: applying the suggestion as declared groups reproduces the assignment', () => {
    const first = run(MIRRORED.files);
    const suggested = suggestFeatures(first.result.groups, first.result.unassigned);
    assert.deepEqual(Object.keys(suggested.groups), ['core', 'exam', 'gen', 'quiz', 'tutorial-group']);
    assert.deepEqual(suggested.groups.exam, {
        name: 'exam',
        include: ['src/main/java/app/exam/**', 'web/app/admin/admin.component.ts', 'web/app/admin/admin.helper.ts', 'web/app/exam/**'],
    });
    const second = run(MIRRORED.files, MIRRORED.edges, suggested);
    assert.deepEqual(second.by, first.by);
    assert.deepEqual(members(second.result), members(first.result));
    assert.deepEqual(second.result.unassigned, first.result.unassigned);
    assert.ok(second.result.groups.every((g) => g.source === 'declared'));

    // no suggested glob sweeps in an unassigned file
    for (const [id, def] of Object.entries(suggested.groups)) {
        const inc = picomatch(def.include, { dot: true });
        const exc = def.exclude?.length ? picomatch(def.exclude, { dot: true }) : () => false;
        for (const f of first.result.unassigned) assert.ok(!inc(f) || exc(f), `${f} matched by ${id}`);
    }
});

const G = (id: string, files: string[]): Group => ({ id, name: id, source: 'inferred', files: [...files].sort(), evidence: [], metrics: undefined as never });

test('suggestFeatures: unassigned files are excluded from a directory glob, or the glob is not used', () => {
    const grouped = ['x/1.ts', 'x/2.ts', 'x/3.ts'];
    // the group list alone says nothing about other files, so one group owning everything gets `**`
    assert.deepEqual(suggestFeatures([G('a', grouped)]).groups.a, { name: 'a', include: ['**'] });
    assert.deepEqual(suggestFeatures([G('a', grouped)], ['x/4.ts']).groups.a, { name: 'a', include: ['**'], exclude: ['x/4.ts'] });
    // two exclusions cost more than one include: the file is listed instead
    assert.deepEqual(suggestFeatures([G('a', ['x/1.ts'])], ['x/2.ts', 'x/3.ts']).groups.a, { name: 'a', include: ['x/1.ts'] });
    // other groups' parts inside a glob are excluded; groups without files are left out
    const s = suggestFeatures([G('a', [...grouped, 'x/sub/4.ts']), G('b', ['x/sub/5.ts', 'x/sub/6.ts']), G('empty', [])]);
    assert.deepEqual(s.groups, {
        a: { name: 'a', include: ['**'], exclude: ['x/sub/5.ts', 'x/sub/6.ts'] },
        b: { name: 'b', include: ['x/sub/**'], exclude: ['x/sub/4.ts'] }, // ties go to the glob
    });
});

test('suggestFeatures: glob characters in paths are escaped and round-trip through picomatch', () => {
    const groups = [
        G('admin', ['web/app/(admin)/layout.ts', 'web/app/(admin)/page.ts']),
        G('item', ['web/app/[id]/x.ts', 'web/app/[id]/y.ts']),
        G('misc', ['web/app/a+b/z.ts', 'web/app/{c}/q.ts']),
    ];
    const unassigned = ['web/app/!n/w.ts', 'web/app/other.ts'];
    const suggested = suggestFeatures(groups, unassigned);
    assert.deepEqual(suggested.groups.admin.include, ['web/app/\\(admin\\)/**']);
    const ids = [...groups.flatMap((g) => g.files), ...unassigned];
    const { result, by } = run(ids, [], suggested);
    assert.deepEqual(members(result), Object.fromEntries(groups.map((g) => [g.id, g.files])));
    for (const f of unassigned) assert.equal(by[f], null);
});

test('determinism: same input twice, and files and edges shuffled, give the same groups', () => {
    const declared: FeaturesFile = { groups: { Exam: { include: ['**/exam/**'], exclude: ['**/*.model.ts'] }, client: { include: ['web/app/quiz/**', 'web/app/exam/**'] } } };
    for (const d of [undefined, declared]) {
        const a = run(MIRRORED.files, MIRRORED.edges, d);
        const b = run(MIRRORED.files, MIRRORED.edges, d);
        assert.deepEqual(shape(b.result), shape(a.result));
        assert.deepEqual(b.by, a.by);
        for (const seed of [1, 2, 3, 4, 5]) {
            const files = nodes(shuffled(MIRRORED.files, seed));
            const result = buildGroups(files, shuffled(deps(MIRRORED.edges), seed + 1000), d);
            assert.deepEqual(shape(result), shape(a.result), `seed ${seed}`);
            assert.deepEqual(assignment(files), a.by, `seed ${seed}`);
        }
    }
});
