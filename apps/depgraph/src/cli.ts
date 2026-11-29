import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parse as parseYaml, stringify as toYaml } from 'yaml';
import { scan, trackedFiles } from './scan.js';
import { defaultIgnorePath, IgnoreError, loadIgnore, matchIgnore, summariseIgnore, type IgnoreSpec } from './ignore.js';
import { extractImports } from './imports/index.js';
import { buildGroups, importGroupLoader, LoaderError, packageRoots, parseFeatures, suggestFeatures, type DeclaredGroup, type GroupLoader } from './groups/index.js';
import { emitViewer } from './viewer/emit.js';
import { readReference, type ViewerReference } from './reference.js';
import { joinFindings, readFindings, type JoinResult } from './findings.js';
import { buildArch, sourceBase } from './arch/index.js';
import { addEvidence, gitEvidence } from './arch/evidence.js';
import { readAgentFindings, type RawAgentFinding } from './arch/agent.js';
import { computeSignals } from './arch/signals.js';
import { readHistory } from './arch/history.js';
import { productionCode, scanDeclarations } from './arch/metrics.js';
import { validateRules } from './arch/rules.js';
import type { RulesFile } from './arch/types.js';
import { DEFAULT_SEEDS, runClusterings, type ClusterRuns } from './clustering/index.js';
import { driftSnapshot, intendedGroupings, type DriftSnapshot } from './drift/index.js';
import { assignModules, validateModules } from './modules.js';
import { checkRuleIds, CONFIG_DIR_NAME, configYaml, ConfigError, findConfigDir, INIT_GROUP_LOADER, initConfigYaml, loadConfig, resolveFile, sha256File, type FileKind, type ResolvedFile } from './config.js';
import type { ConfigEcho, Graph, Loc } from './types.js';
import { tr } from './trace.js';

const USAGE = `Usage: npm run depgraph -- <repo> [options]
       npm run depgraph -- init [<repo>] [--out <dir>]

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
  --reference <dir|file>  An arch-reference-agent run (its directory, or its reference.json); adds the Reference page that
                          compares the current modules with the reference architecture (ranked.json beside it is used too)
  --rules <file>          Repo-declared architecture rules, YAML (default: rules/<repo name>.yml if it exists)
  --ignore <file>      Files to leave out, YAML (default: analysis/ignore/<repo name>.yml of this repository if it exists)
  --no-ignore          Use no ignore file
  --history-months <n> Git history window for churn, hotspots, ownership and change coupling (default 12; 0 = off)
  --seeds <n>          Louvain/Leiden runs per algorithm for the clustering cross-check (default ${DEFAULT_SEEDS})
  --no-clustering      Skip comparing the feature groups with Louvain/Leiden groupings (and the grouping drift)
  --no-viewer          Write the JSON files only, no viewer (no index.html, JavaScript or CSS)
  --drift-baseline <f> drift.json of an earlier build (e.g. an older commit) to compare the grouping drift with
  --config <dir>       .tnil configuration directory (default: <repo>/.tnil if it exists)
  --no-config          Use no .tnil directory (neither --config nor <repo>/.tnil)
  --trust-config       Run the group loader found in the configuration directory (it is code; no sandbox)
  --group-loader <f>   Group loader to run (explicit consent, no --trust-config needed)
  --print-config       Print the resolved configuration as YAML and exit
  -h, --help           Show this help

init writes <repo>/.tnil/ with a commented config.yml, an example group-loader.js and, when the output
directory holds features.suggested.yml of an earlier build, features.yml; it never overwrites a file.
`;

interface Options {
    repo: string; name?: string; out?: string; features?: string; modules?: string; findings?: string; 'agent-findings'?: string; reference?: string; rules?: string; ignore?: string; 'history-months'?: string; seeds?: string; 'drift-baseline'?: string;
    config?: string; 'group-loader'?: string; noClustering?: boolean; noIgnore?: boolean; noConfig?: boolean; trustConfig?: boolean; printConfig?: boolean; init?: boolean; noViewer?: boolean;
}

function parseArgs(argv: string[]): Options {
    const opts: Partial<Options> = {};
    if (argv[0] === 'init') { opts.init = true; argv = argv.slice(1); }
    const valued = new Set(opts.init ? ['out'] : ['name', 'out', 'features', 'modules', 'findings', 'agent-findings', 'reference', 'rules', 'ignore', 'history-months', 'seeds', 'drift-baseline', 'config', 'group-loader']);
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === '-h' || a === '--help') { process.stdout.write(USAGE); process.exit(0); }
        if (!opts.init && a === '--no-clustering') { opts.noClustering = true; continue; }
        if (!opts.init && a === '--no-ignore') { opts.noIgnore = true; continue; }
        if (!opts.init && a === '--no-config') { opts.noConfig = true; continue; }
        if (!opts.init && a === '--trust-config') { opts.trustConfig = true; continue; }
        if (!opts.init && a === '--print-config') { opts.printConfig = true; continue; }
        if (!opts.init && a === '--no-viewer') { opts.noViewer = true; continue; }
        if (a.startsWith('--')) {
            const [name, inline] = a.slice(2).split(/=(.*)/s, 2);
            if (!valued.has(name)) fail(`unknown option --${name}`);
            const value = inline ?? argv[++i];
            if (value === undefined || value === '') fail(`--${name} needs a value`);
            (opts as Record<string, string>)[name] = value;
        } else if (opts.repo === undefined) opts.repo = a;
        else fail(`unexpected argument ${a}`);
    }
    if (opts.noConfig && opts.config !== undefined) fail('--config and --no-config exclude each other');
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
if (opts.init) runInit();

/** Repository-relative when inside the repository, else as given. */
const display = (abs: string, given?: string): string => {
    const rel = path.relative(repoRoot, abs);
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : given ?? abs;
};
const guard = <T>(fn: () => T): T => {
    try { return fn(); } catch (e) { if (e instanceof ConfigError || e instanceof LoaderError) fail(e.message); throw e; }
};

// .tnil configuration: the directory (--config, else <repo>/.tnil), config.yml merged over the built-ins, and per list
// file the precedence flag > config dir > today's default by repository name.
const configDir = guard(() => findConfigDir(repoRoot, opts.config, opts.noConfig));
const dirOrigin = opts.config !== undefined ? 'config-dir' as const : 'repo' as const;
const { config: cfg, source: cfgSource, overrides } = guard(() => loadConfig(configDir, dirOrigin));
const resolved: Partial<Record<FileKind | 'config', { file: ResolvedFile; shown: string }>> = {};
if (cfgSource) resolved.config = { file: cfgSource, shown: display(cfgSource.path) };
/** The file of `kind` by the precedence; `byName` is today's default (a path as shown in messages), used when it exists. */
function pickFile(kind: FileKind, flag: string | undefined, byName: string | null): string | undefined {
    const r = guard(() => resolveFile(kind, { flag, dir: configDir, dirOrigin }));
    if (r) {
        const shown = r.origin === 'flag' ? flag! : display(r.path);
        resolved[kind] = { file: r, shown };
        return r.origin === 'flag' ? flag : r.path;
    }
    if (byName === null || !existsSync(byName)) return undefined;
    const abs = path.resolve(byName);
    resolved[kind] = { file: { path: abs, origin: 'builtin-by-name', sha256: sha256File(abs) }, shown: path.isAbsolute(byName) ? path.relative(process.cwd(), abs).split(path.sep).join('/') : byName };
    return byName;
}

const featuresPath = pickFile('features', opts.features, path.join('features', `${name}.yml`));
// Groups keep the file's order (first declared group wins), which a parsed object would lose for integer-like keys.
let declared: DeclaredGroup[] | undefined;
if (featuresPath) {
    try { declared = parseFeatures(readFileSync(featuresPath, 'utf8')); } catch (e) { fail(`${featuresPath}: ${(e as Error).message}`); }
}
const rulesPath = pickFile('rules', opts.rules, path.join('rules', `${name}.yml`));
let rules: RulesFile | undefined;
if (rulesPath) {
    try { rules = validateRules(parseYaml(readFileSync(rulesPath, 'utf8'))); } catch (e) { fail(`${rulesPath}: ${(e as Error).message}`); }
}
// A `rules.<id>` naming no loaded rule is an error; a rule turned off leaves the rules check.
guard(() => checkRuleIds(cfg, cfgSource ? cfgSource.path : 'config.yml', rules?.rules.map((r) => r.id) ?? [], rulesPath ?? null));
if (rules && Object.values(cfg.rules).some((r) => !r.enabled)) rules = { ...rules, rules: rules.rules.filter((r) => cfg.rules[r.id]?.enabled !== false) };
const months = opts['history-months'] === undefined ? cfg.history.months : Number(opts['history-months']);
if (!Number.isInteger(months) || months < 0) fail('--history-months needs a whole number of months (0 = off)');
const modulesPath = pickFile('modules', opts.modules, path.join('modules', `${name}.yml`));
let modulesSpec: ReturnType<typeof validateModules> | undefined;
if (modulesPath) {
    try { modulesSpec = validateModules(parseYaml(readFileSync(modulesPath, 'utf8'))); } catch (e) { fail(`${modulesPath}: ${(e as Error).message}`); }
}
const seeds = opts.seeds === undefined ? cfg.clustering.seeds : Number(opts.seeds);
if (!Number.isInteger(seeds) || seeds < 1) fail(`--seeds needs a positive integer, got ${opts.seeds}`);
let ignore: IgnoreSpec | undefined;
if (!opts.noIgnore) {
    const ignorePath = pickFile('ignore', opts.ignore === undefined ? undefined : path.resolve(opts.ignore), defaultIgnorePath(name)) ?? defaultIgnorePath(name);
    if (existsSync(ignorePath)) {
        try { ignore = loadIgnore(ignorePath); } catch (e) { fail(e instanceof IgnoreError ? e.message : String(e)); }
    } else console.error(`ignore: no ignore file at ${ignorePath}; every tracked source file is analysed`);
}
// The group loader is code: one found in the configuration directory runs only with --trust-config; --group-loader is
// explicit consent. No sandbox.
const loaderFile = guard(() => resolveFile('group-loader', { flag: opts['group-loader'], dir: configDir, dirOrigin }));
const loaderTrusted = loaderFile !== null && (loaderFile.origin === 'flag' || opts.trustConfig === true);
if (loaderFile) resolved['group-loader'] = { file: loaderFile, shown: loaderFile.origin === 'flag' ? opts['group-loader']! : display(loaderFile.path) };
const configInPlay = configDir !== null || loaderFile !== null || overrides.length > 0;
if (opts.printConfig) printConfig();
if (loaderFile && !loaderTrusted) {
    console.error(`warning: group loader ${resolved['group-loader']!.shown} skipped: it runs code from the configuration, pass --trust-config to run it`);
}
let loader: { fn: GroupLoader; label: string; repo: string } | undefined;
if (loaderFile && loaderTrusted) {
    try {
        loader = { fn: await importGroupLoader(loaderFile.path), label: `${resolved['group-loader']!.shown} (sha256 ${loaderFile.sha256.slice(0, 8)})`, repo: name };
    } catch (e) { if (e instanceof LoaderError) fail(e.message); throw e; }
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
let reference: ViewerReference | undefined;
if (opts.reference) {
    try { reference = readReference(path.resolve(opts.reference)); } catch (e) { fail((e as Error).message); }
}
/** Trace action of each timed stage (pipeline trace, src/trace.ts). */
const ACTIONS: Record<string, string> = { scan: 'files.scan', imports: 'imports.resolve', groups: 'groups.build', clustering: 'clustering.run', findings: 'findings.join', history: 'history.read', architecture: 'arch.build', evidence: 'fixfirst.evidence' };
const time = <T>(label: string, fn: () => T, summary?: (r: T) => Record<string, unknown>): T => {
    const t = Date.now();
    const r = tr.span(label, ACTIONS[label] ?? label, { target: name, targetKind: 'repo' }, () => fn(), summary);
    console.error(`${label}: ${((Date.now() - t) / 1000).toFixed(1)}s`);
    return r;
};
const rootSpan = tr.start('build', 'depgraph.build', {
    target: name, targetKind: 'repo', root: true,
    args: { out: outDir, findings: opts.findings ?? null, agentFindings: opts['agent-findings'] ?? null, rules: rules ? rulesPath : null, modules: modulesSpec ? modulesPath : null, ignore: ignore?.source ?? null, historyMonths: months, seeds: opts.noClustering ? 0 : seeds },
});
const written = (file: string): void => tr.point('output', 'output.write', { target: file, targetKind: 'output' });

// The repository's own .tnil/ directory configures the analysis; it is not part of what is analysed.
const tracked = trackedFiles(repoRoot).filter((p) => !p.startsWith(`${CONFIG_DIR_NAME}/`));
const scanned = time('scan', () => scan(repoRoot, tracked), (r) => ({ tracked: tracked.length, files: r.length }));
// Imports are resolved over every scanned file, so an import of an ignored file is dropped with it instead of being
// counted as unresolved; then the ignored files and every edge touching them leave the graph.
const isIgnored = (id: string): boolean => ignore !== undefined && matchIgnore(ignore, id) !== undefined;
const files = scanned.filter((f) => !isIgnored(f.id));
const imported = time('imports', () => extractImports(repoRoot, scanned, tracked), (r) => ({ edges: r.edges.length, unresolved: r.unresolved.length }));
const kept = new Set(files.map((f) => f.id));
const edges = imported.edges.filter((e) => kept.has(e.from) && kept.has(e.to));
const unresolved = imported.unresolved.filter((u) => kept.has(u.from));
const ignoredSummary = ignore ? summariseIgnore(ignore, tracked, scanned.filter((f) => !kept.has(f.id)).map((f) => ({ id: f.id, loc: f.loc.code })),
    imported.edges.filter((e) => kept.has(e.from) && !kept.has(e.to)).length) : undefined;
// Package roots come from every tracked path: the scan keeps source files only, and package.json is not one of them.
// Tuning is passed only when a config.yml is in play, so a build without one runs exactly the built-in code path.
const groupOpts = loader || cfgSource ? { ...(loader ? { loader } : {}), ...(cfgSource ? { tuning: cfg.groups } : {}) } : undefined;
const { loader: loaderStats, ...grouped } = guard(() => time('groups', () => buildGroups(files, edges, declared, packageRoots(tracked), groupOpts), (r) => ({ groups: r.groups.length, unassigned: r.unassigned.length, cycles: r.cycles.length })));
if (tr.enabled) {
    tr.point('groups', 'files.ignored', { target: name, targetKind: 'repo', result: { files: scanned.length - files.length, edges: imported.edges.length - edges.length } });
    for (const g of grouped.groups) tr.point('groups', 'group.formed', { target: g.id, targetKind: 'group', result: { files: g.files.length, source: g.source } });
}

const totals: Graph['totals'] = { files: files.length, loc: { code: 0, comment: 0, blank: 0 }, languages: {} };
for (const f of files) {
    const l = (totals.languages[f.lang] ??= { files: 0, code: 0, comment: 0, blank: 0 });
    l.files++;
    for (const k of ['code', 'comment', 'blank'] as (keyof Loc)[]) { l[k] += f.loc[k]; totals.loc[k] += f.loc[k]; }
}
let commit: string | null = null;
try { commit = execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD']).toString().trim(); } catch { /* not a git repo */ }

const graph: Graph = { repo: { name, root: repoRoot, commit }, files, edges, unresolved, ...grouped, totals, ...(ignoredSummary ? { ignored: ignoredSummary } : {}) };
if (modulesSpec) graph.modules = assignModules(files, modulesSpec, modulesPath!);
// Which configuration shaped this build; only with a config dir, a group loader or an override, so the default output is unchanged.
const configEcho: ConfigEcho | undefined = configInPlay ? {
    dir: configDir === null ? null : display(configDir, opts.config),
    files: Object.fromEntries(Object.entries(resolved).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, { path: v.shown, origin: v.file.origin, sha256: v.file.sha256 }])),
    loader: !loaderFile ? { status: 'none' } : !loaderTrusted ? { status: 'skipped-untrusted', sha256: loaderFile.sha256 }
        : { status: 'ran', sha256: loaderFile.sha256, assigned: loaderStats?.assigned ?? 0, excluded: loaderStats?.excluded ?? 0 },
    overrides,
    suppressed: 0,
} : undefined;
if (configEcho) graph.config = configEcho;
let runs: ClusterRuns | undefined;
if (!opts.noClustering) {
    runs = time('clustering', () => runClusterings(graph, { seeds }), (r) => ({ nodes: r.result.graph.nodes, edges: r.result.graph.edges, runs: r.runs.length }));
    graph.clustering = runs.result;
    if (tr.enabled) for (const a of runs.result.algorithms) {
        for (const r of a.runs) tr.point('clustering', 'cluster.run', { target: `${a.algorithm}#${r.seed}`, targetKind: 'run', result: { clusters: r.clusters, modularity: r.modularity, nmi: r.nmi, ari: r.ari } });
        tr.point('clustering', 'cluster.reference', { target: a.algorithm, targetKind: 'algorithm', result: { status: a.status, seed: a.referenceSeed, clusters: a.clusters, modularity: a.modularity, stabilityAri: a.stability?.ari.mean ?? null } });
    }
}
mkdirSync(outDir, { recursive: true });
writeFileSync(path.join(outDir, 'graph.json'), JSON.stringify(graph));
written('graph.json');
writeFileSync(path.join(outDir, 'features.suggested.yml'), toYaml(suggestFeatures(grouped.groups, grouped.unassigned)));
let joined: JoinResult | undefined;
if (lint) {
    joined = time('findings', () => joinFindings(graph, lint!, isIgnored), (r) => ({ attached: r.attached, files: r.attachedFiles, unmatched: r.block.unmatched.findings }));
    for (const w of joined.warnings) console.error(`warning: ${w}`);
}
const history = months ? time('history', () => readHistory(repoRoot, months), (r) => ({ commits: r?.commits.length ?? 0, truncated: r?.meta.truncated ?? null })) : null;
const arch = time('architecture', () => buildArch(graph, {
    rules, lint, history, agentFindings, isIgnored,
    declarations: tr.span('architecture', 'arch.declarations', { target: name, targetKind: 'repo' }, () => scanDeclarations(repoRoot, graph, productionCode(graph))),
    sourceBase: sourceBase(repoRoot, commit, lint?.target.remote_url ?? null),
    drift: runs ? { cg: runs.cg, nodeFile: runs.nodeFile, runs: runs.runs, refs: runs.refs, groupings: intendedGroupings(graph, graph.modules?.shared ?? []), baseline } : null,
    ...(cfgSource ? { tuning: cfg.arch } : {}),
}), (r) => ({ fixFirst: r.fixFirst.length, rules: r.rules.length, propagationCost: r.repo.propagationCost, largestCycle: r.repo.largestCycle }));
time('evidence', () => addEvidence(graph, arch, gitEvidence(repoRoot, arch.history?.since ?? null)), (r) => ({ snippets: r.snippets }));
writeFileSync(path.join(outDir, 'architecture.json'), JSON.stringify(arch));
written('architecture.json');
if (configEcho) {
    // The suppressed count is known only after the architecture build; graph.json is written again with it.
    configEcho.suppressed = arch.suppressed?.count ?? 0;
    writeFileSync(path.join(outDir, 'graph.json'), JSON.stringify(graph));
}
const signals = tr.span('signals', 'signals.compute', { target: name, targetKind: 'repo' }, () => computeSignals(graph, arch, cfgSource ? cfg.arch.signals : undefined), (r) => ({ files: r.files.length, pairs: r.pairs.length }));
if (tr.enabled) {
    const best = (x: (typeof signals.files)[number]): number => Math.max(x.scores.hotspot, x.scores.godClass, x.scores.fatController);
    for (const f of [...signals.files].sort((a, b) => best(b) - best(a) || a.path.localeCompare(b.path)).slice(0, 150)) {
        tr.point('signals', 'signal.file', { target: f.path, targetKind: 'file', result: { ...f.scores, module: f.module, role: f.role } });
    }
    for (const p of signals.pairs.slice(0, 40)) tr.point('signals', 'signal.pair', { target: `${p.a}|${p.b}`, targetKind: 'module-pair', result: { score: p.score, kinds: p.kinds, violations: p.violations } });
}
writeFileSync(path.join(outDir, 'signals.json'), JSON.stringify(signals));
written('signals.json');
if (arch.drift) {
    let date: string | null = null;
    try { date = execFileSync('git', ['-C', repoRoot, 'log', '-1', '--format=%cI']).toString().trim() || null; } catch { /* not a git repo */ }
    writeFileSync(path.join(outDir, 'drift.json'), JSON.stringify(driftSnapshot(graph, arch.drift, date)));
    written('drift.json');
}
if (!opts.noViewer) tr.span('viewer', 'viewer.emit', { target: path.join(outDir, 'index.html'), targetKind: 'output' }, () => emitViewer(graph, outDir, joined?.block, arch, reference));
if (reference) {
    const r = reference;
    console.log(`reference: ${r.modules.length} target modules, ${r.mapping.length} mapped current modules, ${r.gaps.length} gaps${r.ranked ? `, ${r.ranked.length} ranked findings` : ''} from ${r.run}`);
    if (r.commit && graph.repo.commit && r.commit !== graph.repo.commit) console.warn(`reference: built at ${r.commit.slice(0, 10)}, the graph is at ${graph.repo.commit.slice(0, 10)}; the Reference page says so`);
    if (opts.noViewer) console.warn('reference: --no-viewer writes no viewer, so the Reference page is not written');
}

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
if (configEcho) {
    const l = configEcho.loader;
    console.log(`config: ${configEcho.dir ?? 'no config dir'}; ${Object.entries(configEcho.files).map(([k, v]) => `${k} ${v.path} (${v.origin})`).join(', ') || 'no files'}; `
        + `group loader ${l.status}${l.status === 'ran' ? ` (${l.assigned} assigned, ${l.excluded} excluded)` : ''}; `
        + `${overrides.length ? `overrides: ${overrides.join(', ')}` : 'no overrides'}${configEcho.suppressed ? `; ${configEcho.suppressed} Fix-first items suppressed` : ''}`);
}
if (!opts.noViewer) console.log(`viewer: ${path.join(outDir, 'index.html')}`);
tr.end(rootSpan, { files: files.length, edges: edges.length, groups: grouped.groups.length, fixFirst: arch.fixFirst.length, agentFindings: arch.agent?.counts.total ?? null });

/** `--print-config`: the resolved configuration as YAML (config.yml's shape, explicit --history-months/--seeds applied),
 *  with the files and the group loader's status as comments. Runs no loader and scans nothing. */
function printConfig(): never {
    const y = configYaml(cfg) as Record<string, unknown> & { history: { months: number }; clustering: { seeds: number } };
    y.history.months = months;
    y.clustering.seeds = seeds;
    // Empty sections are left out: `{}` is outside the YAML subset the lint aggregator reads.
    for (const k of ['rules', 'lint', 'agent']) if (Object.keys(y[k] as object).length === 0) delete y[k];
    const lines = [
        `# depgraph --print-config: ${repoRoot}`,
        `# config dir: ${configDir === null ? 'none' : display(configDir, opts.config)}`,
        ...Object.entries(resolved).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `# ${k}: ${v.shown} (${v.file.origin}, sha256 ${v.file.sha256.slice(0, 8)})`),
        `# group loader: ${!loaderFile ? 'none' : loaderTrusted ? 'runs' : 'skipped (untrusted: pass --trust-config)'}`,
        `# overrides: ${overrides.join(', ') || 'none'}`,
    ];
    process.stdout.write(`${lines.join('\n')}\n${toYaml(y)}`);
    process.exit(0);
}

/** `depgraph init [<repo>]`: writes <repo>/.tnil/ (config.yml, group-loader.js and, from an earlier build's
 *  features.suggested.yml in the output directory, features.yml). Refuses to overwrite any file. */
function runInit(): never {
    const dir = path.join(repoRoot, '.tnil');
    const suggested = path.join(outDir, 'features.suggested.yml');
    const files: [string, string][] = [['config.yml', initConfigYaml()], ['group-loader.js', INIT_GROUP_LOADER]];
    if (existsSync(suggested)) files.push(['features.yml', readFileSync(suggested, 'utf8')]);
    const existing = files.map(([f]) => path.join(dir, f)).filter((f) => existsSync(f));
    if (existing.length) fail(`init: refusing to overwrite ${existing.join(', ')}`);
    mkdirSync(dir, { recursive: true });
    for (const [f, text] of files) writeFileSync(path.join(dir, f), text, { flag: 'wx' });
    console.log(`init: wrote ${files.map(([f]) => path.join(dir, f)).join(', ')}`);
    if (!existsSync(suggested)) console.log(`init: no ${suggested}; run a build first to get a features.yml to start from`);
    process.exit(0);
}
