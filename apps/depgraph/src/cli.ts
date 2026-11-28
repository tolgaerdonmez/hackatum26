import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml, stringify as toYaml } from 'yaml';
import { scan, trackedFiles } from './scan.js';
import { defaultIgnorePath, IgnoreError, loadIgnore, matchIgnore, summariseIgnore, type IgnoreSpec } from './ignore.js';
import { extractImports } from './imports/index.js';
import { buildGroups, packageRoots, parseFeatures, suggestFeatures, type DeclaredGroup } from './groups/index.js';
import { emitViewer } from './viewer/emit.js';
import { joinFindings, readFindings, type JoinResult } from './findings.js';
import { buildArch, sourceBase } from './arch/index.js';
import { readAgentFindings, type RawAgentFinding } from './arch/agent.js';
import { computeSignals } from './arch/signals.js';
import { readHistory } from './arch/history.js';
import { productionCode, scanDeclarations } from './arch/metrics.js';
import { validateRules } from './arch/rules.js';
import type { RulesFile } from './arch/types.js';
import { DEFAULT_SEEDS, runClusterings, type ClusterRuns } from './clustering/index.js';
import { driftSnapshot, intendedGroupings, type DriftSnapshot } from './drift/index.js';
import { assignModules, validateModules } from './modules.js';
import type { Graph, Loc } from './types.js';

const USAGE = `Usage: npm run depgraph -- <repo> [options]

Builds the file dependency graph of a git checkout, groups files into features and writes
graph.json, features.suggested.yml and a static viewer (index.html) into the output directory.

Arguments:
  <repo>               Path to the git checkout to analyse (default: current directory)

Options:
  --name <name>        Repository name, which picks the default config files (default: the checkout's directory name)
  --out <dir>          Output directory (default: out/<repo name>)
  --features <file>    Declared feature groups, YAML (default: features/<repo name>.yml if it exists)
  --modules <file>     The developers' declared modules, YAML (default: modules/<repo name>.yml if it exists)
  --findings <file>       findings.json of the lint aggregator; adds the findings layer to the viewer
  --agent-findings <file> findings.json of arch-agent; adds rule-check and LLM review findings to Fix first and node panels
  --rules <file>          Repo-declared architecture rules, YAML (default: rules/<repo name>.yml if it exists)
  --ignore <file>      Files to leave out, YAML (default: analysis/ignore/<repo name>.yml of this repository if it exists)
  --no-ignore          Use no ignore file
  --history-months <n> Git history window for churn, hotspots, ownership and change coupling (default 12; 0 = off)
  --seeds <n>          Louvain/Leiden runs per algorithm for the clustering cross-check (default ${DEFAULT_SEEDS})
  --no-clustering      Skip comparing the feature groups with Louvain/Leiden groupings (and the grouping drift)
  --no-viewer          Write the JSON files only, no viewer (no index.html, JavaScript or CSS)
  --drift-baseline <f> drift.json of an earlier build (e.g. an older commit) to compare the grouping drift with
  -h, --help           Show this help
`;

interface Options { repo: string; name?: string; out?: string; features?: string; modules?: string; findings?: string; 'agent-findings'?: string; rules?: string; ignore?: string; 'history-months'?: string; seeds?: string; 'drift-baseline'?: string; noClustering?: boolean; noIgnore?: boolean; noViewer?: boolean }

function parseArgs(argv: string[]): Options {
    const opts: Partial<Options> = {};
    const valued = new Set(['name', 'out', 'features', 'modules', 'findings', 'agent-findings', 'rules', 'ignore', 'history-months', 'seeds', 'drift-baseline']);
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '-h' || a === '--help') { process.stdout.write(USAGE); process.exit(0); }
        if (a === '--no-clustering') { opts.noClustering = true; continue; }
        if (a === '--no-ignore') { opts.noIgnore = true; continue; }
        if (a === '--no-viewer') { opts.noViewer = true; continue; }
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
const name = opts.name ?? path.basename(repoRoot);
if (!/^[\w.-]+$/.test(name)) fail(`--name may hold letters, digits, '.', '_' and '-' only, got ${name}`);
const outDir = path.resolve(opts.out ?? path.join('out', name));
const featuresPath = opts.features ?? path.join('features', `${name}.yml`);
if (opts.features && !existsSync(featuresPath)) fail(`features file not found: ${featuresPath}`);
// Groups keep the file's order (first declared group wins), which a parsed object would lose for integer-like keys.
let declared: DeclaredGroup[] | undefined;
if (existsSync(featuresPath)) {
    try { declared = parseFeatures(readFileSync(featuresPath, 'utf8')); } catch (e) { fail(`${featuresPath}: ${(e as Error).message}`); }
}
const rulesPath = opts.rules ?? path.join('rules', `${name}.yml`);
if (opts.rules && !existsSync(rulesPath)) fail(`rules file not found: ${rulesPath}`);
let rules: RulesFile | undefined;
if (existsSync(rulesPath)) {
    try { rules = validateRules(parseYaml(readFileSync(rulesPath, 'utf8'))); } catch (e) { fail(`${rulesPath}: ${(e as Error).message}`); }
}
const months = opts['history-months'] === undefined ? 12 : Number(opts['history-months']);
if (!Number.isInteger(months) || months < 0) fail('--history-months needs a whole number of months (0 = off)');
const modulesPath = opts.modules ?? path.join('modules', `${name}.yml`);
if (opts.modules && !existsSync(modulesPath)) fail(`modules file not found: ${modulesPath}`);
let modulesSpec: ReturnType<typeof validateModules> | undefined;
if (existsSync(modulesPath)) {
    try { modulesSpec = validateModules(parseYaml(readFileSync(modulesPath, 'utf8'))); } catch (e) { fail(`${modulesPath}: ${(e as Error).message}`); }
}
const seeds = opts.seeds === undefined ? DEFAULT_SEEDS : Number(opts.seeds);
if (!Number.isInteger(seeds) || seeds < 1) fail(`--seeds needs a positive integer, got ${opts.seeds}`);
let ignore: IgnoreSpec | undefined;
if (!opts.noIgnore) {
    const ignorePath = opts.ignore ? path.resolve(opts.ignore) : defaultIgnorePath(name);
    if (opts.ignore && !existsSync(ignorePath)) fail(`ignore file not found: ${ignorePath}`);
    if (existsSync(ignorePath)) {
        try { ignore = loadIgnore(ignorePath); } catch (e) { fail(e instanceof IgnoreError ? e.message : String(e)); }
    } else console.error(`ignore: no ignore file at ${ignorePath}; every tracked source file is analysed`);
}
let baseline: DriftSnapshot | null = null;
if (opts['drift-baseline']) {
    try { baseline = JSON.parse(readFileSync(path.resolve(opts['drift-baseline']), 'utf8')) as DriftSnapshot; } catch (e) { fail(`--drift-baseline: ${(e as Error).message}`); }
    if (!baseline || !Array.isArray(baseline.groups) || !Array.isArray(baseline.files)) fail('--drift-baseline: not a drift.json file');
}
let lint: ReturnType<typeof readFindings> | undefined;
if (opts.findings) {
    try { lint = readFindings(path.resolve(opts.findings)); } catch (e) { fail((e as Error).message); }
}
let agentFindings: RawAgentFinding[] | undefined;
if (opts['agent-findings']) {
    try { agentFindings = readAgentFindings(path.resolve(opts['agent-findings'])); } catch (e) { fail((e as Error).message); }
}
const time = <T>(label: string, fn: () => T): T => {
    const t = Date.now();
    const r = fn();
    console.error(`${label}: ${((Date.now() - t) / 1000).toFixed(1)}s`);
    return r;
};

const tracked = trackedFiles(repoRoot);
const scanned = time('scan', () => scan(repoRoot, tracked));
// Imports are resolved over every scanned file, so an import of an ignored file is dropped with it instead of being
// counted as unresolved; then the ignored files and every edge touching them leave the graph.
const isIgnored = (id: string): boolean => ignore !== undefined && matchIgnore(ignore, id) !== undefined;
const files = scanned.filter((f) => !isIgnored(f.id));
const imported = time('imports', () => extractImports(repoRoot, scanned, tracked));
const kept = new Set(files.map((f) => f.id));
const edges = imported.edges.filter((e) => kept.has(e.from) && kept.has(e.to));
const unresolved = imported.unresolved.filter((u) => kept.has(u.from));
const ignoredSummary = ignore ? summariseIgnore(ignore, tracked, scanned.filter((f) => !kept.has(f.id)).map((f) => ({ id: f.id, loc: f.loc.code })),
    imported.edges.filter((e) => kept.has(e.from) && !kept.has(e.to)).length) : undefined;
// Package roots come from every tracked path: the scan keeps source files only, and package.json is not one of them.
const grouped = time('groups', () => buildGroups(files, edges, declared, packageRoots(tracked)));

const totals: Graph['totals'] = { files: files.length, loc: { code: 0, comment: 0, blank: 0 }, languages: {} };
for (const f of files) {
    const l = (totals.languages[f.lang] ??= { files: 0, code: 0, comment: 0, blank: 0 });
    l.files++;
    for (const k of ['code', 'comment', 'blank'] as (keyof Loc)[]) { l[k] += f.loc[k]; totals.loc[k] += f.loc[k]; }
}
let commit: string | null = null;
try { commit = execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD']).toString().trim(); } catch { /* not a git repo */ }

const graph: Graph = { repo: { name, root: repoRoot, commit }, files, edges, unresolved, ...grouped, totals, ...(ignoredSummary ? { ignored: ignoredSummary } : {}) };
if (modulesSpec) graph.modules = assignModules(files, modulesSpec, modulesPath);
let runs: ClusterRuns | undefined;
if (!opts.noClustering) { runs = time('clustering', () => runClusterings(graph, { seeds })); graph.clustering = runs.result; }
mkdirSync(outDir, { recursive: true });
writeFileSync(path.join(outDir, 'graph.json'), JSON.stringify(graph));
writeFileSync(path.join(outDir, 'features.suggested.yml'), toYaml(suggestFeatures(grouped.groups, grouped.unassigned)));
let joined: JoinResult | undefined;
if (lint) {
    joined = time('findings', () => joinFindings(graph, lint!, isIgnored));
    for (const w of joined.warnings) console.error(`warning: ${w}`);
}
const history = months ? time('history', () => readHistory(repoRoot, months)) : null;
const arch = time('architecture', () => buildArch(graph, {
    rules, lint, history, agentFindings, isIgnored,
    declarations: scanDeclarations(repoRoot, graph, productionCode(graph)),
    sourceBase: sourceBase(repoRoot, commit, lint?.target.remote_url ?? null),
    drift: runs ? { cg: runs.cg, nodeFile: runs.nodeFile, runs: runs.runs, refs: runs.refs, groupings: intendedGroupings(graph, graph.modules?.shared ?? []), baseline } : null,
}));
writeFileSync(path.join(outDir, 'architecture.json'), JSON.stringify(arch));
const signals = computeSignals(graph, arch);
writeFileSync(path.join(outDir, 'signals.json'), JSON.stringify(signals));
if (arch.drift) {
    let date: string | null = null;
    try { date = execFileSync('git', ['-C', repoRoot, 'log', '-1', '--format=%cI']).toString().trim() || null; } catch { /* not a git repo */ }
    writeFileSync(path.join(outDir, 'drift.json'), JSON.stringify(driftSnapshot(graph, arch.drift, date)));
}
if (!opts.noViewer) emitViewer(graph, outDir, joined?.block, arch);

if (ignoredSummary) {
    const s = ignoredSummary;
    console.log(`ignore: ${s.source} matches ${s.tracked} tracked files; left out ${s.files} source files (${s.loc} LOC) and ${s.edges} dependencies into them: ${s.categories.filter((c) => c.files).map((c) => `${c.category} ${c.files}`).join(', ')}`);
}
const lc = grouped.largestCycle;
console.log(`${name}: ${files.length} files, ${totals.loc.code} LOC, ${edges.length} edges (${unresolved.filter((u) => !u.external).length} unresolved internal), ${grouped.groups.length} feature groups, `
    + `${lc.groups ? `largest group cycle ${lc.groups} of ${lc.of} groups (${grouped.cycles.length} cycle${grouped.cycles.length === 1 ? '' : 's'})` : 'no group cycle'}, `
    + `${grouped.unassigned.length} files outside feature groups (${grouped.buckets.map((b) => `${b.id} ${b.files}`).join(', ') || 'none'})`);
if (joined) {
    const b = joined.block, u = b.unmatched;
    const notAnalysed = b.coverage.filter((c) => c === 0).length;
    console.log(`findings: ${joined.attached} attached to ${joined.attachedFiles} files, ${u.ignored ? `${u.ignored} on ignored files left out, ` : ''}${u.findings} unmatched (${u.files} files)${u.top.length ? `, e.g. ${u.top.slice(0, 3).map((t) => `${t.path} (${t.count})`).join(', ')}` : ''}; ${notAnalysed} of ${files.length} files not analysed by any backend`);
}
if (arch.agent) {
    const c = arch.agent.counts;
    const extra = [c.commentOnly ? `${c.commentOnly} comment-only skipped` : '', c.ignored ? `${c.ignored} ignored` : '', c.unmatched ? `${c.unmatched} unmatched` : ''].filter(Boolean).join(', ');
    console.log(`agent-findings: ${c.total} attached (${c.ruleCheck} rule-check, ${c.review} review${c.verdicts ? `, ${c.verdicts} of them verdicts on candidates` : ''}${c.discovered ? `, ${c.discovered} beyond the metrics` : ''}${c.reference ? `, ${c.reference} from the reference architecture only` : ''}) across ${c.files} files${extra ? `; ${extra}` : ''}`);
}
const rp = arch.repo;
console.log(`architecture: propagation cost ${rp.propagationCost}, largest file cycle ${rp.largestCycle}, ${rp.mutualPairs} mutual group pairs (cut ${rp.cutImports} imports)`
    + `${arch.rules.map((r) => `; ${r.id}: ${r.imports} violating imports in ${r.filePairs} file pairs, ${r.pairs.length} module pairs`).join('')}`
    + `${arch.history ? `; history ${arch.history.since}..${arch.history.until}: ${arch.history.commits} commits${arch.history.truncated ? ' (shallow clone: window truncated)' : ''}, ${arch.coupling.length} hidden change couplings` : '; no history'}`);
if (arch.history?.truncated) console.error('warning: the clone is shallow and its history starts after the window; churn and coupling are undercounted');
if (graph.clustering) {
    const c = graph.clustering;
    const parts = c.algorithms.map((a) => {
        if (a.status !== 'ok') return `${a.algorithm} ${a.status}: ${a.reason}`;
        const counts = a.runs.map((r) => r.clusters), lo = Math.min(...counts), hi = Math.max(...counts);
        const range = lo === hi ? '' : ` (${lo} to ${hi} over seeds)`;
        const st = a.stability ? `${a.stability.ari.mean.toFixed(2)} (min ${a.stability.ari.min.toFixed(2)})` : '-';
        return `${a.algorithm} ${a.clusters} clusters${range}, modularity ${a.modularity.toFixed(2)}, NMI ${a.vsGroups.nmi!.mean.toFixed(2)}, seed-to-seed ARI ${st}`;
    });
    console.log(`clustering: ${c.graph.nodes} files, ${c.groups.count} groups (modularity ${c.groups.modularity.toFixed(2)}); ${parts.join('; ')}`);
    console.log(`groupings: ${c.pairs.map((p) => (p.byConstruction
        ? `${p.a}~${p.b} same by construction: ${p.byConstruction}`
        : `${p.a}~${p.b} NMI ${p.nmi.toFixed(2)} ARI ${p.ari.toFixed(2)}`)).join(', ')}`);
}
if (arch.drift) {
    const d = arch.drift, g = d.groupings.find((x) => x.id === d.primary)!, s = g.summary;
    console.log(`drift (${g.name.toLowerCase()}, ${d.runs} runs): ${s.misplaced} misplaced files, ${s.splitGroups} split groups, ${s.fusedClusters} fused clusters; agreement ${s.agreement.toFixed(2)}, ${Math.round(s.crossShare * 100)}% of dependencies cross groups`);
    if (d.history) { const h = d.history; console.log(`drift since ${h.baseline.date ?? h.baseline.commit}: ${h.newMisplaced.length} newly misplaced existing files, ${h.misplacedNewFiles} misplaced new files, ${h.stillMisplaced} still misplaced, ${h.resolved} resolved`); }
}
{
    const top = (k: 'hotspot' | 'godClass' | 'fatController'): string => [...signals.files].sort((a, b) => b.scores[k] - a.scores[k] || a.path.localeCompare(b.path))[0]?.path.split('/').pop() ?? '-';
    console.log(`signals: ${signals.files.length} files with a signal (top hotspot ${top('hotspot')}, god class ${top('godClass')}, fat controller ${signals.population.entryFiles ? top('fatController') : 'n/a: no entry layer'}), ${signals.pairs.length} module pairs${signals.pairs[0] ? ` (top ${signals.pairs[0].a} and ${signals.pairs[0].b})` : ''}`);
}
if (graph.modules) console.log(`modules: ${graph.modules.modules.length} declared modules, ${graph.modules.assigned} of ${files.length} files assigned (${modulesPath})`);
if (!opts.noViewer) console.log(`viewer: ${path.join(outDir, 'index.html')}`);
