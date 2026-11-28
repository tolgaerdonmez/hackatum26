/**
 * Research CLI for windowed change coupling and change ripple (src/arch/cochange.ts) over a parameter sweep, with
 * an optional Jev relatedness check of a sample of the top pairs (src/arch/cochange-jev.ts).
 *
 *   npm run cochange -- <repo> --graph out/<repo>/graph.json [--out <dir>] [--jev <pairs>]
 *
 * Reads the graph of a depgraph build (so the ignore file, tests flag and modules apply), reads the git history
 * of the checkout once and writes cochange.json (and jev.json with --jev) into the output directory.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { readHistory } from './arch/history.js';
import {
    associate, classifyCommitDiff, type Incidental, type LargeCommits, boundedCascade, converge, fileModules, makeWindows, moduleSets, pairCategory, pairStats, prepareCommits, rbo, ripple, staticLinks, topJaccard,
    type PairStat, type Prepared, type Scope, type Windowing,
} from './arch/cochange.js';
import { JEV_QUESTIONS, jevState, parseJev, type JevVerdict } from './arch/cochange-jev.js';
import type { Graph } from './types.js';

/** weight per window: none, inverse 1 / (files - 1), capped min(1, (maxCommitFiles - 1) / (files - 1)). */
type Weighting = 'none' | 'inverse' | 'capped';
interface PairSetting { id: string; scope: Scope; windowing: Windowing; months: number; minSupport: number; maxCommitFiles: number; maxWindowFiles: number; large: LargeCommits['mode']; weight: Weighting }
interface RippleSetting { id: string; months: number; horizon: number; scope: 'all' | 'author'; minSupport: number; minLift: number; level: 'file' | 'module' }

const C = (w: Windowing, o: Partial<PairSetting> & { id: string }): PairSetting => ({ scope: 'prod', windowing: w, months: 12, minSupport: 5, maxCommitFiles: 50, maxWindowFiles: 200, large: 'drop', weight: 'none', ...o });
const commit: Windowing = { kind: 'commit' };
export const PAIR_SETTINGS: PairSetting[] = [
    C(commit, { id: 'commit' }),
    C(commit, { id: 'commit-6m', months: 6 }),
    C(commit, { id: 'commit-all', months: 120 }),
    C(commit, { id: 'commit-max20', maxCommitFiles: 20 }),
    C(commit, { id: 'commit-max100', maxCommitFiles: 100 }),
    C(commit, { id: 'commit-sup3', minSupport: 3 }),
    C(commit, { id: 'commit-sup8', minSupport: 8 }),
    C({ kind: 'pr' }, { id: 'pr' }),
    // large commits: hard cutoff (above) vs incidental filter vs size weighting
    C(commit, { id: 'large:filter', large: 'filter' }),
    C(commit, { id: 'large:filter-capped', large: 'filter-keep', weight: 'capped' }),
    C(commit, { id: 'large:capped', large: 'keep', weight: 'capped' }),
    C(commit, { id: 'large:inverse', large: 'keep', weight: 'inverse', minSupport: 1 }),
    C(commit, { id: 'large:filter-inverse', large: 'filter-keep', weight: 'inverse', minSupport: 1 }),
    C({ kind: 'session', gapHours: 8 }, { id: 'large:session-8h-filter', large: 'filter' }),
    C({ kind: 'session', gapHours: 2 }, { id: 'session-2h' }),
    C({ kind: 'session', gapHours: 8 }, { id: 'session-8h' }),
    C({ kind: 'session', gapHours: 24 }, { id: 'session-24h' }),
    C({ kind: 'consecutive', size: 5 }, { id: 'window-5' }),
    C({ kind: 'consecutive', size: 10 }, { id: 'window-10' }),
    C({ kind: 'consecutive', size: 10, offset: 5 }, { id: 'window-10-shift5' }),
    C({ kind: 'consecutive', size: 20 }, { id: 'window-20' }),
    C(commit, { id: 'tests:commit', scope: 'all' }),
    C({ kind: 'session', gapHours: 8 }, { id: 'tests:session-8h', scope: 'all' }),
    C(commit, { id: 'tests:commit-all', scope: 'all', months: 120 }),
];
const R = (o: Partial<RippleSetting> & { id: string }): RippleSetting => ({ months: 12, horizon: 5, scope: 'author', minSupport: 5, minLift: 2, level: 'file', ...o });
export const RIPPLE_SETTINGS: RippleSetting[] = [
    R({ id: 'author-h5' }),
    R({ id: 'author-h10', horizon: 10 }),
    R({ id: 'author-h5-all', months: 120 }),
    R({ id: 'author-h5-lift3', minLift: 3 }),
    R({ id: 'repo-h5', scope: 'all' }),
    R({ id: 'repo-h10', scope: 'all', horizon: 10 }),
    R({ id: 'module-author-h5', level: 'module', minSupport: 10 }),
    R({ id: 'module-repo-h10', level: 'module', scope: 'all', horizon: 10, minSupport: 10 }),
];
const ALPHAS = [0.25, 0.5, 1];

function args(argv: string[]): { repo: string; graph: string; out: string; jev: number } {
    const o: Record<string, string> = {};
    let repo: string | undefined;
    for (let i = 0; i < argv.length; i++) {
        if (argv[i].startsWith('--')) o[argv[i].slice(2)] = argv[++i];
        else repo = argv[i];
    }
    if (!repo || !o.graph) { process.stderr.write('usage: npm run cochange -- <repo> --graph <graph.json> [--out <dir>] [--jev <pairs>]\n'); process.exit(2); }
    return { repo: path.resolve(repo), graph: path.resolve(o.graph), out: path.resolve(o.out ?? path.dirname(o.graph)), jev: o.jev ? +o.jev : 0 };
}

const opts = args(process.argv.slice(2));
const graph = JSON.parse(readFileSync(opts.graph, 'utf8')) as Graph;
const hist = readHistory(opts.repo, 120, true);
if (!hist) throw new Error('not a git checkout: ' + opts.repo);
const git = (a: string[]): string => execFileSync('git', ['-C', opts.repo, ...a], { maxBuffer: 1 << 30 }).toString();
// A shallow clone's boundary commits show every file as added: leave them out.
const shallowFile = path.resolve(opts.repo, git(['rev-parse', '--git-path', 'shallow']).trim());
const boundary = new Set(existsSync(shallowFile) ? readFileSync(shallowFile, 'utf8').split('\n').filter(Boolean) : []);
hist.commits = hist.commits.filter((c) => !boundary.has(c.hash!));
// Classify the changes of every commit above the smallest maxCommitFiles (cached per commit in the output dir).
mkdirSync(opts.out, { recursive: true });
const classFile = path.join(opts.out, 'incidental.json');
const cached: Record<string, Record<string, Incidental | null>> = existsSync(classFile) ? JSON.parse(readFileSync(classFile, 'utf8')) : {};
const known = new Set(graph.files.map((f) => f.id));
const classes = new Map<string, Map<string, Incidental | null>>();
const t00 = Date.now();
for (const c of hist.commits) {
    if (c.files.filter((f) => known.has(f.path)).length <= 20) continue;
    let m = cached[c.hash!];
    if (!m) m = cached[c.hash!] = Object.fromEntries(classifyCommitDiff(git(['show', '--format=', '-U0', '-M', '--no-color', c.hash!])));
    classes.set(c.hash!, new Map(Object.entries(m)));
}
writeFileSync(classFile, JSON.stringify(cached));
console.error('classify: ' + classes.size + ' commits, ' + ((Date.now() - t00) / 1000).toFixed(1) + 's');
const untilT = Date.parse(hist.meta.until + 'T23:59:59Z') / 1000;
const headTime = Math.max(...hist.commits.map((c) => c.time));
const sinceOf = (months: number): number => { const d = new Date(headTime * 1000); d.setUTCMonth(d.getUTCMonth() - months); return Math.floor(d.getTime() / 1000); };
void untilT;
const mods = fileModules(graph);
const links = staticLinks(graph);
const P = (i: number): string => graph.files[i].id;
const prepCache = new Map<string, Prepared>();
const prep = (scope: Scope, months: number, maxCommitFiles: number, large: LargeCommits['mode'] = 'drop'): Prepared => {
    const k = scope + months + ':' + maxCommitFiles + ':' + large;
    let p = prepCache.get(k);
    if (!p) prepCache.set(k, (p = prepareCommits(graph, hist.commits, { scope, maxCommitFiles, since: sinceOf(months), large: { mode: large, classes } })));
    return p;
};
const weightOf = (st: PairSetting, files: number): number =>
    st.weight === 'none' || files < 2 ? 1 : st.weight === 'inverse' ? 1 / (files - 1) : Math.min(1, (st.maxCommitFiles - 1) / (files - 1));
const modName = (m: number): string => (m < 0 ? '(none)' : mods.names[m]);
const describe = (s: PairStat, kind: Prepared['kind']) => ({
    a: P(s.a), b: P(s.b), moduleA: modName(mods.of[s.a]), moduleB: modName(mods.of[s.b]), category: pairCategory(kind, s.a, s.b),
    support: s.support, countA: s.countA, countB: s.countB, confAB: s.confAB, confBA: s.confBA, lift: s.lift, jaccard: s.jaccard, degree: s.degree,
    direct: links.direct(s.a, s.b), twoStep: links.twoStep(s.a, s.b), sameModule: mods.of[s.a] >= 0 && mods.of[s.a] === mods.of[s.b],
});
type Described = ReturnType<typeof describe>;

const t0 = Date.now();
const pairResults = PAIR_SETTINGS.map((st) => {
    const p = prep(st.scope, st.months, st.maxCommitFiles, st.large);
    const wins = makeWindows(p, st.windowing);
    const cap = st.weight === 'none' ? st.maxWindowFiles : 1000;
    const as = associate(wins.map((w) => w.files), graph.files.length, { minSupport: st.minSupport, maxItems: cap, weights: wins.map((w) => weightOf(st, w.files.length)) });
    const stats = pairStats(as).map((s) => describe(s, p.kind));
    const hidden = stats.filter((s) => !s.sameModule && !s.direct);
    const prodPairs = stats.filter((s) => s.category === 'prod-prod');
    // modules: production-only module sets, and module x kind sets for the test views
    const mAs = associate(moduleSets(wins.map((w) => w.files), mods.of, p.kind, false), mods.names.length, { minSupport: st.minSupport });
    const modulePairs = pairStats(mAs).slice(0, 40).map((s) => ({ a: mods.names[s.a], b: mods.names[s.b], support: s.support, countA: s.countA, countB: s.countB, jaccard: s.jaccard, lift: s.lift, confAB: s.confAB, confBA: s.confBA }));
    let tests: Record<string, unknown> | undefined;
    if (st.scope === 'all') {
        const kAs = associate(moduleSets(wins.map((w) => w.files), mods.of, p.kind, true), mods.names.length * 2, { minSupport: st.minSupport });
        const label = (x: number): { module: string; test: boolean } => ({ module: mods.names[x >> 1], test: (x & 1) === 1 });
        const kp = pairStats(kAs).map((s) => ({ a: label(s.a), b: label(s.b), support: s.support, countA: s.countA, countB: s.countB, jaccard: s.jaccard, lift: s.lift, confAB: s.confAB, confBA: s.confBA }));
        tests = {
            testProdFiles: stats.filter((s) => s.category === 'test-prod' && !s.sameModule).slice(0, 40),
            testProdFilesSameModule: stats.filter((s) => s.category === 'test-prod' && s.sameModule).slice(0, 15),
            testTestFiles: stats.filter((s) => s.category === 'test-test' && !s.sameModule).slice(0, 30),
            // features tested together: a module's tests changing with another module's production code
            testedTogether: kp.filter((x) => x.a.test !== x.b.test && x.a.module !== x.b.module).slice(0, 40),
            testModulesTogether: kp.filter((x) => x.a.test && x.b.test).slice(0, 25),
            categories: { 'prod-prod': prodPairs.length, 'test-prod': stats.filter((s) => s.category === 'test-prod').length, 'test-test': stats.filter((s) => s.category === 'test-test').length },
        };
    }
    const sizes = wins.map((w) => w.files.length).sort((a, b) => a - b);
    return {
        setting: st,
        meta: { commits: p.commits.length, largeCommits: p.large, recoveredCommits: p.recovered, incidentalFiles: p.incidental, emptyCommits: p.empty, windows: as.windows, skippedWindows: as.skipped, medianWindowFiles: sizes[sizes.length >> 1] ?? 0, pairs: stats.length, hidden: hidden.length },
        top: prodPairs.slice(0, 40), hidden: hidden.filter((s) => s.category === 'prod-prod').slice(0, 30), modulePairs, tests,
        keys: prodPairs.slice(0, 200).map((s) => s.a + '|' + s.b), hiddenKeys: hidden.filter((s) => s.category === 'prod-prod').slice(0, 200).map((s) => s.a + '|' + s.b),
        all: stats,
    };
});
console.error('pairs: ' + ((Date.now() - t0) / 1000).toFixed(1) + 's');

// Large commits: what each strategy recovers against the hard cutoff (commit, 12 months).
const baseKeys = new Set(pairResults.find((r) => r.setting.id === 'commit')!.all.filter((s) => s.category === 'prod-prod').map((s) => s.a + '|' + s.b));
const baseTop = new Set(pairResults.find((r) => r.setting.id === 'commit')!.keys);
const largeCompare = pairResults.filter((r) => r.setting.id === 'commit' || r.setting.id.startsWith('large:')).map((r) => {
    const prodAll = r.all.filter((s) => s.category === 'prod-prod');
    const fresh = prodAll.filter((s) => !baseKeys.has(s.a + '|' + s.b));
    return {
        id: r.setting.id, large: r.setting.large, weight: r.setting.weight, minSupport: r.setting.minSupport,
        commits: r.meta.commits, droppedLarge: r.meta.largeCommits, recoveredLarge: r.meta.recoveredCommits, incidentalFiles: r.meta.incidentalFiles,
        pairs: prodAll.length, newPairs: fresh.length, newInTop200: r.keys.filter((k) => !baseTop.has(k)).length, newTop: fresh.slice(0, 15),
    };
});
const pF = prep('prod', 12, 50, 'filter');
const largeExamples = pF.commits.filter((c) => c.before !== undefined).map((c) => {
    const cls = classes.get(c.hash!)!;
    const reasons: Record<string, number> = {};
    for (const [pth, k] of cls) if (k && known.has(pth) && pF.kind[graph.files.findIndex((f) => f.id === pth)] === 'prod') reasons[k] = (reasons[k] ?? 0) + 1;
    return { hash: c.hash!, subject: c.subject, date: new Date(c.time * 1000).toISOString().slice(0, 10), before: c.before!, core: c.files.length, reasons, coreFiles: c.files.slice(0, 12).map(P) };
}).sort((x, y) => y.before - x.before);
const pD = prep('prod', 12, 50, 'drop'), pK = prep('prod', 12, 1000, 'drop');
void pD;
const largeAll = pK.commits.length;
void largeAll;

const t1 = Date.now();
const rippleResults = RIPPLE_SETTINGS.map((st) => {
    const p = prep('prod', st.months, 50);
    const file = st.level === 'file';
    const nItems = file ? graph.files.length : mods.names.length;
    const sets = p.commits.map((c) => ({ author: c.author, items: file ? c.files : [...new Set(c.files.map((f) => mods.of[f]).filter((m) => m >= 0))].sort((a, b) => a - b) }));
    const r = ripple(sets, nItems, { horizon: st.horizon, scope: st.scope, minSupport: st.minSupport, minLift: st.minLift });
    const name = (i: number): string => (file ? P(i) : mods.names[i]);
    const cv = converge(r.edges, nItems, ALPHAS);
    const topItems = r.items.filter((x) => x.followers > 0).slice(0, 30);
    const cascade = topItems.slice(0, 20).map((x) => ({ item: name(x.item), ...boundedCascade(r.edges, nItems, x.item) }));
    return {
        setting: st,
        meta: { commits: p.commits.length, positions: r.positions, edges: r.edges.length, itemsWithFollowers: r.items.filter((x) => x.followers > 0).length },
        top: topItems.map((x) => ({ ...x, item: name(x.item), module: file ? modName(mods.of[x.item]) : name(x.item) })),
        edges: r.edges.slice(0, 40).map((e) => ({ ...e, a: name(e.a), b: name(e.b), ...(file ? { direct: links.direct(e.a, e.b), sameModule: mods.of[e.a] === mods.of[e.b] } : {}) })),
        convergence: { spectralRadius: cv.spectralRadius, radiusIterations: cv.radiusIterations, katz: cv.katz.map((k) => ({ ...k, top: k.top.slice(0, 15).map((t) => ({ item: name(t.item), cascade: t.cascade })) })) },
        cascade,
        keys: r.items.filter((x) => x.followers > 0).slice(0, 200).map((x) => name(x.item)),
    };
});
console.error('ripple: ' + ((Date.now() - t1) / 1000).toFixed(1) + 's');

const stab = (lists: { id: string; keys: string[] }[], k: number) => lists.map((x) => ({
    id: x.id, vs: Object.fromEntries(lists.map((y) => [y.id, { jaccard: topJaccard(x.keys, y.keys, k), rbo: rbo(x.keys, y.keys, k) }])),
}));
const prodPairs = pairResults.filter((r) => r.setting.scope === 'prod');
const stability = {
    pairsTop20: stab(prodPairs.map((r) => ({ id: r.setting.id, keys: r.keys })), 20),
    pairsTop50: stab(prodPairs.map((r) => ({ id: r.setting.id, keys: r.keys })), 50),
    hiddenTop20: stab(prodPairs.map((r) => ({ id: r.setting.id, keys: r.hiddenKeys })), 20),
    rippleTop20: stab(rippleResults.filter((r) => r.setting.level === 'file').map((r) => ({ id: r.setting.id, keys: r.keys })), 20),
};

// ---- Jev relatedness on a sample of top pairs ----
let jev: unknown = null;
if (opts.jev > 0) {
    const pick = (id: string, list: 'top' | 'hidden' | 'testProd' | 'new', n: number) => {
        const r = pairResults.find((x) => x.setting.id === id)!;
        const l = (list === 'testProd' ? (r.tests!.testProdFiles as Described[]) : list === 'new' ? largeCompare.find((x) => x.id === id)!.newTop : r[list]) as Described[];
        return l.slice(0, n).map((d) => ({ setting: id, list: list as string, d }));
    };
    const per = Math.max(1, Math.round(opts.jev / 6));
    const cand = [...pick('commit', 'top', per), ...pick('commit', 'hidden', per), ...pick('session-8h', 'top', per), ...pick('window-10', 'top', per), ...pick('window-10', 'hidden', per), ...pick('tests:commit', 'testProd', per), ...pick('large:filter', 'new', per), ...pick('large:capped', 'new', per), ...pick('large:inverse', 'new', per)];
    // negative control: two files of one 10-commit window, changed in different commits by different authors,
    // that share no other window; picked with a fixed-seed generator so reruns ask the same pairs
    {
        const st = PAIR_SETTINGS.find((s) => s.id === 'window-10')!;
        const p = prep(st.scope, st.months, st.maxCommitFiles), wins = makeWindows(p, st.windowing);
        const as = associate(wins.map((w) => w.files), graph.files.length, { minSupport: 1, maxItems: st.maxWindowFiles });
        const once = new Set(as.pairs.filter((x) => x.support === 1).map((x) => x.a * graph.files.length + x.b));
        let seed = 12345;
        const rnd = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
        const ctl: { setting: string; list: string; d: Described }[] = [];
        for (let tries = 0; ctl.length < Math.max(4, per) && tries < 10000; tries++) {
            const w = wins[rnd(wins.length)];
            if (w.commits.length < 2) continue;
            const x = p.commits[w.commits[rnd(w.commits.length)]], y = p.commits[w.commits[rnd(w.commits.length)]];
            if (x === y || x.author === y.author) continue;
            const a = x.files[rnd(x.files.length)], b = y.files[rnd(y.files.length)];
            if (a === b || x.files.includes(b) || y.files.includes(a)) continue;
            const [lo, hi] = a < b ? [a, b] : [b, a];
            if (!once.has(lo * graph.files.length + hi)) continue;
            const s = pairStats({ ...as, pairs: [{ a: lo, b: hi, support: 1 }] })[0];
            ctl.push({ setting: 'window-10', list: 'control', d: describe(s, p.kind) });
        }
        cand.push(...ctl);
    }
    const seen = new Set<string>();
    const sample = cand.filter((c) => { const k = c.d.a + '|' + c.d.b; if (seen.has(k)) return false; seen.add(k); return true; });
    const byPath = new Map(graph.files.map((f, i) => [f.id, i]));
    const jevDir = path.join(opts.out, 'jev-states');
    mkdirSync(jevDir, { recursive: true });
    const diffOf = (hash: string, file: string): string => {
        try {
            const t = git(['show', '--format=', '--unified=1', hash, '--', file]).split('\n').filter((l) => !/^(diff --git|index |--- |\+\+\+ )/.test(l));
            return t.slice(0, 40).join('\n').slice(0, 2500);
        } catch { return ''; }
    };
    const results: (Described & { setting: string; list: string; verdict: JevVerdict })[] = [];
    let cost = 0;
    sample.forEach((c, n) => {
        const st = PAIR_SETTINGS.find((s) => s.id === c.setting)!;
        const p = prep(st.scope, st.months, st.maxCommitFiles, st.large);
        const a = byPath.get(c.d.a)!, b = byPath.get(c.d.b)!;
        const wins = makeWindows(p, st.windowing).filter((w) => w.files.length <= (st.weight === 'none' ? st.maxWindowFiles : 1000) && w.files.includes(a) && w.files.includes(b));
        const cm = (i: number) => { const x = p.commits[i]; return { hash: x.hash!, subject: x.subject ?? '', author: x.author, date: new Date(x.time * 1000).toISOString().slice(0, 10) }; };
        const ws = wins.slice(-4).map((w) => ({ a: w.commits.filter((i) => p.commits[i].files.includes(a)).map(cm), b: w.commits.filter((i) => p.commits[i].files.includes(b)).map(cm) }));
        const last = ws[ws.length - 1];
        const state = jevState(c.d.a, c.d.b, st.windowing.kind === 'commit' ? 'single commit' : st.windowing.kind === 'session' ? 'same author, commits at most ' + st.windowing.gapHours + ' hours apart' : st.windowing.kind === 'consecutive' ? st.windowing.size + ' consecutive commits of the repository (any author)' : 'pull request',
            { windows: ws, diffA: last ? diffOf(last.a[last.a.length - 1].hash, c.d.a) : '', diffB: last ? diffOf(last.b[last.b.length - 1].hash, c.d.b) : '' });
        const sf = path.join(jevDir, String(n).padStart(3, '0') + '.json');
        writeFileSync(sf, JSON.stringify(state, null, 1));
        const out = execFileSync('npx', ['-y', 'jev-axi', 'ask', '--json', '--questions', JSON.stringify(JEV_QUESTIONS), '--state', sf], { maxBuffer: 1 << 24 }).toString();
        const verdict = parseJev(out);
        cost += verdict.cost;
        results.push({ ...c.d, setting: c.setting, list: c.list, verdict });
        if (cost > 5) throw new Error('jev spend over $5, stopped');
    });
    const rel = (x: (typeof results)[number]): boolean => x.verdict.related >= 0.5;
    const mean = (l: number[]): number => (l.length ? Math.round((l.reduce((s, v) => s + v, 0) / l.length) * 1000) / 1000 : 0);
    const group = (f: (x: (typeof results)[number]) => boolean) => { const l = results.filter(f); return { n: l.length, related: l.filter(rel).length, meanP: mean(l.map((x) => x.verdict.related)) }; };
    jev = {
        calls: results.length, cost: Math.round(cost * 1e6) / 1e6,
        bySetting: Object.fromEntries([...new Set(results.map((r) => r.setting + '/' + r.list))].map((k) => [k, group((x) => x.setting + '/' + x.list === k)])),
        byStatic: { direct: group((x) => x.direct), twoStepOnly: group((x) => !x.direct && x.twoStep), none: group((x) => !x.twoStep) },
        byModule: { same: group((x) => x.sameModule), cross: group((x) => !x.sameModule) },
        kinds: Object.fromEntries([...new Set(results.map((r) => r.verdict.kind))].map((k) => [k, results.filter((r) => r.verdict.kind === k).length])),
        results,
    };
}

mkdirSync(opts.out, { recursive: true });
const strip = <T extends { all?: unknown }>(r: T): Omit<T, 'all'> => { const { all, ...rest } = r; void all; return rest; };
writeFileSync(path.join(opts.out, 'cochange.json'), JSON.stringify({
    repo: { root: opts.repo, commit: graph.repo.commit, historySince: hist.meta.since, historyUntil: hist.meta.until, commits: hist.commits.length, truncated: hist.meta.truncated },
    pairs: pairResults.map(strip), ripple: rippleResults, stability, jev, largeCompare, largeExamples,
}, null, 1));
for (const r of pairResults) console.log(r.setting.id + ': ' + r.meta.commits + ' commits, ' + r.meta.windows + ' windows, ' + r.meta.pairs + ' pairs (' + r.meta.hidden + ' hidden)');
for (const r of rippleResults) console.log('ripple ' + r.setting.id + ': ' + r.meta.edges + ' edges, rho ' + r.convergence.spectralRadius + ', ' + r.convergence.katz.map((k) => 'a=' + k.alpha + (k.converged ? ' ' + k.iterations + ' it' : ' diverged')).join(', '));
if (jev) console.log('jev: ' + JSON.stringify({ calls: (jev as { calls: number }).calls, cost: (jev as { cost: number }).cost }));
