import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Analysis } from '../src/analysis.ts';
import { checkDependencyRule, searchCode, readSource } from '../src/tools.ts';
import { validateFinding } from '../src/extension.ts';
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

test('check_dependency_rule counts checked and violating dependencies', () => {
    const a = fixture();
    const o = checkDependencyRule(a, { from: '.', to: '.', from_layers: ['repository'], to_layers: ['web'] });
    assert.match(o.text(), /checked 1 dependencies from 1 files; 1 violate/);
    assert.ok(o.locs.has(`${files[2]}:5`));
    const access = checkDependencyRule(a, { from: '.', to: '.', cross_module: true, allowed_to_layers: ['api', 'domain', 'dto'] });
    assert.match(access.text(), /checked 3 dependencies from 2 files; 2 violate/);
    assert.ok(access.locs.has(`${files[1]}:6`));
});

test('ignored files are invisible to every query', () => {
    const a = fixture();
    assert.equal(a.file(files[5]), undefined);
    assert.match(readSource(a, files[5], 1, 5).text(), /not readable/);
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
    assert.match(cycle.violations[0].text!, /exam <-> lecture/);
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
    const ev = checkDependencyRule(a, { from: '.', to: '.', from_layers: ['repository'], to_layers: ['web'] });
    const run: any = {
        analysis: a, registry: { rules: [{ id: 'R1' }] },
        evidence: new Map([['E1', { id: 'E1', tool: 'check_dependency_rule', args: {}, sessionId: 's', paths: ev.paths, lines: ev.locs, chars: 0 }]]),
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
