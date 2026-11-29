/**
 * runAnalysis: resolves the checkout and runs the team's one-command analysis, apps/pipeline/analyze.py, as a child
 * process: it profiles the languages, picks the configuration files, runs the lint aggregator (--lint), depgraph,
 * arch-agent (its rule checks when the repository has a rule registry, its reviewers with --llm) and the
 * arch-reference-agent swarm (--reference). tnil then reads the pipeline's manifest.json and depgraph's Fix-first list.
 *
 * Keeping one pipeline means a stage, a language or a configuration file is added in one place; tnil maps its flags
 * onto the pipeline's and turns the result into recommendations.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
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
const ARCH_REFERENCE = path.join(REPO_ROOT, 'apps', 'arch-reference-agent');
const PIPELINE = path.join(REPO_ROOT, 'apps', 'pipeline', 'analyze.py');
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
    /** The .tnil directory in use (absolute), or null: none found, or --no-config. */
    configDir: string | null;
    /** Per kind the file of the .tnil directory, else this repository's file chosen by name. */
    config: { features?: string; modules?: string; rules?: string; ignore?: string; registry?: string };
}

const CONFIG_FILES = {
    features: ['apps', 'depgraph', 'features'],
    modules: ['apps', 'depgraph', 'modules'],
    rules: ['apps', 'depgraph', 'rules'],
    ignore: ['analysis', 'ignore'],
    registry: ['analysis', 'rules'],
} as const;

const isDir = (p: string): boolean => existsSync(p) && statSync(p).isDirectory();

/** The .tnil directory as every tool finds it: `--config`, else `<root>/.tnil` when it exists; null with `--no-config`. */
export function findConfigDir(root: string, config?: string, noConfig?: boolean): string | null {
    if (noConfig) return null;
    if (config !== undefined) {
        const dir = path.resolve(config);
        if (!isDir(dir)) throw new TnilError(`config directory not found: ${dir}`, 2);
        return realpathSync(dir);
    }
    const dir = path.join(root, '.tnil');
    return isDir(dir) ? dir : null;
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

export async function resolveTarget(o: Pick<AnalysisOptions, 'directory' | 'name' | 'workDir' | 'config' | 'noConfig'>): Promise<Resolved> {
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
    const configDir = findConfigDir(root, o.config, o.noConfig);
    const existing = (f: string): string | undefined => (existsSync(f) ? f : undefined);
    const config: Resolved['config'] = {};
    for (const [kind, dir] of Object.entries(CONFIG_FILES) as [keyof typeof CONFIG_FILES, readonly string[]][]) {
        const file = (configDir && existing(path.join(configDir, `${kind}.yml`))) || existing(path.join(REPO_ROOT, ...dir, `${name}.yml`));
        if (file) config[kind] = file;
    }
    return { dir, root, scope, name, workDir: o.workDir ? path.resolve(o.workDir) : defaultWorkDir(name, root), configDir, config };
}

// ---- the pipeline as a child process ----

interface Run { code: number | null; signal: NodeJS.Signals | null; tail: string[]; /** Last line that matched the error pattern. */ error?: string }

function abortError(signal: AbortSignal): Error {
    if (signal.reason instanceof Error) return signal.reason;
    const e = new Error('the analysis was aborted');
    e.name = 'AbortError';
    return e;
}

/**
 * Spawns the pipeline in its own process group, so that aborting stops the tools it runs too. Both streams are
 * captured: the last lines are kept for the error report, every line goes through `line`.
 */
function runPipeline(args: string[], o: AnalysisOptions, line: (l: string) => void): Promise<Run> {
    if (o.signal?.aborted) return Promise.reject(abortError(o.signal));
    const python = process.env.TNIL_PYTHON || 'python3';
    return new Promise((resolve, reject) => {
        const child = spawn(python, [PIPELINE, ...args], { cwd: REPO_ROOT, env: process.env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
        const kill = (): void => { try { if (child.pid) process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ } };
        o.signal?.addEventListener('abort', kill, { once: true });
        const tail: string[] = [];
        let error: string | undefined;
        const each = (l: string): void => {
            if (/^error: /.test(l)) error = l;
            tail.push(l);
            if (tail.length > TAIL_LINES) tail.shift();
            line(l);
        };
        for (const stream of [child.stdout, child.stderr]) {
            let rest = '';
            stream.setEncoding('utf8');
            stream.on('data', (d: string) => {
                const parts = (rest + d).split('\n');
                rest = parts.pop()!;
                parts.forEach(each);
            });
            stream.on('end', () => { if (rest) each(rest); rest = ''; });
        }
        child.on('error', (e: NodeJS.ErrnoException) => {
            o.signal?.removeEventListener('abort', kill);
            if (e.code === 'ENOENT') reject(new TnilError(`${python} not found: tnil runs apps/pipeline/analyze.py with Python 3.9 or newer (set TNIL_PYTHON to another interpreter)`));
            else reject(new TnilError(`pipeline: ${e.message}`));
        });
        child.on('close', (code, signal) => {
            o.signal?.removeEventListener('abort', kill);
            if (o.signal?.aborted) reject(abortError(o.signal));
            else resolve({ code, signal, tail, ...(error !== undefined ? { error } : {}) });
        });
    });
}

/** The pipeline's arguments for tnil's options. */
export function pipelineArgs(t: Pick<Resolved, 'root' | 'name' | 'workDir'>, o: AnalysisOptions): string[] {
    return [
        t.root, '--name', t.name, '--out', path.join(t.workDir, 'pipeline'), '--history-months', String(o.historyMonths), '--allow-partial',
        ...(o.config ? ['--config', path.resolve(o.config)] : o.noConfig ? ['--no-config'] : []),
        ...(o.lintFindings ? ['--lint-findings', path.resolve(o.lintFindings)] : o.lint ? [] : ['--no-lint']),
        ...(o.viewer ? [] : ['--no-viewer']),
        ...(o.llm ? ['--review', '--model', o.model, '--budget-usd', String(o.budgetUsd), '--scope', o.scope] : []),
        ...(o.reference ? ['--reference'] : []),
        ...(o.verbose ? ['--verbose'] : []),
    ];
}

const readJson = <T>(file: string): T => JSON.parse(readFileSync(file, 'utf8')) as T;

interface LintRuns { runs?: { backend: string; ruleset?: string; status: string }[] }

/** Stage info and warning from the backend runs of a lint findings.json. */
function lintStage(file: string, warnings: string[], detail: string): StageInfo {
    let runs: NonNullable<LintRuns['runs']> = [];
    try { runs = readJson<LintRuns>(file).runs ?? []; } catch (e) { throw new TnilError(`lint findings ${file}: ${(e as Error).message}`); }
    const names = (status: string): string[] => [...new Set(runs.filter((r) => r.status === status).map((r) => r.backend))].sort();
    const bad = names('failed'), skipped = names('skipped');
    if (bad.length) warnings.push(`lint backends failed: ${bad.join(', ')}; their findings are missing from the ranking`);
    const parts = [detail, bad.length ? `failed: ${bad.join(', ')}` : '', skipped.length ? `skipped: ${skipped.join(', ')}` : ''].filter(Boolean);
    return { name: 'lint', status: bad.length ? 'partial' : 'ok', detail: parts.join('; ') };
}

interface Manifest {
    stages: { name: string; status: 'ok' | 'partial'; detail: string; file?: string }[];
    gaps: string[];
    outputs: { graph: string; agent_findings: string | null; coverage: string };
}

// ---- the analysis ----

function checkPreconditions(t: Resolved, o: AnalysisOptions): void {
    if (!existsSync(path.join(DEPGRAPH, 'node_modules'))) {
        throw new TnilError(`depgraph's dependencies are not installed. Run:\n  cd ${DEPGRAPH} && npm ci\n  cd ${path.join(REPO_ROOT, 'apps', 'tnil')} && npm ci && npm link`);
    }
    if (o.lintFindings && !existsSync(path.resolve(o.lintFindings))) throw new TnilError(`lint findings file not found: ${path.resolve(o.lintFindings)}`, 2);
    if (o.reference && !o.llm) throw new TnilError('--reference needs --llm: the swarm ranks its gaps together with the reviewers\' findings', 2);
    if (o.llm) {
        if (!t.config.registry) {
            const where = [path.join(REPO_ROOT, 'analysis', 'rules', `${t.name}.yml`), ...(t.configDir ? [path.join(t.configDir, 'registry.yml')] : [])];
            throw new TnilError(`--llm needs a rule registry at ${where.join(' or ')} (derive one with arch-agent's rules command, or pass --name or --config)`, 2);
        }
        if (o.model.split('/')[0].startsWith('hackatum') && !process.env[CHECK24_ENV]) throw new TnilError(`--llm with ${o.model} needs ${CHECK24_ENV} in the environment`, 2);
        if (!existsSync(path.join(ARCH_AGENT, 'node_modules'))) throw new TnilError(`--llm needs arch-agent's dependencies. Run:\n  cd ${ARCH_AGENT} && npm ci`);
    }
    if (o.reference && !existsSync(path.join(ARCH_REFERENCE, 'node_modules'))) throw new TnilError(`--reference needs arch-reference-agent's dependencies. Run:\n  cd ${ARCH_REFERENCE} && npm ci`);
}

export async function runAnalysis(o: AnalysisOptions): Promise<Analysis> {
    const t = await resolveTarget(o);
    checkPreconditions(t, o);
    try { mkdirSync(t.workDir, { recursive: true }); } catch (e) { throw new TnilError(`cannot use ${t.workDir} as the working directory: ${(e as Error).message}`); }
    if (o.reference && !process.env.TYPESAFE_API_KEY) o.log('tnil: warning: TYPESAFE_API_KEY is not set; the swarm\'s Jev filter phase needs it unless jev-axi is logged in');
    const warnings: string[] = [];

    o.log(`pipeline: analysing ${t.root}${o.lint ? ' with the linters' : ''}${o.llm ? ` with arch-agent's reviewers (${o.model}, part ${o.scope}, budget $${o.budgetUsd})` : ''}${o.reference ? ' and the reference architecture swarm' : ''}`);
    // Without --verbose only the pipeline's progress lines are shown, up to its summary; the gap list is in coverage.md.
    let summary = false;
    const r = await runPipeline(pipelineArgs(t, o), o, (l) => {
        if (o.verbose) { o.log(l); return; }
        if (l.startsWith('done. ')) summary = true;
        if (l.trim() && (!summary || l.startsWith('coverage: '))) o.log(`pipeline: ${l}`);
    });
    const manifestFile = path.join(t.workDir, 'pipeline', 'manifest.json');
    if (r.code !== 0 || !existsSync(manifestFile)) {
        if (!o.verbose && r.tail.length) {
            o.log(`pipeline output (last ${r.tail.length} lines):`);
            for (const l of r.tail) o.log(`  ${l}`);
        }
        throw new TnilError(`the analysis pipeline failed (${r.signal ? `signal ${r.signal}` : `exit code ${r.code}`})${r.error ? `: ${r.error}` : ''}`, r.code === 2 ? 2 : 1);
    }

    const manifest = readJson<Manifest>(manifestFile);
    const stages: StageInfo[] = [];
    for (const s of manifest.stages) {
        if (s.name === 'lint') stages.push(lintStage(s.file!, warnings, o.lintFindings ? 'from --lint-findings' : ''));
        else if (s.name === 'depgraph' || s.name === 'agent' || s.name === 'reference') stages.push({ name: s.name, status: s.status, detail: s.detail });
    }
    if (manifest.stages.some((s) => s.name === 'agent' && s.status === 'partial')) {
        warnings.push('the review stopped early or left a unit unreviewed (arch-agent exit code 1); its findings are partial');
    }

    const graphDir = manifest.outputs.graph;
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
