import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml, stringify as toYaml } from 'yaml';
import { scan } from './scan.js';
import { extractImports } from './imports/index.js';
import { buildGroups, suggestFeatures } from './groups/index.js';
import { emitViewer } from './viewer/emit.js';
import type { FeaturesFile, Graph, Loc } from './types.js';

function arg(name: string): string | undefined {
    const i = process.argv.indexOf(`--${name}`);
    return i >= 0 ? process.argv[i + 1] : undefined;
}

const repoRoot = path.resolve(process.argv[2] ?? '.');
const name = path.basename(repoRoot);
const outDir = path.resolve(arg('out') ?? path.join('out', name));
const featuresPath = arg('features') ?? path.join('features', `${name}.yml`);
const time = <T>(label: string, fn: () => T): T => {
    const t = Date.now();
    const r = fn();
    console.error(`${label}: ${((Date.now() - t) / 1000).toFixed(1)}s`);
    return r;
};

const files = time('scan', () => scan(repoRoot));
const { edges, unresolved } = time('imports', () => extractImports(repoRoot, files));
const declared: FeaturesFile | undefined = existsSync(featuresPath) ? parseYaml(readFileSync(featuresPath, 'utf8')) : undefined;
const grouped = time('groups', () => buildGroups(files, edges, declared));

const totals: Graph['totals'] = { files: files.length, loc: { code: 0, comment: 0, blank: 0 }, languages: {} };
for (const f of files) {
    const l = (totals.languages[f.lang] ??= { files: 0, code: 0, comment: 0, blank: 0 });
    l.files++;
    for (const k of ['code', 'comment', 'blank'] as (keyof Loc)[]) { l[k] += f.loc[k]; totals.loc[k] += f.loc[k]; }
}
let commit: string | null = null;
try { commit = execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD']).toString().trim(); } catch { /* not a git repo */ }

const graph: Graph = { repo: { name, root: repoRoot, commit }, files, edges, unresolved, ...grouped, totals };
mkdirSync(outDir, { recursive: true });
writeFileSync(path.join(outDir, 'graph.json'), JSON.stringify(graph));
writeFileSync(path.join(outDir, 'features.suggested.yml'), toYaml(suggestFeatures(grouped.groups, grouped.unassigned)));
emitViewer(graph, outDir);

console.log(`${name}: ${files.length} files, ${totals.loc.code} LOC, ${edges.length} edges (${unresolved.filter((u) => !u.external).length} unresolved internal), ${grouped.groups.length} groups, ${grouped.unassigned.length} unassigned files, ${grouped.cycles.length} group cycles`);
console.log(`viewer: ${path.join(outDir, 'index.html')}`);
