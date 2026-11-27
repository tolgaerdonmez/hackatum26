import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml, stringify as toYaml } from 'yaml';
import { scan } from './scan.js';
import { extractImports } from './imports/index.js';
import { buildGroups, suggestFeatures } from './groups/index.js';
import { emitViewer } from './viewer/emit.js';
import { joinFindings, readFindings, type JoinResult } from './findings.js';
import type { FeaturesFile, Graph, Loc } from './types.js';

const USAGE = `Usage: npm run depgraph -- <repo> [options]

Builds the file dependency graph of a git checkout, groups files into features and writes
graph.json, features.suggested.yml and a static viewer (index.html) into the output directory.

Arguments:
  <repo>               Path to the git checkout to analyse (default: current directory)

Options:
  --out <dir>          Output directory (default: out/<repo name>)
  --features <file>    Declared feature groups, YAML (default: features/<repo name>.yml if it exists)
  --findings <file>    findings.json of the lint aggregator; adds the findings layer to the viewer
  -h, --help           Show this help
`;

interface Options { repo: string; out?: string; features?: string; findings?: string }

function parseArgs(argv: string[]): Options {
    const opts: Partial<Options> = {};
    const valued = new Set(['out', 'features', 'findings']);
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '-h' || a === '--help') { process.stdout.write(USAGE); process.exit(0); }
        if (a.startsWith('--')) {
            const [name, inline] = a.slice(2).split(/=(.*)/s, 2);
            if (!valued.has(name)) fail(`unknown option --${name}`);
            const value = inline ?? argv[++i];
            if (value === undefined || value === '') fail(`--${name} needs a value`);
            (opts as Record<string, string>)[name] = value;
        } else if (opts.repo === undefined) opts.repo = a;
        else fail(`unexpected argument ${a}`);
    }
    return { repo: opts.repo ?? '.', ...opts };
}

function fail(msg: string): never {
    process.stderr.write(`depgraph: ${msg}\n\n${USAGE}`);
    process.exit(2);
}

const opts = parseArgs(process.argv.slice(2));
const repoRoot = path.resolve(opts.repo);
if (!existsSync(repoRoot)) fail(`repository not found: ${repoRoot}`);
const name = path.basename(repoRoot);
const outDir = path.resolve(opts.out ?? path.join('out', name));
const featuresPath = opts.features ?? path.join('features', `${name}.yml`);
if (opts.features && !existsSync(featuresPath)) fail(`features file not found: ${featuresPath}`);
let lint: ReturnType<typeof readFindings> | undefined;
if (opts.findings) {
    try { lint = readFindings(path.resolve(opts.findings)); } catch (e) { fail((e as Error).message); }
}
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
let joined: JoinResult | undefined;
if (lint) {
    joined = time('findings', () => joinFindings(graph, lint!));
    for (const w of joined.warnings) console.error(`warning: ${w}`);
}
emitViewer(graph, outDir, joined?.block);

console.log(`${name}: ${files.length} files, ${totals.loc.code} LOC, ${edges.length} edges (${unresolved.filter((u) => !u.external).length} unresolved internal), ${grouped.groups.length} groups, ${grouped.unassigned.length} unassigned files, ${grouped.cycles.length} group cycles`);
if (joined) {
    const b = joined.block, u = b.unmatched;
    const notAnalysed = b.coverage.filter((c) => c === 0).length;
    console.log(`findings: ${joined.attached} attached to ${joined.attachedFiles} files, ${u.findings} unmatched (${u.files} files)${u.top.length ? `, e.g. ${u.top.slice(0, 3).map((t) => `${t.path} (${t.count})`).join(', ')}` : ''}; ${notAnalysed} of ${files.length} files not analysed by any backend`);
}
console.log(`viewer: ${path.join(outDir, 'index.html')}`);
