/**
 * Packs a run for the replay viewer: the event log and a compact copy of depgraph's graph (files, feature groups,
 * developer modules, Louvain clusters, file edges) into replay-data.js next to a copy of the viewer, so index.html
 * opens from disk without a server. The compact graph comes from the viewer's own model.js (compactGraph), so a page
 * that loads graph.json by drag and drop draws exactly what a packed one does.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { readEvents, readText, type TraceEvent } from './events.ts';

export const VIEWER = path.resolve(import.meta.dirname, '..', 'viewer');

/** The viewer's model.js (window.ReplayModel), loaded into a sandbox. */
export function replayModel(): any {
    const sandbox: Record<string, unknown> = {};
    sandbox.globalThis = sandbox;
    vm.runInNewContext(readFileSync(path.join(VIEWER, 'model.js'), 'utf8'), sandbox, { filename: 'model.js' });
    return sandbox.ReplayModel;
}

/** Drops what the viewer never reads (schema version, run id on every line) to keep the bundle small. */
function slim(e: TraceEvent): Record<string, unknown> {
    const { v: _v, run_id: _r, ...rest } = e;
    return rest;
}

export function pack(o: { trace: string; graph: string; out: string }): string {
    const events = readEvents(o.trace);
    const graphFile = existsSync(path.join(o.graph, 'graph.json')) ? path.join(o.graph, 'graph.json') : o.graph;
    const graph = /\.json(\.gz)?$/.test(graphFile) && existsSync(graphFile) ? replayModel().compactGraph(JSON.parse(readText(graphFile))) : null;
    mkdirSync(o.out, { recursive: true });
    for (const f of readdirSync(VIEWER)) copyFileSync(path.join(VIEWER, f), path.join(o.out, f));
    const data = { runId: events[0]?.run_id ?? null, events: events.map(slim), graph };
    writeFileSync(path.join(o.out, 'replay-data.js'), `window.REPLAY_DATA = ${JSON.stringify(data)};\n`);
    return path.join(o.out, 'index.html');
}
