import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Analysis } from '../src/analysis.ts';
import { checkDependencyRule, searchCode, readSource } from '../src/tools.ts';
import { validateFinding } from '../src/extension.ts';

const P = 'src/main/java/app';
const files = [
    `${P}/exam/web/ExamResource.java`, `${P}/exam/service/ExamService.java`, `${P}/exam/repository/ExamRepository.java`,
    `${P}/lecture/service/LectureService.java`, `${P}/lecture/api/LectureApi.java`, `${P}/exam/generated/Gen.java`,
];

function fixture() {
    const root = mkdtempSync(path.join(tmpdir(), 'arch-agent-'));
    const repo = path.join(root, 'repo');
    for (const f of files) {
        mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
        writeFileSync(path.join(repo, f), Array.from({ length: 30 }, (_, i) => `line ${i + 1} @Service`).join('\n'));
    }
    const graph = {
        repo: { name: 'fixture', root: repo, commit: 'abcdef0123456789' },
        files: files.map((id) => ({ id, lang: 'Java', loc: { code: 30 }, test: false })),
        edges: [
            { from: files[0], to: files[1], kind: 'import', line: 3 }, // web -> service: fine
            { from: files[1], to: files[2], kind: 'import', line: 4 }, // service -> repository: fine
            { from: files[2], to: files[0], kind: 'import', line: 5 }, // repository -> web: violation
            { from: files[1], to: files[3], kind: 'import', line: 6 }, // exam service -> lecture service: cross-module, not api
            { from: files[1], to: files[4], kind: 'import', line: 7 }, // exam service -> lecture api: allowed
        ],
        groups: [], modules: { assignment: ['exam', 'exam', 'exam', 'lecture', 'lecture', 'exam'] },
    };
    const gdir = path.join(root, 'graph');
    mkdirSync(gdir);
    writeFileSync(path.join(gdir, 'graph.json'), JSON.stringify(graph));
    writeFileSync(path.join(gdir, 'architecture.json'), JSON.stringify({ files: {}, groups: [], rules: [], repo: {} }));
    const modules = path.join(root, 'modules.yml');
    writeFileSync(modules, `modules:\n  - name: server\n    scope: ["${P}/**"]\n    module: '^${P}/(?<module>[^/]+)/'\n`);
    const ignore = path.join(root, 'ignore.yml');
    writeFileSync(ignore, `version: 1\nrepo: fixture\nignore:\n  - category: generated\n    reason: generated code\n    globs:\n      - "**/generated/**"\n`);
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
    assert.match(access.text(), /checked 2 dependencies from 1 files; 1 violate/);
    assert.ok(access.locs.has(`${files[1]}:6`));
});

test('ignored files are invisible to every query', () => {
    const a = fixture();
    assert.equal(a.file(files[5]), undefined);
    assert.match(readSource(a, files[5], 1, 5).text(), /not readable/);
    assert.ok(![...searchCode(a, '@Service', {}).paths].includes(files[5]));
});

test('record_finding validation checks evidence, lines and imports', () => {
    const a = fixture();
    const ev = checkDependencyRule(a, { from: '.', to: '.', from_layers: ['repository'], to_layers: ['web'] });
    const run: any = {
        analysis: a, rules: [{ id: 'R1' }],
        evidence: new Map([['E1', { id: 'E1', tool: 'check_dependency_rule', args: {}, sessionId: 's', paths: ev.paths, lines: ev.locs, chars: 0 }]]),
    };
    const ok = { rule_id: 'R1', evidence: ['E1'], locations: [{ path: files[2], start_line: 5, import_line: 5, target_path: files[0] }] };
    assert.deepEqual(validateFinding(run, ok), []);
    const errs = validateFinding(run, {
        rule_id: 'R9', evidence: ['E1', 'E7'],
        locations: [{ path: files[2], start_line: 40 }, { path: files[3], start_line: 1 }, { path: files[2], start_line: 5, import_line: 9, target_path: files[0] }, { path: 'nope.java', start_line: 1 }],
    });
    assert.ok(errs.some((e) => e.includes('unknown rule_id R9')));
    assert.ok(errs.some((e) => e.includes('unknown evidence id E7')));
    assert.ok(errs.some((e) => e.includes('outside the file')));
    assert.ok(errs.some((e) => e.includes(`${files[3]}: not mentioned`)));
    assert.ok(errs.some((e) => e.includes('has no dependency')));
    assert.ok(errs.some((e) => e.includes('nope.java: no such file')));
});
