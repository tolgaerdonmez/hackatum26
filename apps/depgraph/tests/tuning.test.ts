import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildArch, type ArchInputs } from '../src/arch/index.js';
import type { Commit } from '../src/arch/history.js';
import { computeSignals } from '../src/arch/signals.js';
import { ARCH_DEFAULTS, type ArchTuning, type Suppression } from '../src/arch/tuning.js';
import type { RulesFile } from '../src/arch/types.js';
import { DRIFT_DEFAULTS } from '../src/drift/index.js';
import { assignModules, validateModules } from '../src/modules.js';
import { makeGraph, type FileSpec } from './fixtures/build.js';

/*
 * Two modules and a shared kernel in the Artemis layout (as in signals.test.ts), with a git history so that every
 * history-based Fix first kind shows up:
 *   hotspot   the changed files that break the module-access rule (QuizService, QuizResource) or are reached into
 *   boundary  quiz -> exercise/service breaks module-access
 *   cycle     quiz and exercise depend on each other (exercise -> quiz/api)
 *   coupling  QuizApi and Util change together in 6 commits without an import between them
 */
const J = 'src/main/java/app/';
const files: FileSpec[] = [
    { id: `${J}core/util/Util.java`, group: 'core' },
    { id: `${J}exercise/domain/Exercise.java`, group: 'exercise' },
    { id: `${J}exercise/service/ExerciseService.java`, group: 'exercise' },
    { id: `${J}quiz/api/QuizApi.java`, group: 'quiz' },
    { id: `${J}quiz/repository/QuizRepository.java`, group: 'quiz' },
    { id: `${J}quiz/service/QuizService.java`, group: 'quiz' },
    { id: `${J}quiz/web/QuizResource.java`, group: 'quiz' },
    { id: `${J}quiz/web/SmallResource.java`, group: 'quiz' },
    { id: 'src/test/java/app/quiz/QuizTest.java', group: 'quiz', test: true },
];
const edges: [string, string][] = [
    [`${J}quiz/web/QuizResource.java`, `${J}quiz/service/QuizService.java`],
    [`${J}quiz/web/QuizResource.java`, `${J}quiz/repository/QuizRepository.java`],
    [`${J}quiz/web/QuizResource.java`, `${J}exercise/service/ExerciseService.java`],
    [`${J}quiz/web/SmallResource.java`, `${J}quiz/service/QuizService.java`],
    [`${J}quiz/service/QuizService.java`, `${J}exercise/service/ExerciseService.java`],
    [`${J}quiz/service/QuizService.java`, `${J}exercise/domain/Exercise.java`],
    [`${J}quiz/service/QuizService.java`, `${J}core/util/Util.java`],
    [`${J}exercise/service/ExerciseService.java`, `${J}quiz/api/QuizApi.java`],
    [`${J}exercise/service/ExerciseService.java`, `${J}exercise/domain/Exercise.java`],
    ['src/test/java/app/quiz/QuizTest.java', `${J}exercise/service/ExerciseService.java`],
];
const rules: RulesFile = {
    rules: [{ id: 'module-access', name: 'Other modules use only api, domain and dto', kind: 'module-access', scope: ['src/main/java/app/**'], module: '^src/main/java/app/(?<module>[^/]+)/(?<layer>[^/]+)/', allow: ['api', 'domain', 'dto'], shared: ['core'] }],
};
const modules = validateModules({ modules: [{ name: 'server', scope: ['src/main/java/app/**'], module: '^src/main/java/app/(?<module>[^/]+)/' }], shared: ['core'] });

const T0 = Date.UTC(2026, 0, 1) / 1000;
const touch = (paths: string[], k: number): Commit => ({ author: k % 2 ? 'ann' : 'bob', time: T0 + k * 86400, files: paths.map((p) => ({ path: `${J}${p}`, added: 3, deleted: 1 })) });
const commits: Commit[] = [
    ...[0, 1, 2, 3, 4, 5].map((k) => touch(['quiz/api/QuizApi.java', 'core/util/Util.java'], k)),
    ...[6, 7, 8, 9].map((k) => touch(['quiz/web/QuizResource.java'], k)),
    ...[10, 11, 12].map((k) => touch(['quiz/service/QuizService.java'], k)),
    touch(['exercise/service/ExerciseService.java'], 13),
    touch(['exercise/domain/Exercise.java'], 14),
];
const meta = { months: 12, since: '2025-12-01', until: '2026-12-01', truncated: false };

function setup() {
    const g = makeGraph(files, edges);
    g.modules = assignModules(g.files, modules, 'modules/fixture.yml');
    const inputs: ArchInputs = { rules, declarations: { typed: g.files.map(() => true), abstract: g.files.map(() => false) }, sourceBase: null, history: { commits, meta, starts: [] } };
    return { g, inputs };
}

/** ARCH_DEFAULTS with the Fix first part changed (a fresh copy, so no test changes the shared defaults). */
function tuned(fix: (t: ArchTuning) => void): ArchTuning {
    const t = structuredClone(ARCH_DEFAULTS);
    fix(t);
    return t;
}

const kinds = (a: { fixFirst: { kind: string }[] }) => a.fixFirst.map((it) => it.kind);

test('ARCH_DEFAULTS holds today\'s constants', () => {
    assert.equal(ARCH_DEFAULTS.fixFirst.limit, 100);
    assert.deepEqual(ARCH_DEFAULTS.fixFirst.suppress, []);
    for (const k of ['hotspot', 'boundary', 'cycle', 'coupling', 'drift', 'agent'] as const) assert.deepEqual(ARCH_DEFAULTS.fixFirst.kinds[k], { enabled: true, max: null, minScore: 0 });
    assert.deepEqual(ARCH_DEFAULTS.history, { maxCommitFiles: 50, minShared: 5, minDegree: 0.3 });
    assert.deepEqual(ARCH_DEFAULTS.drift, DRIFT_DEFAULTS);
    assert.ok(ARCH_DEFAULTS.signals.entryLayers.includes('web') && ARCH_DEFAULTS.signals.dataLayers.includes('repository'));
});

test('the defaults give the same architecture result and signals as no tuning', () => {
    const { g, inputs } = setup();
    const plain = buildArch(g, inputs);
    const withDefaults = buildArch(g, { ...inputs, tuning: ARCH_DEFAULTS });
    // the fixture exercises every history-based kind
    for (const k of ['hotspot', 'boundary', 'cycle', 'coupling']) assert.ok(kinds(plain).includes(k), k);
    assert.deepEqual(withDefaults, plain);
    assert.equal(JSON.stringify(withDefaults), JSON.stringify(plain));
    assert.ok(!('suppressed' in plain) && !('suppressed' in withDefaults));
    assert.equal(JSON.stringify(computeSignals(g, withDefaults, ARCH_DEFAULTS.signals)), JSON.stringify(computeSignals(g, plain)));
});

test('a disabled kind leaves the list, the others stay in order', () => {
    const { g, inputs } = setup();
    const plain = buildArch(g, inputs);
    const a = buildArch(g, { ...inputs, tuning: tuned((t) => { t.fixFirst.kinds.coupling.enabled = false; }) });
    assert.ok(!kinds(a).includes('coupling'));
    assert.deepEqual(a.fixFirst.map((it) => it.title), plain.fixFirst.filter((it) => it.kind !== 'coupling').map((it) => it.title));
    assert.ok(!('suppressed' in a), 'a disabled kind is not counted as suppressed');
});

test('max caps the items of a kind, keeping its best', () => {
    const { g, inputs } = setup();
    const plain = buildArch(g, inputs);
    const hot = plain.fixFirst.filter((it) => it.kind === 'hotspot');
    assert.ok(hot.length >= 2);
    const a = buildArch(g, { ...inputs, tuning: tuned((t) => { t.fixFirst.kinds.hotspot.max = 1; }) });
    const capped = a.fixFirst.filter((it) => it.kind === 'hotspot');
    assert.deepEqual(capped.map((it) => it.title), [hot[0].title]);
    // the file ranks follow the shorter list
    assert.equal(a.files.fixRank.filter((r) => r >= 0).length, 1);
    assert.equal(buildArch(g, { ...inputs, tuning: tuned((t) => { t.fixFirst.kinds.hotspot.max = 0; }) }).fixFirst.filter((it) => it.kind === 'hotspot').length, 0);
});

test('minScore filters the items of its kind only', () => {
    const { g, inputs } = setup();
    const plain = buildArch(g, inputs);
    const scores = plain.fixFirst.filter((it) => it.kind === 'hotspot').map((it) => it.score).sort((x, y) => y - x);
    const cut = scores[0];
    assert.ok(scores.some((s) => s < cut));
    const a = buildArch(g, { ...inputs, tuning: tuned((t) => { t.fixFirst.kinds.hotspot.minScore = cut; }) });
    const hot = a.fixFirst.filter((it) => it.kind === 'hotspot');
    assert.ok(hot.length >= 1 && hot.every((it) => it.score >= cut));
    assert.deepEqual(a.fixFirst.filter((it) => it.kind !== 'hotspot'), plain.fixFirst.filter((it) => it.kind !== 'hotspot'));
});

test('limit caps the whole list', () => {
    const { g, inputs } = setup();
    const plain = buildArch(g, inputs);
    assert.ok(plain.fixFirst.length > 2);
    const a = buildArch(g, { ...inputs, tuning: tuned((t) => { t.fixFirst.limit = 2; }) });
    assert.deepEqual(a.fixFirst, plain.fixFirst.slice(0, 2));
});

test('a suppression removes the items it matches and counts them by reason', () => {
    const { g, inputs } = setup();
    const plain = buildArch(g, inputs);
    const boundary = plain.fixFirst.filter((it) => it.kind === 'boundary');
    assert.equal(boundary.length, 1);
    const suppress: Suppression[] = [
        { kind: 'boundary', rule: 'module-access', paths: [`${J}exercise/service/**`], reason: 'exercise service is being split' },
        // no kind and no rule: every item touching quiz/web
        { paths: ['**/quiz/web/**'], reason: 'web layer rewrite' },
    ];
    const a = buildArch(g, { ...inputs, tuning: tuned((t) => { t.fixFirst.suppress = suppress; }) });
    const touchesWeb = (it: (typeof plain.fixFirst)[number]) => [it.file, ...it.at.flatMap((v) => [v.from, v.to])].some((f) => f !== undefined && g.files[f].id.includes('/quiz/web/'));
    assert.ok(!kinds(a).includes('boundary'));
    assert.ok(!a.fixFirst.some(touchesWeb));
    // the boundary item touches quiz/web too, but the first matching suppression names the reason
    const web = plain.fixFirst.filter((it) => it.kind !== 'boundary' && touchesWeb(it)).length;
    assert.ok(web >= 1);
    assert.deepEqual(a.suppressed, {
        count: 1 + web,
        byReason: [{ reason: 'web layer rewrite', count: web }, { reason: 'exercise service is being split', count: 1 }].sort((x, y) => y.count - x.count || (x.reason < y.reason ? -1 : 1)),
    });
    // the rest stays (kinds take turns again over what is left, so compare as sets)
    assert.deepEqual(a.fixFirst.map((it) => it.title).sort(), plain.fixFirst.filter((it) => it.kind !== 'boundary' && !touchesWeb(it)).map((it) => it.title).sort());
});

test('a suppression whose kind, rule or paths do not match removes nothing', () => {
    const { g, inputs } = setup();
    const plain = buildArch(g, inputs);
    for (const s of [
        { kind: 'drift', rule: 'module-access', paths: [`${J}exercise/service/**`], reason: 'wrong kind' },
        { kind: 'boundary', rule: 'no-such-rule', paths: [`${J}exercise/service/**`], reason: 'wrong rule' },
        { kind: 'hotspot', rule: 'module-access', paths: ['**/quiz/web/**'], reason: 'rule on a kind without rules' },
        { kind: 'boundary', paths: ['src/main/java/app/legacy/**'], reason: 'wrong path' },
    ] as Suppression[]) {
        const a = buildArch(g, { ...inputs, tuning: tuned((t) => { t.fixFirst.suppress = [s]; }) });
        assert.equal(JSON.stringify(a), JSON.stringify(plain), s.reason);
    }
});

test('history thresholds come from the tuning', () => {
    const { g, inputs } = setup();
    const a = buildArch(g, { ...inputs, tuning: tuned((t) => { t.history.minShared = 7; }) });
    assert.equal(a.history!.minShared, 7);
    assert.deepEqual(a.coupling, []);
    assert.ok(!kinds(a).includes('coupling'));
});

test('signals take the entry and data layers from the tuning', () => {
    const { g, inputs } = setup();
    const arch = buildArch(g, inputs);
    const row = (s: ReturnType<typeof computeSignals>, name: string) => s.files.find((f) => f.path.endsWith(`/${name}.java`));
    const plain = computeSignals(g, arch);
    assert.equal(row(plain, 'QuizResource')!.role, 'entry');
    assert.equal(row(plain, 'QuizResource')!.profile.dataImports, 1);
    const s = computeSignals(g, arch, { entryLayers: ['service'], dataLayers: [] });
    assert.deepEqual([s.entryLayers, s.dataLayers], [['service'], []]);
    assert.equal(row(s, 'QuizService')!.role, 'entry');
    assert.equal(s.population.entryFiles, 2); // QuizService and ExerciseService
    assert.equal(row(s, 'QuizResource')!.role, 'other');
    assert.equal(row(s, 'QuizResource')!.profile.dataImports, 0);
    assert.equal(row(s, 'QuizResource')!.scores.fatController, 0);
});
