/**
 * pipeline-replay: tools for the pipeline trace that apps/pipeline/analyze.py --trace writes.
 *   npm run pipeline -- finish --trace F --graph DIR [--out DIR]   check the log, export it to Phoenix, pack the replay
 *   npm run pipeline -- pack --trace F --graph DIR [--out DIR]     replay page for an event log (opens from disk)
 *   npm run pipeline -- export --trace F                           send the log's non-LLM spans to Phoenix
 *   npm run pipeline -- validate --trace F                         check a log against the event schema
 */
import path from 'node:path';
import { parseArgs } from 'node:util';
import { readEvents, validateEvents } from './events.ts';
import { DEFAULT_PROJECT, exportToPhoenix } from './otel.ts';
import { pack } from './pack.ts';

const USAGE = `usage: npm run pipeline -- <finish|pack|export|validate> --trace FILE [options]

The trace comes from the one-command analysis with --trace (apps/pipeline/analyze.py), or from any component run with
PIPELINE_TRACE_FILE set.

finish     validate, export to Phoenix and pack: what analyze.py --trace runs at the end
pack       the replay page: index.html with the log and the graph inlined, opens from disk
export     send the spans of pipeline, lint-aggregator and depgraph to Phoenix (arch-agent exports its own)
validate   check the log against the event schema

  --trace FILE         the event log (trace.jsonl)
  --graph DIR|FILE     depgraph's output directory or its graph.json (pack, finish)
  --out DIR            where the page goes (default replay/ next to the trace)
  --phoenix URL        Phoenix collector (default http://localhost:6006)
  --no-phoenix         finish without the export
  --project NAME       Phoenix project (default ${DEFAULT_PROJECT})`;

const [command, ...argv] = process.argv.slice(2);
const { values: a } = parseArgs({
    args: argv,
    options: {
        trace: { type: 'string' }, graph: { type: 'string' }, out: { type: 'string' },
        phoenix: { type: 'string', default: 'http://localhost:6006' }, 'no-phoenix': { type: 'boolean', default: false },
        project: { type: 'string', default: DEFAULT_PROJECT }, help: { type: 'boolean', default: false },
    },
});
if (a.help || !command || !['finish', 'pack', 'export', 'validate'].includes(command) || !a.trace || (['finish', 'pack'].includes(command) && !a.graph)) {
    console.log(USAGE);
    process.exit(a.help ? 0 : 2);
}
const out = a.out ?? path.join(path.dirname(a.trace), 'replay');
const events = readEvents(a.trace);
let failed = false;
if (command === 'validate' || command === 'finish') {
    const v = validateEvents(events);
    console.log(`trace: ${events.length} events, ${v.errors.length} schema errors, ${v.warnings.length} warnings`);
    for (const x of [...v.errors, ...v.warnings].slice(0, command === 'finish' ? 10 : Infinity)) console.log(`  ${x}`);
    failed = v.errors.length > 0;
}
if (command === 'export' || (command === 'finish' && !a['no-phoenix'])) {
    const r = await exportToPhoenix(events, { endpoint: a.phoenix, project: a.project });
    console.log(r.error ? `phoenix: export failed (${r.error}); the event log is complete`
        : `phoenix: ${r.spans} pipeline, lint-aggregator and depgraph spans sent to ${a.phoenix}, project ${a.project}, trace id ${r.traceId}`);
    if (r.error && command === 'export') failed = true;
}
if (command === 'pack' || command === 'finish') console.log(`replay: ${pack({ trace: a.trace, graph: a.graph!, out })}`);
process.exit(failed ? 1 : 0);
