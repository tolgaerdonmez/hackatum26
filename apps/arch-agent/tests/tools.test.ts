import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Analysis } from '../src/analysis.ts';
import { Out, fileInfo, hotspots, readFile, searchCode } from '../src/tools.ts';
import { describeResult, validateFinding } from '../src/extension.ts';
import { checkRule, validateRegistry } from '../src/registry.ts';
import { Coverage } from '../src/coverage.ts';
import { planUnits } from '../src/review.ts';

const P = 'src/main/java/app';
const files = [
    `${P}/exam/web/ExamResource.java`, `${P}/exam/service/ExamService.java`, `${P}/exam/repository/ExamRepository.java`,
    `${P}/lecture/service/LectureService.java`, `${P}/lecture/api/LectureApi.java`, `${P}/exam/generated/Gen.java`,
    `src/test/java/app/exam/ExamServiceTest.java`, `src/test/java/app/architecture/LayerArchitectureTest.java`,
];

function fixture() {
    const root = mkdtempSync(path.join(tmpdir(), 'arch-agent-'));
    const repo = path.join(root, 'repo');
    for (const f of files) {
        mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
        writeFileSync(path.join(repo, f), Array.from({ length: 30 }, (_, i) => `line ${i + 1} @Service`).join('\n'));
    }
    writeFileSync(path.join(repo, files[2]), ['package app.exam.repository;', '@Repository', 'public interface ExamRepository {', ...Array.from({ length: 27 }, (_, i) => `// ${i}`)].join('\n'));
    writeFileSync(path.join(repo, files[0]), ['package app.exam.web;', '@RestController', 'public class ExamResource {', '    @Transactional', ...Array.from({ length: 26 }, (_, i) => `// ${i}`)].join('\n'));
    const graph = {
        repo: { name: 'fixture', root: repo, commit: 'abcdef0123456789' },
        files: files.map((id) => ({ id, lang: 'Java', loc: { code: 30 }, test: id.startsWith('src/test/') })),
        edges: [
            { from: files[0], to: files[1], kind: 'import', line: 3 }, // web -> service: fine
            { from: files[1], to: files[2], kind: 'import', line: 4 }, // service -> repository: fine
            { from: files[2], to: files[0], kind: 'import', line: 5 }, // repository -> web: violation
            { from: files[1], to: files[3], kind: 'import', line: 6 }, // exam service -> lecture service: cross-module, not api
            { from: files[1], to: files[4], kind: 'import', line: 7 }, // exam service -> lecture api: allowed
            { from: files[3], to: files[1], kind: 'import', line: 8 }, // lecture service -> exam service: exam <-> lecture
            { from: files[6], to: files[1], kind: 'import', line: 2 }, // test -> exam service: hidden from agents
        ],
        groups: [], modules: { assignment: ['exam', 'exam', 'exam', 'lecture', 'lecture', 'exam', null, null] },
    };
    const gdir = path.join(root, 'graph');
    mkdirSync(gdir);
    writeFileSync(path.join(gdir, 'graph.json'), JSON.stringify(graph));
    writeFileSync(path.join(gdir, 'architecture.json'), JSON.stringify({ files: {}, groups: [], rules: [], repo: {} }));
    const modules = path.join(root, 'modules.yml');
    writeFileSync(modules, `modules:\n  - name: server\n    scope: ["${P}/**"]\n    module: '^${P}/(?<module>[^/]+)/'\n`);
    const ignore = path.join(root, 'ignore.yml');
    writeFileSync(ignore, `version: 1\nrepo: fixture\nignore:\n  - category: generated\n    reason: generated code\n    globs:\n      - "**/generated/**"\nagent:\n  reason: production code only\n  rule_sources:\n    - src/test/java/**/architecture/**\n`);
    return new Analysis({ graphDir: gdir, modulesFile: modules, ignoreFile: ignore });
}

test('layers and modules come from the modules file', () => {
    const a = fixture();
    const f = a.file(files[2])!;
    assert.equal(f.module, 'exam');
    assert.equal(f.layer, 'repository');
    assert.equal(f.part, 'server');
});

/** What the check_rule tool returns for a registry rule. */
function checkRuleOut(a: Analysis, r: any): Out {
    const o = new Out();
    describeResult(o, checkRule(a, rule(r)), 15);
    return o;
}

test('check_rule reports checked and violating dependencies with their import lines', () => {
    const a = fixture();
    const o = checkRuleOut(a, { kind: 'dependency', from: { layers: ['repository'] }, to: { layers: ['web'] } });
    assert.match(o.text(), /1 dependencies checked in 1 files; 1 violations/);
    assert.ok(o.locs.has(`${files[2]}:5`));
    const access = checkRuleOut(a, { kind: 'dependency', from: { parts: ['server'] }, to: { parts: ['server'] }, relation: 'cross_module', allow: [{ layers: ['api'] }] });
    assert.match(access.text(), /3 dependencies checked in 2 files; 2 violations/);
    assert.ok(access.locs.has(`${files[1]}:6`));
});

test('read_file shows lines, records them as evidence and reports coverage', () => {
    const a = fixture();
    const reads: [string, number, number][] = [];
    const o = readFile(a, files[1], 5, 20, (p, s, e) => reads.push([p, s, e]));
    assert.match(o.text(), new RegExp(`${files[1]} lines 5-24 of 30; module exam, layer service; continue with start 25`));
    assert.ok(o.locs.has(`${files[1]}:5`) && o.locs.has(`${files[1]}:24`) && !o.locs.has(`${files[1]}:25`));
    assert.deepEqual(reads, [[files[1], 5, 24]]);
    assert.equal(readFile(a, files[7]).locs.size, 30); // rule sources are readable
});

test('ignored files are invisible to every query', () => {
    const a = fixture();
    assert.equal(a.file(files[5]), undefined);
    assert.match(readFile(a, files[5]).text(), /not readable/);
    assert.ok(![...searchCode(a, '@Service', {}).paths].includes(files[5]));
});

test('the agent scope hides tests but lets agents read rule sources', () => {
    const a = fixture();
    assert.equal(a.file(files[6]), undefined);
    assert.equal(a.edges.some((e) => a.files[e.from].path === files[6]), false);
    assert.equal(a.lineCount(files[6]), undefined);
    assert.equal(a.lineCount(files[7]), 30);
    assert.deepEqual(a.ruleSources(), []); // not a git checkout: nothing listed, still readable by path
    assert.deepEqual(a.annotations(a.file(files[2])!), ['Repository']);
    assert.deepEqual(a.annotations(a.file(files[0])!), ['RestController']);
});

const rule = (r: any) => ({ id: 'R', style: 's', origin: 'rubric', source: 'x', statement: 'x', ...r });

test('registry rules are checked deterministically', () => {
    const a = fixture();
    const layered = checkRule(a, rule({ kind: 'dependency', from: { layers: ['repository'] }, to: { layers: ['web', 'service'] } }));
    assert.equal(layered.checked, 1);
    assert.deepEqual(layered.violations.map((v) => `${v.path}:${v.line}`), [`${files[2]}:5`]);
    const byAnnotation = checkRule(a, rule({ kind: 'dependency', from: { annotations: ['Repository'] }, to: { annotations: ['RestController'] } }));
    assert.equal(byAnnotation.violations.length, 1);
    const access = checkRule(a, rule({ kind: 'dependency', from: { parts: ['server'] }, to: { parts: ['server'] }, relation: 'cross_module', allow: [{ layers: ['api'] }] }));
    assert.deepEqual(access.violations.map((v) => v.line).sort(), [6, 8]);
    const exempt = checkRule(a, rule({ kind: 'dependency', from: { parts: ['server'] }, to: { parts: ['server'] }, relation: 'cross_module', allow: [{ layers: ['api'] }], except_from: ['**/lecture/**'] }));
    assert.deepEqual(exempt.violations.map((v) => v.line), [6]);
    const cycle = checkRule(a, rule({ kind: 'cycle', level: 'module', files: { parts: ['server'] } }));
    assert.equal(cycle.violations.length, 1);
    assert.match(cycle.violations[0].text!, /Cut 1 import lecture → exam/);
    const content = checkRule(a, rule({ kind: 'content', files: { annotations: ['RestController'] }, forbid: '^\\s*@Transactional' }));
    assert.deepEqual(content.violations.map((v) => `${v.path}:${v.line}`), [`${files[0]}:4`]);
    assert.deepEqual(validateRegistry({ version: 1, repo: 'r', styles: [{ id: 's', part: 'p', name: 'n', description: 'd' }], rules: [rule({ kind: 'dependency', from: {}, to: { layers: ['x'] } })] }).length, 1);
});

test('weighted coverage counts the lines read, weighted by importance', () => {
    const a = fixture();
    const c = new Coverage(a);
    const units = planUnits(a, 'server', ['exam']);
    assert.equal(units.length, 1);
    assert.equal(units[0].files.length, 3);
    assert.equal(c.of(units[0].files).weighted, 0);
    c.record(files[1], 1, 30);
    c.record(files[0], 1, 15);
    const cov = c.of(units[0].files);
    assert.equal(cov.filesRead, 2);
    assert.equal(cov.linesRead, 45);
    assert.ok(cov.weighted > 0.4 && cov.weighted < 0.6);
    assert.equal(c.nextToRead(units[0].files, 5)[0].f.path, files[2]);
});

test('record_finding validation checks evidence, lines and imports', () => {
    const a = fixture();
    const ev = checkRuleOut(a, { kind: 'dependency', from: { layers: ['repository'] }, to: { layers: ['web'] } });
    const run: any = {
        analysis: a, registry: { rules: [{ id: 'R1' }] },
        evidence: new Map([['E1', { id: 'E1', tool: 'check_rule', args: {}, sessionId: 's', paths: ev.paths, lines: ev.locs, chars: 0 }]]),
    };
    const ok = { rule_id: 'R1', evidence: ['E1'], locations: [{ path: files[2], start_line: 5, import_line: 5, target_path: files[0] }] };
    assert.deepEqual(validateFinding(run, ok), []);
    const errs = validateFinding(run, {
        rule_id: 'R9', evidence: ['E1', 'E7'],
        locations: [{ path: files[2], start_line: 40 }, { path: files[3], start_line: 1 }, { path: files[2], start_line: 5, import_line: 9, target_path: files[0] }, { path: 'nope.java', start_line: 1 }, { path: files[6], start_line: 1 }],
    });
    assert.ok(errs.some((e) => e.includes('unknown rule_id R9')));
    assert.ok(errs.some((e) => e.includes('unknown evidence id E7')));
    assert.ok(errs.some((e) => e.includes('outside the file')));
    assert.ok(errs.some((e) => e.includes(`${files[3]}: not mentioned`)));
    assert.ok(errs.some((e) => e.includes('has no dependency')));
    assert.deepEqual(validateFinding(run, { evidence: ['E1'], locations: [{ path: files[2], start_line: 5, import_line: 5 }] }), []);
    assert.ok(errs.some((e) => e.includes('nope.java: no such file')));
    assert.ok(errs.some((e) => e.includes(`${files[6]}: no such file in the scope`)));
});

test('record_finding line ranges must overlap lines the cited evidence showed', () => {
    const a = fixture();
    const read = readFile(a, files[1], 1, 20); // lines 1-20
    const hit = checkRuleOut(a, { kind: 'dependency', from: { layers: ['repository'] }, to: { layers: ['web'] } }); // files[2]:5
    const run: any = {
        analysis: a, registry: { rules: [] },
        evidence: new Map([
            ['E1', { id: 'E1', tool: 'read_file', args: {}, sessionId: 's', paths: read.paths, lines: read.locs, chars: 0 }],
            ['E2', { id: 'E2', tool: 'check_rule', args: {}, sessionId: 's', paths: hit.paths, lines: hit.locs, chars: 0 }],
        ]),
    };
    const at = (path: string, start_line: number, end_line?: number, ev = ['E1']) => validateFinding(run, { evidence: ev, locations: [{ path, start_line, end_line }] });
    assert.deepEqual(at(files[1], 3, 12), []);
    assert.deepEqual(at(files[1], 15, 28), []); // overlaps 15-20
    assert.match(at(files[1], 21, 28).join('\n'), /21-28: no cited evidence shows any of these lines; cite a read_file result/);
    assert.deepEqual(at(files[2], 1, 10, ['E2']), []); // the rule hit at line 5 lies in the range
    assert.match(at(files[2], 6, 10, ['E2']).join('\n'), /no cited evidence shows/);
});

test('record_finding target_path must be a file in the scope', () => {
    const a = fixture();
    const read = readFile(a, files[1], 1, 30);
    const run: any = { analysis: a, registry: { rules: [] }, evidence: new Map([['E1', { id: 'E1', tool: 'read_file', args: {}, sessionId: 's', paths: read.paths, lines: read.locs, chars: 0 }]]) };
    const target = (target_path: string) => validateFinding(run, { evidence: ['E1'], locations: [{ path: files[1], start_line: 4, target_path }] });
    assert.deepEqual(target(files[2]), []);
    assert.match(target('src/main/java/app/exam/Nope.java').join('\n'), /target_path src\/main\/java\/app\/exam\/Nope.java: no such file in the scope/);
    assert.match(target(files[5]).join('\n'), /no such file in the scope/); // ignored
    assert.match(target(files[6]).join('\n'), /no such file in the scope/); // test code
});

test('Fix-first ranks are 1-based in file_info and hotspots, "-" when unranked', () => {
    const a = fixture();
    const loc = (f: number, line: number) => ({ from: a.file(files[f])!.i, line });
    (a.arch as any).fixFirst = [
        { kind: 'hotspot', score: 0.9, title: 'hot', why: 'churn', at: [loc(1, 1)] },
        { kind: 'drift', score: 0.5, title: 'misplaced', why: 'grouping', at: [loc(0, 2)] },
    ];
    a.arch.files = { ...(a.arch.files ?? {}), fixRank: a.files.map((f) => (f.path === files[1] ? 0 : -1)) };
    assert.match(fileInfo(a, files[1]).text(), /fixFirstRank 1(\n|$)/);
    assert.match(fileInfo(a, files[0]).text(), /fixFirstRank -(\n|$)/);
    const drift = hotspots(a, { kind: 'drift' });
    assert.match(drift.text(), /Fix-first items \(1;/);
    assert.match(drift.text(), /\n2 drift 0\.5 \| misplaced/);
    assert.ok(drift.locs.has(`${files[0]}:2`));
});

test('rule findings are grouped per fix, ranked deterministically and written as a report', async () => {
    const { ruleFindings, writeReport, ownerModules } = await import('../src/report.ts');
    const { rank } = await import('../src/rank.ts');
    const { readFileSync } = await import('node:fs');
    const a = fixture();
    const rules: any[] = [
        { id: 'module-api', style: 's', origin: 'declared', source: 'x:1', statement: 'Other modules use only the api.', kind: 'dependency', relation: 'cross_module', from: { parts: ['server'] }, to: { parts: ['server'] }, allow: [{ layers: ['api'] }] },
        { id: 'no-module-cycles', style: 's', origin: 'rubric', source: 'rubric', statement: 'No module cycles.', kind: 'cycle', level: 'module', files: { parts: ['server'] } },
    ];
    const outDir = mkdtempSync(path.join(tmpdir(), 'arch-agent-out-'));
    const run: any = {
        mode: 'review', runId: 't', outDir, analysis: a, scope: 'server', part: 'server', modules: null, startedAt: Date.now(),
        budget: { usd: 1, tokens: 1 }, evidence: new Map(), findings: [], rejected: [], llmCalls: [], sessions: new Map(), openSubagentSpans: [],
        ruleResults: rules.map((r) => checkRule(a, r)), coverageTarget: 0.4, units: new Map(), parentSpans: new Map(),
        registry: { version: 1, repo: 'fixture', commit: 'abc', styles: [{ id: 's', part: 'server', name: 'S', description: 'd' }], rules },
    };
    const fs = ruleFindings(run, run.ruleResults);
    const dep = fs.filter((f: any) => f.rule_id === 'module-api');
    assert.equal(dep.length, 2, 'one finding per forbidden target: LectureService and ExamService');
    const toLecture = dep.find((f: any) => f.locations[0].target_path.endsWith('LectureService.java'))!;
    assert.deepEqual(ownerModules(run, toLecture), ['lecture'], 'a forbidden dependency belongs to its target module');
    const cyc = fs.find((f: any) => f.kind === 'cycle')!;
    assert.equal(cyc.pair.cutCount, 1);
    assert.deepEqual([...cyc.pair.units], ['exam', 'lecture']);
    assert.deepEqual(ownerModules(run, cyc), ['exam', 'lecture'], 'a cycle belongs to both modules');
    // Same input, same ids and order.
    const order = (xs: any[]) => rank(a, xs).map((f) => f.id);
    assert.deepEqual(order(ruleFindings(run, run.ruleResults)), order(ruleFindings(run, run.ruleResults)));
    run.findings.push(...fs);
    // A review finding on the forbidden import line confirms the rule-check finding; it must stay visible in the report.
    const imp = toLecture.locations[0];
    run.findings.push({ id: 'R-test', origin: 'review', kind: 'leaky_boundary', title: 'Exam reaches into lecture internals', explanation: 'REVIEW-EXPLANATION-MARKER', suggested_fix: 'Add a lecture api method.', confidence: 0.55, unit: 'exam', modules: ['exam'], locations: [{ path: imp.path, start_line: imp.import_line, end_line: imp.import_line + 2 }] });
    writeReport(run, { status: 'finished' });
    const md = readFileSync(path.join(outDir, 'findings.md'), 'utf8');
    const review = run.findings.find((f: any) => f.id === 'R-test');
    assert.deepEqual(review.confirms, [toLecture.id], 'a review finding on the same import line confirms the rule-check finding');
    assert.equal(md.split('REVIEW-EXPLANATION-MARKER').length - 1 >= 1, true, 'the confirming review finding is shown');
    // one list of what to fix first, depgraph's: the report points there instead of ranking a second list
    assert.doesNotMatch(md, /^## Fix first$/m);
    assert.match(md, /^## Where to start$/m);
    assert.match(md, /depgraph's \*\*Fix first\*\*.*--agent-findings/);
    assert.match(md, /\| \[exam\]\(.*index\.html#lens=arch&sel=f:src\/main\/java\/app\/exam\//, 'module rows link to a file of the module');
    assert.match(md, /\| `module-api` \| dependency \| declared \| .* \| 2 \| 2 \| 0 \|/, 'registry counts violations, rule-check and review findings separately');
    const runJson = JSON.parse(readFileSync(path.join(outDir, 'run.json'), 'utf8'));
    assert.equal(runJson.top10.length, 4);
    assert.ok(runJson.top10.includes(`review|${imp.path}`), 'review entries are keyed by primary file');
    assert.ok(!path.isAbsolute(runJson.graphDir), 'graphDir is stored relative to the run directory');
});
