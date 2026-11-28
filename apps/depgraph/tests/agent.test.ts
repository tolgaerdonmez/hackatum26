import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { joinAgentFindings, validateAgentFindings, type RawAgentFinding } from '../src/arch/agent.js';
import { buildArch } from '../src/arch/index.js';
import { productionCode } from '../src/arch/metrics.js';
import { toViewerData } from '../src/viewer/emit.js';
import { makeGraph, type FileSpec } from './fixtures/build.js';

const files: FileSpec[] = [
    { id: 'src/quiz/web/QuizResource.java', group: 'quiz' },
    { id: 'src/quiz/service/QuizService.java', group: 'quiz' },
    { id: 'src/exercise/service/ExerciseService.java', group: 'exercise' },
    { id: 'src/exercise/api/ExerciseApi.java', group: 'exercise' },
    { id: 'src/gen/Gen.java', group: 'quiz', generated: true },
];

const edges: [string, string][] = [
    ['src/quiz/web/QuizResource.java', 'src/quiz/service/QuizService.java'],
    ['src/quiz/service/QuizService.java', 'src/exercise/service/ExerciseService.java'],
    ['src/quiz/service/QuizService.java', 'src/exercise/api/ExerciseApi.java'],
];

const sampleAgentFindings: RawAgentFinding[] = [
    {
        id: 'D-11111111',
        origin: 'rule-check',
        kind: 'forbidden_dependency',
        rule_id: 'module-api',
        rule_origin: 'declared',
        title: '1 file in quiz imports exercise internal ExerciseService.java instead of its api',
        explanation: 'QuizService imports ExerciseService directly.',
        suggested_fix: 'Expose the needed operation through ExerciseApi.',
        confidence: 1,
        score: 1.5,
        rank: 1,
        confirmed_by: ['R-22222222'],
        locations: [
            { path: 'src/quiz/service/QuizService.java', start_line: 12, import_line: 12, target_path: 'src/exercise/service/ExerciseService.java' },
        ],
    },
    {
        id: 'R-22222222',
        origin: 'review',
        kind: 'leaky_boundary',
        rule_id: 'thin-controllers',
        title: 'QuizResource handles grading orchestration instead of delegating to QuizService',
        explanation: 'Controller embeds domain state transitions and repository logic.',
        suggested_fix: 'Move grading orchestration into QuizService.',
        confidence: 0.9,
        score: 1.2,
        rank: 2,
        confirms: ['D-11111111'],
        locations: [
            { path: 'src/quiz/web/QuizResource.java', start_line: 42, end_line: 68 },
            { path: 'src/quiz/service/QuizService.java', start_line: 12, import_line: 12, target_path: 'src/exercise/service/ExerciseService.java' },
        ],
    },
    {
        id: 'D-comment',
        origin: 'rule-check',
        kind: 'forbidden_dependency',
        rule_id: 'module-api',
        title: 'Javadoc-only import',
        comment_only: true,
        score: 0,
        rank: 99,
        locations: [{ path: 'src/quiz/web/QuizResource.java', start_line: 3, target_path: 'src/exercise/service/ExerciseService.java' }],
    },
    {
        id: 'R-ignored',
        origin: 'review',
        kind: 'other',
        title: 'Ignored file finding',
        score: 0.5,
        rank: 5,
        locations: [{ path: 'src/ignored/Ignored.java', start_line: 1 }],
    },
    {
        id: 'R-missing',
        origin: 'review',
        kind: 'other',
        title: 'Missing file finding',
        score: 0.5,
        rank: 6,
        locations: [{ path: 'src/nope/Missing.java', start_line: 1 }],
    },
];

test('validateAgentFindings validates arch-agent findings.json structure', () => {
    assert.throws(() => validateAgentFindings({}), /JSON array/);
    assert.throws(() => validateAgentFindings([{ id: '1', origin: 'bad', kind: 'k', title: 't', locations: [] }]), /rule-check, review, agent-discovered or reference/);
    assert.throws(() => validateAgentFindings([{ id: '1', origin: 'reference', source: 'nobody', kind: 'k', title: 't', locations: [] }]), /source must be/);
    assert.throws(() => validateAgentFindings([{ id: '1', origin: 'review', kind: 'k', title: 't', locations: [{ path: 'a.java', start_line: 'x' }] }]), /start_line/);
    assert.equal(validateAgentFindings(sampleAgentFindings).length, sampleAgentFindings.length);
});

test('joinAgentFindings maps rule-check and review findings, skips comment-only and counts ignored/unmatched', () => {
    const g = makeGraph(files, edges);
    const idx = new Map(g.files.map((f, i) => [f.id, i]));
    const fg = g.files.map((f) => ['exercise', 'quiz'].indexOf(f.group!));
    const { summary, warnings } = joinAgentFindings(g, sampleAgentFindings, fg, (p) => p.startsWith('src/ignored/'));

    assert.equal(summary.counts.total, 2);
    assert.equal(summary.counts.ruleCheck, 1);
    assert.equal(summary.counts.review, 1);
    assert.equal(summary.counts.commentOnly, 1);
    assert.equal(summary.counts.ignored, 1);
    assert.equal(summary.counts.unmatched, 1);
    assert.equal(warnings.length, 1);

    const [ruleItem, revItem] = summary.findings;
    assert.equal(ruleItem.id, 'D-11111111');
    // forbidden_dependency points at the forbidden target file (ExerciseService)
    assert.equal(ruleItem.file, idx.get('src/exercise/service/ExerciseService.java'));
    assert.equal(ruleItem.group, 0); // exercise
    assert.deepEqual(ruleItem.pair, [1, 0]); // quiz -> exercise
    assert.equal(revItem.id, 'R-22222222');
    // review points at its primary location (QuizResource)
    assert.equal(revItem.file, idx.get('src/quiz/web/QuizResource.java'));
    assert.equal(revItem.group, 1); // quiz
    assert.deepEqual(revItem.confirms, ['D-11111111']);
});

test('buildArch includes arch-agent findings in Fix first (even without history or fan-in) and viewer data', () => {
    const g = makeGraph(files, edges);
    const decl = { typed: g.files.map(() => true), abstract: g.files.map((f) => f.id.includes('/api/')) };
    const a = buildArch(g, { declarations: decl, sourceBase: null, history: null, agentFindings: sampleAgentFindings.slice(0, 2) });

    assert.ok(a.agent);
    assert.equal(a.agent.counts.total, 2);
    const agentFixes = a.fixFirst.filter((it) => it.kind === 'agent');
    assert.equal(agentFixes.length, 2);
    // Review and rule-check interleave inside agent kind, and leaf controller (QuizResource, fanIn=0) still ranks.
    assert.deepEqual(agentFixes.map((x) => x.agent!.origin).sort(), ['review', 'rule-check']);
    const quizRes = agentFixes.find((x) => x.agent!.id === 'R-22222222')!;
    assert.ok(quizRes.score > 0);
    assert.equal(quizRes.agent!.suggestedFix, 'Move grading orchestration into QuizService.');

    const v = toViewerData(g, undefined, a);
    assert.equal(v.arch?.agent?.counts.total, 2);
    assert.equal(v.arch?.fixFirst.filter((it) => it.kind === 'agent').length, 2);
});

test('a verdict keeps its candidate and signals, and findings beyond the metrics are counted', () => {
    const g = makeGraph(files, edges);
    const fg = g.files.map((f) => ['exercise', 'quiz'].indexOf(f.group!));
    const dossier: RawAgentFinding[] = [
        { id: 'R-verdict', origin: 'review', kind: 'misplaced_responsibility', title: 'QuizResource decides who may start a quiz', candidate: 'quiz:K2', verdict: 'confirmed', signals: ['fat controller', 'architectural hotspot'], confidence: 0.8, score: 2, rank: 1, locations: [{ path: 'src/quiz/web/QuizResource.java', start_line: 40, end_line: 52 }] },
        { id: 'R-beyond', origin: 'agent-discovered', kind: 'design_intent', title: 'ExerciseApi hands out the service it should hide', confidence: 0.7, score: 1, rank: 2, locations: [{ path: 'src/exercise/api/ExerciseApi.java', start_line: 9, end_line: 14 }] },
        sampleAgentFindings[0],
    ];
    const { summary } = joinAgentFindings(g, validateAgentFindings(dossier), fg);
    assert.deepEqual({ ...summary.counts }, { total: 3, ruleCheck: 1, review: 2, discovered: 1, verdicts: 1, files: 4, unmatched: 0, commentOnly: 0, ignored: 0 });
    const verdict = summary.findings.find((f) => f.id === 'R-verdict')!;
    assert.deepEqual([verdict.candidate, verdict.verdict, verdict.signals], ['quiz:K2', 'confirmed', ['fat controller', 'architectural hotspot']]);
    assert.equal(summary.findings.find((f) => f.id === 'R-beyond')!.origin, 'agent-discovered');

    const decl = { typed: g.files.map(() => true), abstract: g.files.map((f) => f.id.includes('/api/')) };
    const a = buildArch(g, { declarations: decl, sourceBase: null, history: null, agentFindings: dossier });
    const item = a.fixFirst.find((it) => it.agent?.id === 'R-verdict')!;
    assert.deepEqual([item.agent!.candidate, item.agent!.verdict, item.agent!.signals, item.agent!.confidence], ['quiz:K2', 'confirmed', ['fat controller', 'architectural hotspot'], 0.8]);
    assert.equal(a.fixFirst.find((it) => it.agent?.id === 'R-beyond')!.agent!.confidence, 0.7, 'a finding beyond the metrics carries the reviewer confidence like any review finding');
});

test('viewer arch.js and metrics.js render agent findings in Fix first, node panels and full report', () => {
    const g = makeGraph(files, edges);
    const prod = productionCode(g);
    const decl = { typed: prod, abstract: g.files.map((f) => f.id.includes('/api/')) };
    const dossierFindings: RawAgentFinding[] = [
        { id: 'R-verdict', origin: 'review', kind: 'god_class', title: 'QuizService grades, schedules and exports', candidate: 'quiz:K1', verdict: 'confirmed', signals: ['god class', 'architectural hotspot'], confidence: 0.8, score: 0.4, rank: 3, locations: [{ path: 'src/quiz/service/QuizService.java', start_line: 80, end_line: 120 }] },
        { id: 'R-beyond', origin: 'agent-discovered', kind: 'design_intent', title: 'ExerciseApi hands out the service it should hide', confidence: 0.7, score: 0.3, rank: 4, locations: [{ path: 'src/exercise/api/ExerciseApi.java', start_line: 9, end_line: 14 }] },
    ];
    const a = buildArch(g, { declarations: decl, sourceBase: 'https://example.org/acme/repo/blob/c0ffee/', history: null, agentFindings: [...sampleAgentFindings.slice(0, 2), ...dossierFindings] });
    const D = toViewerData(g, undefined, a);

    const noop = () => {};
    const mkEl = (id = '') => ({
        id, hidden: false, innerHTML: '', scrollTop: 0,
        classList: { add: noop, remove: noop, toggle: noop, contains: () => false },
        addEventListener: noop, setAttribute: noop, removeAttribute: noop,
        querySelector: () => null, querySelectorAll: () => [],
        insertAdjacentHTML: noop,
    });
    const metricsPageEl = mkEl('metricsPage');
    const col = () => ({ nonempty: () => false, empty: () => true, addClass: noop, removeClass: noop, forEach: noop, data: () => ({}), union: () => col(), not: () => col(), filter: () => col(), nodes: () => col() });
    const cy = Object.assign(col(), { $: () => col(), $id: () => col(), nodes: () => col(), edges: () => col(), elements: () => col(), batch: (fn: () => void) => fn(), on: noop, zoom: () => 1, remove: noop, add: noop });
    const sandbox: any = {
        window: {},
        document: { getElementById: (id: string) => (id === 'metricsPage' ? metricsPageEl : null), addEventListener: noop, body: mkEl('body'), querySelector: () => null },
        location: { hash: '' },
        history: { replaceState: noop },
        URLSearchParams,
        setTimeout: () => 0,
        clearTimeout: noop,
        requestAnimationFrame: (fn: () => void) => { fn(); return 0; },
        console,
    };
    sandbox.window = sandbox;
    const archJs = readFileSync(fileURLToPath(new URL('../src/viewer/assets/arch.js', import.meta.url)), 'utf8');
    const metricsJs = readFileSync(fileURLToPath(new URL('../src/viewer/assets/metrics.js', import.meta.url)), 'utf8');
    vm.runInNewContext(archJs, sandbox, { filename: 'arch.js' });
    vm.runInNewContext(metricsJs, sandbox, { filename: 'metrics.js' });

    const fPath = D.files.path;
    const fBase = fPath.map((p) => p.split('/').pop()!);
    const fDir = fPath.map((p) => p.slice(0, Math.max(0, p.lastIndexOf('/'))));
    const fGroup = D.files.group.map((x) => (x < 0 ? D.groups.length : x));
    const G = D.groups.map((gr, idx) => ({ ...gr, idx, node: `g:${idx}` }));
    let panelHtml = '';
    const ctx: any = {
        D, cy, G, NG: D.groups.length, UN: D.groups.length, fPath, fBase, fDir, fCode: D.files.code, fGroup, fTest: D.files.test, fGen: D.files.generated,
        groupFiles: (gi: number) => fGroup.map((x, i) => (x === gi ? i : -1)).filter((i) => i >= 0),
        S: { view: 'overview', hideTests: true, sects: new Map() },
        panel: { get innerHTML() { return panelHtml; }, querySelector: () => null, scrollTop: 0, insertAdjacentHTML: (_: string, h: string) => { panelHtml = h + panelHtml; } },
        setPanel: (h: string) => { panelHtml = h; },
        esc: (s: string) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!)),
        fmt: (n: number) => String(Math.round(n)),
        short: (n: number) => String(Math.round(n)),
        plural: (n: number, w: string) => `${n} ${n === 1 ? w : w + 's'}`,
        shortDir: (d: string) => d,
        labels: noop, renderCrumbs: noop, selectNone: noop,
        jumpToFile: noop, jumpToGroup: noop, selectGroupEdge: noop, showFilePanel: noop, showGroupPanel: noop, showEdgePanelFor: noop,
    };

    const AC = sandbox.DepgraphArch.create(ctx);
    AC.defaultPanel();
    assert.match(panelHtml, /k-agent/);
    assert.match(panelHtml, /QuizResource handles grading orchestration/);

    const quizResIdx = fPath.indexOf('src/quiz/web/QuizResource.java');
    const fileHtml = AC.sectionHTML({ file: quizResIdx });
    assert.match(fileHtml, /Agent findings/);
    assert.match(fileHtml, /LLM review/);
    assert.match(fileHtml, /Move grading orchestration into QuizService\./);
    // a verdict names its dossier candidate and signals; a finding no signal pointed at says so
    const verdictHtml = AC.sectionHTML({ file: fPath.indexOf('src/quiz/service/QuizService.java') });
    assert.match(verdictHtml, /Verdict: confirmed/);
    assert.match(verdictHtml, /quiz:K1 · god class, architectural hotspot/);
    assert.match(AC.sectionHTML({ file: fPath.indexOf('src/exercise/api/ExerciseApi.java') }), /Beyond the metrics/);

    const quizGroupIdx = D.groups.findIndex((gr) => gr.id === 'quiz');
    const groupHtml = AC.sectionHTML({ group: quizGroupIdx });
    assert.match(groupHtml, /Agent findings/);
    assert.match(groupHtml, /ExerciseService\.java/);
    assert.match(groupHtml, /QuizResource\.java/);
    assert.match(groupHtml, /Fix first #1/);

    const agentFixIdx = D.arch!.fixFirst.findIndex((it) => it.kind === 'agent');
    AC.goFix(agentFixIdx);
    const banner = AC.bannerHTML({ file: quizResIdx }, true);
    assert.match(banner, /Suggested fix:/);

    const MP = sandbox.DepgraphMetrics.create({ ...ctx, arch: AC });
    MP.open('problems');
    assert.match(metricsPageEl.innerHTML, /arch-agent findings/);
    assert.match(metricsPageEl.innerHTML, /k-agent/);
    MP.open('summary');
    assert.match(metricsPageEl.innerHTML, /agent findings \(arch-agent\)/);
});

test('depgraph CLI accepts --agent-findings and emits viewer graph-data.js with arch.agent', () => {
    const tmp = mkdtempSync(path.join(tmpdir(), 'depgraph-agent-cli-'));
    const repo = path.join(tmp, 'sample');
    const out = path.join(tmp, 'out');
    mkdirSync(path.join(repo, 'src', 'a'), { recursive: true });
    mkdirSync(path.join(repo, 'src', 'b'), { recursive: true });
    writeFileSync(path.join(repo, 'src', 'a', 'A.ts'), "import { b } from '../b/B';\nexport const a = b + 1;\n");
    writeFileSync(path.join(repo, 'src', 'b', 'B.ts'), 'export const b = 42;\n');
    execFileSync('git', ['-C', repo, 'init']);
    execFileSync('git', ['-C', repo, 'config', 'user.email', 'test@example.com']);
    execFileSync('git', ['-C', repo, 'config', 'user.name', 'Test']);
    execFileSync('git', ['-C', repo, 'add', '.']);
    execFileSync('git', ['-C', repo, 'commit', '-m', 'init']);

    const agentFile = path.join(tmp, 'agent-findings.json');
    writeFileSync(agentFile, JSON.stringify([{
        id: 'R-cli',
        origin: 'review',
        kind: 'leaky_boundary',
        title: 'A reaches into B internals',
        explanation: 'Direct coupling across modules.',
        suggested_fix: 'Introduce an interface.',
        confidence: 0.85,
        score: 1.1,
        rank: 1,
        locations: [{ path: 'src/a/A.ts', start_line: 1, import_line: 1, target_path: 'src/b/B.ts' }],
    }]));

    const depgraphRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const tsxBin = path.join(depgraphRoot, 'node_modules', '.bin', 'tsx');
    const stdout = execFileSync(tsxBin, ['src/cli.ts', repo, '--agent-findings', agentFile, '--no-clustering', '--history-months', '0', '--out', out], { cwd: depgraphRoot, encoding: 'utf8' });
    assert.match(stdout, /agent-findings: 1 attached \(0 rule-check, 1 review\) across 2 files/);

    const archJson = JSON.parse(readFileSync(path.join(out, 'architecture.json'), 'utf8'));
    assert.equal(archJson.agent.counts.total, 1);
    assert.ok(archJson.fixFirst.some((it: any) => it.kind === 'agent' && it.agent.id === 'R-cli'));

    const graphDataJs = readFileSync(path.join(out, 'graph-data.js'), 'utf8');
    assert.match(graphDataJs, /A reaches into B internals/);
});
