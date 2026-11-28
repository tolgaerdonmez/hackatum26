/**
 * Deterministic, read-only queries the agent calls as tools. Each returns compact text plus the
 * paths and file:line locations it mentioned, so findings can be traced back to tool results.
 */
import { execFileSync } from 'node:child_process';
import type { Analysis, Edge, FileRec } from './analysis.ts';
import { normalise } from './analysis.ts';

export class Out {
    lines: string[] = [];
    paths = new Set<string>();
    locs = new Set<string>();
    push(s: string) { this.lines.push(s); }
    /** Formats a path (optionally with a line) and records it as cited by this result. */
    ref(p: string, line?: number): string {
        this.paths.add(p);
        if (line !== undefined) { this.locs.add(`${p}:${line}`); return `${p}:${line}`; }
        return p;
    }
    text() { return this.lines.join('\n'); }
}

const fmt = (n: number, d = 3) => (Number.isInteger(n) ? String(n) : n.toFixed(d));
const top = <T>(m: Map<T, number>, n: number) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n);
const inc = <T>(m: Map<T, number>, k: T, by = 1) => m.set(k, (m.get(k) ?? 0) + by);

function prodCode(a: Analysis, f: FileRec, includeTests = false): boolean {
    return (includeTests || !f.test) && !a.isIgnored(f.path);
}

export function repoOverview(a: Analysis): Out {
    const o = new Out();
    const vis = a.visibleFiles();
    const byLang = new Map<string, number>(), byPart = new Map<string, number>();
    for (const f of vis) { inc(byLang, f.lang, f.loc); inc(byPart, f.part, 1); }
    o.push(`repo ${a.repoName} @ ${a.commit.slice(0, 10)}; ${vis.length} analysed files, ${a.edges.length} dependencies (import/template/http)`);
    o.push(`code LOC by language: ${top(byLang, 8).map(([k, v]) => `${k} ${v}`).join(', ')}`);
    o.push(`files by part: ${top(byPart, 10).map(([k, v]) => `${k} ${v}`).join(', ')} (parts come from the declared module entries; tests separate)`);
    const ig = a.graph.ignored;
    if (ig) o.push(`ignored (never shown to you): ${ig.files} source files via ${ig.source}: ${ig.categories.map((c: any) => `${c.category} ${c.files}`).join(', ')}`);
    const m = a.graph.modules;
    if (m) o.push(`declared modules: ${m.modules.length} (${m.entries.map((e: any) => `${e.name} ${e.files} files`).join(', ')}); source ${o.ref(m.source.file, m.source.line)}: "${m.source.quote}"`);
    const r = a.arch.repo;
    o.push(`structure: propagation cost ${r.propagationCost} (${Object.entries(r.byLanguage).map(([k, v]: any) => `${k} ${v.propagationCost}`).join(', ')}), largest file cycle ${r.largestCycle}, files in cycles ${r.filesInCycles}, mutual group pairs ${r.mutualPairs}`);
    for (const rule of a.arch.rules ?? []) {
        o.push(`declared rule ${rule.id}: "${rule.name}" (${o.ref(rule.source.file, rule.source.line)}); ${rule.imports} violating imports in ${rule.filePairs} file pairs, ${rule.pairs.length} module pairs; enforced by the repo for: ${(rule.enforcedFor ?? []).join(', ')}`);
    }
    const tops = new Map<string, number>();
    for (const f of vis) inc(tops, f.path.split('/').slice(0, f.path.startsWith('src/') ? 3 : 1).join('/'), 1);
    o.push(`top directories: ${top(tops, 12).map(([k, v]) => `${k} (${v})`).join(', ')}`);
    return o;
}

export function listDir(a: Analysis, dir: string, depth = 1): Out {
    const o = new Out();
    const base = normalise(dir).replace(/\/+$/, '');
    const prefix = base ? base + '/' : '';
    const sub = new Map<string, { files: number; loc: number; langs: Map<string, number> }>();
    let direct = 0;
    for (const f of a.visibleFiles()) {
        if (!f.path.startsWith(prefix)) continue;
        const rest = f.path.slice(prefix.length).split('/');
        if (rest.length === 1) { direct++; continue; }
        const key = rest.slice(0, Math.min(depth, rest.length - 1)).join('/');
        const s = sub.get(key) ?? sub.set(key, { files: 0, loc: 0, langs: new Map() }).get(key)!;
        s.files++; s.loc += f.loc; inc(s.langs, f.lang, 1);
    }
    o.push(`${o.ref(base || '.')}: ${direct} files directly, ${sub.size} subdirectories (depth ${depth}); name files loc languages`);
    for (const [k, s] of [...sub.entries()].sort((x, y) => y[1].files - x[1].files).slice(0, 80)) {
        o.push(`${k}/ ${s.files} ${s.loc} ${top(s.langs, 3).map(([l, n]) => `${l}:${n}`).join(' ')}`);
    }
    if (sub.size > 80) o.push(`... ${sub.size - 80} more`);
    return o;
}

export function listModules(a: Analysis, part?: string): Out {
    const o = new Out();
    const mods = new Map<string, { files: number; loc: number; parts: Map<string, number>; layers: Map<string, number> }>();
    for (const f of a.visibleFiles()) {
        if (!f.module || f.test || (part && f.part !== part)) continue;
        const m = mods.get(f.module) ?? mods.set(f.module, { files: 0, loc: 0, parts: new Map(), layers: new Map() }).get(f.module)!;
        m.files++; m.loc += f.loc; inc(m.parts, f.part, 1); if (f.layer) inc(m.layers, f.layer, 1);
    }
    o.push(`module files loc parts | Ca Ce I A D (feature-group metrics) | top layers (sub-packages/folders below the module root)`);
    for (const [name, m] of [...mods.entries()].sort((x, y) => y[1].files - x[1].files)) {
        const g = a.groupMetrics(name);
        const gm = g ? `${g.ca} ${g.ce} ${fmt(g.instability, 2)} ${fmt(g.abstractness, 2)} ${fmt(g.distance, 2)}` : '- - - - -';
        o.push(`${name} ${m.files} ${m.loc} ${top(m.parts, 3).map(([k, v]) => `${k}:${v}`).join(',')} | ${gm} | ${top(m.layers, 8).map(([k, v]) => `${k}:${v}`).join(' ')}`);
    }
    return o;
}

function moduleEdgeCounts(a: Analysis, module: string, dir: 'out' | 'in') {
    const counts = new Map<string, number>();
    for (const f of a.visibleFiles()) {
        if (f.module !== module || f.test) continue;
        for (const e of dir === 'out' ? a.out[f.i] : a.inc[f.i]) {
            const other = a.files[dir === 'out' ? e.to : e.from];
            if (other.test || !other.module || other.module === module) continue;
            inc(counts, other.module, 1);
        }
    }
    return counts;
}

export function moduleSummary(a: Analysis, module: string): Out {
    const o = new Out();
    const files = a.visibleFiles().filter((f) => f.module === module && !f.test);
    if (!files.length) { o.push(`unknown module ${module}; call list_modules`); return o; }
    const layers = new Map<string, number>(), parts = new Map<string, number>();
    for (const f of files) { if (f.layer) inc(layers, `${f.part}/${f.layer}`, 1); inc(parts, f.part, 1); }
    const g = a.groupMetrics(module);
    o.push(`module ${module}: ${files.length} production files, ${files.reduce((s, f) => s + f.loc, 0)} LOC; parts ${top(parts, 4).map(([k, v]) => `${k}:${v}`).join(', ')}`);
    if (g) o.push(`metrics: Ca ${g.ca} Ce ${g.ce} I ${g.instability} A ${g.abstractness} D ${g.distance} hub ${g.hub} cohesion ${g.cohesion} dependsOn ${g.dependsOn} dependedOnBy ${g.dependedOnBy}`);
    o.push(`layers: ${top(layers, 20).map(([k, v]) => `${k}:${v}`).join(' ')}`);
    o.push(`depends on (imports to other modules): ${top(moduleEdgeCounts(a, module, 'out'), 12).map(([k, v]) => `${k}:${v}`).join(' ')}`);
    o.push(`depended on by: ${top(moduleEdgeCounts(a, module, 'in'), 12).map(([k, v]) => `${k}:${v}`).join(' ')}`);
    for (const rule of a.arch.rules ?? []) {
        const outP = rule.pairs.filter((p: any) => p.from === module), inP = rule.pairs.filter((p: any) => p.to === module);
        const sum = (ps: any[]) => ps.reduce((s, p) => s + p.imports, 0);
        o.push(`declared rule ${rule.id}: ${sum(outP)} violating imports out (to ${outP.length} modules), ${sum(inP)} in (from ${inP.length} modules); enforced for this module: ${(rule.enforcedFor ?? []).includes(module)}`);
    }
    const louvain = (a.graph.clustering?.algorithms ?? []).find((x: any) => x.algorithm === 'louvain');
    const comp = louvain?.groups?.find((x: any) => x.group === module);
    if (comp) o.push(`louvain clusters holding this module: ${comp.clusters.slice(0, 6).map((c: any) => `#${c[0]}:${c[1]}`).join(' ')}`);
    const hs = files.map((f) => ({ f, h: a.metric('hotspot', f.i) ?? 0 })).sort((x, y) => y.h - x.h).slice(0, 5);
    o.push(`top hotspots: ${hs.map(({ f, h }) => `${o.ref(f.path)} (${fmt(h, 2)})`).join('; ')}`);
    return o;
}

function layerOf(f: FileRec) { return f.layer ?? '-'; }

export function moduleDependencies(a: Analysis, from: string, to: string, opts: { from_layer?: string; to_layer?: string; limit?: number; include_tests?: boolean }): Out {
    const o = new Out();
    const limit = opts.limit ?? 20;
    const hits: Edge[] = [];
    for (const e of a.edges) {
        const s = a.files[e.from], t = a.files[e.to];
        if (s.module !== from || t.module !== to) continue;
        if (!opts.include_tests && (s.test || t.test)) continue;
        if (opts.from_layer && s.layer !== opts.from_layer) continue;
        if (opts.to_layer && t.layer !== opts.to_layer) continue;
        hits.push(e);
    }
    const byLayer = new Map<string, number>();
    for (const e of hits) inc(byLayer, `${layerOf(a.files[e.from])}->${layerOf(a.files[e.to])}`, 1);
    o.push(`${hits.length} dependencies ${from} -> ${to}${opts.from_layer ? ` from layer ${opts.from_layer}` : ''}${opts.to_layer ? ` to layer ${opts.to_layer}` : ''}; by layer: ${top(byLayer, 10).map(([k, v]) => `${k}:${v}`).join(' ')}`);
    for (const e of hits.slice(0, limit)) o.push(`${o.ref(a.files[e.from].path, e.line)} -> ${o.ref(a.files[e.to].path)} [${e.kind}]`);
    if (hits.length > limit) o.push(`... ${hits.length - limit} more (raise limit or filter by layer)`);
    return o;
}

export function layerMatrix(a: Analysis, opts: { part?: string; module?: string; cross_module?: boolean; include_tests?: boolean }): Out {
    const o = new Out();
    const m = new Map<string, number>();
    const layers = new Map<string, number>();
    for (const e of a.edges) {
        const s = a.files[e.from], t = a.files[e.to];
        if (!opts.include_tests && (s.test || t.test)) continue;
        if (opts.part && (s.part !== opts.part || t.part !== opts.part)) continue;
        if (opts.module && s.module !== opts.module) continue;
        if (!s.module || !t.module) continue;
        const cross = s.module !== t.module;
        if (opts.cross_module === true && !cross) continue;
        if (opts.cross_module === false && cross) continue;
        inc(m, `${layerOf(s)}->${layerOf(t)}`, 1);
        inc(layers, layerOf(s), 1);
    }
    o.push(`layer->layer dependency counts${opts.part ? ` in ${opts.part}` : ''}${opts.module ? ` from module ${opts.module}` : ''}${opts.cross_module === true ? ' (across modules)' : opts.cross_module === false ? ' (within a module)' : ''}; layer = package/folder directly below the module root`);
    o.push(top(m, 60).map(([k, v]) => `${k}:${v}`).join(' '));
    return o;
}

export function fileInfo(a: Analysis, p: string): Out {
    const o = new Out();
    const f = a.file(p);
    if (!f) { o.push(`${normalise(p)}: not an analysed file (unknown, not source code, or ignored by the ignore file)`); return o; }
    const M = (n: string) => a.metric(n, f.i);
    o.push(`${o.ref(f.path)}: ${f.lang} ${f.loc} LOC${f.test ? ' test' : ''}; part ${f.part}, module ${f.module ?? '-'}, layer ${f.layer ?? '-'}, group ${f.group ?? '-'}, louvain cluster ${f.cluster || '-'}`);
    o.push(`fanIn ${M('fanIn')} fanOut ${M('fanOut')} hub ${M('hub')} cycleSize ${M('cycle')} revisions(12mo) ${M('revisions')} authors ${M('authors')} complexity ${M('complexity')} maxCcn ${M('maxCcn')} hotspot ${fmt(M('hotspot') ?? 0, 2)} declaredRuleViolations out ${M('violationsOut')} in ${M('violationsIn')} fixFirstRank ${M('fixRank')}`);
    const god = (a.arch.godClasses ?? []).find((g: any) => g.file === f.i);
    if (god) o.push(`PMD god class at ${o.ref(f.path, god.line)}: WMC ${god.wmc} ATFD ${god.atfd} TCC ${god.tcc}`);
    const outs = a.out[f.i];
    o.push(`imports (${outs.length}):`);
    for (const e of outs.slice(0, 40)) { const t = a.files[e.to]; o.push(`  ${o.ref(f.path, e.line)} -> ${o.ref(t.path)} [${e.kind}; ${t.module ?? '-'}/${t.layer ?? '-'}]`); }
    if (outs.length > 40) o.push(`  ... ${outs.length - 40} more`);
    const ins = a.inc[f.i];
    const depMods = new Map<string, number>();
    for (const e of ins) inc(depMods, a.files[e.from].module ?? '-', 1);
    o.push(`dependents (${ins.length}) by module: ${top(depMods, 10).map(([k, v]) => `${k}:${v}`).join(' ')}`);
    for (const e of ins.slice(0, 10)) o.push(`  ${o.ref(a.files[e.from].path, e.line)} -> this`);
    return o;
}

export function ruleViolations(a: Analysis, opts: { rule?: string; module?: string; limit?: number }): Out {
    const o = new Out();
    const limit = opts.limit ?? 15;
    for (const rule of a.arch.rules ?? []) {
        if (opts.rule && rule.id !== opts.rule) continue;
        o.push(`rule ${rule.id}: "${rule.name}" source ${o.ref(rule.source.file, rule.source.line)} "${rule.source.quote}"`);
        o.push(`note: ${rule.note}`);
        o.push(`allows: ${rule.allows}; ${rule.imports} violating imports, ${rule.filePairs} file pairs, ${rule.pairs.length} module pairs (${rule.unenforcedImports} of them in pairs the repo's own check does not enforce)`);
        const pairs = rule.pairs.filter((p: any) => !opts.module || p.from === opts.module || p.to === opts.module);
        o.push(`module pairs (from -> to: imports, enforced):`);
        for (const p of pairs.slice(0, opts.module ? 30 : 15)) o.push(`  ${p.from} -> ${p.to}: ${p.imports}${p.enforced ? ' enforced' : ''}`);
        if (opts.module) {
            const vs = pairs.flatMap((p: any) => p.violations);
            o.push(`violating imports involving ${opts.module} (${vs.length}):`);
            for (const v of vs.slice(0, limit)) o.push(`  ${o.ref(a.files[v.from].path, v.line)} -> ${o.ref(a.files[v.to].path)}`);
            if (vs.length > limit) o.push(`  ... ${vs.length - limit} more`);
        }
    }
    if (!o.lines.length) o.push(`no declared rule ${opts.rule ?? ''}; the repo declares: ${(a.arch.rules ?? []).map((r: any) => r.id).join(', ') || 'none'}`);
    return o;
}

export function clusters(a: Analysis, algorithm = 'louvain', limit = 15): Out {
    const o = new Out();
    const alg = (a.graph.clustering?.algorithms ?? []).find((x: any) => x.algorithm === algorithm);
    if (!alg) { o.push(`no ${algorithm} clustering in this run`); return o; }
    o.push(`${algorithm}: ${alg.clusters} clusters, modularity ${alg.modularity}, vs feature groups NMI ${alg.vsGroups.nmi.mean} ARI ${alg.vsGroups.ari.mean}, seed-to-seed ARI ${alg.stability.ari.mean} (low = unstable; treat clusters as a cross-check, not truth)`);
    o.push(`cluster size purity | largest groups (group files share)`);
    for (const c of alg.composition.slice(0, limit)) o.push(`#${c.cluster} ${c.size} ${c.purity} | ${c.groups.slice(0, 5).map((g: any) => `${g[0]}:${g[1]}`).join(' ')}`);
    return o;
}

export function groupingCompare(a: Analysis): Out {
    const o = new Out();
    const c = a.graph.clustering;
    if (!c) { o.push('no clustering in this run'); return o; }
    o.push(`groupings: ${c.groupings.map((g: any) => `${g.id} (${g.kind}, ${g.groups} groups, modularity ${g.modularity})`).join('; ')}`);
    o.push(`agreement (NMI/ARI, 1 = same grouping): ${c.pairs.map((p: any) => `${p.a}~${p.b} ${p.nmi}/${p.ari}`).join('; ')}`);
    return o;
}

export function hotspots(a: Analysis, opts: { kind?: string; module?: string; limit?: number }): Out {
    const o = new Out();
    const limit = opts.limit ?? 15;
    const items = (a.arch.fixFirst ?? []).filter((x: any) => (!opts.kind || x.kind === opts.kind) && (!opts.module || (x.at ?? []).some((l: any) => a.files[l.from]?.module === opts.module)));
    o.push(`Fix-first items (${items.length}; kinds hotspot, boundary = declared-rule pair, cycle = cheapest cut, coupling): rank kind score | title | why | where`);
    for (const x of items.slice(0, limit)) {
        const at = (x.at ?? []).slice(0, 2).map((l: any) => o.ref(a.files[l.from].path, l.line)).join(', ');
        o.push(`${(a.arch.fixFirst as any[]).indexOf(x) + 1} ${x.kind} ${x.score} | ${x.title} | ${x.why} | ${at}`);
    }
    return o;
}

export function readSource(a: Analysis, p: string, start: number, end: number): Out {
    const o = new Out();
    const rel = normalise(p);
    const n = a.lineCount(rel);
    if (n === undefined) { o.push(`${rel}: not readable (missing, outside the checkout, or ignored by the ignore file)`); return o; }
    const s = Math.max(1, start), e = Math.min(n, Math.max(s, end), s + 119);
    const lines = a.readLines(rel, s, e)!;
    o.push(`${o.ref(rel)} lines ${s}-${e} of ${n}${e - s >= 119 ? ' (capped at 120 lines)' : ''}`);
    lines.forEach((l, k) => { o.locs.add(`${rel}:${s + k}`); o.push(`${s + k}| ${l.length > 220 ? l.slice(0, 220) + '...' : l}`); });
    return o;
}

export function searchCode(a: Analysis, pattern: string, opts: { path_glob?: string; include_tests?: boolean; limit?: number }): Out {
    const o = new Out();
    const limit = opts.limit ?? 25;
    const args = ['-n', '--no-heading', '--color', 'never', '-M', '300', '--max-count', '200', '-e', pattern];
    if (opts.path_glob) args.push('--glob', opts.path_glob);
    args.push('.');
    let raw = '';
    try {
        raw = execFileSync('rg', args, { cwd: a.repoDir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    } catch (e: any) {
        if (e.status === 1) raw = ''; else { o.push(`search failed: ${String(e.stderr || e.message).slice(0, 300)}`); return o; }
    }
    const hits: { p: string; line: number; text: string; f?: FileRec }[] = [];
    for (const l of raw.split('\n')) {
        const m = /^\.\/(.+?):(\d+):(.*)$/.exec(l);
        if (!m) continue;
        const p = m[1];
        if (a.isHidden(p)) continue;
        const f = a.byPath.get(p);
        if (f?.test && !opts.include_tests) continue;
        if (!f && /(^|\/)(src\/test)\//.test(p) && !opts.include_tests) continue;
        hits.push({ p, line: Number(m[2]), text: m[3].trim(), f });
    }
    const byMod = new Map<string, number>(), byLayer = new Map<string, number>();
    for (const h of hits) { inc(byMod, h.f?.module ?? '-', 1); inc(byLayer, `${h.f?.part ?? '-'}/${h.f?.layer ?? '-'}`, 1); }
    const nfiles = new Set(hits.map((h) => h.p)).size;
    o.push(`${hits.length} matches in ${nfiles} files (ignored files and${opts.include_tests ? '' : ' tests'} left out); by module: ${top(byMod, 12).map(([k, v]) => `${k}:${v}`).join(' ')}; by part/layer: ${top(byLayer, 12).map(([k, v]) => `${k}:${v}`).join(' ')}`);
    for (const h of hits.slice(0, limit)) o.push(`${o.ref(h.p, h.line)}: ${h.text.length > 160 ? h.text.slice(0, 160) + '...' : h.text}`);
    if (hits.length > limit) o.push(`... ${hits.length - limit} more`);
    return o;
}

export interface DependencyRule {
    from: string;
    to: string;
    allowed_to?: string;
    cross_module?: boolean;
    same_module?: boolean;
    include_tests?: boolean;
    kinds?: string[];
    /** Only files of this part (declared module entry such as "server" or "client") on both ends. */
    part?: string;
    /** Layer filters: the package/folder directly below the module root, as list_modules shows. */
    from_layers?: string[];
    to_layers?: string[];
    allowed_to_layers?: string[];
    limit?: number;
}

/** Checks "files matching `from` must not depend on files matching `to` (unless `allowed_to`)" over the dependency graph. */
export function checkDependencyRule(a: Analysis, r: DependencyRule): Out {
    const o = new Out();
    let fromRe: RegExp, toRe: RegExp, allowRe: RegExp | undefined;
    try { fromRe = new RegExp(r.from); toRe = new RegExp(r.to); allowRe = r.allowed_to ? new RegExp(r.allowed_to) : undefined; } catch (e) { o.push(`invalid regex: ${(e as Error).message}`); return o; }
    if (r.cross_module && r.same_module) { o.push('cross_module and same_module exclude each other; set at most one'); return o; }
    const limit = r.limit ?? 15;
    let checked = 0;
    const bad: Edge[] = [];
    const fromFiles = new Set<number>();
    for (const e of a.edges) {
        const s = a.files[e.from], t = a.files[e.to];
        if (!r.include_tests && (s.test || t.test)) continue;
        if (r.kinds?.length && !r.kinds.includes(e.kind)) continue;
        if (!fromRe.test(s.path)) continue;
        if (r.part && (s.part !== r.part || t.part !== r.part)) continue;
        if (r.from_layers?.length && !r.from_layers.includes(s.layer ?? '')) continue;
        if (r.cross_module && (s.module === t.module || !s.module || !t.module)) continue;
        if (r.same_module && s.module !== t.module) continue;
        checked++;
        fromFiles.add(s.i);
        const toHit = toRe.test(t.path) && (!r.to_layers?.length || r.to_layers.includes(t.layer ?? ''));
        const allowed = (allowRe && allowRe.test(t.path)) || (r.allowed_to_layers?.length && r.allowed_to_layers.includes(t.layer ?? ''));
        if (toHit && !allowed) bad.push(e);
    }
    const pairs = new Set(bad.map((e) => `${e.from}>${e.to}`));
    const byMod = new Map<string, number>(), byLayer = new Map<string, number>();
    for (const e of bad) {
        const s = a.files[e.from], t = a.files[e.to];
        inc(byMod, `${s.module ?? '-'}->${t.module ?? '-'}`, 1);
        inc(byLayer, `${layerOf(s)}->${layerOf(t)}`, 1);
    }
    const share = checked ? bad.length / checked : 0;
    o.push(`checked ${checked} dependencies from ${fromFiles.size} files; ${bad.length} violate (${(share * 100).toFixed(1)}%) in ${pairs.size} file pairs, ${new Set(bad.map((e) => e.from)).size} violating files`);
    if (!checked) o.push('WARNING: no dependency matched the from/part/layer/module filters, so this result says nothing about the rule; check the regexes and layer names (list_modules shows the layers)');
    o.push(`by module pair: ${top(byMod, 12).map(([k, v]) => `${k}:${v}`).join(' ') || '-'}`);
    o.push(`by layer pair: ${top(byLayer, 10).map(([k, v]) => `${k}:${v}`).join(' ') || '-'}`);
    for (const e of bad.slice(0, limit)) o.push(`${o.ref(a.files[e.from].path, e.line)} -> ${o.ref(a.files[e.to].path)} [${e.kind}]`);
    if (bad.length > limit) o.push(`... ${bad.length - limit} more`);
    return o;
}

// ---- review tools (coverage-tracked reading, structural search, Layer 1 lint data, registry hits) ----------------

/** A whole file (or a page of it), recorded as read for coverage. Rule sources (architecture tests) are readable too. */
export function readFile(a: Analysis, p: string, start = 1, maxLines = 400, onRead?: (p: string, s: number, e: number) => void): Out {
    const o = new Out();
    const rel = normalise(p);
    const n = a.lineCount(rel);
    if (n === undefined) { o.push(`${rel}: not readable (missing, ignored, or outside the agent scope)`); return o; }
    const s = Math.max(1, start), e = Math.min(n, s + Math.min(600, Math.max(20, maxLines)) - 1);
    const lines = a.readLines(rel, s, e)!;
    const f = a.file(rel);
    o.push(`${o.ref(rel)} lines ${s}-${e} of ${n}${f ? `; module ${f.module ?? '-'}, layer ${f.layer ?? '-'}` : a.isRuleSource(rel) ? '; rule source (test code, read for the rules it states)' : ''}${e < n ? `; continue with start ${e + 1}` : ''}`);
    lines.forEach((l, k) => { o.locs.add(`${rel}:${s + k}`); o.push(`${s + k}| ${l.length > 240 ? l.slice(0, 240) + '...' : l}`); });
    onRead?.(rel, s, e);
    return o;
}

const AST_GREP = new URL('../node_modules/.bin/ast-grep', import.meta.url).pathname;
const AST_LANG: Record<string, string> = { java: 'java', ts: 'typescript', typescript: 'typescript', html: 'html', kotlin: 'kotlin', python: 'python' };

/** Structural search with ast-grep (pattern with $VAR / $$$ wildcards), restricted to files the agent scope shows. */
export function astSearch(a: Analysis, pattern: string, lang: string, opts: { path_glob?: string; limit?: number }): Out {
    const o = new Out();
    const l = AST_LANG[lang.toLowerCase()];
    if (!l) { o.push(`unsupported language ${lang}; use one of ${Object.keys(AST_LANG).join(', ')}`); return o; }
    const args = ['run', '-p', pattern, '-l', l, '--json=stream'];
    if (opts.path_glob) args.push('--globs', opts.path_glob);
    args.push('.');
    let raw = '';
    try { raw = execFileSync(AST_GREP, args, { cwd: a.repoDir, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e: any) { if (e.stdout) raw = e.stdout; else { o.push(`ast-grep failed: ${String(e.stderr || e.message).slice(0, 400)}`); return o; } }
    const limit = opts.limit ?? 25;
    const hits: { p: string; line: number; text: string; f?: FileRec }[] = [];
    for (const line of raw.split('\n')) {
        if (!line.trim()) continue;
        let m: any; try { m = JSON.parse(line); } catch { continue; }
        const p = normalise(m.file);
        if (a.isHidden(p)) continue;
        hits.push({ p, line: (m.range?.start?.line ?? 0) + 1, text: String(m.lines ?? m.text ?? '').split('\n')[0].trim(), f: a.byPath.get(p) });
    }
    const byMod = new Map<string, number>(), byLayer = new Map<string, number>();
    for (const h of hits) { inc(byMod, h.f?.module ?? '-', 1); inc(byLayer, `${h.f?.part ?? '-'}/${h.f?.layer ?? '-'}`, 1); }
    o.push(`${hits.length} matches in ${new Set(hits.map((h) => h.p)).size} files; by module: ${top(byMod, 12).map(([k, v]) => `${k}:${v}`).join(' ')}; by part/layer: ${top(byLayer, 12).map(([k, v]) => `${k}:${v}`).join(' ')}`);
    for (const h of hits.slice(0, limit)) o.push(`${o.ref(h.p, h.line)}: ${h.text.length > 160 ? h.text.slice(0, 160) + '...' : h.text}`);
    if (hits.length > limit) o.push(`... ${hits.length - limit} more`);
    return o;
}

export interface LintFinding { path: string; line: number; backend: string; rule: string; category: string; severity: string; message: string }

/** Lint aggregator findings (Layer 1) for a file or a module, grouped by rule. */
export function lintFindings(a: Analysis, lint: Map<string, LintFinding[]> | undefined, opts: { path?: string; module?: string; category?: string; limit?: number }): Out {
    const o = new Out();
    if (!lint) { o.push('no lint aggregator result was given to this run (--lint)'); return o; }
    const limit = opts.limit ?? 20;
    let fs: LintFinding[] = [];
    if (opts.path) fs = lint.get(normalise(opts.path)) ?? [];
    else if (opts.module) for (const f of a.visibleFiles()) { if (f.module === opts.module) fs.push(...(lint.get(f.path) ?? [])); }
    else { o.push('give path or module'); return o; }
    if (opts.category) fs = fs.filter((x) => x.category === opts.category);
    const byRule = new Map<string, number>(), byCat = new Map<string, number>(), byFile = new Map<string, number>();
    for (const x of fs) { inc(byRule, `${x.backend}/${x.rule}`, 1); inc(byCat, x.category, 1); inc(byFile, x.path, 1); }
    o.push(`${fs.length} lint findings${opts.path ? ` in ${o.ref(normalise(opts.path))}` : ` in module ${opts.module}`}; by category: ${top(byCat, 8).map(([k, v]) => `${k}:${v}`).join(' ')}; top rules: ${top(byRule, 10).map(([k, v]) => `${k}:${v}`).join(' ')}`);
    if (!opts.path) o.push(`files with most findings: ${top(byFile, 8).map(([k, v]) => `${o.ref(k)}:${v}`).join(' ')}`);
    for (const x of fs.slice(0, limit)) o.push(`${o.ref(x.path, x.line)} ${x.backend}/${x.rule} [${x.category}] ${x.message.slice(0, 140)}`);
    if (fs.length > limit) o.push(`... ${fs.length - limit} more`);
    return o;
}
