/**
 * runAnalysis: resolves the checkout, runs the lint aggregator (--lint), depgraph and arch-agent (--llm) as child
 * processes with their own app directory as working directory, and reads depgraph's Fix-first list.
 *
 * depgraph is a top-level script that calls process.exit, so it can only be spawned. Its configuration defaults are
 * relative to its working directory and named after the checkout directory, which breaks in worktrees and renamed
 * clones; every configuration file is therefore found here and passed explicitly.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { ArchResult } from '../../../depgraph/src/arch/types.ts';
import type { Graph } from '../../../depgraph/src/types.ts';
import { TnilError, type Analysis, type AnalysisOptions, type StageInfo } from '../contract.ts';
import { toRecommendations } from './recommend.ts';

/** Root of this repository, from apps/tnil/src/analysis/. */
export const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..', '..', '..');
const DEPGRAPH = path.join(REPO_ROOT, 'apps', 'depgraph');
const ARCH_AGENT = path.join(REPO_ROOT, 'apps', 'arch-agent');
const LINTAGG_SRC = path.join(REPO_ROOT, 'apps', 'lint-aggregator', 'src');
const CHECK24_ENV = 'CHECK24_LLM_API_KEY';
const TAIL_LINES = 20;

export const NO_HISTORY_WARNING = 'no git history in the window, so hotspots, rule breaks, cycles and change coupling cannot be ranked';

// ---- resolving the target ----

export interface Resolved {
    dir: string;
    root: string;
    /** dir relative to root, posix, '' for the root itself. */
    scope: string;
    name: string;
    workDir: string;
    config: { features?: string; modules?: string; rules?: string; ignore?: string; registry?: string };
}

/** The repository name in a remote URL: last path segment without `.git`, lower-cased. */
export function nameFromRemote(url: string): string | null {
    const last = url.trim().replace(/\/+$/, '').split(/[/:]/).pop() ?? '';
    const name = last.replace(/\.git$/, '').toLowerCase();
    return name || null;
}

function git(args: string[]): Promise<string | null> {
    return new Promise((resolve, reject) => {
        const child = spawn('git', args, { stdio: ['ignore', 'pipe', 'ignore'] });
        let out = '';
        child.stdout.setEncoding('utf8').on('data', (d: string) => { out += d; });
        child.on('error', (e: NodeJS.ErrnoException) => reject(e.code === 'ENOENT' ? new TnilError('git is not installed or not on PATH') : e));
        child.on('close', (code) => resolve(code === 0 ? out.trim() : null));
    });
}

export function defaultWorkDir(name: string, root: string, env: Record<string, string | undefined> = process.env): string {
    const cache = env.XDG_CACHE_HOME || path.join(homedir(), '.cache');
    return path.join(cache, 'tnil', `${name}-${createHash('sha1').update(root).digest('hex').slice(0, 8)}`);
}

export async function resolveTarget(o: Pick<AnalysisOptions, 'directory' | 'name' | 'workDir'>): Promise<Resolved> {
    const abs = path.resolve(o.directory);
    if (!existsSync(abs)) throw new TnilError(`directory not found: ${abs}`, 2);
    if (!statSync(abs).isDirectory()) throw new TnilError(`not a directory: ${abs}`, 2);
    const dir = realpathSync(abs);
    const top = await git(['-C', dir, 'rev-parse', '--show-toplevel']);
    if (!top) throw new TnilError(`not inside a git checkout: ${abs} (tnil analyses the files git tracks)`, 2);
    const root = realpathSync(top);
    const scope = path.relative(root, dir).split(path.sep).join('/');
    let name = o.name?.trim().toLowerCase();
    if (!name) {
        const remote = await git(['-C', root, 'remote', 'get-url', 'origin']);
        name = (remote && nameFromRemote(remote)) || path.basename(root).toLowerCase();
    }
    const found = (...p: string[]): string | undefined => { const f = path.join(REPO_ROOT, ...p); return existsSync(f) ? f : undefined; };
    return {
        dir, root, scope, name,
        workDir: o.workDir ? path.resolve(o.workDir) : defaultWorkDir(name, root),
        config: {
            features: found('apps', 'depgraph', 'features', `${name}.yml`),
            modules: found('apps', 'depgraph', 'modules', `${name}.yml`),
            rules: found('apps', 'depgraph', 'rules', `${name}.yml`),
            ignore: found('analysis', 'ignore', `${name}.yml`),
            registry: found('analysis', 'rules', `${name}.yml`),
        },
    };
}

// ---- child processes ----

interface Run { code: number | null; signal: NodeJS.Signals | null; tail: string[]; /** Last line that matched the tool's error pattern. */ error?: string }

function abortError(signal: AbortSignal): Error {
    if (signal.reason instanceof Error) return signal.reason;
    const e = new Error('the analysis was aborted');
    e.name = 'AbortError';
    return e;
}

/**
 * Spawns a tool with both streams captured; the last lines are kept for the error report, and the last line matching
 * `errorLine` too (depgraph prints its usage after the error, which would push the error out of the tail).
 */
function runTool(tool: string, cmd: string, args: string[], cwd: string, o: AnalysisOptions, x: { env?: NodeJS.ProcessEnv; errorLine?: RegExp } = {}): Promise<Run> {
    if (o.signal?.aborted) return Promise.reject(abortError(o.signal));
    return new Promise((resolve, reject) => {
        const child = spawn(cmd, args, { cwd, env: x.env ?? process.env, stdio: ['ignore', 'pipe', 'pipe'], ...(o.signal ? { signal: o.signal } : {}) });
        const tail: string[] = [];
        let error: string | undefined;
        const line = (l: string): void => {
            if (x.errorLine?.test(l)) error = l;
            tail.push(l);
            if (tail.length > TAIL_LINES) tail.shift();
            if (o.verbose) o.log(`[${tool}] ${l}`);
        };
        for (const stream of [child.stdout, child.stderr]) {
            let rest = '';
            stream.setEncoding('utf8');
            stream.on('data', (d: string) => {
                const parts = (rest + d).split('\n');
                rest = parts.pop()!;
                parts.forEach(line);
            });
            stream.on('end', () => { if (rest) line(rest); rest = ''; });
        }
        child.on('error', (e: NodeJS.ErrnoException) => {
            if (e.name === 'AbortError' && o.signal) reject(abortError(o.signal));
            else if (e.code === 'ENOENT') reject(new TnilError(`${tool}: ${cmd} not found`));
            else reject(new TnilError(`${tool}: ${e.message}`));
        });
        child.on('close', (code, signal) => {
            if (o.signal?.aborted) reject(abortError(o.signal));
            else resolve({ code, signal, tail, ...(error !== undefined ? { error } : {}) });
        });
    });
}

function failed(tool: string, r: Run, o: AnalysisOptions): TnilError {
    if (!o.verbose && r.tail.length) {
        o.log(`${tool} output (last ${r.tail.length} lines):`);
        for (const l of r.tail) o.log(`  ${l}`);
    }
    return new TnilError(`${tool} failed (${r.signal ? `signal ${r.signal}` : `exit code ${r.code}`})${r.error ? `: ${r.error}` : ''}`);
}

const readJson = <T>(file: string): T => JSON.parse(readFileSync(file, 'utf8')) as T;

// ---- stages ----

interface LintRuns { runs?: { backend: string; ruleset?: string; status: string }[] }

/** Stage info and warning from the backend runs of a lint findings.json. */
function lintStage(file: string, o: AnalysisOptions, warnings: string[], detail: string): StageInfo {
    let runs: NonNullable<LintRuns['runs']> = [];
    try { runs = readJson<LintRuns>(file).runs ?? []; } catch (e) { throw new TnilError(`lint findings ${file}: ${(e as Error).message}`, o.lintFindings ? 2 : 1); }
    const names = (status: string): string[] => [...new Set(runs.filter((r) => r.status === status).map((r) => r.backend))].sort();
    const bad = names('failed'), skipped = names('skipped');
    if (bad.length) warnings.push(`lint backends failed: ${bad.join(', ')}; their findings are missing from the ranking`);
    const parts = [detail, bad.length ? `failed: ${bad.join(', ')}` : '', skipped.length ? `skipped: ${skipped.join(', ')}` : ''].filter(Boolean);
    return { name: 'lint', status: bad.length ? 'partial' : 'ok', detail: parts.join('; ') };
}

async function runLint(t: Resolved, o: AnalysisOptions): Promise<string> {
    const out = path.join(t.workDir, 'lint');
    rmSync(out, { recursive: true, force: true });
    const python = process.env.TNIL_PYTHON || 'python3';
    o.log(`lint: scanning ${t.root} with the lint aggregator`);
    const r = await runTool('lint', python, [
        '-m', 'lintagg', 'scan', t.root, '--out', out, '--no-report', '--quiet', '--name', t.name,
        ...(t.config.ignore ? ['--ignore', t.config.ignore] : ['--no-ignore']),
    ], REPO_ROOT, o, { env: { ...process.env, PYTHONPATH: LINTAGG_SRC }, errorLine: /^lintagg: error: / });
    const file = path.join(out, 'findings.json');
    if (r.code === 0 || (r.code === 1 && existsSync(file))) return file;
    if (r.tail.some((l) => /No module named lintagg/.test(l))) throw new TnilError(`--lint needs Python 3.9 or newer and ${LINTAGG_SRC}`);
    throw failed('lint aggregator', r, o);
}

async function runDepgraph(t: Resolved, o: AnalysisOptions, x: { viewer: boolean; lint?: string; agent?: string }): Promise<string> {
    const out = path.join(t.workDir, 'depgraph');
    rmSync(out, { recursive: true, force: true });
    const c = t.config;
    o.log(`depgraph: analysing ${t.root}${x.agent ? ' with the arch-agent findings' : ''}`);
    const r = await runTool('depgraph', process.execPath, [
        '--import', 'tsx', 'src/cli.ts', t.root, '--out', out, '--history-months', String(o.historyMonths),
        ...(c.features ? ['--features', c.features] : []),
        ...(c.modules ? ['--modules', c.modules] : []),
        ...(c.rules ? ['--rules', c.rules] : []),
        ...(c.ignore ? ['--ignore', c.ignore] : ['--no-ignore']),
        ...(x.lint ? ['--findings', x.lint] : []),
        ...(x.agent ? ['--agent-findings', x.agent] : []),
        ...(x.viewer ? [] : ['--no-viewer']),
    ], DEPGRAPH, o, { errorLine: /^depgraph: / });
    if (r.code !== 0 || !existsSync(path.join(out, 'architecture.json'))) throw failed('depgraph', r, o);
    return out;
}

async function runAgent(t: Resolved, o: AnalysisOptions, graphDir: string, lint: string | undefined, warnings: string[]): Promise<{ file: string; stage: StageInfo }> {
    const out = path.join(t.workDir, 'agent');
    rmSync(out, { recursive: true, force: true });
    o.log(`arch-agent: reviewing part ${o.scope} with ${o.model} (budget $${o.budgetUsd})`);
    const r = await runTool('arch-agent', process.execPath, [
        '--import', 'tsx', 'src/cli.ts', 'analyze', '--graph', graphDir, '--repo', t.root, '--registry', t.config.registry!,
        '--out', out, '--scope', o.scope, '--model', o.model, '--budget-usd', String(o.budgetUsd),
        ...(t.config.ignore ? ['--ignore', t.config.ignore] : []),
        ...(lint ? ['--lint', lint] : []),
    ], ARCH_AGENT, o);
    const file = path.join(out, 'findings.json');
    if (!(r.code === 0 || (r.code === 1 && existsSync(file)))) throw failed('arch-agent', r, o);
    let count = 0;
    try { count = readJson<unknown[]>(file).length; } catch (e) { throw new TnilError(`arch-agent findings ${file}: ${(e as Error).message}`); }
    if (r.code === 1) warnings.push('the review stopped early or left a unit unreviewed (arch-agent exit code 1); its findings are partial');
    return { file, stage: { name: 'agent', status: r.code === 0 ? 'ok' : 'partial', detail: `${count} findings, part ${o.scope}, model ${o.model}` } };
}

// ---- the pipeline ----

function checkPreconditions(t: Resolved, o: AnalysisOptions): void {
    if (!existsSync(path.join(DEPGRAPH, 'node_modules'))) {
        throw new TnilError(`depgraph's dependencies are not installed. Run:\n  cd ${DEPGRAPH} && npm ci\n  cd ${path.join(REPO_ROOT, 'apps', 'tnil')} && npm ci && npm link`);
    }
    if (o.lintFindings && !existsSync(path.resolve(o.lintFindings))) throw new TnilError(`lint findings file not found: ${path.resolve(o.lintFindings)}`, 2);
    if (o.llm) {
        if (!t.config.registry) throw new TnilError(`--llm needs a rule registry at ${path.join(REPO_ROOT, 'analysis', 'rules', `${t.name}.yml`)} (derive one with arch-agent's rules command, or pass --name)`, 2);
        if (o.model.split('/')[0].startsWith('hackatum') && !process.env[CHECK24_ENV]) throw new TnilError(`--llm with ${o.model} needs ${CHECK24_ENV} in the environment`, 2);
        if (!existsSync(path.join(ARCH_AGENT, 'node_modules'))) throw new TnilError(`--llm needs arch-agent's dependencies. Run:\n  cd ${ARCH_AGENT} && npm ci`);
    }
}

export async function runAnalysis(o: AnalysisOptions): Promise<Analysis> {
    const t = await resolveTarget(o);
    checkPreconditions(t, o);
    try { mkdirSync(t.workDir, { recursive: true }); } catch (e) { throw new TnilError(`cannot use ${t.workDir} as the working directory: ${(e as Error).message}`); }
    const stages: StageInfo[] = [];
    const warnings: string[] = [];

    let lint: string | undefined;
    if (o.lintFindings) {
        lint = path.resolve(o.lintFindings);
        stages.push(lintStage(lint, o, warnings, 'from --lint-findings'));
    } else if (o.lint) {
        lint = await runLint(t, o);
        stages.push(lintStage(lint, o, warnings, ''));
    }

    let graphDir: string;
    if (o.llm) {
        const first = await runDepgraph(t, o, { viewer: false, lint });
        const agent = await runAgent(t, o, first, lint, warnings);
        graphDir = await runDepgraph(t, o, { viewer: o.viewer, lint, agent: agent.file });
        stages.push({ name: 'depgraph', status: 'ok', detail: '' }, agent.stage);
    } else {
        graphDir = await runDepgraph(t, o, { viewer: o.viewer, lint });
        stages.push({ name: 'depgraph', status: 'ok', detail: '' });
    }

    const arch = readJson<ArchResult>(path.join(graphDir, 'architecture.json'));
    const graph = readJson<Graph>(path.join(graphDir, 'graph.json'));
    const history = arch.history ? { months: arch.history.months, commits: arch.history.commits, truncated: arch.history.truncated } : null;
    if (!history || history.commits === 0) warnings.unshift(NO_HISTORY_WARNING);
    else if (history.truncated) warnings.unshift('the clone is shallow and its history starts after the window; churn and coupling are undercounted');
    if (t.scope) warnings.push(`only findings with a location in ${t.scope} are shown; the analysis and the graph cover the whole checkout`);

    return {
        target: { name: t.name, root: t.root, scope: t.scope, commit: graph.repo.commit, sourceBase: arch.sourceBase },
        totals: { files: graph.totals.files, loc: graph.totals.loc.code, modules: graph.groups.length, largestCycle: graph.largestCycle },
        history,
        stages,
        warnings,
        recommendations: toRecommendations(arch, graph),
        viewerDir: o.viewer && existsSync(path.join(graphDir, 'index.html')) ? graphDir : null,
    };
}
