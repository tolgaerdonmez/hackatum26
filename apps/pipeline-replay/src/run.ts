/**
 * The pipeline runner: lint-aggregator -> depgraph -> arch-agent -> depgraph with the agent's findings, on one
 * checkout, under one run id and one trace. Each stage is a span of component pipeline in the event log; the stage's
 * process gets PIPELINE_PARENT_SPAN_ID set to that span, so its own events hang below it. arch-agent runs under a
 * cylinder grant (profile hackatum26-llm), which hands the CHECK24 key to that process only; the runner never sees it.
 * At the end the log is exported to Phoenix (otel.ts) and packed into a replay page (pack.ts).
 */
import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { EventWriter, newTraceId, readEvents, validateEvents } from './events.ts';
import { DEFAULT_PROJECT, exportToPhoenix } from './otel.ts';
import { pack } from './pack.ts';

export const APP = path.resolve(import.meta.dirname, '..');
export const REPO_ROOT = path.resolve(APP, '..', '..');
const LINTAGG = path.join(REPO_ROOT, 'apps', 'lint-aggregator');
const DEPGRAPH = path.join(REPO_ROOT, 'apps', 'depgraph');
const ARCH_AGENT = path.join(REPO_ROOT, 'apps', 'arch-agent');

export interface RunOptions {
    repo: string;
    out?: string;
    runId?: string;
    /** arch-agent: part and modules to review (default the whole server part). */
    scope: string;
    modules?: string[];
    budgetUsd: number;
    model?: string;
    concurrency?: number;
    /** Run arch-agent's reviewers (LLM). Off: its deterministic rule checks and dossiers only. */
    review: boolean;
    /** Skip arch-agent altogether. */
    agent: boolean;
    /** Rebuild depgraph with the agent's findings at the end. */
    join: boolean;
    lintBackends?: string;
    rulesets: string;
    /** Phoenix collector, or null for no export. */
    phoenix: string | null;
    project: string;
    /** An existing cylinder grant to run arch-agent under (default: a new one, ended when arch-agent exits). */
    grant?: string;
}

interface StageResult { stage: string; code: number | null; seconds: number; log: string }

function tsx(app: string): string {
    const bin = path.join(app, 'node_modules', '.bin', 'tsx');
    if (!existsSync(bin)) throw new Error(`${path.relative(REPO_ROOT, app)}: dependencies missing; run npm ci there first`);
    return bin;
}

/** Runs one command, streaming its output to the console (prefixed) and to its log file. */
function runLogged(label: string, cmd: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, logFile: string): Promise<number | null> {
    return new Promise((resolve) => {
        const log = createWriteStream(logFile);
        const child = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
        const relay = (chunk: Buffer) => {
            log.write(chunk);
            for (const line of chunk.toString().split('\n')) if (line.trim()) process.stdout.write(`  [${label}] ${line}\n`);
        };
        child.stdout.on('data', relay);
        child.stderr.on('data', relay);
        child.on('error', (e) => { log.write(String(e)); log.end(); resolve(null); });
        child.on('close', (code) => { log.end(); resolve(code); });
    });
}

/** A new cylinder grant for arch-agent (profile hackatum26-llm). Only the grant id is read from cy's answer. */
function newGrant(subject: string): string {
    const r = spawnSync('cy', ['grant', subject, '--profile', 'hackatum26-llm', '--max-ttl', '4h', '--json'], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`cy grant failed (exit ${r.status}): ${(r.stderr || r.stdout).trim().slice(0, 300)}`);
    const g = JSON.parse(r.stdout);
    if (!g.grant) throw new Error('cy grant returned no grant id');
    if (g.state && g.state !== 'active') throw new Error(`grant ${g.grant} is ${g.state}: approve it (cy approve), then cy grant resume ${g.grant}, and pass --grant ${g.grant}`);
    return g.grant;
}

export async function runPipeline(o: RunOptions): Promise<{ out: string; trace: string; replay: string; ok: boolean }> {
    const repo = path.resolve(o.repo);
    if (!existsSync(repo)) throw new Error(`repository not found: ${repo}`);
    const name = path.basename(repo);
    const runId = o.runId ?? `pipeline-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`;
    const out = path.resolve(o.out ?? path.join(APP, 'out', name, runId));
    mkdirSync(out, { recursive: true });
    const traceFile = path.join(out, 'trace.jsonl');
    const traceId = newTraceId();
    const w = new EventWriter(traceFile, runId);
    const dirs = { lint: path.join(out, 'lint'), depgraph: path.join(out, 'depgraph'), agent: path.join(out, 'arch-agent') };
    const root = w.start('pipeline', 'pipeline.run', {
        target: name, target_kind: 'repo', trace_id: traceId,
        args: { repo, scope: o.scope, modules: o.modules ?? null, review: o.agent && o.review, join: o.join, budget_usd: o.budgetUsd, model: o.model ?? null },
    });
    console.log(`run ${runId}: ${repo}\ntrace: ${traceFile} (trace id ${traceId})`);
    const results: StageResult[] = [];

    const stage = async (stageName: string, component: string, cmd: string, args: string[], cwd: string, extraEnv: Record<string, string>, shown: Record<string, unknown>): Promise<number | null> => {
        const span = w.start(stageName, 'stage.run', { parent: root, target: component, target_kind: 'component', args: shown });
        const env: NodeJS.ProcessEnv = { ...process.env, ...extraEnv, PIPELINE_TRACE_FILE: traceFile, PIPELINE_RUN_ID: runId, PIPELINE_TRACE_ID: traceId, PIPELINE_PARENT_SPAN_ID: span, PHOENIX_PROJECT_NAME: o.project };
        delete env.PIPELINE_TRACE;
        const t0 = Date.now();
        console.log(`\n== ${stageName}`);
        const logFile = path.join(out, `${stageName}.log`);
        const code = await runLogged(stageName, cmd, args, cwd, env, logFile);
        const seconds = Math.round((Date.now() - t0) / 100) / 10;
        results.push({ stage: stageName, code, seconds, log: logFile });
        w.end(span, { status: code === 0 ? 'ok' : 'error', result: { exit_code: code, seconds, log: path.relative(out, logFile) } });
        return code;
    };

    // 1. Static analysis. Exit 1 means one backend failed; the others' findings are still written.
    const lintArgs = ['-m', 'lintagg', 'scan', repo, '--rulesets', o.rulesets, '--out', dirs.lint, ...(o.lintBackends ? ['--backends', o.lintBackends] : [])];
    const lintCode = await stage('lint-aggregator', 'lint-aggregator', 'python3', lintArgs, LINTAGG, { PYTHONPATH: path.join(LINTAGG, 'src') }, { command: 'lintagg scan', rulesets: o.rulesets, backends: o.lintBackends ?? 'all' });
    const lintOk = existsSync(path.join(dirs.lint, 'findings.json'));
    // 2. Dependency graph, feature groups, clustering, architecture layer, signals.
    const dg = tsx(DEPGRAPH);
    const dgArgs = ['src/cli.ts', repo, '--out', dirs.depgraph, ...(lintOk ? ['--findings', path.join(dirs.lint, 'findings.json')] : [])];
    const dgCode = await stage('depgraph', 'depgraph', dg, dgArgs, DEPGRAPH, {}, { command: 'depgraph', findings: lintOk });
    let agentCode: number | null = null, joinCode: number | null = null;
    // 3. arch-agent: rule checks and dossiers (no LLM), then the reviewers under a cylinder grant.
    if (o.agent && dgCode === 0) {
        const aa = tsx(ARCH_AGENT);
        const aaArgs = ['src/cli.ts', 'analyze', '--graph', dirs.depgraph, '--out', dirs.agent, '--run-id', runId, '--scope', o.scope, '--budget-usd', String(o.budgetUsd),
            ...(lintOk ? ['--lint', path.join(dirs.lint, 'findings.json')] : []), ...(o.modules?.length ? ['--modules', o.modules.join(',')] : []),
            ...(o.model ? ['--model', o.model] : []), ...(o.concurrency ? ['--concurrency', String(o.concurrency)] : []), ...(o.review ? [] : ['--no-review']),
            ...(o.phoenix ? ['--phoenix', o.phoenix] : [])];
        const shown = { command: 'arch-agent analyze', scope: o.scope, modules: o.modules ?? null, review: o.review, budget_usd: o.budgetUsd, model: o.model ?? 'default' };
        if (o.review) {
            const grant = o.grant ?? newGrant(`pipeline-replay-${runId}`);
            agentCode = await stage('arch-agent', 'arch-agent', 'cy', ['run', '--grant', grant, ...(o.grant ? [] : ['--end-on-exit']), '--', aa, ...aaArgs], ARCH_AGENT, {}, { ...shown, grant: 'cylinder hackatum26-llm' });
        } else agentCode = await stage('arch-agent', 'arch-agent', aa, aaArgs, ARCH_AGENT, {}, shown);
        // 4. The agent's findings joined into the graph and Fix first.
        const agentFindings = path.join(dirs.agent, 'findings.json');
        if (o.join && existsSync(agentFindings)) {
            joinCode = await stage('depgraph-join', 'depgraph', dg, [...dgArgs, '--agent-findings', agentFindings], DEPGRAPH, {}, { command: 'depgraph --agent-findings', findings: lintOk });
        }
    }
    const ok = dgCode === 0 && lintOk && (agentCode === null || agentCode === 0) && (joinCode === null || joinCode === 0);
    w.end(root, { status: ok ? 'ok' : 'error', result: { stages: results.map((r) => ({ stage: r.stage, exit_code: r.code, seconds: r.seconds })), lint_exit: lintCode } });
    w.close();

    // 5. Check the log, export it to Phoenix, pack the replay.
    const events = readEvents(traceFile);
    const v = validateEvents(events);
    console.log(`\ntrace: ${events.length} events, ${v.errors.length} schema errors, ${v.warnings.length} warnings`);
    for (const x of [...v.errors, ...v.warnings].slice(0, 10)) console.log(`  ${x}`);
    let phoenix: unknown = null;
    if (o.phoenix) {
        const r = await exportToPhoenix(events, { endpoint: o.phoenix, project: o.project });
        phoenix = r;
        console.log(r.error ? `phoenix: export failed (${r.error}); the event log is complete` : `phoenix: ${r.spans} pipeline, lint-aggregator and depgraph spans exported to ${o.phoenix} project ${o.project}, trace id ${r.traceId}`);
    }
    const replay = pack({ trace: traceFile, graph: dirs.depgraph, out: path.join(out, 'replay') });
    writeFileSync(path.join(out, 'run.json'), JSON.stringify({ runId, traceId, repo, ok, stages: results.map((r) => ({ ...r, log: path.relative(out, r.log) })), events: events.length, schema: v, phoenix, replay: path.relative(out, replay) }, null, 2) + '\n');
    console.log(`replay: ${replay}`);
    return { out, trace: traceFile, replay, ok };
}
