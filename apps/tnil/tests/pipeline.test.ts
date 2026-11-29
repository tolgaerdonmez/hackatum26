import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defaultWorkDir, findConfigDir, nameFromRemote, NO_HISTORY_WARNING, pipelineArgs, REPO_ROOT, resolveTarget, runAnalysis } from '../src/analysis/pipeline.ts';
import { select } from '../src/analysis/recommend.ts';
import { buildReport, renderJson } from '../src/analysis/render.ts';
import { TnilError, type AnalysisOptions } from '../src/contract.ts';

// Integration tests run depgraph; they are skipped when its dependencies are not installed.
const skip = existsSync(path.join(REPO_ROOT, 'apps', 'depgraph', 'node_modules')) ? false : 'apps/depgraph/node_modules is missing (npm ci)';

let tmp: string;
let repo: string;
let n = 0;
const work = (): string => path.join(tmp, `work-${++n}`);

function commit(cwd: string, day: number, message: string): void {
    const date = `2026-11-0${day}T12:00:00Z`;
    execFileSync('git', ['add', '.'], { cwd });
    execFileSync('git', ['commit', '-q', '-m', message], { cwd, env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
}

/** A checkout with files in two directories that import each other in a cycle, and three commits. */
function makeRepo(dir: string): void {
    mkdirSync(path.join(dir, 'src', 'a'), { recursive: true });
    mkdirSync(path.join(dir, 'src', 'b'), { recursive: true });
    const write = (p: string, s: string): void => writeFileSync(path.join(dir, p), s);
    write('src/a/A.ts', "import { b } from '../b/B';\nimport { c } from '../b/C';\nexport const a = b + c;\n");
    write('src/a/D.ts', "import { b } from '../b/B';\nexport const d = b * 2;\n");
    write('src/b/B.ts', 'export const b = 42;\n');
    write('src/b/C.ts', "import { a } from '../a/A';\nexport const c = 1;\nexport const ac = () => a;\n");
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
    commit(dir, 1, 'one');
    write('src/a/A.ts', "import { b } from '../b/B';\nimport { c } from '../b/C';\nexport const a = b + c + 1;\n");
    write('src/b/C.ts', "import { a } from '../a/A';\nexport const c = 2;\nexport const ac = () => a;\n");
    commit(dir, 2, 'two');
    write('src/a/A.ts', "import { b } from '../b/B';\nimport { c } from '../b/C';\nexport const a = b + c + 2;\n");
    write('src/b/C.ts', "import { a } from '../a/A';\nexport const c = 3;\nexport const ac = () => a;\n");
    commit(dir, 3, 'three');
}

const options = (o: Partial<AnalysisOptions> = {}): AnalysisOptions => ({
    directory: repo, workDir: work(), viewer: false, lint: false, llm: false, model: 'hackatum/gpt-6-luna', scope: 'server',
    budgetUsd: 2, historyMonths: 12, verbose: false, log: () => {}, ...o,
});

function filesUnder(dir: string): string[] {
    return readdirSync(dir, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => path.join(d.parentPath, d.name));
}

before(() => {
    tmp = mkdtempSync(path.join(tmpdir(), 'tnil-pipeline-'));
    repo = path.join(tmp, 'shop');
    makeRepo(repo);
});
after(() => rmSync(tmp, { recursive: true, force: true }));

test('the repository name comes from the remote URL', () => {
    assert.equal(nameFromRemote('https://github.com/ls1intum/Artemis.git'), 'artemis');
    assert.equal(nameFromRemote('git@github.com:webpack/webpack.git'), 'webpack');
    assert.equal(nameFromRemote('https://example.org/acme/Shop/'), 'shop');
    assert.equal(nameFromRemote(''), null);
});

test('the default working directory is in the cache, keyed by name and root', () => {
    const d = defaultWorkDir('shop', '/src/shop', { XDG_CACHE_HOME: '/c' });
    assert.match(d, /^\/c\/tnil\/shop-[0-9a-f]{8}$/);
    assert.equal(defaultWorkDir('shop', '/src/shop', { XDG_CACHE_HOME: '/c' }), d);
    assert.notEqual(defaultWorkDir('shop', '/src/other', { XDG_CACHE_HOME: '/c' }), d);
});

test('without the viewer: recommendations and no HTML, JavaScript or CSS file', { skip }, async () => {
    const o = options();
    const a = await runAnalysis(o);
    assert.ok(a.recommendations.length > 0);
    assert.deepEqual(a.recommendations.map((r) => r.rank), a.recommendations.map((_, i) => i + 1));
    // too small for depgraph to infer modules, so the items are hotspots of the files changed in all three commits
    assert.deepEqual(a.recommendations.slice(0, 2).map((r) => [r.kind, r.title, r.target.file]), [['hotspot', 'A.ts', 'src/a/A.ts'], ['hotspot', 'C.ts', 'src/b/C.ts']]);
    assert.equal(a.viewerDir, null);
    assert.equal(a.target.name, 'shop');
    assert.equal(a.target.scope, '');
    assert.equal(a.target.commit, execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim());
    assert.equal(a.target.sourceBase, null);
    assert.deepEqual(a.totals, { files: 4, loc: 9, modules: 0, largestCycle: { groups: 0, of: 0 } });
    assert.equal(a.history?.commits, 3);
    assert.deepEqual(a.stages, [{ name: 'depgraph', status: 'ok', detail: '' }]);
    assert.deepEqual(a.warnings, []);
    const files = filesUnder(o.workDir!);
    assert.ok(files.some((f) => f.endsWith('architecture.json')));
    assert.deepEqual(files.filter((f) => /\.(html|js|css)$/.test(f)), []);
    assert.deepEqual(filesUnder(repo).filter((f) => !f.includes(`${path.sep}.git${path.sep}`)).length, 4, 'nothing is written into the checkout');
});

test('with the viewer: viewerDir holds index.html', { skip }, async () => {
    const a = await runAnalysis(options({ viewer: true }));
    assert.ok(a.viewerDir);
    assert.ok(existsSync(path.join(a.viewerDir, 'index.html')));
});

test('two runs give the same JSON report, also from different working directories', { skip }, async () => {
    const json = async (): Promise<string> => {
        const a = await runAnalysis(options());
        const opts = { top: 'all' as const, minScore: 0, lint: false, llm: false, reference: false, historyMonths: 12 };
        return renderJson(buildReport(a, select(a.recommendations, { top: 'all', minScore: 0, scope: '' }), opts, null));
    };
    assert.equal(await json(), await json());
});

test('a directory outside any git checkout or a missing one is a usage error', { skip }, async () => {
    const outside = mkdtempSync(path.join(tmpdir(), 'tnil-nogit-'));
    try {
        await assert.rejects(runAnalysis(options({ directory: outside })), (e) => e instanceof TnilError && e.exitCode === 2 && /not inside a git checkout/.test(e.message));
        await assert.rejects(runAnalysis(options({ directory: path.join(outside, 'missing') })), (e) => e instanceof TnilError && e.exitCode === 2 && /not found/.test(e.message));
        writeFileSync(path.join(outside, 'file'), '');
        await assert.rejects(runAnalysis(options({ directory: path.join(outside, 'file') })), (e) => e instanceof TnilError && e.exitCode === 2);
    } finally { rmSync(outside, { recursive: true, force: true }); }
});

test('a subdirectory analyses the whole checkout and sets the scope', { skip }, async () => {
    const whole = await runAnalysis(options());
    const sub = await runAnalysis(options({ directory: path.join(repo, 'src', 'a') }));
    assert.equal(sub.target.root, whole.target.root);
    assert.equal(sub.target.scope, 'src/a');
    assert.deepEqual(sub.recommendations, whole.recommendations, 'history-based items are kept');
    assert.deepEqual(sub.warnings, ['only findings with a location in src/a are shown; the analysis and the graph cover the whole checkout']);
    const s = select(sub.recommendations, { top: 'all', minScore: 0, scope: sub.target.scope });
    assert.ok(s.shown.length > 0);
    assert.ok(s.shown.every((r) => r.locations.some((l) => l.path.startsWith('src/a/') || l.targetPath?.startsWith('src/a/')) || r.target.file?.startsWith('src/a/')));
});

test('no history in the window gives the warning', { skip }, async () => {
    const a = await runAnalysis(options({ historyMonths: 0 }));
    assert.equal(a.history, null);
    assert.deepEqual(a.warnings, [NO_HISTORY_WARNING]);
});

test('the name comes from the origin remote unless given', { skip }, async () => {
    const clone = path.join(tmp, 'renamed-clone');
    execFileSync('git', ['clone', '-q', repo, clone]);
    execFileSync('git', ['-C', clone, 'remote', 'set-url', 'origin', 'https://example.org/acme/Shop.git']);
    const t = await resolveTarget({ directory: path.join(clone, 'src') });
    assert.equal(t.name, 'shop');
    assert.equal(t.scope, 'src');
    assert.equal((await resolveTarget({ directory: clone, name: 'Artemis' })).name, 'artemis');
    const artemis = await resolveTarget({ directory: clone, name: 'artemis' });
    assert.ok(artemis.config.registry?.endsWith(path.join('analysis', 'rules', 'artemis.yml')));
    assert.ok(artemis.config.modules?.endsWith(path.join('apps', 'depgraph', 'modules', 'artemis.yml')));
    const a = await runAnalysis(options({ directory: clone }));
    assert.equal(a.target.sourceBase, `https://example.org/acme/Shop/blob/${a.target.commit}/`);
});

test('an existing lint findings file with a failed backend: stage partial and a warning', { skip }, async () => {
    const lint = path.join(tmp, 'lint-findings.json');
    const run = (backend: string, status: string) => ({ backend, ruleset: 'baseline', status, tool: backend, tool_version: '1', reason: '', files_analyzed: 4, finding_count: 0 });
    writeFileSync(lint, JSON.stringify({
        schema_version: 1, target: { name: 'shop', commit: null, remote_url: null }, source_files: { typescript: 4 },
        runs: [run('eslint', 'ok'), run('pmd', 'failed'), run('ruff', 'skipped')], file_metrics: [], findings: [],
    }));
    const a = await runAnalysis(options({ lintFindings: lint }));
    assert.deepEqual(a.stages, [
        { name: 'lint', status: 'partial', detail: 'from --lint-findings; failed: pmd; skipped: ruff' },
        { name: 'depgraph', status: 'ok', detail: '' },
    ]);
    assert.deepEqual(a.warnings, ['lint backends failed: pmd; their findings are missing from the ranking']);
    await assert.rejects(runAnalysis(options({ lintFindings: path.join(tmp, 'nope.json') })), (e) => e instanceof TnilError && e.exitCode === 2);
});

test('a failing tool rejects with exit code 1 and its last output lines in the log', { skip }, async () => {
    const bad = path.join(tmp, 'bad-lint.json');
    writeFileSync(bad, JSON.stringify({ runs: [] }));
    const lines: string[] = [];
    await assert.rejects(runAnalysis(options({ lintFindings: bad, log: (l) => lines.push(l) })),
        (e) => e instanceof TnilError && e.exitCode === 1 && /^the analysis pipeline failed \(exit code 1\): error: lint findings .*bad-lint\.json/.test(e.message));
    assert.match(lines.join('\n'), /pipeline output \(last \d+ lines\):\n/);
    const file = path.join(tmp, 'a-file');
    writeFileSync(file, '');
    await assert.rejects(runAnalysis(options({ workDir: path.join(file, 'work') })), (e) => e instanceof TnilError && e.exitCode === 1 && /working directory/.test(e.message));
});

test('--llm preconditions are usage errors', { skip }, async () => {
    await assert.rejects(runAnalysis(options({ llm: true })), (e) => e instanceof TnilError && e.exitCode === 2 && /rule registry/.test(e.message));
    const key = process.env.CHECK24_LLM_API_KEY;
    delete process.env.CHECK24_LLM_API_KEY;
    try {
        await assert.rejects(runAnalysis(options({ llm: true, name: 'artemis' })), (e) => e instanceof TnilError && e.exitCode === 2 && /CHECK24_LLM_API_KEY/.test(e.message));
    } finally { if (key !== undefined) process.env.CHECK24_LLM_API_KEY = key; }
});

test('--reference needs --llm', { skip }, async () => {
    await assert.rejects(runAnalysis(options({ reference: true, name: 'artemis' })), (e) => e instanceof TnilError && e.exitCode === 2 && /--reference needs --llm/.test(e.message));
});

test("tnil's options map onto the pipeline's", () => {
    const t = { root: '/src/shop', name: 'shop', workDir: '/w' };
    const base = ['/src/shop', '--name', 'shop', '--out', path.join('/w', 'pipeline'), '--history-months', '12', '--allow-partial'];
    assert.deepEqual(pipelineArgs(t, options()), [...base, '--no-lint', '--no-viewer']);
    assert.deepEqual(pipelineArgs(t, options({ lint: true, viewer: true })), base);
    assert.deepEqual(pipelineArgs(t, options({ lintFindings: '/f.json', verbose: true })), [...base, '--lint-findings', '/f.json', '--no-viewer', '--verbose']);
    assert.deepEqual(pipelineArgs(t, options({ lint: true, llm: true, reference: true, budgetUsd: 0.4, scope: 'client' })),
        [...base, '--no-viewer', '--review', '--model', 'hackatum/gpt-6-luna', '--budget-usd', '0.4', '--scope', 'client', '--reference']);
    assert.deepEqual(pipelineArgs(t, options({ lint: true, viewer: true, config: '/cfg' })), [...base, '--config', path.resolve('/cfg')]);
    assert.deepEqual(pipelineArgs(t, options({ lint: true, viewer: true, noConfig: true })), [...base, '--no-config']);
});

/** A configuration directory with config.yml and features.yml; `name` is its folder. */
function makeConfigDir(dir: string): void {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'config.yml'), 'version: 1\nclustering:\n  seeds: 3\n');
    writeFileSync(path.join(dir, 'features.yml'), 'groups:\n  alpha:\n    include: ["src/a/**"]\n');
}

test('the .tnil directory: --config, else <root>/.tnil, none with --no-config; its files win over the ones by name', async () => {
    const clone = path.join(tmp, 'with-tnil');
    execFileSync('git', ['clone', '-q', repo, clone]);
    assert.equal(findConfigDir(clone), null);
    makeConfigDir(path.join(clone, '.tnil'));
    writeFileSync(path.join(clone, '.tnil', 'registry.yml'), 'rules: []\n');
    const own = await resolveTarget({ directory: clone, name: 'artemis' });
    assert.equal(own.configDir, path.join(clone, '.tnil'));
    assert.equal(own.config.registry, path.join(clone, '.tnil', 'registry.yml'));
    assert.equal(own.config.features, path.join(clone, '.tnil', 'features.yml'));
    assert.ok(own.config.modules?.endsWith(path.join('apps', 'depgraph', 'modules', 'artemis.yml')), 'kinds the directory lacks come by name');
    const other = path.join(tmp, 'other-config');
    makeConfigDir(other);
    const flag = await resolveTarget({ directory: clone, name: 'artemis', config: other });
    assert.equal(flag.configDir, other);
    assert.ok(flag.config.registry?.endsWith(path.join('analysis', 'rules', 'artemis.yml')), '--config replaces <root>/.tnil');
    const none = await resolveTarget({ directory: clone, name: 'artemis', noConfig: true });
    assert.equal(none.configDir, null);
    assert.ok(none.config.features === undefined || none.config.features.startsWith(REPO_ROOT));
    await assert.rejects(resolveTarget({ directory: clone, config: path.join(tmp, 'missing') }), (e) => e instanceof TnilError && e.exitCode === 2 && /config directory not found/.test(e.message));
});

test('--config reaches depgraph: its files and knobs are used and echoed in graph.json', { skip }, async () => {
    const cfg = path.join(tmp, 'cfg-run');
    makeConfigDir(cfg);
    const dir = work();
    await runAnalysis(options({ workDir: dir, config: cfg }));
    const graph = JSON.parse(readFileSync(path.join(dir, 'pipeline', 'graph', 'graph.json'), 'utf8'));
    assert.equal(graph.config.dir, cfg);
    assert.equal(graph.config.files.features.origin, 'config-dir');
    assert.ok(graph.config.overrides.includes('clustering.seeds'));
    const manifest = JSON.parse(readFileSync(path.join(dir, 'pipeline', 'manifest.json'), 'utf8'));
    assert.equal(manifest.configuration.config_dir, cfg);
    assert.equal(manifest.configuration.features, cfg + '/features.yml');
});

test('<root>/.tnil is used without --config, and --no-config leaves it out', { skip }, async () => {
    const clone = path.join(tmp, 'own-tnil');
    execFileSync('git', ['clone', '-q', repo, clone]);
    makeConfigDir(path.join(clone, '.tnil'));
    const dir = work();
    await runAnalysis(options({ directory: clone, workDir: dir }));
    const graph = JSON.parse(readFileSync(path.join(dir, 'pipeline', 'graph', 'graph.json'), 'utf8'));
    assert.equal(graph.config.files.features.origin, 'repo');
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'pipeline', 'manifest.json'), 'utf8')).configuration.config_dir, '.tnil');
    const off = work();
    await runAnalysis(options({ directory: clone, workDir: off, noConfig: true }));
    assert.equal(JSON.parse(readFileSync(path.join(off, 'pipeline', 'graph', 'graph.json'), 'utf8')).config, undefined);
});

test('aborting the signal stops the running analysis', { skip }, async () => {
    const early = new AbortController();
    early.abort();
    await assert.rejects(runAnalysis(options({ signal: early.signal })), { name: 'AbortError' });

    const c = new AbortController();
    const lines: string[] = [];
    const started = Date.now();
    const p = runAnalysis(options({ signal: c.signal, log: (l) => { lines.push(l); if (/building the dependency graph/.test(l)) setTimeout(() => c.abort(), 50); } }));
    await assert.rejects(p, { name: 'AbortError' });
    assert.ok(Date.now() - started < 5000);
    assert.ok(lines.some((l) => /building the dependency graph/.test(l)));
});

test('verbose forwards the tool output to the log', { skip }, async () => {
    const lines: string[] = [];
    await runAnalysis(options({ verbose: true, log: (l) => lines.push(l) }));
    assert.ok(lines.some((l) => /^\[depgraph\] architecture: /.test(l)), lines.join('\n'));
});
