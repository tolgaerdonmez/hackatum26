/**
 * arch-agent: infer a repository's architecture style, derive its rules and check them with depgraph's analysis.
 *
 *   npm run arch-agent -- --graph <depgraph out dir> [--repo <checkout>] [--scope server] [--budget-usd 1]
 *
 * Runs pi programmatically (SDK, no TUI): one orchestrator session with the analysis tools, which may
 * delegate rule checks to `rule-checker` subagents (pi-subagents, installed for this app only in .pi/).
 * Everything is traced to Phoenix (OTLP, default http://localhost:6006).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { context, trace } from '@opentelemetry/api';

const APP = path.resolve(import.meta.dirname, '..');
// pi's agent directory for this app only: keeps the user's global pi packages, agents and subagent settings out.
const AGENT_DIR = path.join(APP, '.pi-agent');
mkdirSync(AGENT_DIR, { recursive: true });
process.env.PI_CODING_AGENT_DIR = AGENT_DIR;

/** Environment variable pi reads a provider's API key from (pi-ai env-api-keys.js), for providers whose name does not give it. */
const PROVIDER_ENV: Record<string, string> = { hackatum: 'CHECK24_LLM_API_KEY', 'hackatum-anthropic': 'CHECK24_LLM_API_KEY','opencode-go': 'OPENCODE_API_KEY', opencode: 'OPENCODE_API_KEY', google: 'GEMINI_API_KEY', 'vercel-ai-gateway': 'AI_GATEWAY_API_KEY', moonshotai: 'MOONSHOT_API_KEY', huggingface: 'HF_TOKEN' };

const { values: args } = parseArgs({
    options: {
        graph: { type: 'string' },
        repo: { type: 'string' },
        ignore: { type: 'string' },
        scope: { type: 'string', default: 'server' },
        out: { type: 'string' },
        'run-id': { type: 'string' },
        'budget-usd': { type: 'string', default: '1' },
        'budget-tokens': { type: 'string', default: '4000000' },
        model: { type: 'string', default: 'opencode-go/gpt-6-luna' },
        thinking: { type: 'string', default: 'max' },
        phoenix: { type: 'string', default: process.env.PHOENIX_COLLECTOR_ENDPOINT ?? 'http://localhost:6006' },
        'no-subagents': { type: 'boolean', default: false },
        help: { type: 'boolean', default: false },
    },
});

if (args.help || !args.graph) {
    console.log(`usage: npm run arch-agent -- --graph <depgraph out dir> [options]
  --graph DIR          depgraph output (graph.json, architecture.json) of the repository
  --repo DIR           checkout depgraph analysed (default: graph.json repo.root)
  --ignore FILE        ignore file (default: analysis/ignore/<repo>.yml)
  --scope TEXT         what to analyse, e.g. "server" or "server modules exam, lecture" (default server)
  --out DIR            output directory (default out/<repo>/<run id>)
  --budget-usd N       stop when the LLM cost reaches N dollars (default 1)
  --budget-tokens N    stop when the run used N tokens (default 4000000)
  --model P/ID         pi model (default opencode-go/gpt-6-luna)
  --thinking LEVEL     off..max (default max)
  --phoenix URL        Phoenix collector (default http://localhost:6006)
  --no-subagents       do not delegate rule checks to subagents`);
    process.exit(args.help ? 0 : 2);
}

const { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } = await import('@earendil-works/pi-coding-agent');
const { Analysis } = await import('./analysis.ts');
const { setRun } = await import('./run-state.ts');
const { initTracing } = await import('./tracing.ts');
const { writeReport, costSummary } = await import('./report.ts');
const { default: archAgentExtension, ANALYSIS_TOOLS, RECORD_TOOLS } = await import('./extension.ts');
const { default: tracingExtension } = await import('./tracing-extension.ts');
const { default: check24Providers, CHECK24_ENV } = await import('./providers.ts');

const analysis = new Analysis({ graphDir: args.graph, repoDir: args.repo, ignoreFile: args.ignore });
const runId = args['run-id'] ?? new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const outDir = path.resolve(args.out ?? path.join(APP, 'out', analysis.repoName, runId));
mkdirSync(outDir, { recursive: true });

const run = {
    runId, outDir, analysis, scope: args.scope!, startedAt: Date.now(),
    budget: { usd: Number(args['budget-usd']), tokens: Number(args['budget-tokens']) },
    evidence: new Map(), styles: [], rules: [], findings: [], rejected: [], llmCalls: [], sessions: new Map(), openSubagentSpans: [],
} as any;
setRun(run);

const tracing = initTracing({ endpoint: args.phoenix });
const tracer = trace.getTracer('arch-agent');
const rootSpan = tracer.startSpan(`arch-agent ${analysis.repoName} (${args.scope})`, {
    attributes: {
        'openinference.span.kind': 'CHAIN', 'session.id': runId, 'input.value': `repo ${analysis.repoName}@${analysis.commit.slice(0, 10)}, scope ${args.scope}`,
        'arch.repo': analysis.repoName, 'arch.commit': analysis.commit, 'arch.budget_usd': run.budget.usd, 'arch.budget_tokens': run.budget.tokens,
    },
});
run.rootSpan = rootSpan;

const [provider, ...rest] = args.model!.split('/');
const USER_AGENT_DIR = path.join(homedir(), '.pi', 'agent');
// Subagent sessions resolve credentials through pi's agent directory (here the app-private .pi-agent/, which holds
// none) or the provider's environment variable. Put the user's existing key into this process's environment only:
// it is never written to disk and ends with the process.
const envVar = PROVIDER_ENV[provider] ?? `${provider.toUpperCase().replace(/-/g, '_')}_API_KEY`;
if (!process.env[envVar]) {
    try {
        const key = execFileSync('pi', ['auth', 'print-api-key', '--provider', provider], {
            env: { ...process.env, PI_CODING_AGENT_DIR: USER_AGENT_DIR }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
        if (key) process.env[envVar] = key;
    } catch { /* no stored key: subagents fail with pi's own "No API key" message */ }
}
const modelRuntime = await ModelRuntime.create({ authPath: path.join(USER_AGENT_DIR, 'auth.json'), modelsPath: null });
check24Providers(modelRuntime);
if (provider.startsWith('hackatum') && !process.env[CHECK24_ENV]) {
    throw new Error(`${args.model} needs ${CHECK24_ENV}; run the agent under a cylinder grant with the hackatum26-llm profile (apps/arch-agent/README.md)`);
}
const model = modelRuntime.getModel(provider, rest.join('/'));
if (!model) throw new Error(`model ${args.model} not found in pi's catalog`);

const prompt = (name: string) => readFileSync(path.join(APP, 'prompts', name), 'utf8');
const fill = (t: string) => t.replaceAll('{{repo}}', analysis.repoName).replaceAll('{{commit}}', analysis.commit.slice(0, 10)).replaceAll('{{scope}}', args.scope!)
    .replaceAll('{{budget}}', `$${run.budget.usd} / ${run.budget.tokens} tokens`)
    .replaceAll('{{subagents}}', args['no-subagents'] ? 'Subagents are disabled for this run: check every rule yourself.' : prompt('delegation.md'));

const settingsManager = SettingsManager.create(APP, AGENT_DIR, { projectTrusted: true });
settingsManager.applyOverrides({ compaction: { enabled: false } } as any);
const resourceLoader = new DefaultResourceLoader({
    cwd: APP, agentDir: AGENT_DIR, settingsManager,
    noContextFiles: true, noSkills: true, noPromptTemplates: true,
    noExtensions: args['no-subagents'],
    extensionFactories: [check24Providers, archAgentExtension, tracingExtension],
    systemPrompt: fill(prompt('orchestrator.md')),
});
await resourceLoader.reload({ resolveProjectTrust: async () => true });
const extErrors = resourceLoader.getExtensions().errors;
if (extErrors.length) console.error('extension errors:', extErrors);

const tools = [...ANALYSIS_TOOLS, ...RECORD_TOOLS, ...(args['no-subagents'] ? [] : ['subagent'])];
const { session } = await createAgentSession({
    cwd: APP, agentDir: AGENT_DIR, model, thinkingLevel: args.thinking as any, modelRuntime, resourceLoader, settingsManager,
    sessionManager: SessionManager.inMemory(APP), tools,
});
run.rootSessionId = session.sessionId;
run.sessions.set(session.sessionId, { agent: 'orchestrator' });
await (session as any).bindExtensions?.({});
console.log(`run ${runId}: ${analysis.repoName}@${analysis.commit.slice(0, 10)}, scope ${args.scope}, model ${model.provider}/${model.id}:${session.thinkingLevel}`);
console.log(`tools: ${session.getActiveToolNames().join(', ')}`);
console.log(`trace: ${tracing.endpoint} project ${tracing.project}, trace id ${rootSpan.spanContext().traceId}`);

session.subscribe((e: any) => {
    if (e.type === 'tool_execution_start') console.log(`  [${run.sessions.get(session.sessionId)?.agent}] ${e.toolName} ${JSON.stringify(e.args).slice(0, 160)}`);
});

let status = 'finished';
try {
    await context.with(trace.setSpan(context.active(), rootSpan), () => session.prompt(fill(prompt('task.md'))));
    if (!run.finalized && !run.budgetExceeded) {
        // One reminder if the model stopped without finalising.
        await session.prompt('You stopped before calling finalize_report. Record any remaining findings, then call finalize_report.');
    }
} catch (e) {
    status = `error: ${(e as Error).message}`;
    console.error(e);
} finally {
    if (run.budgetExceeded) status = `stopped: ${run.budgetExceeded}`;
    writeReport(run);
    const c = costSummary(run);
    rootSpan.setAttributes({
        'output.value': `${status}; ${run.styles.length} styles, ${run.rules.length} rules, ${run.findings.length} findings`,
        'arch.tokens_total': c.total.totalTokens, 'arch.cost_total': c.total.cost, 'arch.llm_calls': c.total.calls, 'arch.status': status,
    });
    rootSpan.end();
    session.dispose();
    await tracing.shutdown();
    console.log(`${status}: ${run.styles.length} styles, ${run.rules.length} rules, ${run.findings.length} findings (${run.rejected.length} rejected writes)`);
    console.log(`cost: ${c.total.calls} LLM calls, ${c.total.totalTokens} tokens, $${c.total.cost.toFixed(4)}, ${c.wallSeconds}s`);
    console.log(`output: ${outDir}`);
    console.log(`phoenix: ${args.phoenix} (project ${tracing.project}, trace ${rootSpan.spanContext().traceId})`);
}
