import assert from 'node:assert/strict';
import { test } from 'node:test';
import { groupCount, groupId, partition, readAllowance, sliceText, type ModuleGraph } from '../src/graph.ts';
import { validateItem, validateProposal, proposalItem } from '../src/notes.ts';
import { findCycle, forbiddenCurrentDeps, validateReference } from '../src/reference.ts';
import { rankItems, toDepgraph, validateRanking } from '../src/compare.ts';
import { parseJev, jevState } from '../src/filter.ts';
import { newSessionState, ROLE_TOOLS } from '../src/state.ts';
import { validateAgentFindings } from '../../depgraph/src/arch/agent.ts';
import { score } from '../src/score.ts';

const mod = (name: string, loc: number) => ({ name, files: Math.ceil(loc / 100), loc, layers: [['service', 1]] as [string, number][] });
const graph = (n: number): ModuleGraph => ({
    repo: 'r', commit: 'c0ffee', part: 'server', source: 'declared',
    modules: Array.from({ length: n }, (_, k) => mod('m' + String(k).padStart(2, '0'), 1000 + 37 * k)),
    // m(2k) and m(2k+1) are strongly coupled; a weak chain links everything.
    edges: Array.from({ length: n - 1 }, (_, k) => ({ from: 'm' + String(k).padStart(2, '0'), to: 'm' + String(k + 1).padStart(2, '0'), imports: k % 2 === 0 ? 50 : 1 })),
});

test('min(#modules, 15) groups, every module once, deterministic, strongly coupled modules together', () => {
    assert.equal(groupCount(graph(8)), 8);
    assert.equal(groupCount(graph(40)), 15);
    const g = graph(30);
    const p = partition(g);
    assert.equal(p.length, 15);
    assert.deepEqual(p.flat().sort(), g.modules.map((m) => m.name).sort());
    assert.deepEqual(partition(g), p);
    for (let k = 0; k < 30; k += 2) {
        const a = 'm' + String(k).padStart(2, '0'), b = 'm' + String(k + 1).padStart(2, '0');
        assert.ok(p.some((x) => x.includes(a) && x.includes(b)), a + ' and ' + b + ' together');
    }
    assert.equal(partition(graph(5)).length, 5);
});

test('reading allowance scales with group size within bounds; slice text names the dependencies', () => {
    assert.equal(readAllowance(1000, 1000, 20), 20);
    assert.equal(readAllowance(100000, 1000, 20), 40);
    assert.equal(readAllowance(10, 1000, 20), 12);
    assert.match(sliceText(graph(4), ['m01']), /m01 imports from: m01 -> m02: 1/);
    assert.equal(groupId(['a', 'b']), 'a+b');
});

// A minimal Analysis: two files of 100 lines in the scope, one hidden test file.
const fakeAnalysis: any = {
    lineCount: (p: string) => (p.startsWith('src/') ? 100 : undefined),
    isHidden: (p: string) => p.includes('/test/'),
};
const group = { id: 'g1', modules: ['quiz'], files: 2, loc: 200, brief: '', reads: 5 };
const known = new Set(['quiz', 'exercise', 'core']);

test('a note cites only lines a reading tool showed the session, and has the fields its category needs', () => {
    const s = newSessionState('mapper', { group });
    for (let i = 10; i <= 20; i++) s.seen.add('src/quiz/QuizService.java:' + i);
    const base = { category: 'responsibility', module: 'quiz', title: 'Quiz owns scheduling', detail: 'The quiz service schedules exercises for every course, which is the exercise module\'s job.' };
    assert.deepEqual(validateItem(fakeAnalysis, s, group, known, { ...base, evidence: [{ path: 'src/quiz/QuizService.java', line: 12, end_line: 18 }] }), []);
    assert.match(validateItem(fakeAnalysis, s, group, known, { ...base, evidence: [{ path: 'src/quiz/QuizService.java', line: 40 }] }).join(), /not shown to you/);
    assert.match(validateItem(fakeAnalysis, s, group, known, { ...base, evidence: [{ path: 'src/quiz/QuizService.java', line: 90, end_line: 120 }] }).join(), /outside the file/);
    assert.match(validateItem(fakeAnalysis, s, group, known, { ...base, module: 'exercise', evidence: [{ path: 'src/quiz/QuizService.java', line: 12 }] }).join(), /one of your modules/);
    assert.match(validateItem(fakeAnalysis, s, group, known, { ...base, category: 'dependency', evidence: [{ path: 'src/quiz/QuizService.java', line: 12 }] }).join(), /from_module and to_module/);
    assert.deepEqual(validateItem(fakeAnalysis, s, group, known, { ...base, category: 'dependency', from_module: 'quiz', to_module: 'exercise', intended: 'via_api', evidence: [{ path: 'src/quiz/QuizService.java', line: 12 }] }), []);
    const prop = { module: 'quiz', purpose: 'Quizzes and their live participation.', responsibilities: ['quiz exercises'], should_not_own: [], public_interface: ['QuizApi'], allowed_dependencies: ['exercise', 'core'], moves: [], rationale: 'The service reads exercise data only to schedule; that should go through the api.', evidence: [{ path: 'src/quiz/QuizService.java', line: 11 }] };
    assert.deepEqual(validateProposal(fakeAnalysis, s, group, known, prop), []);
    assert.match(validateProposal(fakeAnalysis, s, group, known, { ...prop, allowed_dependencies: ['nowhere'] }).join(), /unknown: nowhere/);
    assert.equal(proposalItem({ ...prop, id: 'g1-P-quiz', group: 'g1' } as any).category, 'proposal');
});

test('the orchestrator has only the dispatch tool: it cannot read code or notes', () => {
    assert.deepEqual(ROLE_TOOLS.orchestrator, ['dispatch_mappers']);
    for (const t of ['read_file', 'search_code', 'list_files', 'ast_search']) assert.ok(!ROLE_TOOLS.orchestrator.includes(t));
    assert.ok(!ROLE_TOOLS.mapper.some((t) => /metric|lint|signal|rule|hotspot|candidate/.test(t)), 'mappers get no static-analysis tools');
});

const notes = new Map<string, any>([['g1-N1', { id: 'g1-N1', evidence: [{ path: 'src/quiz/QuizService.java', line: 12 }] }]]);
const ref = () => ({
    paradigm: 'modular monolith', summary: 's', principles: ['p'], layers: [{ name: 'web', responsibility: 'http', may_depend_on: ['service'] }, { name: 'service', responsibility: 'logic', may_depend_on: [] }],
    modules: [
        { name: 'core', kind: 'shared-kernel', responsibility: 'shared infrastructure for all', owns: [], public_interface: [], may_depend_on: [], current: ['core'] },
        { name: 'exercise', kind: 'feature', responsibility: 'exercises and participations', owns: [], public_interface: [], may_depend_on: ['core'], current: ['exercise'] },
        { name: 'quiz', kind: 'feature', responsibility: 'quiz exercises and live quizzes', owns: [], public_interface: [], may_depend_on: ['exercise', 'core'], current: ['quiz'] },
    ],
    rules: [], rationale: 'r',
    mapping: [{ current: 'core', target: ['core'], action: 'keep', detail: '' }, { current: 'exercise', target: ['exercise'], action: 'keep', detail: '' }, { current: 'quiz', target: ['quiz'], action: 'keep', detail: '' }],
    gaps: [{ title: 'Quiz schedules exercises', kind: 'placement', modules: ['quiz'], current: 'c', target: 't', fix: 'f', severity: 'high', notes: ['g1-N1'], locations: [{ path: 'src/quiz/QuizService.java', start_line: 12 }] }],
});

test('the reference architecture is validated: acyclic, every current module mapped once, gaps rest on notes', () => {
    const r: any = ref();
    assert.deepEqual(validateReference(fakeAnalysis, r, ['core', 'exercise', 'quiz'], notes), []);
    assert.equal(r.gaps[0].id, 'G1');
    const cyc: any = ref(); cyc.modules[0].may_depend_on = ['quiz'];
    assert.match(validateReference(fakeAnalysis, cyc, ['core', 'exercise', 'quiz'], notes).join(), /cycle: /);
    assert.deepEqual(findCycle([{ name: 'a', may_depend_on: ['b'] }, { name: 'b', may_depend_on: ['a'] }]), ['a', 'b', 'a']);
    const miss: any = ref(); miss.mapping.pop();
    assert.match(validateReference(fakeAnalysis, miss, ['core', 'exercise', 'quiz'], notes).join(), /missing: quiz/);
    const badGap: any = ref(); badGap.gaps[0].notes = ['nope']; badGap.gaps[0].locations = [{ path: 'src/other/X.java', start_line: 1 }];
    const errs = validateReference(fakeAnalysis, badGap, ['core', 'exercise', 'quiz'], notes).join();
    assert.match(errs, /unknown: nope/);
    assert.match(errs, /not in the evidence/);
    const f = forbiddenCurrentDeps(ref() as any, [{ from: 'exercise', to: 'quiz', imports: 7 }, { from: 'quiz', to: 'exercise', imports: 3 }]);
    assert.deepEqual(f.map((x) => x.from + '>' + x.to), ['exercise>quiz']);
});

const arch = new Map<string, any>([
    ['D-1', { id: 'D-1', origin: 'rule-check', kind: 'forbidden_dependency', rule_id: 'module-api', rank: 1, locations: [{ path: 'src/quiz/QuizService.java', start_line: 3, import_line: 3, target_path: 'src/exercise/ExerciseService.java', module: 'quiz' }] }],
    ['R-2', { id: 'R-2', origin: 'review', kind: 'god_class', rank: 2, locations: [{ path: 'src/exercise/ExerciseService.java', start_line: 40, end_line: 60, module: 'exercise' }] }],
]);
const gaps: any[] = [{ id: 'G1', title: 'g', kind: 'placement', modules: ['quiz'], severity: 'high', current: '', target: '', fix: '', notes: [], locations: [{ path: 'src/quiz/QuizService.java', start_line: 12 }] }];
const item = (o: any) => ({ title: 'x', kind: 'other', explanation: 'e', fix: 'move the scheduling into the exercise api and call it', impact: 'high', effort: 'small', confidence: 0.8, arch_agent_ids: [], gap_ids: [], ...o });

test('the curated ranking accounts for every gap and required finding, and its rank and origin are computed', () => {
    const ok = { items: [item({ arch_agent_ids: ['D-1'], gap_ids: ['G1'] }), item({ arch_agent_ids: ['R-2'], impact: 'medium', effort: 'large' })], dropped: [] };
    assert.deepEqual(validateRanking(ok, arch, gaps, ['D-1', 'R-2']), []);
    assert.match(validateRanking({ items: [ok.items[1]], dropped: [] }, arch, gaps, ['D-1']).join(), /open: G1, D-1/);
    assert.match(validateRanking({ items: [ok.items[0], item({ arch_agent_ids: ['D-1'] })], dropped: [] }, arch, gaps, []).join(), /D-1 is in 2 items/);
    assert.match(validateRanking({ items: [ok.items[1]], dropped: [{ id: 'G1', reason: 'no' }, { id: 'D-1', reason: 'a likely false positive: comment import' }] }, arch, gaps, ['D-1']).join(), /dropped G1: give the reason/);
    const cur = rankItems(ok.items as any, arch, gaps);
    assert.deepEqual(cur.map((c) => [c.rank, c.source]), [[1, 'both'], [2, 'arch-agent']]);
    assert.deepEqual(rankItems([...ok.items].reverse() as any, arch, gaps).map((c) => c.id), cur.map((c) => c.id));
    assert.equal(cur[0].score, +(3 * 0.9 * 1.25).toFixed(4));
    assert.equal(cur[1].score, +(2 * 0.9 / 1.6).toFixed(4));
    assert.deepEqual(cur[0].locations.map((l) => l.path + ':' + l.start_line), ['src/quiz/QuizService.java:3', 'src/quiz/QuizService.java:12']);
    const refOnly = rankItems([item({ gap_ids: ['G1'] })] as any, arch, gaps);
    const out = toDepgraph([...cur, ...refOnly], arch);
    assert.equal(out[0].origin, 'rule-check');
    assert.equal(out[2].origin, 'reference');
    assert.equal(validateAgentFindings(JSON.parse(JSON.stringify(out))).length, 3);
});

test('Jev answers are parsed with cost and tokens; the state carries the note and its evidence', () => {
    const a = parseJev(JSON.stringify({ answers: [{ id: 'relevant', answer: 0.82, confidence: 0.6 }, { id: 'why', answer: 'structure', confidence: 0.7 }], usage: '610in/22out 227ms jev-1.14.0 $0.00003', raw: [{ cached: false, usage: { input_tokens: 610 } }] }));
    assert.deepEqual(a, { relevant: 0.82, why: 'structure', whyConfidence: 0.7, cost: 0.00003, cached: false, input: 610 });
    const s = jevState({ id: 'x', group: 'g', category: 'dependency', module: 'quiz', title: 't', detail: 'd', from_module: 'quiz', to_module: 'exercise', intended: 'via_api', evidence: [{ path: 'a', line: 1, end_line: 3 }] }, ['quiz']);
    assert.deepEqual(s.evidence, ['a:1-3']);
    assert.equal(s.to, 'exercise');
});

test('dataset score: component recall, naming, edges and layer direction from a judge matching', () => {
    const truth = { repo: 't', nodes: [{ id: 'UI', name: 'UI', description: '' }, { id: 'Logic', name: 'Logic', description: '' }, { id: 'Storage', name: 'Storage', description: '' }, { id: 'E2E', name: 'E2E', description: '', in_scope: false }],
        edges: [{ from: 'UI', to: 'Logic' }, { from: 'Logic', to: 'Storage' }, { from: 'E2E', to: 'UI' }], layers: ['UI', 'Logic', 'Storage'] };
    const ref = { modules: [{ name: 'web', may_depend_on: ['core'] }, { name: 'core', may_depend_on: ['persistence', 'web'] }, { name: 'persistence', may_depend_on: [] }, { name: 'util', may_depend_on: [] }] };
    const m = { nodes: [{ gt: 'UI', matches: ['web'], naming: 'synonym' as const, reason: '' }, { gt: 'Logic', matches: ['core'], naming: 'different' as const, reason: '' }, { gt: 'Storage', matches: ['persistence'], naming: 'synonym' as const, reason: '' }] };
    const s = score(truth, ref, m);
    assert.equal(s.components, 3);
    assert.equal(s.componentRecall, 1);
    assert.equal(s.componentPrecision, 0.75);
    assert.equal(s.naming, 0.333);
    assert.deepEqual([s.edges!.hit, s.edges!.reference, s.edges!.truth], [2, 3, 2]);
    assert.deepEqual(s.edges!.extra, ['Logic>UI']);
    assert.deepEqual(s.layerDirection, { pairs: 3, correct: 2, score: 0.667, wrong: ['Logic>UI'] });
    assert.equal(score(truth, ref, m, false).components, 4);
});

test('externals are matchable entities with edges from the modules that use them; selection covers every module', async () => {
    const { entities } = await import('../src/score.ts');
    const e = entities({ modules: [{ name: 'storage', may_depend_on: [] }], externals: [{ name: 'Datastore', used_by: ['storage'] }] });
    assert.deepEqual(e.map((x) => x.name + ':' + x.may_depend_on.join(',')), ['storage:Datastore', 'Datastore:']);
    const r: any = ref(); r.externals = [{ name: 'DB', kind: 'database', purpose: 'p', used_by: ['nobody'] }];
    assert.match(validateReference(fakeAnalysis, r, ['core', 'exercise', 'quiz'], notes).join(), /unknown: nobody/);
    const { roundRobin, selectArch } = await import('../src/compare.ts');
    const f = (id: string, rank: number, module: string) => ({ id, rank, origin: 'review', locations: [{ module }] });
    const fs = [f('a1', 1, 'a'), f('a2', 2, 'a'), f('a3', 3, 'a'), f('b1', 9, 'b')];
    assert.deepEqual(roundRobin(fs, 2).map((x) => x.id), ['a1', 'b1']);
    assert.deepEqual(selectArch(fs, 2, 0).map((x) => x.id), ['a1', 'a2']);
});

test('layer groups: pairs only across groups; a truth without edges scores no edges', () => {
    const truth = { repo: 's', nodes: [{ id: 'Web', name: 'Web', description: '' }, { id: 'JDBC', name: 'JDBC', description: '' }, { id: 'Core', name: 'Core', description: '' }], edges: [], layers: [['Web', 'JDBC'], 'Core'] };
    const ref = { modules: [{ name: 'web', may_depend_on: ['core'] }, { name: 'jdbc', may_depend_on: ['core'] }, { name: 'core', may_depend_on: [] }] };
    const m = { nodes: [{ gt: 'Web', matches: ['web'], naming: 'exact' as const, reason: '' }, { gt: 'JDBC', matches: ['jdbc'], naming: 'exact' as const, reason: '' }, { gt: 'Core', matches: ['core'], naming: 'exact' as const, reason: '' }] };
    const s = score(truth, ref, m);
    assert.equal(s.edges, null);
    assert.deepEqual(s.layerDirection, { pairs: 2, correct: 2, score: 1, wrong: [] });
});
