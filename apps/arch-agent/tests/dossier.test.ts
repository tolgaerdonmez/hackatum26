import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Analysis } from '../src/analysis.ts';
import { buildDossier, candidateDetail, dossierText, explorePrompt, loadSignals, neighbors, readLimit, statusLine, verdictSummary } from '../src/dossier.ts';
import archAgentExtension, { DOSSIER_TOOLS, validateFinding } from '../src/extension.ts';
import { rank } from '../src/rank.ts';
import { Coverage } from '../src/coverage.ts';
import { writeReport } from '../src/report.ts';
import { planUnits } from '../src/review.ts';
import { setRun, type RunState } from '../src/run-state.ts';

const P = 'src/main/java/app';
const F = {
    resource: `${P}/exam/web/ExamResource.java`, service: `${P}/exam/service/ExamService.java`, repository: `${P}/exam/repository/ExamRepository.java`,
    helper: `${P}/exam/service/ExamHelper.java`, entity: `${P}/exam/domain/Exam.java`, dto: `${P}/exam/dto/ExamDTO.java`,
    lecture: `${P}/lecture/service/LectureService.java`, lectureApi: `${P}/lecture/api/LectureApi.java`,
};
const files = Object.values(F);
const LINES: Record<string, number> = { [F.service]: 200, [F.entity]: 80, [F.dto]: 70 };

/** A graph with an exam module (web, service, repository, domain, dto) and a lecture module, and hand-written signals. */
function fixture(opts = { files: 2, pairs: 3, freeReads: 2 }) {
    const root = mkdtempSync(path.join(tmpdir(), 'arch-agent-dossier-'));
    const repo = path.join(root, 'repo');
    for (const f of files) {
        mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
        writeFileSync(path.join(repo, f), Array.from({ length: LINES[f] ?? 30 }, (_, i) => `line ${i + 1}`).join('\n'));
    }
    const i = (p: string) => files.indexOf(p);
    const graph = {
        repo: { name: 'fixture', root: repo, commit: 'abcdef0123456789' },
        files: files.map((id) => ({ id, lang: 'Java', loc: { code: LINES[id] ?? 30 }, test: false })),
        edges: [
            { from: F.resource, to: F.service, kind: 'import', line: 3 },
            { from: F.resource, to: F.repository, kind: 'import', line: 4 },
            { from: F.service, to: F.repository, kind: 'import', line: 5 },
            { from: F.service, to: F.lecture, kind: 'import', line: 6 },   // exam -> lecture internals: breaks module-access
            { from: F.service, to: F.lectureApi, kind: 'import', line: 7 },
            { from: F.lecture, to: F.service, kind: 'import', line: 8 },
            { from: F.helper, to: F.entity, kind: 'import', line: 2 },
        ],
        groups: [], modules: { assignment: ['exam', 'exam', 'exam', 'exam', 'exam', 'exam', 'lecture', 'lecture'] },
    };
    const gdir = path.join(root, 'graph');
    mkdirSync(gdir);
    writeFileSync(path.join(gdir, 'graph.json'), JSON.stringify(graph));
    writeFileSync(path.join(gdir, 'architecture.json'), JSON.stringify({
        files: {}, groups: [], repo: {}, coupling: [],
        rules: [{ id: 'module-access', pairs: [{ from: 'exam', to: 'lecture', violations: [{ from: i(F.service), to: i(F.lecture), line: 6 }] }] }],
    }));
    const sig = (p: string, layer: string, role: string, scores: [number, number, number], godLine?: number) => ({
        path: p, module: 'exam', part: 'server', layer, role, scores: { hotspot: scores[0], godClass: scores[1], fatController: scores[2] },
        profile: { loc: LINES[p] ?? 30, revisions: 4, complexity: 12, fanOut: 3, modulesImported: 1, dataImports: 1, violationsOut: p === F.service ? 1 : 0, violationsIn: 0 },
        impact: { fanIn: 1, modulesImporting: 0 },
        evidence: { violations: p === F.service ? [{ line: 6, to: F.lecture }] : [], ...(godLine ? { godClass: { line: godLine, wmc: 50, atfd: 9, tcc: 0.1 } } : {}) },
    });
    writeFileSync(path.join(gdir, 'signals.json'), JSON.stringify({
        version: 1, repo: 'fixture', commit: 'abcdef0123456789', grouping: 'modules', dataLayers: ['repository'], entryLayers: ['web'],
        files: [sig(F.service, 'service', 'other', [0.9, 0.8, 0], 12), sig(F.resource, 'web', 'entry', [0.5, 0.2, 0.7]), sig(F.helper, 'service', 'other', [0.4, 0.1, 0]), sig(F.repository, 'repository', 'data', [0.1, 0.1, 0])],
        pairs: [{ a: 'exam', b: 'lecture', score: 0.6, kinds: 2, violations: 1, ab: 2, ba: 1, hidden: 0, misplaced: 0, kernel: false, evidence: { violations: [{ from: F.service, line: 6, to: F.lecture }], hidden: [], misplaced: [] } }],
    }));
    const modules = path.join(root, 'modules.yml');
    writeFileSync(modules, `modules:\n  - name: server\n    scope: ["${P}/**"]\n    module: '^${P}/(?<module>[^/]+)/'\n`);
    const a = new Analysis({ graphDir: gdir, modulesFile: modules, ignoreFile: null });
    const run: RunState = {
        mode: 'review', runId: 't', outDir: path.join(root, 'out'), analysis: a, scope: 'server', part: 'server', modules: ['exam'], startedAt: Date.now(),
        budget: { usd: 1, tokens: 1e9 }, evidence: new Map(), findings: [], rejected: [], llmCalls: [], sessions: new Map([['s1', { agent: 'reviewer:exam' }]]), openSubagentSpans: [],
        ruleResults: [], coverageTarget: 0.4, units: new Map(), parentSpans: new Map(), compactions: [], interface: 'dossier', dossiers: new Map(),
        registry: { version: 1, repo: 'fixture', commit: 'abcdef', styles: [], rules: [{ id: 'layering', kind: 'manual' }, { id: 'delegation', kind: 'manual' }] as any },
    };
    run.signals = loadSignals(gdir);
    // a recorded registry violation: ExamService imports lecture internals on line 6
    run.findings.push({ id: 'D-1', origin: 'rule-check', kind: 'forbidden_dependency', rule_id: 'module-access', title: 't', modules: ['lecture', 'exam'], locations: [{ path: F.service, start_line: 6, end_line: 6, import_line: 6, target_path: F.lecture }] });
    const unit = planUnits(a, 'server', ['exam'])[0];
    run.units.set('s1', unit);
    const d = buildDossier(run, unit, opts);
    run.dossiers!.set(unit.id, d);
    return { run, a, unit, d };
}

/** The extension's tools, registered on a stand-in for pi; a call returns the tool result's text. */
function tools(run: RunState) {
    setRun(run);
    const reg = new Map<string, any>();
    archAgentExtension({ registerTool: (t: any) => reg.set(t.name, t) } as any);
    const ctx = { sessionManager: { getSessionId: () => 's1' } };
    return async (name: string, params: any): Promise<string> => (await reg.get(name).execute('c', params, null, null, ctx)).content[0].text;
}
const evidenceId = (text: string) => /evidence_id: (E\d+)/.exec(text)![1];

test('a dossier takes the unit\'s files by the three signals in turn, then the module\'s pairs', () => {
    const { d } = fixture();
    assert.deepEqual(d.candidates.map((c) => [c.id, c.type, c.path ?? c.pair!.join('|')]), [['K1', 'file', F.service], ['K2', 'file', F.resource], ['K3', 'pair', 'exam|lecture']]);
    assert.deepEqual(d.candidates[0].signals.map((s) => s.name), ['hotspot', 'godClass']);
    assert.deepEqual(d.candidates[1].signals.map((s) => s.name), ['fatController', 'hotspot'], 'a score below the threshold is not a signal of the candidate');
    assert.equal(d.candidates[2].key, 'exam:K3');
    // The sample holds only files below every signal's threshold with enough code: not the helper (hotspot 0.4), not the 30-line repository.
    assert.deepEqual([...d.sample].sort(), [F.dto, F.entity].sort());
    assert.ok(d.own.has(F.service) && d.own.has(F.resource));
});

test('the same build gives the same dossier', () => {
    const x = fixture(), y = fixture();
    const strip = (s: string) => s.replaceAll(x.a.repoDir, '').replaceAll(y.a.repoDir, '');
    assert.equal(strip(dossierText(x.run, x.unit, x.d).text()), strip(dossierText(y.run, y.unit, y.d).text()));
});

test('the dossier text carries the evidence lines, the recorded registry violations and a question per candidate', () => {
    const { run, unit, d } = fixture();
    const o = dossierText(run, unit, d);
    const t = o.text();
    assert.match(t, /K1 {2}src\/main\/java\/app\/exam\/service\/ExamService\.java {2}\[service layer, 200 LOC\]/);
    assert.match(t, /signals: architectural hotspot 0\.90, god class 0\.80/);
    assert.match(t, /lint: god class at :12 \(WMC 50/);
    assert.match(t, /registry violations already recorded: it breaks module-access at :6/);
    assert.match(t, /data access it imports: :4 ExamRepository/, 'an entry-layer candidate lists the repositories it imports');
    assert.match(t, /K3 {2}modules exam and lecture/);
    assert.match(t, /rule-breaking imports: src\/main\/java\/app\/exam\/service\/ExamService\.java:6 -> LectureService/);
    assert.match(t, /Does this entry-layer file decide business rules/);
    assert.ok(o.locs.has(`${F.service}:6`) && o.locs.has(`${F.service}:12`) && o.locs.has(`${F.resource}:4`), 'lines the dossier shows can be cited');
    assert.doesNotMatch(t, /ExamDTO\.java \[dto/, 'the sample of unflagged files comes with the exploration round, not the dossier');
});

test('candidate and neighbors give the complete lists', () => {
    const { run, d } = fixture();
    const c = candidateDetail(run, d, 'k1').text();
    assert.match(c, /imports \(3\), ! = breaks a declared rule:/);
    assert.match(c, /ExamService\.java:6 -> src\/main\/java\/app\/lecture\/service\/LectureService\.java \[lecture\/service\] !/);
    assert.match(candidateDetail(run, d, 'K9').text(), /unknown candidate K9; this unit has K1, K2, K3/);
    const n = neighbors(run, d, F.service).text();
    assert.match(n, /imports 3 files; by module\/layer: exam\/repository 1, lecture\/api 1, lecture\/service 1/);
    assert.match(n, /ExamResource\.java:3 \[exam\/web\] \(candidate K2\) -> this/);
});

test('the dossier interface has seven tools', () => {
    assert.deepEqual(DOSSIER_TOOLS, ['candidate', 'neighbors', 'read_file', 'search_code', 'ast_search', 'record_verdict', 'record_finding']);
});

test('record_verdict: confirmed needs lines in the candidate, rejected needs a reason, and both set the status', async () => {
    const { run, d } = fixture();
    const call = tools(run);
    const E = evidenceId(await call('read_file', { path: F.service }));
    const whole = await call('record_verdict', { candidate: 'K1', verdict: 'confirmed', kind: 'god_class', title: 't', explanation: 'e', suggested_fix: 'f', locations: [{ path: F.service, start_line: 1, end_line: 200 }], evidence: [E] });
    assert.match(whole, /REJECTED[\s\S]*200 lines is not evidence; cite the lines that show the problem \(at most 120 per location/);
    const ER = evidenceId(await call('read_file', { path: F.resource }));
    const elsewhere = await call('record_verdict', { candidate: 'K1', verdict: 'confirmed', kind: 'god_class', title: 't', explanation: 'e', suggested_fix: 'f', locations: [{ path: F.resource, start_line: 3, end_line: 9 }], evidence: [ER] });
    assert.match(elsewhere, /REJECTED[\s\S]*K1 is about .*ExamService\.java: cite the lines there/);
    const ok = await call('record_verdict', { candidate: 'K1', verdict: 'confirmed', kind: 'god_class', rule_id: 'layering; delegation', title: 'Two jobs', explanation: 'e', suggested_fix: 'f', locations: [{ path: F.service, start_line: 40, end_line: 70 }], evidence: [E] });
    assert.match(ok, /recorded R-[0-9a-f]{8} for K1 \(confirmed, god_class, layering\)\. Candidates without a verdict: K2, K3\./);
    const f = run.findings.find((x) => x.origin === 'review')!;
    assert.deepEqual([f.candidate, f.verdict, f.signals, f.rule_id, f.related_rules, f.unit], ['exam:K1', 'confirmed', ['architectural hotspot', 'god class'], 'layering', ['delegation'], 'exam']);
    assert.equal(f.confidence, 0.7, 'a confirmed verdict without a confidence gets the default');
    assert.match(await call('record_verdict', { candidate: 'K1', verdict: 'rejected', reason: 'It is a cohesive application service after all.' }), /REJECTED[\s\S]*already has a confirmed verdict/);
    assert.match(await call('record_verdict', { candidate: 'K2', verdict: 'rejected', reason: 'fine' }), /REJECTED[\s\S]*needs the reason/);
    assert.match(await call('record_verdict', { candidate: 'K2', verdict: 'rejected', reason: 'A thin controller: every method delegates to ExamService.' }), /K2 rejected\. Candidates without a verdict: K3\./);
    // a pair: lines in either module count, here the import line the dossier itself showed
    const o = dossierText(run, run.units.get('s1')!, d);
    run.evidence.set('E90', { id: 'E90', tool: 'dossier', args: {}, sessionId: 's1', paths: o.paths, lines: o.locs, chars: 1 });
    assert.match(await call('record_verdict', { candidate: 'K3', verdict: 'confirmed', kind: 'cycle', title: 'Exam and lecture import each other', explanation: 'e', suggested_fix: 'f', confidence: 0.9, locations: [{ path: F.service, start_line: 6, end_line: 6, import_line: 6, target_path: F.lecture }], evidence: ['E90'] }), /for K3 \(confirmed, cycle\)\. Every candidate has a verdict\./);
    const v = verdictSummary(run);
    assert.deepEqual(v.counts, { candidates: 3, confirmed: 2, rejected: 1, open: 0 });
    assert.deepEqual(v.perSignal['fat controller'], { candidates: 1, confirmed: 0, rejected: 1, open: 0 });
    assert.equal(v.candidates[1].reason, 'A thin controller: every method delegates to ExamService.');
    assert.equal(JSON.parse(readFileSync(path.join(run.outDir, 'findings.json'), 'utf8')).length, 3, 'the rule-check finding and the two verdicts');
});

test('reading beyond the candidates is limited: half as context for the verdicts, the rest in the exploration round', async () => {
    const { run, d } = fixture();
    const call = tools(run);
    assert.equal(readLimit(d), 1);
    assert.match(await call('read_file', { path: F.service }), /lines 1-200 of 200/, 'a candidate file is free and comes whole (up to 800 lines)');
    assert.match(await call('read_file', { path: F.repository }), /ExamRepository\.java lines 1-30/);
    assert.match(await call('read_file', { path: F.repository, start: 10 }), /lines 10-30/, 're-reading a counted file is free');
    assert.match(await call('read_file', { path: F.entity }), /not read: the context reading of this unit is used up \(1 files beyond the candidates\)/);
    assert.equal(d.refused, 1);
    assert.match(statusLine(d), /Other files read: 1 of 1 for context\./);
    d.phase = 'explore';
    const ex = explorePrompt(run, d).text();
    assert.match(ex, /You may read 1 more file that are not candidates|You may read 1 more file/);
    assert.match(ex, /Exam\.java \[domain, 80 LOC\]/);
    assert.match(await call('read_file', { path: F.entity }), /Exam\.java lines 1-80/);
    assert.match(await call('read_file', { path: F.dto }), /not read: the reading of this unit is used up \(2 files beyond the candidates\)/);
});

test('record_finding: beyond the metrics only where no signal names the file and no rule violation matches', async () => {
    const { run, d } = fixture({ files: 2, pairs: 3, freeReads: 8 });
    const call = tools(run);
    const finding = (p: string, E: string, s: number, e: number, extra = {}) => ({ kind: 'misplaced_responsibility', title: `problem in ${path.basename(p)}`, explanation: 'e', suggested_fix: 'f', confidence: 0.8, locations: [{ path: p, start_line: s, end_line: e }], modules: ['exam'], evidence: [E], static_gap: 'needs reading', ...extra });
    // a file below every threshold: the reviewer's own discovery
    const Ee = evidenceId(await call('read_file', { path: F.entity }));
    assert.match(await call('record_finding', finding(F.entity, Ee, 20, 40)), /beyond the metrics/);
    // a file a signal names below the dossier's cut: the static analysis pointed at it
    const Eh = evidenceId(await call('read_file', { path: F.helper }));
    assert.match(await call('record_finding', finding(F.helper, Eh, 5, 9)), /outside the candidates, in a file a signal names/);
    // a candidate's file: counted as that candidate's confirmed verdict
    const Es = evidenceId(await call('read_file', { path: F.service }));
    assert.match(await call('record_finding', finding(F.service, Es, 100, 110)), /counted as a confirmed verdict on K1/);
    assert.equal(d.candidates[0].verdict, 'confirmed');
    const by = (p: string) => run.findings.find((f) => f.origin !== 'rule-check' && f.locations[0].path === p)!;
    assert.deepEqual([by(F.entity).origin, by(F.entity).static_gap, by(F.entity).signal_context.named], ['agent-discovered', 'needs reading', false]);
    assert.deepEqual([by(F.helper).origin, by(F.helper).pointed_by], ['review', 'signal']);
    assert.deepEqual([by(F.service).origin, by(F.service).candidate], ['review', 'exam:K1']);
    // a discovery that lands on a recorded rule violation was pointed at by the rule check
    run.findings.push({ id: 'R-x', origin: 'agent-discovered', kind: 'leaky_boundary', title: 'x', unit: 'exam', confidence: 0.5, locations: [{ path: F.service, start_line: 6, end_line: 6 }] });
    rank(run.analysis, run.findings);
    const x = run.findings.find((f) => f.id === 'R-x')!;
    assert.deepEqual([x.origin, x.pointed_by, x.confirms], ['review', 'rule-check', ['D-1']]);
    assert.equal(by(F.entity).origin, 'agent-discovered', 'ranking leaves a real discovery alone');
});

test('the report of a dossier run lists every candidate with its verdict and what the reviewers read', async () => {
    const { run, d } = fixture();
    run.coverage = new Coverage(run.analysis);
    const call = tools(run);
    const E = evidenceId(await call('read_file', { path: F.service }));
    run.coverage.record(F.service, 1, 200);
    await call('record_verdict', { candidate: 'K1', verdict: 'confirmed', kind: 'god_class', title: 'Two jobs in one service', explanation: 'e', suggested_fix: 'f', locations: [{ path: F.service, start_line: 40, end_line: 70 }], evidence: [E] });
    await call('record_verdict', { candidate: 'K2', verdict: 'rejected', reason: 'A thin controller: every method delegates to ExamService.' });
    writeReport(run, { status: 'finished', review: [{ unit: 'exam', status: 'done' }] });
    const md = readFileSync(path.join(run.outDir, 'findings.md'), 'utf8');
    assert.match(md, /## Candidates and verdicts/);
    assert.match(md, /started from 3 candidates[^\n]*1 confirmed with lines, 1 rejected with a reason, 1 left without a verdict/);
    assert.match(md, /\| fat controller \| 1 \| 0 \| 1 \| 0 \|/);
    assert.match(md, /\| `exam:K2` \| `ExamResource\.java` \| fat controller 0\.70, architectural hotspot 0\.50 \| rejected \| A thin controller: every method delegates to ExamService\. \|/);
    assert.match(md, /verdict on candidate `exam:K1` \(architectural hotspot, god class\)/);
    assert.match(md, /## What the reviewers read/);
    assert.match(md, /\| exam \| 3 \| 1\/6 \| 0 of 2 allowed \|/);
    assert.doesNotMatch(md, /Review coverage \(target/, 'a dossier run has no coverage target');
    const v = JSON.parse(readFileSync(path.join(run.outDir, 'verdicts.json'), 'utf8'));
    assert.deepEqual(v.counts, { candidates: 3, confirmed: 1, rejected: 1, open: 1 });
    const meta = JSON.parse(readFileSync(path.join(run.outDir, 'run.json'), 'utf8'));
    assert.deepEqual([meta.counts.reviewFindings, meta.counts.discovered, meta.counts.verdicts.open], [1, 0, 1]);
    assert.equal(d.candidates[2].verdict, undefined);
});

test('validateFinding keeps the first of several rule ids and rejects unknown ones', () => {
    const { run } = fixture();
    run.evidence.set('E1', { id: 'E1', tool: 'read_file', args: {}, sessionId: 's1', paths: new Set([F.entity]), lines: new Set([`${F.entity}:3`]), chars: 1 });
    const p: any = { rule_id: 'layering, nope', evidence: ['E1'], locations: [{ path: F.entity, start_line: 3 }] };
    assert.deepEqual(validateFinding(run, p), ['unknown rule_id nope; leave it out when no registry rule applies']);
    // a target given by class name resolves to the one file of that name the citing file imports
    run.evidence.set('E2', { id: 'E2', tool: 'read_file', args: {}, sessionId: 's1', paths: new Set([F.service]), lines: new Set([`${F.service}:6`]), chars: 1 });
    const t: any = { evidence: ['E2'], locations: [{ path: F.service, start_line: 6, import_line: 6, target_path: 'lecture/service/LectureService' }] };
    assert.deepEqual(validateFinding(run, t), []);
    assert.equal(t.locations[0].target_path, F.lecture);
    const u: any = { evidence: ['E2'], locations: [{ path: F.service, start_line: 6, target_path: 'NoSuchType' }] };
    assert.match(validateFinding(run, u)[0], /target_path NoSuchType: no such file in the scope/);
    const q: any = { rule_id: 'delegation layering', evidence: ['E1'], locations: [{ path: F.entity, start_line: 3 }] };
    assert.deepEqual(validateFinding(run, q), []);
    assert.deepEqual([q.rule_id, q.related_rules], ['delegation', ['layering']]);
});
