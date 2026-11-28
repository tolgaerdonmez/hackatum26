/**
 * pipeline-replay:
 *   npm run pipeline -- run <repo> [options]        lint-aggregator -> depgraph -> arch-agent -> depgraph join, one trace
 *   npm run pipeline -- pack --trace F --graph DIR  replay page for an event log (index.html, opens from disk)
 *   npm run pipeline -- export --trace F            send the log's non-LLM spans to Phoenix
 *   npm run pipeline -- validate --trace F          check a log against the event schema
 */
import path from 'node:path';
import { parseArgs } from 'node:util';
import { readEvents, validateEvents } from './events.ts';
import { DEFAULT_PROJECT, exportToPhoenix } from './otel.ts';
import { pack } from './pack.ts';
import { runPipeline } from './run.ts';

const USAGE = `usage: npm run pipeline -- <run|pack|export|validate> [options]

run <repo>             run the whole pipeline on a git checkout under one run id and one trace
  --out DIR            output directory (default out/<repo>/<run id>/): trace.jsonl, lint/, depgraph/, arch-agent/, replay/
  --run-id ID          run id (default pipeline-<timestamp>)
  --scope PART         arch-agent part to review (default server)
  --modules a,b        arch-agent: review only these modules (default the whole part)
  --budget-usd N       arch-agent LLM budget (default 1)
  --model P/ID         arch-agent model (default its own, hackatum/gpt-6-luna)
  --concurrency N      arch-agent reviewers at a time
  --no-review          arch-agent without reviewers: rule checks and dossiers only, no LLM, no grant
  --no-agent           stop after depgraph
  --no-join            do not rebuild depgraph with the agent's findings
  --backends a,b       lint-aggregator backends (default all)
  --rulesets a,b       lint-aggregator rulesets (default baseline,repo)
  --grant ID           run arch-agent under this cylinder grant (default: a new one, profile hackatum26-llm)
  --phoenix URL        Phoenix collector (default http://localhost:6006)
  --no-phoenix         do not export to Phoenix
  --project NAME       Phoenix project (default ${DEFAULT_PROJECT})

pack                   --trace FILE --graph DIR|graph.json [--out DIR]   (default out: replay/ next to the trace)
export                 --trace FILE [--phoenix URL] [--project NAME]
validate               --trace FILE`;

const [command, ...argv] = process.argv.slice(2);
const { values: a, positionals } = parseArgs({
    args: argv, allowPositionals: true,
    options: {
        out: { type: 'string' }, 'run-id': { type: 'string' }, scope: { type: 'string', default: 'server' }, modules: { type: 'string' },
        'budget-usd': { type: 'string', default: '1' }, model: { type: 'string' }, concurrency: { type: 'string' },
        'no-review': { type: 'boolean', default: false }, 'no-agent': { type: 'boolean', default: false }, 'no-join': { type: 'boolean', default: false },
        backends: { type: 'string' }, rulesets: { type: 'string', default: 'baseline,repo' }, grant: { type: 'string' },
        phoenix: { type: 'string', default: 'http://localhost:6006' }, 'no-phoenix': { type: 'boolean', default: false }, project: { type: 'string', default: DEFAULT_PROJECT },
        trace: { type: 'string' }, graph: { type: 'string' }, help: { type: 'boolean', default: false },
    },
});
if (a.help || !command) { console.log(USAGE); process.exit(a.help ? 0 : 2); }

if (command === 'run') {
    if (!positionals[0]) { console.log(USAGE); process.exit(2); }
    const budget = Number(a['budget-usd']);
    if (!(budget > 0)) { console.error('--budget-usd must be a positive number'); process.exit(2); }
    const r = await runPipeline({
        repo: positionals[0], out: a.out, runId: a['run-id'], scope: a.scope!, modules: a.modules?.split(',').map((m) => m.trim()).filter(Boolean),
        budgetUsd: budget, model: a.model, concurrency: a.concurrency ? Number(a.concurrency) : undefined,
        review: !a['no-review'], agent: !a['no-agent'], join: !a['no-join'], lintBackends: a.backends, rulesets: a.rulesets!,
        phoenix: a['no-phoenix'] ? null : a.phoenix!, project: a.project!, grant: a.grant,
    });
    process.exit(r.ok ? 0 : 1);
} else if (command === 'pack') {
    if (!a.trace || !a.graph) { console.log(USAGE); process.exit(2); }
    console.log(pack({ trace: a.trace, graph: a.graph, out: a.out ?? path.join(path.dirname(a.trace), 'replay') }));
} else if (command === 'export') {
    if (!a.trace) { console.log(USAGE); process.exit(2); }
    const r = await exportToPhoenix(readEvents(a.trace), { endpoint: a.phoenix, project: a.project });
    console.log(r.error ? `export failed: ${r.error}` : `${r.spans} spans exported to ${a.phoenix} project ${a.project}, trace id ${r.traceId}`);
    process.exit(r.error ? 1 : 0);
} else if (command === 'validate') {
    if (!a.trace) { console.log(USAGE); process.exit(2); }
    const ev = readEvents(a.trace);
    const v = validateEvents(ev);
    console.log(`${ev.length} events, ${v.errors.length} errors, ${v.warnings.length} warnings`);
    for (const x of [...v.errors, ...v.warnings]) console.log(`  ${x}`);
    process.exit(v.errors.length ? 1 : 0);
} else { console.log(USAGE); process.exit(2); }
