import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ViewerFindings } from '../findings.js';
import type { ArchResult } from '../arch/types.js';
import type { ViewerReference } from '../reference.js';
import { BUCKETS, type ClusteringResult, type ConfigEcho, type DeclaredModules, type Graph } from '../types.js';

const KINDS = ['import', 'template', 'http'] as const;

/**
 * Compact, column-oriented form of the graph for the browser.
 * File paths and import specifiers are interned once; edges reference them by index.
 * The viewer (assets/app.js) decodes this into typed arrays at load; assets/quality.js analyses the findings block.
 * v2 added the optional `findings` block (present only when built with --findings); everything else is as in v1.
 * v3 added the optional `clustering` block (as in graph.json; absent with --no-clustering) and the optional `modules`
 * block (the developers' declared modules); `membership` and `file_module` arrays are aligned with `files`, which keep
 * graph.json's file order.
 * The optional `ignored` block (graph.ignored) says how many files the repository's ignore file left out, per category with the reasons.
 * The optional `arch` block (architecture rules and layer 1 metrics, assets/arch.js) is the ArchResult with per-file
 * boolean columns as 0/1; viewers that do not know it ignore it.
 * Also in v3: `files.generated` (0/1, generated-code marker) and `files.bucket` (index into `buckets`, the non-feature
 * bucket of an unassigned file; -1 for files with a feature group), `buckets` (= BUCKETS), `bucketTotals` (files and
 * LOC per non-empty bucket) and `largestCycle` (as in graph.json). Group metrics are production-only (see GroupMetrics).
 * The optional `config` block (graph.config) echoes the `.tnil/` configuration of the build; absent without one.
 * The optional `reference` block (--reference) is an arch-reference-agent run's reference architecture and ranked list
 * (src/reference.ts), shown by the Reference page (assets/reference.js); absent without one.
 */
export interface ViewerData {
    v: 3;
    repo: Graph['repo'];
    totals: Graph['totals'];
    cycles: string[][];
    largestCycle: Graph['largestCycle'];
    buckets: readonly string[];
    bucketTotals: Graph['buckets'];
    unresolved: { internal: number; external: number };
    groups: { id: string; name: string; source: Graph['groups'][number]['source']; evidence: string[]; metrics: Graph['groups'][number]['metrics'] }[];
    langs: string[];
    files: { path: string[]; lang: number[]; code: number[]; comment: number[]; blank: number[]; test: number[]; group: number[]; generated: number[]; bucket: number[] };
    kinds: readonly string[];
    specs: string[];
    edges: { from: number[]; to: number[]; kind: number[]; line: number[]; spec: number[] };
    findings?: ViewerFindings;
    arch?: ViewerArch;
    clustering?: ClusteringResult;
    /** The developers' declared modules: names, and per file the index into names (-1 = none). Absent without a modules file. */
    modules?: { file: string; source: DeclaredModules['source']; note: string | null; names: string[]; file_module: number[] };
    ignored?: Graph['ignored'];
    config?: ConfigEcho;
    reference?: ViewerReference;
}

export type ViewerArch = Omit<ArchResult, 'files'> & { files: Omit<ArchResult['files'], 'prod' | 'abstract'> & { prod: number[]; abstract: number[] } };

export function toViewerArch(a: ArchResult): ViewerArch {
    return { ...a, files: { ...a.files, prod: a.files.prod.map((x) => (x ? 1 : 0)), abstract: a.files.abstract.map((x) => (x ? 1 : 0)) } };
}

export function toViewerData(graph: Graph, findings?: ViewerFindings, arch?: ArchResult, reference?: ViewerReference): ViewerData {
    const fileIndex = new Map<string, number>();
    graph.files.forEach((f, i) => fileIndex.set(f.id, i));

    const groupIndex = new Map<string, number>();
    graph.groups.forEach((g, i) => groupIndex.set(g.id, i));
    // Group.files is authoritative; FileNode.group is the fallback.
    const fileGroup = graph.files.map((f) => (f.group !== undefined ? groupIndex.get(f.group) ?? -1 : -1));
    graph.groups.forEach((g, gi) => {
        for (const id of g.files) {
            const fi = fileIndex.get(id);
            if (fi !== undefined) fileGroup[fi] = gi;
        }
    });

    const langs: string[] = [];
    const langIndex = new Map<string, number>();
    const intern = (table: string[], index: Map<string, number>, s: string): number => {
        let i = index.get(s);
        if (i === undefined) { i = table.length; table.push(s); index.set(s, i); }
        return i;
    };

    const files: ViewerData['files'] = { path: [], lang: [], code: [], comment: [], blank: [], test: [], group: [], generated: [], bucket: [] };
    graph.files.forEach((f, i) => {
        files.path.push(f.id);
        files.lang.push(intern(langs, langIndex, f.lang));
        files.code.push(f.loc.code);
        files.comment.push(f.loc.comment);
        files.blank.push(f.loc.blank);
        files.test.push(f.test ? 1 : 0);
        files.group.push(fileGroup[i]);
        files.generated.push(f.generated ? 1 : 0);
        files.bucket.push(fileGroup[i] < 0 && f.bucket ? BUCKETS.indexOf(f.bucket) : -1);
    });

    const specs: string[] = [];
    const specIndex = new Map<string, number>();
    const edges: ViewerData['edges'] = { from: [], to: [], kind: [], line: [], spec: [] };
    for (const e of graph.edges) {
        const from = fileIndex.get(e.from);
        const to = fileIndex.get(e.to);
        if (from === undefined || to === undefined) continue; // dangling edge: not traceable to a scanned file
        edges.from.push(from);
        edges.to.push(to);
        edges.kind.push(Math.max(0, KINDS.indexOf(e.kind)));
        edges.line.push(e.line);
        edges.spec.push(intern(specs, specIndex, e.spec));
    }

    let external = 0;
    for (const u of graph.unresolved) if (u.external) external++;

    return {
        v: 3,
        repo: graph.repo,
        totals: graph.totals,
        cycles: graph.cycles,
        largestCycle: graph.largestCycle,
        buckets: BUCKETS,
        bucketTotals: graph.buckets,
        unresolved: { internal: graph.unresolved.length - external, external },
        groups: graph.groups.map((g) => ({ id: g.id, name: g.name, source: g.source, evidence: g.evidence, metrics: g.metrics })),
        langs,
        files,
        kinds: KINDS,
        specs,
        edges,
        ...(findings ? { findings } : {}),
        ...(arch ? { arch: toViewerArch(arch) } : {}),
        ...(graph.clustering ? { clustering: graph.clustering } : {}),
        ...(graph.modules ? { modules: viewerModules(graph.modules) } : {}),
        ...(graph.ignored ? { ignored: graph.ignored } : {}),
        ...(graph.config ? { config: graph.config } : {}),
        ...(reference ? { reference } : {}),
    };
}

function viewerModules(m: NonNullable<Graph['modules']>): NonNullable<ViewerData['modules']> {
    const index = new Map(m.modules.map((name, i) => [name, i]));
    return { file: m.file, source: m.source, note: m.note, names: m.modules, file_module: m.assignment.map((name) => (name === null ? -1 : index.get(name)!)) };
}

function assetsDir(): string {
    return path.join(path.dirname(fileURLToPath(import.meta.url)), 'assets');
}

/**
 * Writes a static, offline viewer into `outDir`: index.html, its CSS/JS, cytoscape.min.js and graph-data.js
 * (which assigns `window.__DEPGRAPH__`). Opens directly via file://, no server or network needed.
 */
export function emitViewer(graph: Graph, outDir: string, findings?: ViewerFindings, arch?: ArchResult, reference?: ViewerReference): void {
    mkdirSync(outDir, { recursive: true });

    const src = assetsDir();
    for (const name of readdirSync(src)) copyFileSync(path.join(src, name), path.join(outDir, name));

    const require = createRequire(import.meta.url);
    copyFileSync(require.resolve('cytoscape/dist/cytoscape.min.js'), path.join(outDir, 'cytoscape.min.js'));
    // ELK (Eclipse Layout Kernel) lays out the Reference page's architecture diagrams (assets/archdiagram.js)
    copyFileSync(require.resolve('elkjs/lib/elk.bundled.js'), path.join(outDir, 'elk.bundled.js'));

    // JSON.parse on a string literal is parsed much faster by JS engines than an equivalent object literal.
    const json = JSON.stringify(toViewerData(graph, findings, arch, reference));
    writeFileSync(path.join(outDir, 'graph-data.js'), `window.__DEPGRAPH__ = JSON.parse(${JSON.stringify(json)});\n`);
}
