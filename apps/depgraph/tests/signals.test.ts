import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildArch } from '../src/arch/index.js';
import { computeSignals } from '../src/arch/signals.js';
import type { RulesFile } from '../src/arch/types.js';
import { assignModules, validateModules } from '../src/modules.js';
import { makeGraph, type FileSpec } from './fixtures/build.js';

/*
 * Two modules and a shared kernel in the Artemis layout, src/main/java/app/<module>/<layer>/X.java:
 *   quiz/web/QuizResource     -> quiz/service/QuizService, quiz/repository/QuizRepository, exercise/service/ExerciseService (violation)
 *   quiz/web/SmallResource    -> quiz/service/QuizService
 *   quiz/service/QuizService  -> exercise/service/ExerciseService (violation), exercise/domain/Exercise, core/util/Util
 *   exercise/service/ExerciseService -> quiz/api/QuizApi (allowed), exercise/domain/Exercise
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

function build() {
    const g = makeGraph(files, edges);
    g.modules = assignModules(g.files, modules, 'modules/fixture.yml');
    const arch = buildArch(g, { rules, declarations: { typed: g.files.map(() => true), abstract: g.files.map(() => false) }, sourceBase: null, history: null });
    const i = (name: string) => g.files.findIndex((f) => f.id.endsWith(`/${name}.java`));
    // history and complexity by hand: QuizResource and QuizService change, QuizResource is the complex one
    arch.files.revisions[i('QuizResource')] = 6; arch.files.revisions[i('QuizService')] = 4; arch.files.revisions[i('ExerciseService')] = 1;
    arch.files.complexity.fill(5); arch.files.complexity[i('QuizResource')] = 40; arch.files.complexity[i('QuizService')] = 25;
    return { g, arch, i };
}

test('modules carry the layer of every file: the folder below the module root', () => {
    const { g, i } = build();
    assert.equal(g.modules!.layer[i('QuizResource')], 'web');
    assert.equal(g.modules!.layer[i('Exercise')], 'domain');
    // outside the modules file's scope: no module, no layer
    assert.equal(g.modules!.layer[i('QuizTest')], null);
    assert.equal(g.modules!.layer.length, g.files.length);
});

test('file signals: layer roles, the outgoing coupling profile and violations counted for both sides', () => {
    const { g, arch } = build();
    const s = computeSignals(g, arch);
    const row = (name: string) => s.files.find((f) => f.path.endsWith(`/${name}.java`))!;
    assert.equal(s.grouping, 'modules');
    assert.equal(s.population.entryFiles, 2);
    assert.equal(s.population.ruleViolations, 2);
    const qr = row('QuizResource'), qs = row('QuizService'), es = row('ExerciseService');
    assert.deepEqual([qr.layer, qr.role, qr.module, qr.part], ['web', 'entry', 'quiz', 'server']);
    assert.deepEqual(qr.profile, { loc: qr.profile.loc, revisions: 6, complexity: 40, fanOut: 3, modulesImported: 1, dataImports: 1, violationsOut: 1, violationsIn: 0 });
    assert.equal(qs.profile.modulesImported, 2);
    // both sides of a violation: the importers and the file reached into
    assert.deepEqual([qs.profile.violationsOut, es.profile.violationsIn, es.profile.violationsOut], [1, 2, 0]);
    assert.deepEqual(qr.evidence.violations.map((v) => v.to), [`${J}exercise/service/ExerciseService.java`]);
    assert.ok(qr.evidence.violations[0].line >= 1);
    // the fat controller signal exists only in the entry layer, and the larger controller leads
    assert.ok(qr.scores.fatController > row('SmallResource').scores.fatController);
    assert.equal(qs.scores.fatController, 0);
    // a hotspot needs changes and a violation: Util has neither
    assert.ok(qr.scores.hotspot > 0 && qs.scores.hotspot > 0 && es.scores.hotspot > 0);
    assert.equal(s.files.find((f) => f.path.endsWith('/Util.java')), undefined);
    for (const f of s.files) for (const v of Object.values(f.scores)) assert.ok(v >= 0 && v <= 1);
    // sorted by the best score, then path
    const best = s.files.map((f) => Math.max(f.scores.hotspot, f.scores.godClass, f.scores.fatController));
    assert.deepEqual(best, [...best].sort((a, b) => b - a));
});

test('fan-in is reported as impact and never changes a score', () => {
    const { g, arch, i } = build();
    const before = computeSignals(g, arch);
    arch.files.fanIn[i('QuizResource')] = 500;
    const after = computeSignals(g, arch);
    assert.deepEqual(after.files.map((f) => [f.path, f.scores]), before.files.map((f) => [f.path, f.scores]));
    assert.equal(after.files.find((f) => f.path.endsWith('/QuizResource.java'))!.impact.fanIn, 500);
});

test('module pairs: violations, imports both ways and the kinds of evidence', () => {
    const { g, arch } = build();
    const s = computeSignals(g, arch);
    const p = s.pairs.find((x) => x.a === 'exercise' && x.b === 'quiz')!;
    assert.deepEqual([p.violations, p.ab, p.ba, p.hidden, p.misplaced, p.kinds, p.kernel], [2, 1, 3, 0, 0, 2, false]);
    assert.equal(p.evidence.violations.length, 2);
    assert.equal(s.pairs[0], p);
    const k = s.pairs.find((x) => x.a === 'core' && x.b === 'quiz')!;
    assert.deepEqual([k.violations, k.kernel, k.kinds], [0, true, 0]);
    assert.ok(p.score > k.score);
});

test('signals are deterministic, and a repository without a modules file falls back to feature groups', () => {
    const { g, arch } = build();
    assert.equal(JSON.stringify(computeSignals(g, arch)), JSON.stringify(computeSignals(g, arch)));
    delete g.modules;
    const s = computeSignals(g, arch);
    assert.equal(s.grouping, 'groups');
    assert.equal(s.population.entryFiles, 0);
    assert.ok(s.files.every((f) => f.layer === null && f.scores.fatController === 0));
    assert.ok(s.pairs.some((x) => x.a === 'exercise' && x.b === 'quiz'));
});
