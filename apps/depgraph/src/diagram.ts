/**
 * The Reference page's architecture diagrams outside the browser: loads a built viewer's graph data, runs the same
 * browser scripts (assets/reference.js for the comparison model, assets/archdiagram.js for the diagram) and lays the
 * diagrams out with elkjs, so an exported SVG is the picture the page shows.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import type { ViewerData } from './viewer/emit.js';

const require = createRequire(import.meta.url);
const ASSETS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'viewer', 'assets');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
let loaded: { ref: Any; dia: Any } | null = null;
function scripts(): { ref: Any; dia: Any } {
    if (!loaded) {
        // classic browser scripts: without a window they attach to globalThis, in this realm (elkjs checks arrays by realm)
        for (const f of ['reference.js', 'archdiagram.js']) vm.runInThisContext(readFileSync(path.join(ASSETS, f), 'utf8'), { filename: f });
        const g = globalThis as Any;
        loaded = { ref: g.DepgraphReference, dia: g.DepgraphDiagram };
    }
    return loaded;
}

/** The viewer data of a built viewer directory (its graph-data.js). */
export function loadViewerData(dir: string): ViewerData {
    const text = readFileSync(path.join(dir, 'graph-data.js'), 'utf8');
    const m = /^window\.__DEPGRAPH__ = JSON\.parse\(([\s\S]*)\);\s*$/.exec(text);
    if (!m) throw new Error(path.join(dir, 'graph-data.js') + ' is not a depgraph viewer data file');
    return JSON.parse(JSON.parse(m[1])) as ViewerData;
}

export type Side = 'current' | 'reference';
export interface DiagramOptions { all?: boolean; theme?: 'dark' | 'light' }

/** Both diagrams as SVG documents; throws without a reference block (build with --reference). */
export async function renderDiagrams(D: ViewerData, opts: DiagramOptions = {}): Promise<Record<Side, string>> {
    if (!D.reference) throw new Error('the viewer data has no reference block: build it with depgraph --reference <run>');
    const { ref, dia } = scripts();
    const ELK = require('elkjs');
    const elk = new ELK();
    const M = ref.model(D);
    const out = {} as Record<Side, string>;
    for (const side of ['current', 'reference'] as Side[]) {
        const spec = dia.spec(M, side, D, { all: !!opts.all });
        const laid = await dia.layout(elk, spec);
        out[side] = dia.svg(spec, laid, { theme: opts.theme ?? 'dark' });
    }
    return out;
}

/** The comparison model (reference.js), for tests and summaries. */
export function referenceModel(D: ViewerData): Any {
    return scripts().ref.model(D);
}
