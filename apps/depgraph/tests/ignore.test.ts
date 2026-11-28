import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { parse as parseYaml } from 'yaml';
import { CATEGORIES, globRegex, IGNORE_DIR, IgnoreError, loadIgnore, matchIgnore, summariseIgnore, validateIgnore } from '../src/ignore.js';
import { joinFindings } from '../src/findings.js';
import { toViewerData } from '../src/viewer/emit.js';
import { makeFindings, makeGraph, run } from './fixtures/build.js';

const cases = JSON.parse(readFileSync(path.join(IGNORE_DIR, 'glob-cases.json'), 'utf8')) as {
    matches: { glob: string; yes: string[]; no: string[] }[];
    invalid: string[];
};

const SPEC = `
version: 1
repo: demo
ignore:
  - category: generated
    reason: "OpenAPI client: generated"
    globs:
      - src/openapi/**
  - category: docs
    reason: Documents  # trailing comment
    evidence: names
    globs: ["**/*.md", docs/]
keep:
  - reason: Hand-written despite the folder
    globs:
      - src/openapi/custom.ts
`;
const spec = () => validateIgnore(parseYaml(SPEC), 'demo.yml');

test('globs agree with the shared cases (same as the lint aggregator)', () => {
    for (const c of cases.matches) {
        const re = globRegex(c.glob);
        for (const p of c.yes) assert.ok(re.test(p), `${c.glob} should match ${p}`);
        for (const p of c.no) assert.ok(!re.test(p), `${c.glob} should not match ${p}`);
    }
    for (const g of cases.invalid) assert.throws(() => globRegex(g), IgnoreError, JSON.stringify(g));
});

test('every checked-in ignore file is valid and names its repository', () => {
    const files = readdirSync(IGNORE_DIR).filter((f) => f.endsWith('.yml')).sort();
    assert.ok(files.length > 0);
    for (const f of files) {
        const s = loadIgnore(path.join(IGNORE_DIR, f));
        assert.equal(s.repo, f.replace(/\.yml$/, ''));
        assert.ok(s.entries.length > 0);
        for (const e of s.entries) assert.ok(e.category in CATEGORIES);
    }
});

test('first entry wins, keep globs override', () => {
    const s = spec();
    assert.equal(matchIgnore(s, 'src/openapi/api.ts')?.category, 'generated');
    assert.equal(matchIgnore(s, 'src/openapi/README.md')?.category, 'generated');
    assert.equal(matchIgnore(s, 'docs/x/y.ts')?.category, 'docs');
    assert.equal(matchIgnore(s, 'src/openapi/custom.ts'), undefined);
    assert.equal(matchIgnore(s, 'src/app.ts'), undefined);
});

test('validation names the first problem', () => {
    const bad = [
        SPEC.replace('version: 1', 'version: 2'),
        SPEC.replace('category: docs', 'category: documentation'),
        SPEC.replace('    reason: "OpenAPI client: generated"\n', ''),
        SPEC.replace('    evidence: names\n', '    note: names\n'),
        SPEC.replace('      - src/openapi/**', '      - src/openapi/[ab]'),
        SPEC.replace('repo: demo', 'repo: demo\nextra: 1'),
    ];
    for (const text of bad) assert.throws(() => validateIgnore(parseYaml(text), 'demo.yml'), IgnoreError);
});

test('summary counts tracked and graph files per category, in category order', () => {
    const s = summariseIgnore(spec(), ['src/app.ts', 'src/openapi/a.ts', 'src/openapi/b.json', 'docs/x.md', 'README.md'],
        [{ id: 'src/openapi/a.ts', loc: 40 }], 3);
    assert.equal(s.tracked, 4);
    assert.equal(s.files, 1);
    assert.equal(s.loc, 40);
    assert.equal(s.edges, 3);
    assert.deepEqual(s.categories.map((c) => [c.category, c.tracked, c.files, c.loc]), [['generated', 2, 1, 40], ['docs', 2, 0, 0]]);
    assert.deepEqual(s.categories[0].reasons, ['OpenAPI client: generated']);
    assert.deepEqual(s.categories[0].examples, ['src/openapi/a.ts']);
});

test('findings on ignored files are dropped and counted, not unmatched', () => {
    const g = makeGraph([{ id: 'src/a/A.java', group: 'a' }], []);
    const data = makeFindings(['src/a/A.java', 'src/openapi/Gen.java'], [run('pmd', 'baseline', 'ok', 2)], [
        ['src/a/A.java', 'pmd', 'R1', 'warning'],
        ['src/openapi/Gen.java', 'pmd', 'R1', 'warning'],
        ['src/gone/Old.java', 'pmd', 'R1', 'warning'],
    ]);
    const s = spec();
    const j = joinFindings(g, data, (p) => matchIgnore(s, p) !== undefined);
    assert.equal(j.attached, 1);
    assert.deepEqual(j.block.unmatched, { findings: 1, files: 1, top: [{ path: 'src/gone/Old.java', count: 1 }], ignored: 1 });
    assert.equal(j.block.discovery, 'file_metrics');
});

test('the viewer data carries the ignore summary', () => {
    const g = makeGraph([{ id: 'src/a/A.java', group: 'a' }], []);
    g.ignored = summariseIgnore(spec(), ['src/a/A.java', 'docs/x.md'], [], 0);
    assert.deepEqual(toViewerData(g).ignored, g.ignored);
    delete g.ignored;
    assert.equal('ignored' in toViewerData(g), false);
});

test('the optional agent section is validated like ignore.py', () => {
    const text = SPEC + 'agent:\n  reason: Agents read production code only.\n  exclude:\n    - src/content/**\n  rule_sources: ["test/arch/**"]\n';
    const agent = validateIgnore(parseYaml(text), 'demo.yml').agent!;
    assert.equal(agent.tests, 'exclude');
    assert.deepEqual(agent.exclude, ['src/content/**']);
    assert.equal(agent.excludeRegex!.test('src/content/a/b.js'), true);
    assert.equal(agent.ruleSourcesRegex!.test('test/arch/LayerTest.java'), true);
    assert.equal(spec().agent, undefined);
    for (const bad of ['  tests: maybe\n', '  extra: 1\n', '  tests: include\n  keep: [x]\n']) {
        assert.throws(() => validateIgnore(parseYaml(text + bad), 'demo.yml'), IgnoreError);
    }
    assert.throws(() => validateIgnore(parseYaml(SPEC + 'agent:\n  tests: exclude\n'), 'demo.yml'), IgnoreError);
    assert.throws(() => validateIgnore(parseYaml(SPEC + 'agent:\n  reason: r\n  exclude: ["src/[ab]"]\n'), 'demo.yml'), IgnoreError);
});
