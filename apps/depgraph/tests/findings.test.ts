import assert from 'node:assert/strict';
import { test } from 'node:test';
import { joinFindings, lintExcluded, validateFindings } from '../src/findings.js';
import { toViewerData } from '../src/viewer/emit.js';
import { makeFindings, makeGraph, run, type FindingSpec } from './fixtures/build.js';

const graph = () => makeGraph([
    { id: 'src/a/A.java', group: 'a' },
    { id: 'src/a/B.java', group: 'a' },
    { id: 'src/b/c.ts', group: 'b' },
    { id: 'src/b/page.html', group: 'b' },
    { id: 'build/Gen.java' },
], [['src/a/A.java', 'src/a/B.java']]);

const discovered = ['src/a/A.java', 'src/a/B.java', 'src/b/c.ts'];
const runs = () => [run('pmd', 'baseline', 'ok', 2), run('eslint', 'baseline', 'failed', 0), run('lizard', 'baseline', 'ok', 3), run('pmd', 'repo', 'ok', 1)];
const findings: FindingSpec[] = [
    ['src/a/B.java', 'pmd', 'R1', 'error', { line: 9 }],
    ['src/a/A.java', 'pmd', 'R1', 'warning', { line: 3 }],
    ['src/a/A.java', 'lizard', 'high-complexity', 'warning', { line: 1 }],
    ['src/a/A.java', 'pmd', 'R1', 'note', { line: 3, ruleset: 'repo', message: 'repo flavour' }],
    ['src/gone/Old.java', 'pmd', 'R1', 'warning'],
    ['src/gone/Old.java', 'pmd', 'R2', 'warning'],
];
const bit = (block: ReturnType<typeof joinFindings>['block'], backend: string, ruleset: string): number =>
    1 << block.runs.findIndex((r) => block.backends[r.backend] === backend && block.rulesets[r.ruleset] === ruleset);

test('joins findings by path and counts unmatched ones', () => {
    const g = graph();
    const j = joinFindings(g, makeFindings(discovered, runs(), findings));
    assert.equal(j.attached, 4);
    assert.equal(j.attachedFiles, 2);
    assert.deepEqual(j.block.unmatched, { findings: 2, files: 1, top: [{ path: 'src/gone/Old.java', count: 2 }], ignored: 0 });
    const ids = g.files.map((f) => f.id);
    const items = j.block.items;
    // sorted by file, then line
    assert.deepEqual(items.file.map((i) => ids[i]), ['src/a/A.java', 'src/a/A.java', 'src/a/A.java', 'src/a/B.java']);
    assert.deepEqual(items.line, [1, 3, 3, 9]);
    assert.deepEqual(items.ruleset.map((r) => j.block.rulesets[r]), ['baseline', 'baseline', 'repo', 'baseline']);
    assert.deepEqual(items.severity, [1, 1, 2, 0]);
    assert.equal(j.block.messages[items.message[2]], 'repo flavour');
    assert.equal(j.block.rulesets[j.block.scoring], 'baseline');
    assert.deepEqual(j.block.rules.rule, ['high-complexity', 'R1', 'R2']);
});

test('output is deterministic regardless of finding order', () => {
    const a = joinFindings(graph(), makeFindings(discovered, runs(), findings)).block;
    const b = joinFindings(graph(), makeFindings(discovered, runs(), [...findings].reverse())).block;
    assert.deepEqual(a, b);
});

test('coverage comes from successful runs and the languages of their backends', () => {
    const g = graph();
    const { block } = joinFindings(g, makeFindings(discovered, runs(), findings));
    const cov = Object.fromEntries(g.files.map((f, i) => [f.id, block.coverage[i]]));
    const pmd = bit(block, 'pmd', 'baseline'), lizard = bit(block, 'lizard', 'baseline'), pmdRepo = bit(block, 'pmd', 'repo');
    assert.equal(block.discovery, 'file_metrics');
    assert.equal(cov['src/a/A.java'], pmd | lizard | pmdRepo);
    assert.equal(cov['src/b/c.ts'], lizard, 'eslint failed, so TypeScript is only checked by lizard');
    assert.equal(cov['src/b/page.html'], 0, 'HTML is covered by no backend');
    assert.equal(cov['build/Gen.java'], 0, 'not discovered by the lint aggregator (excluded directory)');
    const pmdRun = block.runs.find((r) => block.backends[r.backend] === 'pmd' && block.rulesets[r.ruleset] === 'baseline')!;
    assert.equal(pmdRun.covered, 2);
    assert.equal(pmdRun.expected, 2);
    assert.equal(pmdRun.partial, false);
    const repoRun = block.runs.find((r) => block.rulesets[r.ruleset] === 'repo')!;
    assert.equal(repoRun.partial, true, 'analysed 1 of 2 Java files');
});

test('coverage falls back to the discovery rules when file_metrics are incomplete', () => {
    const g = graph();
    const data = makeFindings(discovered, runs(), findings);
    data.file_metrics = [];
    const j = joinFindings(g, data);
    assert.equal(j.block.discovery, 'rules');
    assert.ok(j.warnings.some((w) => w.includes('file_metrics')));
    const cov = Object.fromEntries(g.files.map((f, i) => [f.id, j.block.coverage[i]]));
    assert.notEqual(cov['src/a/B.java'], 0);
    assert.notEqual(cov['build/Gen.java'], 0, 'a tracked file in build/ is source: the lint aggregator skips build output only outside a git checkout');
    assert.ok(lintExcluded('src/generated/Gen.java') && lintExcluded('node_modules/x/i.js') && !lintExcluded('src/domain/build/BuildPlan.java'));
    assert.equal(cov['src/b/page.html'], 0);
});

test('unknown backends cover only files with their findings', () => {
    const g = graph();
    const data = makeFindings(discovered, [run('semgrep', 'baseline', 'ok', 3)], [['src/b/c.ts', 'semgrep', 'x', 'warning']]);
    const j = joinFindings(g, data);
    const cov = g.files.map((f, i) => [f.id, j.block.coverage[i]]).filter(([, c]) => c);
    assert.deepEqual(cov, [['src/b/c.ts', 1]]);
    assert.ok(j.warnings.some((w) => w.includes('semgrep')));
});

test('commit mismatch is warned about and carried into the block', () => {
    const same = joinFindings(graph(), makeFindings(discovered, runs(), findings, 'c0ffee'));
    assert.equal(same.block.commit.match, true);
    assert.ok(!same.warnings.some((w) => w.includes('commit')));
    const other = joinFindings(graph(), makeFindings(discovered, runs(), findings, 'deadbeef'));
    assert.equal(other.block.commit.match, false);
    assert.deepEqual(other.block.commit, { findings: 'deadbeef', graph: 'c0ffee', match: false });
    assert.ok(other.warnings.some((w) => w.includes('deadbeef') && w.includes('c0ffee')));
    const unknown = joinFindings(makeGraph([{ id: 'A.java' }], [], null), makeFindings(['A.java'], runs(), [], 'c0ffee'));
    assert.equal(unknown.block.commit.match, null);
    assert.ok(unknown.warnings.some((w) => w.includes('cannot check')));
});

test('validation rejects other schema versions and malformed findings', () => {
    const good = makeFindings(discovered, runs(), findings);
    assert.doesNotThrow(() => validateFindings(JSON.parse(JSON.stringify(good))));
    assert.throws(() => validateFindings({ ...good, schema_version: 2 }), /schema_version/);
    assert.throws(() => validateFindings({ ...good, findings: [{ ...good.findings[0], severity: 'fatal' }] }), /findings\[0\]\.severity/);
    assert.throws(() => validateFindings({ ...good, runs: [{ backend: 'pmd', ruleset: 'baseline', status: 'weird' }] }), /runs\[0\]\.status/);
    assert.throws(() => validateFindings([]), /not a JSON object/);
});

test('viewer data is v3 and has a findings block only when findings are given', () => {
    const g = graph();
    const plain = toViewerData(g);
    assert.equal(plain.v, 3);
    assert.equal('findings' in plain, false);
    const withF = toViewerData(g, joinFindings(g, makeFindings(discovered, runs(), findings)).block);
    assert.equal(withF.findings?.items.file.length, 4);
    const { findings: _f, ...rest } = withF;
    assert.deepEqual(rest, plain);
});
